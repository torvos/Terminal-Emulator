(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, makeDir, terminal, FileSystemAPI } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const out = async (commandLine) => (await run(commandLine)).stdout;
const script = (name, body) => makeFile(name, body, { executable: true });

describe("~ expands to the home directory at the start of a word");

test("echo ~ and ~/path", async () => {
    assertEqual(await out("echo ~"), HOME);
    assertEqual(await out("echo ~/docs ~"), `${HOME}/docs ${HOME}`);
    assertEqual(await out("echo $(echo ~)"), HOME);
    assertEqual(await out("echo ~|cat"), HOME);
});

test("quoted, escaped, mid-word and ~name forms are left alone", async () => {
    assertEqual(await out(`echo "~" '~' \\~ a~b ~x x~ notes.txt~`), "~ ~ ~ a~b ~x x~ notes.txt~");
    await run('t="~"');
    assertEqual(await out("echo $t"), "~"); // a ~ that comes out of a variable is not expanded
});

test("it works in assignments, redirects and with ordinary commands", async () => {
    await run("x=~/work");
    assertEqual(terminal.env.x, `${HOME}/work`);
    await run("cd /bin");
    await run("echo hi > ~/t.txt");
    assertEqual(await out("cat <~/t.txt"), "hi");
    await run("cd ~");
    assertEqual(terminal.cwd, HOME);
});

test("it follows $HOME, like a real shell", async () => {
    await run("HOME=/bin");
    assertEqual(await out("echo ~"), "/bin");
});

describe("redirects: a missing target is a syntax error; a redirect on its own creates the file");

test("an operator with nothing after it", async () => {
    for (const line of [">", "echo hi >", "cat <", "2>", "echo hi >>"]) {
        const r = await run(line);
        assertEqual(r.stdout, "syntax error near unexpected token `newline'");
        assertEqual(r.exitCode, 2);
    }
    assertEqual(await out("echo a > > f"), "syntax error near unexpected token `>'");
});

test("nothing runs and no file is touched when the line has that error", async () => {
    makeFile("keep.txt", "precious");
    await run("echo hi > keep.txt >");
    assertEqual(FileSystemAPI.get(`${HOME}/keep.txt`).content, "precious");
    assertEqual(FileSystemAPI.get(`${HOME}/f`), null);
});

test("`> file` with no command creates or empties the file (it used to crash)", async () => {
    assertEqual((await run("> made.txt")).exitCode, 0);
    assertEqual(FileSystemAPI.get(`${HOME}/made.txt`).content, "");
    makeFile("full.txt", "something");
    await run("> full.txt");
    assertEqual(FileSystemAPI.get(`${HOME}/full.txt`).content, "");
    makeFile("log.txt", "kept");
    await run(">> log.txt");
    assertEqual(FileSystemAPI.get(`${HOME}/log.txt`).content, "kept");
    assertIncludes(await out("> /bin/nope"), "Cannot create files here");
});

test("quoted and escaped operators are still ordinary text", async () => {
    assertEqual(await out(`echo "a > b" '<' \\>`), "a > b < >");
});

describe("exit");

test("at the prompt it explains that the tab is the terminal", async () => {
    const r = await run("true; exit");
    assertIncludes(r.stdout, "logout");
    assertIncludes(r.stdout, "close the tab");
    assertEqual((await run("exit 3")).exitCode, 3);
    assertIncludes(await out("exit abc"), "numeric argument required");
    assertIncludes(await out("exit 1 2"), "too many arguments");
});

test("in a script it stops the script with the given status", async () => {
    script("e1.sh", "echo before\nexit 3\necho after\n");
    const r = await run("./e1.sh");
    assertEqual(r.stdout, "before");
    assertEqual(r.exitCode, 3);
});

test("it gets out of loops and if-blocks, and skips the rest of its own line", async () => {
    script("e2.sh", "for i in 1 2 3; do\n  if [ $i -eq 2 ]; then\n    exit 7\n  fi\n  echo i=$i\ndone\necho never\n");
    assertEqual(await out("./e2.sh; echo status=$?"), "i=1\nstatus=7");
    script("e3.sh", "echo a; exit 4; echo b\necho c\n");
    assertEqual(await out("./e3.sh; echo status=$?"), "a\nstatus=4");
    script("e4.sh", "i=0\nwhile true; do\n  i=$((i+1))\n  if [ $i -eq 4 ]; then\n    exit 0\n  fi\ndone\n");
    assertEqual(await out("./e4.sh; echo ended=$?"), "ended=0");
});

test("it ends only the script it is in - the calling script carries on", async () => {
    script("inner.sh", "echo inner\nexit 5\necho inner-never\n");
    script("outer.sh", "./inner.sh\necho outer-saw=$?\necho outer-continues\n");
    assertEqual(await out("./outer.sh"), "inner\nouter-saw=5\nouter-continues");
});

test("with no number it keeps the last command's status; the prompt works normally afterwards", async () => {
    script("e5.sh", "false\nexit\n");
    assertEqual(await out("./e5.sh; echo status=$?"), "status=1");
    script("e6.sh", "false || exit 9\necho never\n");
    assertEqual(await out("./e6.sh; echo status=$?"), "status=9");
    assertEqual(await out("echo still-works"), "still-works");
    assert(terminal._scriptExit == null, "no exit request left over");
});

