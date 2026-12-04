(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, makeDir, terminal, FileSystemAPI } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

if (typeof requestAnimationFrame === "undefined") {
    globalThis.requestAnimationFrame = (fn) => fn();
}

const out = async (commandLine) => (await run(commandLine)).stdout;
const denied = async (commandLine) => {
    const r = await run(commandLine);
    assert(r.exitCode !== 0, `should fail: ${commandLine}`);
    assertIncludes(r.stdout, "ermission denied");
    return r;
};
const content = (path) => FileSystemAPI.get(path, HOME)?.content;
const exists = (path) => !!FileSystemAPI.get(path, HOME);
// A directory `p` holding a file `f` and a sub-directory `sub` with `g` in it.
function tree() {
    makeDir("p/sub");
    makeFile("p/f", "inside");
    makeFile("p/sub/g", "deep");
}

describe("file permissions: r is needed to read a file");

test("every command that reads a file is refused without r", async () => {
    makeFile("s.txt", "secret");
    await run("chmod 000 s.txt");
    for (const command of ["cat", "head", "tail", "wc", "sort", "uniq", "nl", "rev", "cut -c1", "grep x",
                           "md5sum", "sha256sum", "base64", "more", "less", "sed s/a/b/", "diff readme.md"]) {
        const r = await denied(`${command} s.txt`);
        assertIncludes(r.stdout, "s.txt");
    }
    await denied("cat < s.txt");
    await denied("cp s.txt copy.txt");
    assertEqual(exists("copy.txt"), false);
});

test("w alone does not let you read, and r alone does", async () => {
    makeFile("w.txt", "data");
    await run("chmod 200 w.txt");
    await denied("cat w.txt");
    await run("chmod 400 w.txt");
    assertEqual(await out("cat w.txt"), "data");
});

test("the name, size and mode stay visible - they belong to the directory, not the file", async () => {
    makeFile("s.txt", "secret");
    await run("chmod 000 s.txt");
    assertIncludes(await out("ls"), "s.txt");
    assertIncludes(await out("ls -l s.txt"), "----------");
    assertEqual((await run("stat s.txt")).exitCode, 0);
    assertEqual((await run("du s.txt")).exitCode, 0);
});

describe("file permissions: w is needed to change a file");

test("every way of writing to a read-only file is refused, and it is left unchanged", async () => {
    makeFile("ro.txt", "original");
    await run("chmod 444 ro.txt");
    await denied("echo over > ro.txt");
    await denied("echo more >> ro.txt");
    await denied("sed -i s/o/0/ ro.txt");
    await denied("echo x | tee ro.txt");
    assertEqual(content("ro.txt"), "original");
    assertEqual(await out("cat ro.txt"), "original"); // still readable
});

test("a redirect that is refused says which file", async () => {
    makeFile("ro.txt", "x");
    await run("chmod 444 ro.txt");
    assertEqual(await out("echo hi > ro.txt"), "ro.txt: Permission denied");
});

test("a read-only file can still be deleted or renamed - that depends on its directory", async () => {
    makeFile("ro.txt", "x");
    await run("chmod 444 ro.txt");
    assertEqual((await run("mv ro.txt renamed.txt")).exitCode, 0);
    assertEqual((await run("rm renamed.txt")).exitCode, 0);
    assertEqual(exists("renamed.txt"), false);
});

test("chmod puts it back", async () => {
    makeFile("f.txt", "a");
    await run("chmod 000 f.txt");
    await run("chmod u+rw f.txt");
    await run("echo b > f.txt");
    assertEqual(await out("cat f.txt"), "b");
});

describe("directory permissions: x is needed to enter it or reach anything inside");

test("nothing inside can be reached", async () => {
    tree();
    await run("chmod 000 p");
    await denied("cd p");
    await denied("cat p/f");
    await denied("cat p/sub/g");
    await denied("echo x > p/new");
    await denied("touch p/t");
    await denied("mkdir p/d");
    await denied("rm p/f");
    await denied("mv p/f here");
    await denied("cp p/f here");
    await denied("stat p/f");
    assertEqual(terminal.cwd, HOME);
    assertEqual(content("p/f"), "inside"); // (checked with enforcement off) nothing changed
});

test("with r but no x you can list the names but not use them", async () => {
    tree();
    await run("chmod 600 p");
    assertEqual(await out("ls p"), "sub/  f");
    await denied("cat p/f");
    await denied("cd p");
});

test("with x but no r you can use what is inside but not list it", async () => {
    tree();
    await run("chmod 300 p");
    await denied("ls p");
    assertEqual(await out("cat p/f"), "inside");
    assertEqual((await run("cd p")).exitCode, 0);
    assertEqual(terminal.cwd, `${HOME}/p`);
});

describe("directory permissions: r is needed to list it");

