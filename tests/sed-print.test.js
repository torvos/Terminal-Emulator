(function () {
"use strict";

const { describe, test, run, assertEqual, makeFile, FileSystemAPI } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const out = async (commandLine) => (await run(commandLine)).stdout;

describe("sed p: prints in addition to sed's normal output, as real sed does");

test("the reported case: an address past the end prints the input unchanged", async () => {
    assertEqual(await out("echo hello | sed 2p"), "hello");
    assertEqual(await out("seq 3 | sed 9p"), "1\n2\n3");
});

test("an address prints that line twice, among all the others", async () => {
    assertEqual(await out("seq 3 | sed 2p"), "1\n2\n2\n3");
    assertEqual(await out("seq 3 | sed 1p"), "1\n1\n2\n3");
});

test("with no address every line is printed twice", async () => {
    assertEqual(await out("seq 2 | sed p"), "1\n1\n2\n2");
});

test("-n turns off the normal output, leaving only what p prints", async () => {
    assertEqual(await out("seq 3 | sed -n 2p"), "2");
    assertEqual(await out("seq 3 | sed -n p"), "1\n2\n3");
    assertEqual(await out("seq 3 | sed -n 9p"), "");
});

test("it works the same on a file", async () => {
    makeFile("fruit.txt", "apple\nbanana\ncherry");
    assertEqual(await out("sed -n 2p fruit.txt"), "banana");
    assertEqual(await out("sed 2p fruit.txt"), "apple\nbanana\nbanana\ncherry");
});

test("a final newline is not treated as an extra line", async () => {
    assertEqual(await out("printf 'a\\nb\\n' | sed p"), "a\na\nb\nb\n");
    assertEqual(await out("printf 'a\\nb\\n' | sed -n 2p"), "b\n");
    assertEqual(await out("printf 'a\\nb\\n' | sed 3p"), "a\nb\n");
});

test("-i writes the result back to the file", async () => {
    makeFile("list.txt", "one\ntwo");
    assertEqual(await out("sed -i 2p list.txt"), "");
    assertEqual(FileSystemAPI.get("/home/guest/list.txt").content, "one\ntwo\ntwo");
});

test("substitution is unaffected", async () => {
    assertEqual(await out("echo hello | sed s/l/L/"), "heLlo");
    assertEqual(await out("seq 3 | sed -n s/2/two/"), "");
});

})();
