(function () {
"use strict";

const { describe, test, assert, assertEqual, terminal } =
    typeof module !== "undefined" ? require("./harness") : window.TestHarness;

// A minimal stand-in for a KeyboardEvent, sent to the terminal's key handler.
function press(key) {
    terminal.handleKeyDown({
        key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
        isComposing: false, keyCode: 0, preventDefault() {}
    });
}
// Puts `text` on the input line with the cursor at the end, presses the
// given keys, and returns the line and cursor afterwards.
function edit(text, keys) {
    terminal.inputMode = INPUT_NORMAL;
    terminal.currentInput = text;
    terminal.cursorPos = text.length;
    for (const key of keys) press(key);
    const result = { text: terminal.currentInput, cursor: terminal.cursorPos };
    terminal.currentInput = "";
    terminal.cursorPos = 0;
    return result;
}
// True if the string has no half-characters (broken surrogate pairs) in it.
const isWhole = (text) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

const SMILE = "\u{1F600}";                               // one emoji, two string units
const FAMILY = "\u{1F468}‍\u{1F469}‍\u{1F467}"; // one family emoji, eight units
const FLAG = "\u{1F1E8}\u{1F1E6}";                        // one flag, four units
const E_ACUTE = "é";                                // e + combining accent, two units

describe("line editing treats an emoji or accented letter as one character");

test("the case that used to corrupt the line: a, emoji, b, then Left Left Backspace", async () => {
    const r = edit(`a${SMILE}b`, ["ArrowLeft", "ArrowLeft", "Backspace"]);
    assertEqual(r.text, `${SMILE}b`);   // the "a" before the emoji is deleted, nothing else
    assertEqual(r.cursor, 0);
});

test("Left and Right step over a whole emoji", async () => {
    assertEqual(edit(`a${SMILE}b`, ["ArrowLeft"]).cursor, 3);                 // before b
    assertEqual(edit(`a${SMILE}b`, ["ArrowLeft", "ArrowLeft"]).cursor, 1);    // before the emoji, not inside it
    assertEqual(edit(`a${SMILE}b`, ["ArrowLeft", "ArrowLeft", "ArrowRight"]).cursor, 3);
    assertEqual(edit(`a${SMILE}b`, ["ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowLeft"]).cursor, 0);
    assertEqual(edit(`a${SMILE}b`, ["ArrowRight"]).cursor, 4);                // already at the end
});

test("Backspace removes a whole emoji", async () => {
    assertEqual(edit(`a${SMILE}`, ["Backspace"]).text, "a");
    assertEqual(edit(`a${SMILE}b`, ["ArrowLeft", "Backspace"]).text, "ab");
    assertEqual(edit(`${SMILE}${SMILE}`, ["Backspace"]).text, SMILE);
});

test("typing in the middle lands between characters, not inside one", async () => {
    const r = edit(`${SMILE}${SMILE}`, ["ArrowLeft", "x"]);
    assertEqual(r.text, `${SMILE}x${SMILE}`);
});

test("multi-part characters (family emoji, flags, combining accents) count as one each", async () => {
    // Needs the browser's/Node's text segmenter; without it only simple
    // emoji pairs are kept whole, which the tests above cover.
    if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return;
    for (const character of [FAMILY, FLAG, E_ACUTE]) {
        assertEqual(edit(`a${character}b`, ["ArrowLeft", "ArrowLeft"]).cursor, 1);
        assertEqual(edit(`a${character}b`, ["ArrowLeft", "Backspace"]).text, "ab");
        assertEqual(edit(`a${character}`, ["Backspace"]).text, "a");
    }
});

test("no sequence of arrows and Backspace ever leaves half a character", async () => {
    const line = `x${SMILE}y${FAMILY}z${FLAG}${E_ACUTE}`;
    const keys = ["ArrowLeft", "ArrowLeft", "Backspace", "ArrowRight", "ArrowLeft", "ArrowLeft", "Backspace",
                  "ArrowLeft", "Backspace", "ArrowRight", "ArrowRight", "Backspace", "ArrowLeft", "Backspace"];
    for (let length = 1; length <= keys.length; length++) {
        const r = edit(line, keys.slice(0, length));
        assert(isWhole(r.text), `half a character left after ${length} keys: ${JSON.stringify(r.text)}`);
        assert(r.cursor >= 0 && r.cursor <= r.text.length, "cursor stays inside the line");
    }
});

test("plain text behaves exactly as before", async () => {
    assertEqual(edit("hello", ["Backspace"]).text, "hell");
    assertEqual(edit("hello", ["ArrowLeft", "ArrowLeft", "Backspace"]).text, "helo");
    assertEqual(edit("hello", ["ArrowLeft", "ArrowLeft"]).cursor, 3);
    assertEqual(edit("", ["Backspace", "ArrowLeft", "ArrowRight"]).text, "");
    assertEqual(edit("ab", ["ArrowLeft", "ArrowLeft", "Backspace"]).text, "ab"); // nothing before the cursor
});

})();
