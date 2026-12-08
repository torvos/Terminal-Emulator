(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, makeDir, terminal, FileSystemAPI } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

if (typeof requestAnimationFrame === "undefined") {
    globalThis.requestAnimationFrame = (fn) => fn();
}

// Simulates typing a line and pressing Enter (the real handleEnter()
// path - which is where the after-command housekeeping happens),
// returning everything printed.
async function enter(commandLine) {
    const printed = [];
    const originalWrite = terminal.write;
    terminal.write = (text) => {
        printed.push(Array.isArray(text) ? text.map((s) => s.text ?? s).join("") : String(text));
    };
    terminal.inputMode = INPUT_NORMAL;
    terminal.currentInput = commandLine;
    try {
        await terminal.handleEnter();
    } finally {
        terminal.write = originalWrite;
    }
    return printed;
}
const isCheeky = (lines) => lines.some((line) => HOME_RESTORED_MESSAGES.includes(line));
const STARTERS = ["resume.md", "readme.md", "contact.md"];
const homeHas = (name) => !!FileSystemAPI.get(`${HOME}/${name}`);

// Pretends another tab saved `json` as the shared filesystem, and
// delivers the browser's notification of it to this tab.
function otherTabSaves(json) {
    if (json === null) {
        localStorage.removeItem(STORAGE_KEY_FILESYSTEM);
    } else {
        localStorage.setItem(STORAGE_KEY_FILESYSTEM, json);
    }
    terminal.onStorageEvent({ key: STORAGE_KEY_FILESYSTEM, newValue: json });
}
// What the shared filesystem would look like if another tab ran `command`.
async function filesystemAfter(command) {
    const before = FileSystemAPI.serialize();
    await run(command);
    const after = FileSystemAPI.serialize();
    FileSystemAPI.restore(before);
    createVirtualBin();
    createVirtualDev();
    return after;
}

describe("a wiped home directory is repaired automatically, with a remark");

test("rm -rf ~ : home and its starter files come straight back", async () => {
    const printed = await enter("rm -rf ~");
    assert(isCheeky(printed), "one of the HOME_RESTORED_MESSAGES should be printed");
    assert(FileSystemAPI.isDirectory(HOME), "home should exist again");
    for (const name of STARTERS) assert(homeHas(name), `${name} should be back`);
    assertEqual(terminal.cwd, HOME);
});

test("the site's shortcuts work again immediately afterwards", async () => {
    terminal.aliases = { ...DEFAULT_ALIASES };
    await enter("rm -rf ~");
    for (const shortcut of ["resume", "about", "contact"]) {
        const r = await run(shortcut);
        assertEqual(r.exitCode, 0);
        assert(r.stdout.length > 20, `${shortcut} should print its file`);
    }
});

test("rm -rf /home, and replacing home with a file, are repaired too", async () => {
    // /home belongs to root, so `rm -rf /home` can't remove /home or the
    // guest directory in it - but it does empty guest's own directory,
    // which is a wipe all the same.
    assert(isCheeky(await enter("rm -rf /home")), "emptying home via /home is a wipe");
    assert(homeHas("resume.md"), "resume.md should be back");
    // Something no command can do any more, but saved data from before
    // permissions were enforced could contain: /home replaced by a file.
    const root = FileSystemAPI.get("/");
    root.children.home = FileSystemAPI.createFile();
    assertEqual(FileSystemAPI.homeState(), "missing");
    assert(isCheeky(await enter("pwd")), "the next command notices");
    assert(FileSystemAPI.isDirectory(HOME), "home is a directory again");
});

test("deleting every starter file counts as a wipe; the visitor's own files are untouched", async () => {
    makeFile("mine.txt", "keep me");
    const printed = await enter("rm resume.md readme.md contact.md");
    assert(isCheeky(printed), "emptying home of its starter files is a wipe");
    for (const name of STARTERS) assert(homeHas(name), `${name} should be back`);
    assertEqual(FileSystemAPI.get(`${HOME}/mine.txt`).content, "keep me");
});

test("deleting only some starter files is left alone - no repair, no remark", async () => {
    const printed = await enter("rm resume.md contact.md");
    assert(!isCheeky(printed), "no message for ordinary tidying");
    assert(!homeHas("resume.md") && !homeHas("contact.md"), "the deleted files stay deleted");
    assert(homeHas("readme.md"), "readme.md was never touched");
});

test("a repair never overwrites what is still there", async () => {
    await run("echo edited > readme.md");
    await run("rm resume.md contact.md");
    await run("mv readme.md kept.md"); // all three starter names now missing
    await enter("pwd");
    assertEqual(FileSystemAPI.get(`${HOME}/kept.md`).content, "edited");
    for (const name of STARTERS) assert(homeHas(name), `${name} should be back`);
});