describe("unset and export");

test("unset with no name says so; unset reports as unset, not env", async () => {
    const r = await run("unset");
    assertEqual(r.exitCode, 1);
    assert(r.stdout.startsWith("unset:"), `message was: ${r.stdout}`);
});

test("unset removes every name given; an unset name is not an error", async () => {
    await run("A=1");
    await run("B=2");
    assertEqual((await run("unset A B NEVER_SET")).exitCode, 0);
    assertEqual(await out("echo [$A$B]"), "[]");
    assertIncludes(await out("unset 1bad"), "not a valid identifier");
});

test("export refuses names that could never be variables", async () => {
    for (const bad of ["1bad=2", "=x", "a-b=1", "sp@ce=1"]) {
        const r = await run(`export ${bad}`);
        assertEqual(r.exitCode, 1);
        assertEqual(r.stdout, `export: \`${bad}': not a valid identifier`);
    }
    assert(!("1bad" in terminal.env), "nothing was set");
});

test("export sets several at once, still applying the good ones beside a bad one", async () => {
    assertEqual((await run("export ONE=1 TWO=two")).exitCode, 0);
    assertEqual(await out("echo $ONE $TWO"), "1 two");
    const r = await run("export OK=1 2bad=3 ALSO=4");
    assertEqual(r.exitCode, 1);
    assertEqual(await out("echo $OK $ALSO"), "1 4");
    assertEqual((await run("export JUST_A_NAME")).exitCode, 0);
    assertEqual((await run("export EMPTY=")).exitCode, 0);
    assertEqual(terminal.env.EMPTY, "");
});

describe("history options");

test("history N shows the last N, with their real numbers", async () => {
    terminal.history = ["one", "two", "three", "four"];
    assertEqual(await out("history 2"), "  3  three\n  4  four");
    assertEqual(await out("history 99"), "  1  one\n  2  two\n  3  three\n  4  four");
    assertEqual(await out("history"), "  1  one\n  2  two\n  3  three\n  4  four");
});

test("history -c clears it", async () => {
    terminal.history = ["one", "two"];
    assertEqual((await run("history -c")).exitCode, 0);
    assertEqual(terminal.history.length, 0);
    assertEqual(await out("history"), "");
});

test("anything else is reported instead of being ignored", async () => {
    terminal.history = ["one"];
    for (const [args, problem] of [["-x", "invalid option"], ["abc", "numeric argument required"], ["1 2", "too many arguments"]]) {
        const r = await run(`history ${args}`);
        assertEqual(r.exitCode, 1);
        assertIncludes(r.stdout, problem);
    }
    assertEqual(terminal.history.length, 1);
});

describe("reset only resets when the line plainly says so");

// Runs fn with the real erase-and-reload replaced by a counter.
async function withFakeReset(fn) {
    const original = terminal.resetSession;
    let calls = 0;
    terminal.resetSession = () => { calls++; };
    try {
        await fn(() => calls);
    } finally {
        terminal.resetSession = original;
        terminal._resetting = false;
    }
}

test("reset with anything after it is refused, and erases nothing", async () => {
    await withFakeReset(async (calls) => {
        for (const line of ["reset --hard", "reset now", "reset -f"]) {
            const r = await run(line);
            assertEqual(r.exitCode, 1);
            assertIncludes(r.stdout, "unexpected argument");
        }
        assertEqual(calls(), 0);
    });
});

test("reset reached through an alias or after a `;` does reset", async () => {
    await withFakeReset(async (calls) => {
        terminal.aliases = { wipe: "reset" };
        await run("wipe");
        assertEqual(calls(), 1);
        await run("echo bye; reset");
        assertEqual(calls(), 2);
    });
});

test("reset typed at the prompt resets before the line is recorded", async () => {
    await withFakeReset(async (calls) => {
        const originalWrite = terminal.write;
        terminal.write = () => {};
        try {
            terminal.history = [];
            terminal.inputMode = INPUT_NORMAL;
            terminal.currentInput = "reset";
            await terminal.handleEnter();
        } finally {
            terminal.write = originalWrite;
            terminal.currentInput = "";
        }
        assertEqual(calls(), 1);
        assertEqual(terminal.history.length, 0);
    });
});

test("once a reset has started, nothing is written back to storage", async () => {
    const before = localStorage.getItem(STORAGE_KEY_SETTINGS);
    terminal._resetting = true;
    try {
        localStorage.removeItem(STORAGE_KEY_SETTINGS);
        terminal.saveSettings({ forceFs: true });
        assertEqual(localStorage.getItem(STORAGE_KEY_SETTINGS), null);
    } finally {
        terminal._resetting = false;
        if (before !== null) localStorage.setItem(STORAGE_KEY_SETTINGS, before);
    }
});

describe("a for loop over a very long list");

test("20,000 items run to the end", async () => {
    script("long.sh", "for i in $(seq 20000); do\n  x=$i\ndone\necho last=$x\n");
    assertEqual(await out("./long.sh"), "last=20000");
    script("oneline.sh", "for i in $(seq 20000); do x=$i; done; echo last=$x\n");
    assertEqual(await out("./oneline.sh"), "last=20000");
});

})();
