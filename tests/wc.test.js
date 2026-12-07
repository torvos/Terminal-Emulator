(function () {
"use strict";

const { describe, test, run, assertEqual, makeFile } = typeof module !== "undefined" ? require("./harness") : window.TestHarness;

describe("wc: line counting counts lines of text (a last line without a newline still counts)");

test("content with a trailing newline", async () => {
    makeFile("f.txt", "a\nb\nc\n");
    const r = await run("wc -l f.txt");
    assertEqual(parseInt(r.stdout, 10), 3);
});

test("content with no trailing newline: the last line still counts", async () => {
    makeFile("f.txt", "a\nb\nc");
    const r = await run("wc -l f.txt");
    assertEqual(parseInt(r.stdout, 10), 3);
});

test("one line with no newline at all is one line", async () => {
    makeFile("f.txt", "hello");
    const r = await run("wc -l f.txt");
    assertEqual(parseInt(r.stdout, 10), 1);
});

test("an empty file has no lines", async () => {
    makeFile("f.txt", "");
    const r = await run("wc -l f.txt");
    assertEqual(parseInt(r.stdout, 10), 0);
});

test("files made by the shell are counted right (they used to be one short)", async () => {
    await run("seq 5 > five.txt");
    assertEqual((await run("wc -l five.txt")).stdout, "5 five.txt");
    assertEqual((await run("wc -l < five.txt")).stdout, "5");
    await run("echo one > two.txt");
    await run("echo two >> two.txt");
    assertEqual((await run("wc -l two.txt")).stdout, "2 two.txt");
});

test("a single newline only", async () => {
    makeFile("f.txt", "\n");
    const r = await run("wc -l f.txt");
    assertEqual(parseInt(r.stdout, 10), 1);
});

test("word and byte counts are unaffected by the line-count fix", async () => {
    makeFile("f.txt", "the quick brown fox\n");
    const words = await run("wc -w f.txt");
    assertEqual(parseInt(words.stdout, 10), 4);
    const bytes = await run("wc -c f.txt");
    assertEqual(parseInt(bytes.stdout, 10), 20);
});

test("multi-file total line is the sum of each file's count", async () => {
    makeFile("a.txt", "one\ntwo\n");
    makeFile("b.txt", "three\n");
    const r = await run("wc -l a.txt b.txt");
    assertEqual(r.stdout, "2 a.txt\n1 b.txt\n3 total");
});

})();
