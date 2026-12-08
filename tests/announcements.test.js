(function () {
"use strict";

const { describe, test, assert, assertEqual, assertIncludes, makeFile, terminal } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

// Runs a line the way pressing Enter does (that is where announcements are
// collected and released), and returns what was handed to screen readers.
async function announced(commandLine) {
    const spoken = [];
    const originalFlush = terminal.flushAnnouncements;
    terminal._announce = null;
    terminal.flushAnnouncements = function () {
        const pending = this._announce;
        this._announce = null;
        clearTimeout(this._announceTimer);
        if (pending && pending.total > 0) spoken.push(this.buildAnnouncement(pending));
    };
    try {
        terminal.inputMode = INPUT_NORMAL;
        terminal.currentInput = commandLine;
        await terminal.handleEnter();
    } finally {
        terminal.flushAnnouncements = originalFlush;
    }
    return spoken;
}

describe("screen readers hear each command's output once, when it finishes");

test("short output is read out in full, in one go", async () => {
    const spoken = await announced("seq 3");
    assertEqual(spoken.length, 1);
    assertEqual(spoken[0], "1\n2\n3");
});

test("the echo of the typed command is not read out again", async () => {
    const spoken = await announced("echo hello");
    assertEqual(spoken.join("|"), "hello");
    assert(!spoken.join("").includes("$ echo"), "the prompt line should not be announced");
});

test("long output is cut short, with a note of how much more there is", async () => {
    const spoken = await announced("seq 5000");
    assertEqual(spoken.length, 1);
    const lines = spoken[0].split("\n");
    assertEqual(lines.length, SR_ANNOUNCE_MAX_LINES + 1);
    assertEqual(lines[0], "1");
    assertEqual(lines[SR_ANNOUNCE_MAX_LINES - 1], String(SR_ANNOUNCE_MAX_LINES));
    assertEqual(lines[SR_ANNOUNCE_MAX_LINES], `(${(5000 - SR_ANNOUNCE_MAX_LINES).toLocaleString("en")} more lines of output on screen.)`);
});

test("a very long single line is cut at a word, with the same note", async () => {
    makeFile("long.txt", "word ".repeat(2000));
    const spoken = await announced("cat long.txt");
    assert(spoken[0].length < SR_ANNOUNCE_MAX_CHARS + 100, `announcement was ${spoken[0].length} characters`);
    assertIncludes(spoken[0], "...");
    assertIncludes(spoken[0], "more line of output on screen.");
});

test("errors are read out with the rest", async () => {
    const spoken = await announced("cat nosuch.txt");
    assertIncludes(spoken.join("\n"), "no such file");
});

test("a command with no output says nothing", async () => {
    const spoken = await announced("true");
    assertEqual(spoken.length, 0);
});

test("decorative lines are skipped; their text equivalents are read", async () => {
    terminal._announce = null;
    TerminalEngine.prototype.write.call(terminal, "+--- box art ---+", { ariaHidden: true });
    terminal.writeForScreenReaders("Welcome to Torvos.ca");
    const pending = terminal._announce;
    terminal._announce = null;
    clearTimeout(terminal._announceTimer);
    assertEqual(terminal.buildAnnouncement(pending), "Welcome to Torvos.ca");
});

test("the pager reads out each page as it stops for a key, not only at the end", async () => {
    makeFile("many.txt", Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n"));
    let flushedWhilePaging = false;
    const originalFlush = terminal.flushAnnouncements;
    terminal.flushAnnouncements = function () {
        if (this.pager.active) flushedWhilePaging = true;
        this._announce = null;
    };
    const originalWrite = terminal.write;
    terminal.write = function (text, options) { return TerminalEngine.prototype.write.call(this, text, options); };
    try {
        terminal.pager.pageSize = 10;
        terminal.busy = true;   // as while a command runs, so nothing is read out early
        const running = terminal.execute("more many.txt");
        await new Promise((r) => setTimeout(r, 50));
        assert(terminal.pager.active, "the pager should be waiting");
        assert(flushedWhilePaging, "the first page should have been read out");
        terminal.pager.active = false;
        terminal.pager.resolver(false);
        await running;
    } finally {
        terminal.busy = false;
        terminal.flushAnnouncements = originalFlush;
        terminal.write = originalWrite;
    }
});

test("box drawing is not read out, only the text inside it", async () => {
    const spoken = await announced("cat contact.md");
    assertEqual(spoken.length, 1);
    assert(!/[+|]-|-{3,}|^\|/m.test(spoken[0]), `box characters were announced: ${spoken[0]}`);
    assertIncludes(spoken[0], "- Email: contact@torvos.ca");
});

test("a pager page is read in full, then what to press", async () => {
    makeFile("many.txt", Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n"));
    const spoken = [];
    const originalFlush = terminal.flushAnnouncements;
    terminal.flushAnnouncements = function (options) {
        if (this.pager.active) {
            const pending = this._announce;
            this._announce = null;
            spoken.push(this.buildAnnouncement(pending, options?.wholePage ? { maxLines: 200, maxChars: 20000 } : undefined) + "\n" + (options?.then ?? ""));
        } else {
            this._announce = null;
        }
    };
    const originalWrite = terminal.write;
    terminal.write = function (text, options) { return TerminalEngine.prototype.write.call(this, text, options); };
    try {
        terminal.pager.pageSize = 30;
        terminal.busy = true;   // as while a command runs, so nothing is read out early
        const running = terminal.execute("more many.txt");
        await new Promise((r) => setTimeout(r, 50));
        terminal.pager.active = false;
        terminal.pager.resolver(false);
        await running;
    } finally {
        terminal.busy = false;
        terminal.flushAnnouncements = originalFlush;
        terminal.write = originalWrite;
    }
    const lines = spoken[0].split("\n");
    assertEqual(lines[0], "line 1");
    assertEqual(lines[29], "line 30");   // all 30 lines of the page, past the usual cut-off
    assertIncludes(lines[30], "--More-- (press Space");
});

test("the count of more lines reads naturally for one line and for thousands", async () => {
    const note = (total, shown) => terminal.buildAnnouncement({ lines: Array(shown).fill("x"), chars: shown, total });
    assertIncludes(note(21, 20), "(1 more line of output on screen.)");
    assertIncludes(note(12020, 20), "(12,000 more lines of output on screen.)");
    assertEqual(note(5, 5), "x\nx\nx\nx\nx");
});

})();
