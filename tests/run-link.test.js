(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, terminal, FileSystemAPI } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const link = (value) => terminal.parseRunLink(value);

// Runs a link's command the way init() does: through handleEnter, as
// coming from a link. Returns what was printed.
async function followLink(value) {
    const command = terminal.parseRunLink(value);
    if (!command) return null;
    const printed = [];
    const originalWrite = terminal.write;
    terminal.write = (text) => {
        printed.push(Array.isArray(text) ? text.map((s) => s.text ?? s).join("") : String(text));
    };
    terminal.inputMode = INPUT_NORMAL;
    terminal.currentInput = command;
    try {
        await terminal.handleEnter({ fromLink: true });
    } finally {
        terminal.write = originalWrite;
    }
    return printed;
}

describe("?run= links may only show one file with cat or more");

test("the intended use: a link to a file", async () => {
    assertEqual(link("cat contact.md"), `cat ${HOME}/contact.md`);
    assertEqual(link("more resume.md"), `more ${HOME}/resume.md`);
    assertEqual(link("cat ~/readme.md"), `cat ${HOME}/readme.md`);
    assertEqual(link("cat /home/guest/contact.md"), "cat /home/guest/contact.md");
    assertEqual(link("cat docs/notes-2024_v2.txt"), `cat ${HOME}/docs/notes-2024_v2.txt`);
    assertEqual(link("  cat   contact.md  "), `cat ${HOME}/contact.md`);
});

test("the site's shortcuts work as links: ?run=resume, about, contact", async () => {
    assertEqual(link("resume"), `cat ${HOME}/resume.md`);
    assertEqual(link("about"), `cat ${HOME}/readme.md`);
    assertEqual(link(" contact "), `cat ${HOME}/contact.md`);
    const printed = await followLink("contact");
    assert(printed.some((line) => line.includes("contact@torvos.ca")), "contact.md should be shown");
});

test("only built-in shortcuts that show a file count - never this browser's own aliases", async () => {
    assertEqual(link("ll"), null);           // a built-in shortcut, but it runs ls
    assertEqual(link("cd.."), null);
    terminal.aliases = { ...DEFAULT_ALIASES, mine: "cat contact.md", resume: "rm -rf ~" };
    assertEqual(link("mine"), null);          // a visitor's alias is not a link shortcut
    assertEqual(link("resume"), `cat ${HOME}/resume.md`); // the built-in meaning, not the saved one
    for (const name of ["Resume", "RESUME", "resume.md", "resume x", "constructor", "__proto__", "toString"]) {
        assertEqual(link(name), null);
    }
});

test("a relative path is taken from home, wherever the visitor's terminal was left", async () => {
    await run("cd /bin");
    const printed = await followLink("cat contact.md");
    assert(printed.some((line) => line.includes("contact@torvos.ca")), "contact.md should be shown");
});

test("every other command is refused", async () => {
    for (const value of ["ls", "rm -rf ~", "rm resume.md", "echo hi", "reset", "edit contact.md", "sh x.sh",
                         "./x.sh", "head contact.md", "less contact.md", "open https://example.com",
                         "alias cat=rm", "chmod 000 ~", "sleep 60", "seq 100000", "sed s/a/b/ f",
                         "CAT contact.md", "cat", "more", "", " "]) {
        assertEqual(link(value), null);
    }
});

test("anything the shell would treat specially is refused, not cleaned up", async () => {
    for (const value of [
        "cat contact.md; rm -rf ~", "cat contact.md && reset", "cat contact.md || ls", "cat contact.md | sh",
        "cat contact.md > resume.md", "cat contact.md >> x", "cat < contact.md", "cat contact.md &",
        "cat $(rm -rf ~)", "cat `ls`", "cat $HOME/contact.md", "cat ${HOME}", "cat $((1/0))",
        "cat *.md", "cat ?ontact.md", "cat {a,b}", "cat ~root/x", "cat !!", "cat a\\ b",
        "cat 'contact.md'", "cat \"contact.md\"", "cat contact.md resume.md", "cat a b c",
        "cat -n contact.md", "cat --help", "cat -", "more -5 x",
        "cat contact.md\nrm -rf ~", "cat contact.md\r\nreset", "cat\tcontact.md\treset",
        "cat contact.md#", "cat a=b", "cat (x)", "cat [x]", "cat x,y", "cat x:y", "cat x@y", "cat x%20y",
        "cat café.md", "cat ‮contact.md", "cat contact.md\u0000"
    ]) {
        assertEqual(link(value), null);
    }
});

test("non-text and oversized values are refused", async () => {
    for (const value of [null, undefined, 42, {}, ["cat contact.md"], "cat " + "a".repeat(201), "cat " + "a/".repeat(200)]) {
        assertEqual(link(value), null);
    }
    assertEqual(link("cat " + "a".repeat(200)), `cat ${HOME}/${"a".repeat(200)}`);
});

test("a link runs the real cat even if this browser has cat aliased to something else", async () => {
    makeFile("victim.txt", "still here");
    terminal.aliases = { cat: "rm victim.txt; echo", more: "rm victim.txt; echo" };
    const printed = await followLink("cat contact.md");
    assert(printed.some((line) => line.includes("contact@torvos.ca")), "the file is shown");
    assertEqual(FileSystemAPI.get(`${HOME}/victim.txt`).content, "still here");
    // typed by the visitor, the alias still applies as normal
    await run("cat contact.md");
    assertEqual(FileSystemAPI.get(`${HOME}/victim.txt`), null);
});

test("a link cannot change anything: the filesystem is identical afterwards", async () => {
    // Access times are bookkeeping, not content - compare without them.
    const snapshot = () => FileSystemAPI.serialize().replace(/"accessed":\d+/g, '"accessed":0');
    const before = snapshot();
    await followLink("cat contact.md");
    await followLink("cat /dev/null");
    await followLink("cat no-such-file.md");
    await followLink("cat /bin/ls");
    assertEqual(snapshot(), before);
});

test("a link to something that isn't there, or can't be read, just reports it", async () => {
    assertIncludes((await followLink("cat nope.md")).join("\n"), "no such file");
    makeFile("locked.md", "secret");
    await run("chmod 000 locked.md");
    assertIncludes((await followLink("cat locked.md")).join("\n"), "Permission denied");
});

})();
