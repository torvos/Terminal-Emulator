(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, terminal, FileSystemAPI } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const SLOW = "sed 's/(a+)+$/x/'";   // has repetition, so it goes to the worker

/**
 * Runs fn with a stand-in for the background regex worker, so the
 * routing, timeout and Ctrl+C handling can be tested without a real
 * worker (Node has none) and without really waiting for a slow pattern.
 *   behaviour "answer" - replies with the correct result, like the real one
 *   behaviour "hang"   - never replies, like a pattern that runs forever
 *   behaviour "none"   - workers unavailable (createRegexWorker gives null)
 */
async function withWorker(behaviour, fn) {
    const originalCreate = terminal.createRegexWorker;
    const originalWorker = terminal._regexWorker;
    const log = { created: 0, jobs: [], terminated: 0 };
    terminal._regexWorker = null;
    terminal.createRegexWorker = () => {
        if (behaviour === "none") return null;
        log.created++;
        const worker = {
            onmessage: null,
            onerror: null,
            postMessage(message) {
                log.jobs.push(message.job);
                if (behaviour === "answer") {
                    const reply = { id: message.id, lines: applyRegexReplace(message.job) };
                    setTimeout(() => worker.onmessage && worker.onmessage({ data: reply }), 0);
                }
            },
            terminate() { log.terminated++; }
        };
        return worker;
    };
    try {
        await fn(log);
    } finally {
        terminal.createRegexWorker = originalCreate;
        terminal._regexWorker = originalWorker;
    }
    return log;
}

describe("sed: a regular expression that would run forever is stopped");

test("a pattern with repetition is run in the worker, and gives the right answer", async () => {
    await withWorker("answer", async (log) => {
        const r = await run("echo hello world | sed 's/o+/0/g'");
        assertEqual(r.stdout, "hell0 w0rld");
        assertEqual(log.jobs.length, 1);
        assertEqual(log.jobs[0].pattern, "o+");
    });
});

test("a pattern with no repetition can't be slow and never needs the worker", async () => {
    await withWorker("hang", async (log) => {
        assertEqual((await run("echo hello | sed 's/l/L/g'")).stdout, "heLLo");
        assertEqual((await run("echo a.b | sed 's/[.]/-/'")).stdout, "a-b");
        assertEqual(log.jobs.length, 0);
    });
});

test("the worker is reused from one command to the next", async () => {
    await withWorker("answer", async (log) => {
        await run("echo aaa | sed 's/a+/x/'");
        await run("echo bbb | sed 's/b*/y/'");
        assertEqual(log.created, 1);
        assertEqual(log.jobs.length, 2);
    });
});

test("a pattern that never finishes is stopped after the time limit, with an explanation", async () => {
    await withWorker("hang", async (log) => {
        const started = Date.now();
        const r = await run(`echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa! | ${SLOW}`);
        const took = Date.now() - started;
        assertEqual(r.exitCode, 1);
        assertIncludes(r.stdout, "sed: regular expression took too long");
        assert(took >= REGEX_TIMEOUT_MS - 100 && took < REGEX_TIMEOUT_MS + 1500, `took ${took} ms`);
        assertEqual(log.terminated, 1);
    });
});

test("after a timeout the next sed works, on a fresh worker", async () => {
    let created = 0;
    await withWorker("hang", async (log) => {
        await run(`echo aaaa! | ${SLOW}`);
        created = log.created;
    });
    assertEqual(created, 1);
    await withWorker("answer", async (log) => {
        assertEqual((await run("echo aaa | sed 's/a+/x/'")).stdout, "x");
        assertEqual(log.created, 1);
    });
});

test("Ctrl+C stops a running pattern straight away", async () => {
    await withWorker("hang", async (log) => {
        const printed = [];
        const originalWrite = terminal.write;
        terminal.write = (text) => { printed.push(String(text)); };
        const started = Date.now();
        try {
            terminal.inputMode = INPUT_NORMAL;
            terminal.currentInput = `echo aaaa! | ${SLOW}`;
            const running = terminal.handleEnter();
            await new Promise((r) => setTimeout(r, 40));
            assertEqual(terminal.requestInterrupt(), true);
            await running;
        } finally {
            terminal.write = originalWrite;
        }
        assert(Date.now() - started < 1000, "should not wait for the time limit");
        assertEqual(printed[printed.length - 1], "^C");
        assertEqual(terminal.lastExitCode, 130);
        assertEqual(log.terminated, 1);
    });
});

test("sed -i leaves the file untouched when the pattern is stopped", async () => {
    makeFile("data.txt", "aaaaaaaaaaaaaaaaaaaaaaaa!");
    await withWorker("hang", async () => {
        const r = await run("sed -i 's/(a+)+$/x/' data.txt");
        assertEqual(r.exitCode, 1);
    });
    assertEqual(FileSystemAPI.get("/home/guest/data.txt").content, "aaaaaaaaaaaaaaaaaaaaaaaa!");
});

test("where workers aren't available, sed still works", async () => {
    await withWorker("none", async () => {
        assertEqual((await run("echo hello world | sed 's/o+/0/g'")).stdout, "hell0 w0rld");
        assertEqual((await run("echo abc | sed '1s/b*c/X/'")).stdout, "aX");
    });
});

test("line addresses, flags and in-place editing give the same results through the worker", async () => {
    makeFile("fruit.txt", "apple apple\nbanana\napple");
    await withWorker("answer", async () => {
        assertEqual((await run("sed 's/ap+le/pear/' fruit.txt")).stdout, "pear apple\nbanana\npear");
        assertEqual((await run("sed 's/ap+le/pear/g' fruit.txt")).stdout, "pear pear\nbanana\npear");
        assertEqual((await run("sed '3s/ap+le/pear/' fruit.txt")).stdout, "apple apple\nbanana\npear");
        await run("sed -i 's/an+a/AN/' fruit.txt");
        assertEqual(FileSystemAPI.get("/home/guest/fruit.txt").content, "apple apple\nbANna\napple");
        assertIncludes((await run("echo x | sed 's/(+/y/'")).stdout, "invalid regular expression");
    });
});

})();