test("an ordinary command causes no repair and no remark", async () => {
    const printed = await enter("ls");
    assert(!isCheeky(printed), "nothing to say");
    assertEqual(FileSystemAPI.homeState(), "ok");
});

test("the repaired filesystem survives a save and reload", async () => {
    await enter("rm -rf ~");
    assertEqual(FileSystemAPI.restore(FileSystemAPI.serialize()), true);
    assertEqual(FileSystemAPI.homeState(), "ok");
});

describe("tabs share one filesystem, like terminal windows on one computer");

test("a file created in another tab appears in this one", async () => {
    const theirs = await filesystemAfter("echo from-the-other-tab > shared.txt");
    assertEqual(FileSystemAPI.get(`${HOME}/shared.txt`), null);
    otherTabSaves(theirs);
    assertEqual((await run("cat shared.txt")).stdout, "from-the-other-tab");
    assertEqual((await run("which ls")).stdout, "/bin/ls"); // /bin is still there after the swap
});

test("changes and deletions made in another tab are picked up too", async () => {
    makeFile("doc.txt", "old");
    makeFile("gone.txt", "x");
    otherTabSaves(await filesystemAfter("echo new > doc.txt; rm gone.txt"));
    assertEqual(FileSystemAPI.get(`${HOME}/doc.txt`).content, "new");
    assertEqual(FileSystemAPI.get(`${HOME}/gone.txt`), null);
});

test("this tab keeps its own directory, history, variables and aliases through it", async () => {
    makeDir("work");
    await run("cd work");
    await run("MYVAR=mine");
    terminal.aliases = { hi: "echo hello" };
    terminal.history = ["cd work"];
    otherTabSaves(await filesystemAfter("touch other.txt"));
    assertEqual(terminal.cwd, `${HOME}/work`);
    assertEqual(terminal.env.MYVAR, "mine");
    assertEqual(terminal.aliases.hi, "echo hello");
    assertEqual(terminal.history.join(","), "cd work");
});

test("an update that arrives while a command is running waits until it finishes", async () => {
    const theirs = await filesystemAfter("echo later > later.txt");
    // In the real app every command saves as it finishes, so a tab never
    // starts a command with unsaved changes; run() above skips that save.
    terminal.fsDirty = false;
    const originalWrite = terminal.write;
    terminal.write = () => {};
    try {
        terminal.currentInput = "sleep 0.15";
        const running = terminal.handleEnter();
        await new Promise((r) => setTimeout(r, 30));
        otherTabSaves(theirs);
        assertEqual(FileSystemAPI.get(`${HOME}/later.txt`), null); // not yet
        await running;
    } finally {
        terminal.write = originalWrite;
    }
    assertEqual(FileSystemAPI.get(`${HOME}/later.txt`).content, "later");
});

test("unreadable data from another tab is ignored, and this tab's files are kept", async () => {
    makeFile("safe.txt", "still here");
    for (const bad of ["{not json", "null", '{"/":{"type":"file"}}']) {
        otherTabSaves(bad);
        assertEqual(FileSystemAPI.get(`${HOME}/safe.txt`).content, "still here");
    }
});

test("a reset in another tab resets the shared filesystem here as well", async () => {
    makeFile("temp.txt", "x");
    otherTabSaves(null);
    assertEqual(FileSystemAPI.get(`${HOME}/temp.txt`), null);
    assert(homeHas("resume.md"), "the defaults are back");
});

test("changes to a different storage area are ignored (the real site's, seen from test.html)", async () => {
    makeFile("mine.txt", "x");
    const theirs = await filesystemAfter("touch from-elsewhere.txt");
    localStorage.setItem(STORAGE_KEY_FILESYSTEM, theirs);
    const someOtherStorage = { getItem() { return null; } };
    terminal.onStorageEvent({ key: STORAGE_KEY_FILESYSTEM, newValue: theirs, storageArea: someOtherStorage });
    terminal.onStorageEvent({ key: null, newValue: null, storageArea: someOtherStorage });   // even a "clear everything"
    assertEqual(FileSystemAPI.get(`${HOME}/mine.txt`).content, "x");
    assertEqual(FileSystemAPI.get(`${HOME}/from-elsewhere.txt`), null);
    // ...while the same change to the storage this terminal uses is picked up
    terminal.onStorageEvent({ key: STORAGE_KEY_FILESYSTEM, newValue: theirs, storageArea: localStorage });
    assert(FileSystemAPI.get(`${HOME}/from-elsewhere.txt`), "the change should be picked up");
});

