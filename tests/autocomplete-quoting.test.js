(function () {
"use strict";

const { describe, test, run, assert, assertEqual, makeFile, makeDir, terminal } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

// Types `text`, presses Tab, and returns the line (and cursor) afterwards.
function tab(text, cursor = text.length) {
    const originalWrite = terminal.write;
    terminal.write = () => {};
    terminal.inputMode = INPUT_NORMAL;
    terminal.currentInput = text;
    terminal.cursorPos = cursor;
    try {
        terminal.autocomplete();
    } finally {
        terminal.write = originalWrite;
    }
    const result = { line: terminal.currentInput, cursor: terminal.cursorPos };
    terminal.currentInput = "";
    terminal.cursorPos = 0;
    return result;
}

// Names that each need some kind of protection to stay one word.
const AWKWARD = [
    "my notes.txt", "it's.txt", 'say "hi".txt', "cost$5.txt", "star*.txt", "q?.txt",
    "wow!.txt", "a&b.txt", "x;y.txt", "(paren).txt", "back\\slash.txt", "tab\there.txt",
    "brace{1,2}.txt", "[x].txt", "#hash.txt", "~tilde.txt", "pipe|bar.txt", "lt<gt>.txt", "é 😀.txt"
];

describe("Tab completion writes names so the shell reads them back as one word");

test("a name with a space is escaped, and running the line reads that file", async () => {
    makeFile("my notes.txt", "the notes");
    const r = tab("cat my");
    assertEqual(r.line, "cat my\\ notes.txt");
    assertEqual((await run(r.line)).stdout, "the notes");
});

test("every awkward character survives the round trip", async () => {
    for (const name of AWKWARD) {
        makeFile(name, `content of ${name}`);
        // Type all but the last character (escaped as needed), so only
        // this file matches; completion then rewrites the whole word.
        const typed = terminal.quoteForShell(name.slice(0, -1), "", false);
        const completed = tab(`cat ${typed}`).line;
        assert(completed !== `cat ${typed}`, `nothing was completed for ${JSON.stringify(name)}`);
        const r = await run(completed);
        assertEqual(r.stdout, `content of ${name}`, `round trip failed for ${JSON.stringify(name)}: ${completed}`);
    }
});

test("a word already started inside double quotes stays quoted, and the quote is closed", async () => {
    makeFile("my notes.txt", "the notes");
    const r = tab('cat "my');
    assertEqual(r.line, 'cat "my notes.txt"');
    assertEqual((await run(r.line)).stdout, "the notes");
    makeFile('say "hi".txt', "quoted");
    const q = tab('cat "say');
    assertEqual(q.line, 'cat "say \\"hi\\".txt"');
    assertEqual((await run(q.line)).stdout, "quoted");
});

test("a word already started inside single quotes stays quoted", async () => {
    makeFile("my notes.txt", "the notes");
    assertEqual(tab("cat 'my").line, "cat 'my notes.txt'");
    makeFile("it's.txt", "apostrophe");
    const r = tab("cat 'it");
    assertEqual((await run(r.line)).stdout, "apostrophe");
});

test("an escape the visitor already typed is understood", async () => {
    makeFile("my notes.txt", "the notes");
    makeFile("my other.txt", "other");
    assertEqual(tab("cat my\\ n").line, "cat my\\ notes.txt");
    // before, the word was split at the escaped space and "n" was completed on its own
});

test("directories: escaped, the trailing / added, and the quote left open to carry on", async () => {
    makeDir("two words");
    makeFile("two words/inside.txt", "deep");
    const r = tab("cd tw");
    assertEqual(r.line, "cd two\\ words/");
    assertEqual(tab('cat "two').line, 'cat "two words/');
    const deeper = tab("cat two\\ words/in");
    assertEqual(deeper.line, "cat two\\ words/inside.txt");
    assertEqual((await run(deeper.line)).stdout, "deep");
});

test("several matches still complete to what they share, escaped", async () => {
    makeFile("my notes.txt", "a");
    makeFile("my numbers.txt", "b");
    assertEqual(tab("cat my").line, "cat my\\ n");
});

test("~/ still means home and is not escaped", async () => {
    assertEqual(tab("cat ~/cont").line, "cat ~/contact.md");
});

test("command names complete after | ; && and (", async () => {
    assertEqual(tab("cat contact.md | gre").line, "cat contact.md | grep");
    assertEqual(tab("ls; ech").line, "ls; echo");
    assertEqual(tab("true && neofe").line, "true && neofetch");
    // ...but after > or < a file name is expected
    assertEqual(tab("echo hi > cont").line, "echo hi > contact.md");
});

test("plain names are written exactly as before", async () => {
    assertEqual(tab("cat cont").line, "cat contact.md");
    assertEqual(tab("neo").line, "neofetch");
    const mid = tab("cat cont | wc -l", "cat cont".length);
    assertEqual(mid.line, "cat contact.md | wc -l");
    assertEqual(mid.cursor, "cat contact.md".length);
});

})();