test("ls, tree, find, du, Tab completion and wildcards all respect it", async () => {
    tree();
    await run("chmod 000 p");
    await denied("ls p");
    assertIncludes(await out("ls"), "p/");                 // the directory itself is still listed in its parent
    assertIncludes(await out("tree"), "[error opening dir]");
    assert(!(await out("tree")).includes("sub"), "tree must not show what is inside");
    const found = await run("find . -name g");
    assertEqual(found.exitCode, 1);
    assert(!found.stdout.includes("sub/g"), "find must not see inside");
    assertIncludes((await run("du")).stdout, "Permission denied");
    assertIncludes(await out("ls -R"), "cannot open directory");
    assertEqual(await out("echo p/*"), "p/*");              // the wildcard matches nothing
    const stats = await run("stat -R p");
    assertEqual(stats.exitCode, 1);
    assertIncludes(stats.stdout, "File: p");                 // p's own details come from its parent
    assertIncludes(stats.stdout, "stat: cannot read directory 'p': Permission denied");
    assert(!stats.stdout.includes("p/sub"), "stat -R must not show what is inside");
    assertEqual(terminal.findPathMatches("p/").length, 0);  // Tab offers nothing
    await run("chmod 700 p");
    assertEqual(terminal.findPathMatches("p/").length, 2);
    assertEqual(await out("echo p/*"), `${HOME}/p/sub ${HOME}/p/f`);
});

describe("directory permissions: w (with x) is needed to add, remove or rename entries");

test("a read-only directory can be read but not changed", async () => {
    tree();
    await run("chmod 500 p");
    assertEqual(await out("cat p/f"), "inside");
    await denied("touch p/new");
    await denied("echo x > p/new");
    await denied("mkdir p/d");
    await denied("rm p/f");
    await denied("mv p/f elsewhere");
    await denied("mv readme.md p/");
    await denied("cp readme.md p/copy");
    await denied("ln -s readme.md p/link");
    assertEqual(Object.keys(FileSystemAPI.get("p", HOME).children).sort().join(","), "f,sub");
});

test("rmdir needs it too", async () => {
    makeDir("q/empty");
    await run("chmod 500 q");
    await denied("rmdir q/empty");
    await run("chmod 700 q");
    assertEqual((await run("rmdir q/empty")).exitCode, 0);
});

test("but a writable file inside it can still be edited", async () => {
    tree();
    await run("chmod 500 p");
    assertEqual((await run("echo changed > p/f")).exitCode, 0);
    assertEqual(content("p/f"), "changed");
});

describe("rm -r removes what it is allowed to and reports the rest");

test("a locked sub-directory stays, along with the directories above it", async () => {
    tree();
    makeFile("p/other.txt", "x");
    await run("chmod 000 p/sub");
    const r = await run("rm -r p");
    assertEqual(r.exitCode, 1);
    assertIncludes(r.stdout, "cannot remove 'p/sub': Permission denied");
    assertEqual(exists("p/other.txt"), false);   // what could go, went
    assertEqual(exists("p/f"), false);
    assert(FileSystemAPI.get("p", HOME), "p stays, because sub is still in it");
    await run("chmod -R 700 p");
    assertEqual((await run("rm -r p")).exitCode, 0);
    assertEqual(exists("p"), false);
});

test("rm -rf ~ empties the home directory but cannot remove it (it sits in root's /home)", async () => {
    makeFile("mine.txt", "x");
    const r = await run("rm -rf ~");
    assertEqual(r.exitCode, 1);
    assertEqual(r.stdout, `rm: cannot remove '${HOME}': Permission denied`);
    assert(FileSystemAPI.isDirectory(HOME), "the directory itself is still there");
    assertEqual(Object.keys(FileSystemAPI.get(HOME).children).length, 0);
    assertEqual(FileSystemAPI.homeState(), "emptied"); // which is what triggers the automatic repair
});

describe("the system's own directories belong to root");

test("guest cannot create, delete, rename or chmod in / or /home", async () => {
    await denied("touch /x");
    await denied("mkdir /home/other");
    await denied("echo hi > /home/f");
    await denied("mv /home /h");
    assertIncludes(await out("chmod 777 /home"), "Operation not permitted");
    assertIncludes(await out("chmod 777 /"), "Operation not permitted");
    assertEqual(FileSystemAPI.get("/home").mode, "rwxr-xr-x");
    assertEqual((await run("ls /")).exitCode, 0);   // reading them is fine
    assertEqual((await run("cd /home")).exitCode, 0);
});

test("/bin and /dev behave as before", async () => {
    await denied("cat /bin/ls");
    assertEqual((await run("ls /bin")).exitCode, 0);
    assertEqual((await run("echo x > /dev/null")).exitCode, 0);
    assertEqual(await out("which ls"), "/bin/ls");
});

describe("locking yourself out of your own home is reversible");

