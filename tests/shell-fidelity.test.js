(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, terminal } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const out = async (commandLine) => (await run(commandLine)).stdout;
const script = (name, body) => makeFile(name, body, { executable: true });

describe("grep with an empty pattern matches every line");

test('grep "" passes everything through', async () => {
    assertEqual(await out('seq 3 | grep ""'), "1\n2\n3");
    makeFile("two.txt", "a\nb");
    assertEqual(await out('grep "" two.txt'), "a\nb");
    assertEqual((await run('echo hi | grep ""')).exitCode, 0);
    assertIncludes(await out("grep"), "missing pattern");   // no pattern at all is still an error
});

describe("head -c and tail -c count characters");

test("the first or last N characters", async () => {
    makeFile("t.txt", "hello world");
    assertEqual(await out("head -c 5 t.txt"), "hello");
    assertEqual(await out("tail -c 5 t.txt"), "world");
    assertEqual(await out("echo abcdef | head -c 2"), "ab");
    assertEqual(await out("head -c 10 /dev/zero | wc -c"), "10");
});

test("an emoji or accented letter is never cut in half", async () => {
    assertEqual(await out("echo héllo\u{1F600}x | head -c 6"), "héllo\u{1F600}");
    assertEqual(await out("echo x\u{1F600} | tail -c 1"), "\u{1F600}");
});

test("a bad number is reported; -n still works", async () => {
    assertIncludes(await out("head -c abc t.txt"), "invalid number of characters");
    assertEqual(await out("seq 20 | head -n 3"), "1\n2\n3");
});

describe("which answers every name it is given");

test("found and missing names", async () => {
    const r = await run("which ls cd nosuch");
    assertEqual(r.stdout, "/bin/ls\n/bin/cd\nnosuch: not found");
    assertEqual(r.exitCode, 1);
    assertEqual((await run("which ls cat")).exitCode, 0);
    assertEqual(await out("echo ls cat | which"), "/bin/ls\n/bin/cat");
    assertEqual((await run("which ../bin/ls")).exitCode, 1);
});

describe("ls lists one name per line when its output is piped or saved");

test("ls | wc -l counts files, and ls | grep finds them", async () => {
    assertEqual(await out("ls | wc -l"), "3");
    assertEqual(await out("ls | grep res"), "resume.md");
    // (the redirect creates list.txt before ls runs, so it is listed too - as in bash)
    await run("ls > list.txt");
    assertEqual(await out("cat list.txt"), "resume.md\ncontact.md\nreadme.md\nlist.txt");
});

test("on screen it is unchanged; -1 asks for one per line there too", async () => {
    assertEqual(await out("ls"), "resume.md  contact.md  readme.md");
    assertEqual(await out("ls -1"), "resume.md\ncontact.md\nreadme.md");
    assertEqual(await out("echo $(ls)"), "resume.md contact.md readme.md");
});

describe("special parameters at the prompt");

test("$$ is a fixed number for the session; $# $0 $1 $! $@ $* have their prompt values", async () => {
    const pid = await out("echo $$");
    assert(/^\d+$/.test(pid), `$$ was ${pid}`);
    assertEqual(await out("echo $$"), pid);
    assertEqual(await out("echo $# [$0] [$1] [$!] [$@] [$*]"), "0 [bash] [] [] [] []");
});

test("$RANDOM is a new number from 0 to 32767 each time", async () => {
    const values = new Set();
    for (let i = 0; i < 20; i++) {
        const n = Number(await out("echo $RANDOM"));
        assert(Number.isInteger(n) && n >= 0 && n <= 32767, `got ${n}`);
        values.add(n);
    }
    assert(values.size > 1, "should vary");
});

test("a $ that is escaped or in single quotes stays a $", async () => {
    assertEqual(await out("echo \\$5 '$5' \"[$5]\""), "$5 $5 []");
});

test("in a script, the script's own arguments are used, including ${1} and $*", async () => {
    script("args.sh", "echo $# [$1] [${2}] [$@] [$*] [${#}]\n");
    assertEqual(await out("./args.sh one two"), "2 [one] [two] [one two] [one two] [2]");
});

describe("${...} forms");

test("length and substrings", async () => {
    await run("x=hello");
    assertEqual(await out("echo ${#x} ${x:1} ${x:1:3} ${x: -3} ${x:0:-1}"), "5 ello ell llo hell");
    await run("e=hé\u{1F600}");
    assertEqual(await out("echo ${#e} ${e:2}"), "3 \u{1F600}");
    assertEqual(await out("echo ${#HOME} ${#} ${?}"), `${HOME.length} 0 0`);
});

test("defaults, alternatives and assignment", async () => {
    await run("e=");
    assertEqual(await out("echo ${UNSET:-default} [${UNSET-dash}] [${e:-was empty}] [${e-unset only}]"),
        "default [dash] [was empty] []");
    assertEqual(await out("echo [${e:+set}] [${HOME:+home is set}] [${UNSET+x}]"), "[] [home is set] []");
    assertEqual(await out("echo ${NEW:=assigned}"), "assigned");
    assertEqual(terminal.env.NEW, "assigned");
    assertEqual(await out("echo ${A:-${B:-nested}}"), "nested");
    assertEqual(await out('echo "${UNSET:-a b}" | wc -w'), "2");
});

test("the default is only worked out when it is needed", async () => {
    assertEqual(await out("echo ${HOME:-$(touch ran.txt)}"), HOME);
    assertEqual((await run("ls ran.txt")).exitCode, 1);
});

test(":? stops the command with the message; the rest of the line goes on", async () => {
    assertEqual(await out("echo ${MISSING:?you must set MISSING}; echo after"), "MISSING: you must set MISSING\nafter");
    assertEqual(await out("echo ${MISSING:?}"), "MISSING: parameter not set");
});

test("forms this shell doesn't have say so instead of printing the text", async () => {
    const r = await run("echo ${HOME/guest/x}");
    assertEqual(r.stdout, "${HOME/guest/x}: bad substitution");
    assertEqual(r.exitCode, 1);
    assertEqual(await out("echo ${x"), "${x");   // never closed: left as text, as before
});

test("the site's built-in test script still passes", async () => {
    const r = await run("sh /home/guest/.script.sh");
    assertIncludes(r.stdout, "All tests passed!");
});

})();