test("changes to other storage keys are ignored", async () => {
    makeFile("mine.txt", "x");
    terminal.onStorageEvent({ key: STORAGE_KEY_SETTINGS, newValue: "{}" });
    terminal.onStorageEvent({ key: "something-else", newValue: "1" });
    assertEqual(FileSystemAPI.get(`${HOME}/mine.txt`).content, "x");
});

test("a file open in the editor is still saved after another tab changes the filesystem", async () => {
    const node = makeFile("open.txt", "v1");
    const theirs = await filesystemAfter("touch elsewhere.txt");
    terminal.openEditor(node, `${HOME}/open.txt`);
    try {
        otherTabSaves(theirs);
        terminal.editorEl.value = "v2";
        assertEqual(terminal.saveEditor(), true);
        assertEqual(FileSystemAPI.get(`${HOME}/open.txt`).content, "v2");
        assert(homeHas("elsewhere.txt"), "the other tab's file is there too");
    } finally {
        terminal.editorEl.value = FileSystemAPI.get(`${HOME}/open.txt`)?.content ?? "";
        terminal.closeEditor(false);
        terminal.inputMode = INPUT_NORMAL;
    }
});

test("if another tab deletes the open file it is recreated on save; if its folder is gone, saving says so", async () => {
    makeDir("proj");
    const node = makeFile("proj/notes.txt", "v1");
    const fileGone = await filesystemAfter("rm proj/notes.txt");
    const folderGone = await filesystemAfter("rm -rf proj");
    terminal.openEditor(node, `${HOME}/proj/notes.txt`);
    try {
        otherTabSaves(fileGone);
        terminal.editorEl.value = "rewritten";
        assertEqual(terminal.saveEditor(), true);
        assertEqual(FileSystemAPI.get(`${HOME}/proj/notes.txt`).content, "rewritten");

        otherTabSaves(folderGone);
        terminal.editorEl.value = "again";
        assertEqual(terminal.saveEditor(), false);
        assertEqual(terminal.editor.notice, "save-failed-missing");
        assertEqual(terminal.editor.active, true); // the text is not lost
    } finally {
        terminal.editorEl.value = "";
        terminal.editor.node = { content: "" };
        terminal.closeEditor(false);
        terminal.inputMode = INPUT_NORMAL;
    }
});

describe("each tab keeps its own shell state across a reload");

// Gives the app a working sessionStorage for one test (Node has none).
function withSessionStorage(fn) {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    const data = {};
    Object.defineProperty(window, "sessionStorage", {
        configurable: true,
        writable: true,
        value: {
            getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
            setItem: (key, value) => { data[key] = String(value); },
            removeItem: (key) => { delete data[key]; }
        }
    });
    try {
        return fn(data);
    } finally {
        if (original) {
            Object.defineProperty(window, "sessionStorage", original);
        } else {
            delete window.sessionStorage;
        }
    }
}

test("saving writes this tab's own copy, and reading it back gives the same state", async () => {
    withSessionStorage((data) => {
        terminal.cwd = "/bin";
        terminal.history = ["cd /bin", "ls"];
        terminal.env = { ...terminal.env, TABVAR: "tab-one" };
        terminal.aliases = { hi: "echo hello" };
        terminal.saveSettings();
        assert(typeof data[STORAGE_KEY_TAB_SESSION] === "string", "a per-tab copy should be written");
        const session = terminal.readTabSession();
        assertEqual(session.cwd, "/bin");
        assertEqual(session.history.join(","), "cd /bin,ls");
        assertEqual(session.env.TABVAR, "tab-one");
        assertEqual(session.aliases.hi, "echo hello");
    });
});

test("another tab saving the shared settings does not change this tab's own copy", async () => {
    withSessionStorage(() => {
        terminal.cwd = "/bin";
        terminal.saveSettings();
        // the other tab saves different shared settings
        localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify({ cwd: "/dev", history: ["other"], env: {}, aliases: {} }));
        assertEqual(terminal.readTabSession().cwd, "/bin");
    });
});

test("a tab with no copy of its own, or an unreadable one, reports none", async () => {
    withSessionStorage((data) => {
        assertEqual(terminal.readTabSession(), null);
        for (const bad of ["{not json", "null", "[1,2]", "7"]) {
            data[STORAGE_KEY_TAB_SESSION] = bad;
            assertEqual(terminal.readTabSession(), null);
        }
        data[STORAGE_KEY_TAB_SESSION] = JSON.stringify({ cwd: 5, history: "x", env: [], aliases: null });
        const cleaned = terminal.readTabSession();
        assertEqual(cleaned.cwd, HOME);
        assertEqual(cleaned.history.length, 0);
    });
});

})();