test("chmod 000 ~ blocks everything in it; chmod 755 ~ restores it", async () => {
    await run("chmod 000 ~");
    await denied("ls");
    await denied("cat resume.md");
    await denied("echo hi > note.txt");
    assertEqual((await run("chmod 755 ~")).exitCode, 0);
    assertEqual((await run("ls")).exitCode, 0);
    assert((await out("cat resume.md")).length > 100, "resume readable again");
});

describe("chmod itself");

test("-R opens up a locked tree from the top down", async () => {
    tree();
    await run("chmod 000 p/sub");
    await run("chmod 000 p");
    assertEqual((await run("chmod -R 755 p")).exitCode, 0);
    assertEqual(await out("cat p/sub/g"), "deep");
});

test("-R reports a directory it could not look inside", async () => {
    tree();
    const r = await run("chmod -R 000 p");
    // p itself becomes 000 first, so its contents can't then be listed
    assertEqual(FileSystemAPI.get("p", HOME).mode, "---------");
    assertIncludes(r.stdout, "cannot read directory 'p'");
    assertEqual(FileSystemAPI.get("p/f", HOME).mode, "rw-r--r--");
});

describe("scripts");

test("running a script needs x and r on it", async () => {
    makeFile("s.sh", "echo ran\n");
    await run("chmod 600 s.sh");
    assertIncludes(await out("./s.sh"), "Permission denied");   // no x
    await run("chmod 100 s.sh");
    assertIncludes(await out("./s.sh"), "Permission denied");   // x but no r
    await run("chmod 500 s.sh");
    assertEqual(await out("./s.sh"), "ran");
});

test("[ -r ], [ -w ] and [ -x ] report the file's mode; an unreachable path is just 'not there'", async () => {
    makeFile("t.sh", [
        "mkdir -p d", "echo x > d/f", "chmod 000 d",
        "if [ -f d/f ]; then echo reachable; else echo not-reachable; fi",
        "chmod 700 d", "chmod 400 d/f",
        "if [ -r d/f ]; then echo r; else echo not-r; fi",
        "if [ -w d/f ]; then echo w; else echo not-w; fi",
        "if [ -x d/f ]; then echo x; else echo not-x; fi",
        "echo hi > d/f", "echo status=$?", "echo end"
    ].join("\n") + "\n", { executable: true });
    assertEqual(await out("./t.sh"), "not-reachable\nr\nnot-w\nnot-x\nd/f: Permission denied\nstatus=1\nend");
});

describe("the editor");

test("a file you cannot read does not open", async () => {
    makeFile("s.txt", "secret");
    await run("chmod 000 s.txt");
    await denied("edit s.txt");
    assertEqual(terminal.editor.active, false);
});

test("a read-only file opens, but saving is refused and the text stays in the editor", async () => {
    makeFile("ro.txt", "original");
    await run("chmod 444 ro.txt");
    await run("edit ro.txt");
    try {
        assertEqual(terminal.editor.active, true);
        terminal.editorEl.value = "changed";
        assertEqual(terminal.saveEditor(), false);
        assertEqual(terminal.editor.notice, "save-failed-readonly");
        assertEqual(content("ro.txt"), "original");
        assertEqual(terminal.closeEditor(true), false); // Save & Exit stays open too
    } finally {
        terminal.editorEl.value = "original";
        terminal.closeEditor(false);
        terminal.inputMode = INPUT_NORMAL;
    }
});

describe("permissions are for the visitor's commands, not the site's own housekeeping");

test("a saved session with locked files still loads, saves and syncs", async () => {
    tree();
    await run("chmod 000 p");
    const saved = FileSystemAPI.serialize();
    assertEqual(FileSystemAPI.restore(saved), true);
    assertEqual(FileSystemAPI.get("p/f", HOME).content, "inside"); // reachable with enforcement off
    assertEqual(FileSystemAPI.replaceIfValid(saved), true);
});

test("a wiped home is repaired even if what is left of it is locked", async () => {
    await run("rm resume.md readme.md contact.md");
    await run("chmod 000 ~");
    assertEqual(FileSystemAPI.homeState(), "emptied");
    assert(FileSystemAPI.repairHome().length >= 3, "starter files restored");
});

test("enforcement is off again after a command, even one that failed or threw", async () => {
    makeFile("s.txt", "secret");
    await run("chmod 000 s.txt");
    await run("cat s.txt");
    await run("cat s.txt | cat | cat");
    await run("echo $(cat s.txt)");
    assertEqual(FileSystemAPI.readContent(FileSystemAPI.get("s.txt", HOME)), "secret");
});

describe("with default permissions nothing changes");

test("ordinary work in the home directory is unaffected", async () => {
    assertEqual((await run("mkdir -p a/b && echo hi > a/b/f && cat a/b/f && cp -r a c && mv c d && rm -r a d")).exitCode, 0);
    assertEqual(await out("ls"), "resume.md  contact.md  readme.md");
});

})();
