(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes, makeFile, terminal } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

const out = async (commandLine) => (await run(commandLine)).stdout;

describe("$((...)): errors are reported instead of quietly becoming 0");

test("division and modulo by zero", async () => {
    for (const expression of ["1/0", "5%0", "10/(3-3)"]) {
        const r = await run(`echo $((${expression}))`);
        assertEqual(r.stdout, `${expression}: division by 0`);
        assertEqual(r.exitCode, 1);
    }
});

test("malformed expressions say what is wrong", async () => {
    assertEqual(await out("echo $((1+))"), "1+: syntax error: operand expected");
    assertIncludes(await out("echo $((1 2))"), "syntax error");
    assertIncludes(await out("echo $((x=3))"), `invalid arithmetic operator (error token is "=3")`);
    assertIncludes(await out("echo $((2*(3+4))"), "$(("); // never closed: left as text, as before
    assertEqual(await out("echo $((2**-1))"), "2**-1: exponent less than 0");
});

test("the command with the bad expression does not run, and $? is 1", async () => {
    await run("rm -f made.txt");
    const r = await run("touch made-$((1/0)).txt");
    assertEqual(r.exitCode, 1);
    assertEqual((await run("ls")).stdout.includes("made-"), false);
    await run("echo $((1/0))");
    assertEqual(await out("echo $?"), "1");
});

test("the rest of the line carries on", async () => {
    assertEqual(await out("echo $((10/3)); echo $((1+)); echo $((2+2))"),
        "3\n1+: syntax error: operand expected\n4");
    assertEqual(await out("echo $((1/0)) && echo yes || echo no"), "1/0: division by 0\nno");
});

test("a failed assignment leaves the variable unset", async () => {
    await run("y=before");
    const r = await run("y=$((1/0))");
    assertEqual(r.stdout, "1/0: division by 0");
    assertEqual(terminal.env.y, "before");
});

test("inside a command substitution the error still shows", async () => {
    assertEqual(await out("echo start $(echo $((1/0))) end"), "1/0: division by 0\nstart end");
});

describe("$((...)): exact 64-bit integers, as in bash");

test("ordinary arithmetic and precedence", async () => {
    assertEqual(await out("echo $((1+2*3)) $(((1+2)*3)) $((7/2)) $((-7/2)) $((7%3)) $((-7%3))"), "7 9 3 -3 1 -1");
    assertEqual(await out("echo $(( )) $((  5  )) $((- - 5)) $((+5))"), "0 5 5 5");
});

test("** raises to a power, binds tighter than * and groups to the right", async () => {
    assertEqual(await out("echo $((2**10)) $((2 ** 3 ** 2)) $((2*3**2)) $((-2**2)) $((5**0))"), "1024 512 18 4 1");
});

test("large results are exact, not approximate", async () => {
    assertEqual(await out("echo $((3000000000*3))"), "9000000000");
    assertEqual(await out("echo $((9007199254740993+0))"), "9007199254740993");
    assertEqual(await out("echo $((2**62))"), "4611686018427387904");
    assertEqual(await out("echo $((9223372036854775807))"), "9223372036854775807");
});

test("past 64 bits a result wraps around, exactly as bash does", async () => {
    assertEqual(await out("echo $((9223372036854775807+1))"), "-9223372036854775808");
    assertEqual(await out("echo $((2**63)) $((2**64))"), "-9223372036854775808 0");
    assertEqual(await out("echo $((9999999999999999*9999999999999999))"), "-8834407033341083647");
});

test("a huge exponent is answered instantly", async () => {
    const started = Date.now();
    assertEqual(await out("echo $((3**999999999999))"), String(powWrapped(3n, 999999999999n)));
    assert(Date.now() - started < 500, "should not try to build a gigantic number");
});
// Independent reference for the test above: 3 to that power, kept to 64
// bits at every step.
function powWrapped(base, exponent) {
    let result = 1n;
    let factor = base;
    while (exponent > 0n) {
        if (exponent & 1n) result = BigInt.asIntN(64, result * factor);
        factor = BigInt.asIntN(64, factor * factor);
        exponent >>= 1n;
    }
    return result;
}

describe("$((...)): variables");

test("set, unset and negative variables", async () => {
    await run("x=5");
    assertEqual(await out("echo $((x*2)) $((x+nothing)) $(($x+1))"), "10 5 6");
    await run("n=-5");
    assertEqual(await out("echo $((3-n)) $((n**2)) $((2*n)) $((n-1))"), "8 25 -10 -6");
});

test("a variable holding an expression is evaluated; text that isn't a number counts as 0", async () => {
    await run("e='2+3'");
    assertEqual(await out("echo $((e*2))"), "10");
    await run("word=hello");
    assertEqual(await out("echo $((word+1))"), "1");
});

test("variables that refer to each other in a circle are an error, not a hang", async () => {
    await run("a=b");
    await run("b=a");
    const r = await run("echo $((a+1))");
    assertEqual(r.exitCode, 1);
    assertIncludes(r.stdout, "recursion level exceeded");
});

describe("$((...)) in scripts");

test("a counting loop works, and an error part-way does not stop the script", async () => {
    makeFile("count.sh", "i=0\nwhile [ $i -lt 3 ]; do\n  i=$((i+1))\n  echo n=$i\ndone\necho bad=$((1/0))\necho after\n", { executable: true });
    assertEqual(await out("./count.sh"), "n=1\nn=2\nn=3\n1/0: division by 0\nafter");
});

test("a bad expression in an if condition counts as false and the script continues", async () => {
    makeFile("cond.sh", "if [ $((1/0)) -eq 0 ]; then\n  echo yes\nelse\n  echo no\nfi\necho after-if\n", { executable: true });
    assertEqual(await out("./cond.sh"), "1/0: division by 0\nno\nafter-if");
});

test("a bad expression in a for list loops over nothing and the script continues", async () => {
    makeFile("list.sh", "for n in $((1/0)); do\n  echo item-$n\ndone\necho after-for\n", { executable: true });
    assertEqual(await out("./list.sh"), "1/0: division by 0\nafter-for");
});

test("the site's own shell test script still passes", async () => {
    const r = await run("sh /home/guest/.script.sh");
    assertIncludes(r.stdout, "All tests passed!");
    assert(!r.stdout.includes("FAIL"), "no FAIL lines");
});

describe("expr: large numbers");

test("results are exact instead of printing as 1e+32", async () => {
    assertEqual(await out("expr 9999999999999999 '*' 9999999999999999"), "99999999999999980000000000000001");
    assertEqual(await out("expr 100000000000000000000 '>' 99999999999999999999"), "1");
    assertEqual(await out("expr 7 / 2"), "3");
    assertEqual(await out("expr -7 / 2"), "-3");
});

})();
