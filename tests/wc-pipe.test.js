(function () {
"use strict";

const { describe, test, run, assertEqual, makeFile } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const count = async (commandLine) => (await run(commandLine)).stdout.trim();

describe("wc -l on piped input counts the last line");

test("output of other commands is no longer one short", async () => {
    assertEqual(await count("seq 5 | wc -l"), "5");
    assertEqual(await count("echo hi | wc -l"), "1");
    assertEqual(await count("seq 100 | grep 1 | wc -l"), "20");
    assertEqual(await count("seq 10 | sort -r | head -n 3 | wc -l"), "3");
});

test("text that already ends in a newline is not counted twice", async () => {
    assertEqual(await count("printf 'a\\nb\\n' | wc -l"), "2");
    assertEqual(await count("printf 'a\\n' | wc -l"), "1");
});

test("an empty pipe is still zero", async () => {
    assertEqual(await count("printf '' | wc -l"), "0");
    assertEqual(await count("cat /dev/null | wc -l"), "0");
});

test("the default summary uses the same count", async () => {
    assertEqual(await count("seq 3 | wc"), "Lines: 3  Words: 3  Bytes: 5");
});

test("word and byte counts on a pipe are unchanged", async () => {
    assertEqual(await count("echo one two three | wc -w"), "3");
    assertEqual(await count("echo abc | wc -c"), "3");
});

test("named files are counted the same way as piped text", async () => {
    makeFile("three.txt", "a\nb\nc\n");
    makeFile("unterminated.txt", "a\nb\nc");
    assertEqual(await count("wc -l three.txt"), "3 three.txt");
    assertEqual(await count("wc -l unterminated.txt"), "3 unterminated.txt");
    assertEqual(await count("cat unterminated.txt | wc -l"), "3");
});

})();
