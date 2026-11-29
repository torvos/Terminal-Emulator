(function () {
"use strict";

const { describe, test, run, assert, assertEqual, assertIncludes } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

// Runs printf with a single-quoted format and returns what it printed.
const out = async (commandLine) => (await run(commandLine)).stdout;

describe("printf: width, precision and flags");

test("the combination that used to print garbage", async () => {
    assertEqual(await out(`printf '%5.2f|%-5s|%05d' 3.14159 ab 42`), " 3.14|ab   |00042");
});

test("whole numbers: width, left-align, zero-pad, sign, space", async () => {
    assertEqual(await out(`printf '[%5d][%-5d][%05d][%+d][% d][%+05d]' 42 42 42 42 42 42`),
        "[   42][42   ][00042][+42][ 42][+0042]");
    assertEqual(await out(`printf '[%5d][%05d][%.3d][%5.3d]' -42 -42 -7 -7`),
        "[  -42][-0042][-007][ -007]");
    assertEqual(await out(`printf '[%i][%u]' 7 8`), "[7][8]");
});

test("decimals: %f precision, rounding, width and flags", async () => {
    assertEqual(await out(`printf '[%f][%.2f][%.0f][%10.3f][%-10.1f][%+.1f]' 3.14159 3.14159 3.7 3.14159 3.14159 3`),
        "[3.141590][3.14][4][     3.142][3.1       ][+3.0]");
    assertEqual(await out(`printf '%.10f' 0.1`), "0.1000000000");
    assertEqual(await out(`printf '%08.3f' -3.14159`), "-003.142");
});

test("exponent and general forms", async () => {
    assertEqual(await out(`printf '[%e][%.2E]' 12345.678 0.00012`), "[1.234568e+04][1.20E-04]");
    assertEqual(await out(`printf '[%g][%g][%g][%g][%.3g]' 100000 1000000 0.0001 0.00001 3.14159`),
        "[100000][1e+06][0.0001][1e-05][3.14]");
});

test("text: width, left-align and maximum length", async () => {
    assertEqual(await out(`printf '[%s][%10s][%-10s][%.2s][%5.1s]' abc abc abc abc abc`),
        "[abc][       abc][abc       ][ab][    a]");
    assertEqual(await out(`printf '[%c][%c][%3c]' hello 65 x`), "[h][6][  x]");
});

test("hexadecimal and octal, with the # prefix and padding", async () => {
    assertEqual(await out(`printf '[%x][%X][%#x][%o][%#o][%08x]' 255 255 255 8 8 255`),
        "[ff][FF][0xff][10][010][000000ff]");
    assertEqual(await out(`printf '%d' 0x1f`), "31");
    assertEqual(await out(`printf '%x' -1`), "ffffffffffffffff");
});

test("large whole numbers keep every digit", async () => {
    assertEqual(await out(`printf '%d' 9999999999999999999`), "9999999999999999999");
});

test("a table lines up", async () => {
    assertEqual(await out(`printf '%-8s%8.2f\\n' Total 1234.5 Tax 98.765`),
        "Total    1234.50\nTax        98.77\n");
});

describe("printf: behaviour that was already right stays right");

test("plain conversions, percent signs and escapes", async () => {
    assertEqual(await out(`printf '%s is %d' torvos 5`), "torvos is 5");
    assertEqual(await out(`printf '100%%'`), "100%");
    assertEqual(await out(`printf '%5.1f%%' 99.5`), " 99.5%");
    assertEqual(await out(`printf 'a\\tb\\n'`), "a\tb\n");
});

test("the format repeats for leftover arguments; missing ones are empty or zero", async () => {
    assertEqual(await out(`printf '%s-%s\\n' a b c d e`), "a-b\nc-d\ne-\n");
    assertEqual(await out(`printf '[%d][%s][%f]'`), "[0][][0.000000]");
});

test("something that isn't a conversion is printed as it is", async () => {
    assertEqual(await out(`printf '%z %5' 1`), "%z %5");
    assertEqual(await out(`printf 'no conversions here'`), "no conversions here");
});

describe("printf: bad input is reported, not silently swallowed");

test("a non-number for a numeric conversion prints 0, complains and fails", async () => {
    for (const [format, bad, shown] of [["%d", "abc", "0"], ["%f", "xyz", "0.000000"], ["%x", "zz", "0"]]) {
        const r = await run(`printf '${format}' ${bad}`);
        assertEqual(r.exitCode, 1);
        assertEqual(r.stdout, `${shown}\nprintf: ${bad}: invalid number`);
    }
});

test("a decimal for %d is truncated, with a complaint", async () => {
    const r = await run(`printf '%d' 3.7`);
    assertEqual(r.stdout, "3\nprintf: 3.7: invalid number");
    assertEqual(r.exitCode, 1);
});

test("an absurd width is capped instead of building a huge string", async () => {
    const r = await run(`printf '%999999999d' 1`);
    assertEqual(r.exitCode, 1);
    assertIncludes(r.stdout, "width or precision too large");
    assert(r.stdout.length < PRINTF_MAX_WIDTH + 200, "output should be capped");
    const precise = await run(`printf '%.999999999f' 1`);
    assertEqual(precise.exitCode, 1);
});

})();
