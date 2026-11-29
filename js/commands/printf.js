/**
 * `printf` command.
 * Formats and prints arguments per the standard `printf` conventions.
 * A conversion looks like  %[flags][width][.precision]letter :
 *
 *   letters    s (text)  c (first character)  d, i, u (whole number)
 *              f (fixed decimals)  e, E (exponent)  g, G (shortest of the two)
 *              x, X (hexadecimal)  o (octal)  %% (a literal percent sign)
 *   flags      -  left-align        0  pad numbers with zeros
 *              +  always show sign  (space)  blank where a + would go
 *              #  prefix 0x / 0 for hex / octal
 *   width      minimum number of characters, padded with spaces
 *   precision  for f/e: digits after the decimal point (default 6)
 *              for g:   significant digits (default 6)
 *              for s:   maximum characters taken from the text
 *              for d/x/o: minimum digits, padded with zeros
 *
 * It always interprets backslash escapes in the format string (\n, \t,
 * \r, \\), and - like real printf - repeats the format string against
 * any leftover arguments until they're consumed.
 */
registerCommand("printf", {
    name: "Format and print text.",
    synopsis : "printf FORMAT [ARGUMENT...]",
    description: "is a built-in utility that formats and prints text according to a FORMAT string containing conversion specifiers such as %s, %d and %f, each of which may carry flags, a width and a precision (for example %-10s, %05d or %.2f). Unlike echo, it always interprets backslash escapes and never adds an implicit trailing newline. If more arguments are given than the format consumes, the format is reused until all arguments are consumed.",
    options: [
        "%s, %c      Text / first character",
        "%d, %i, %u  Whole number",
        "%f          Fixed decimals (6 unless a precision is given)",
        "%e, %g      Exponent form / whichever of %f and %e is shorter",
        "%x, %X, %o  Hexadecimal / octal",
        "%%          Literal percent sign",
        "%8s, %-8s   Pad to width 8, right- or left-aligned",
        "%08d, %+d   Pad a number with zeros / always show its sign",
        "%.2f, %.3s  2 decimal places / at most 3 characters"
    ],
    examples: [
        "printf \"%s is %d\\n\" torvos 5",
        "printf \"%-10s|%5d\\n\" left 3",
        "printf \"%.2f %05d\\n\" 3.14159 42"
    ],
    async execute(terminal, args, stdin) {
        // Print usage info and exit early when --help is passed
        if (args.includes("--help")) {
            return {
                stdout: `${this.name} Usage syntax: "${this.synopsis}"`,
                stderr: "",
                exitCode: EXIT_SUCCESS
            };
        }

        const format = args[0];
        if (format === undefined) {
            return {
                stdout: "",
                stderr: "printf: missing format operand",
                exitCode: EXIT_FAILURE
            };
        }
        const values = args.slice(1);

        function processEscapes(text) {
            return text
                .replace(/\\\\/g, "\u0000")
                .replace(/\\n/g, "\n")
                .replace(/\\t/g, "\t")
                .replace(/\\r/g, "\r")
                .replace(/\u0000/g, "\\");
        }

        // %[flags][width][.precision]letter
        //   1: flags   2: width   3: precision (undefined if no ".")   4: letter
        const CONVERSIONS = "sdiufeEgGxXoc";
        const specRegex = new RegExp(`%([-+ 0#]*)(\\d*)(?:\\.(\\d*))?([${CONVERSIONS}%])`, "g");
        const hasConversion = new RegExp(`%[-+ 0#]*\\d*(?:\\.\\d*)?[${CONVERSIONS}]`).test(format);

        // Problems are reported the way real printf does: it complains,
        // carries on with a sensible value, and exits with a failure code.
        const errors = [];

        // Turns an argument into a whole number. Uses BigInt so large
        // values keep every digit (a plain JavaScript number is only
        // exact up to about 9 quadrillion).
        function toInteger(raw) {
            if (raw === undefined || raw === "") {
                return 0n;
            }
            const text = String(raw).trim();
            if (/^[-+]?\d+$/.test(text) || /^[-+]?0[xX][0-9a-fA-F]+$/.test(text)) {
                const negative = text.startsWith("-");
                const magnitude = BigInt(text.replace(/^[-+]/, ""));
                return negative ? -magnitude : magnitude;
            }
            // "3.7" is accepted and truncated, with a complaint, like bash
            const number = Number(text);
            errors.push(`printf: ${raw}: invalid number`);
            return Number.isFinite(number) ? BigInt(Math.trunc(number)) : 0n;
        }

        // Turns an argument into a decimal number.
        function toNumber(raw) {
            if (raw === undefined || raw === "") {
                return 0;
            }
            const number = Number(String(raw).trim());
            if (Number.isNaN(number)) {
                errors.push(`printf: ${raw}: invalid number`);
                return 0;
            }
            return number;
        }

        // JavaScript writes exponents as "e+5"; printf writes at least
        // two digits, "e+05".
        function fixExponent(text) {
            return text.replace(/e([-+])(\d)$/, "e$10$2");
        }

        // %g: precision counts significant digits; uses exponent form for
        // very large or very small values, and drops trailing zeros.
        function formatGeneral(number, precision, keepZeros) {
            const digits = precision === 0 ? 1 : precision;
            if (number === 0) {
                return keepZeros ? (0).toFixed(digits - 1) : "0";
            }
            const exponent = Math.floor(Math.log10(Math.abs(number)));
            // Rounding can carry into the next power of ten (9.99 -> 10)
            const rounded = Number(number.toExponential(digits - 1));
            const actualExponent = rounded === 0 ? exponent : Math.floor(Math.log10(Math.abs(rounded)));
            let text;
            if (actualExponent < -4 || actualExponent >= digits) {
                text = number.toExponential(digits - 1);
                if (!keepZeros) {
                    text = text.replace(/\.?0+e/, "e");
                }
                return fixExponent(text);
            }
            text = number.toFixed(Math.max(0, digits - 1 - actualExponent));
            if (!keepZeros && text.includes(".")) {
                text = text.replace(/\.?0+$/, "");
            }
            return text;
        }

        /**
         * Formats one argument for one conversion.
         * @returns {string} The text to output for it.
         */
        function formatOne(flags, widthText, precisionText, letter, rawArg) {
            const leftAlign = flags.includes("-");
            const zeroPad = flags.includes("0") && !leftAlign;
            const plus = flags.includes("+");
            const space = flags.includes(" ");
            const alternate = flags.includes("#");

            let width = widthText === "" ? 0 : parseInt(widthText, 10);
            // precisionText is undefined when there was no "." at all, and
            // "" for a bare "." (which means precision 0)
            let precision = precisionText === undefined
                ? undefined
                : (precisionText === "" ? 0 : parseInt(precisionText, 10));
            if (width > PRINTF_MAX_WIDTH || (precision !== undefined && precision > PRINTF_MAX_WIDTH)) {
                errors.push(`printf: width or precision too large (the limit is ${PRINTF_MAX_WIDTH})`);
                width = Math.min(width, PRINTF_MAX_WIDTH);
                if (precision !== undefined) {
                    precision = Math.min(precision, PRINTF_MAX_WIDTH);
                }
            }

            let sign = "";     // "-", "+", " " or ""
            let prefix = "";   // "0x" / "0" for the # flag
            let body;          // the digits or text itself
            let numeric = true;

            switch (letter) {
                case "s":
                    numeric = false;
                    body = rawArg ?? "";
                    if (precision !== undefined) {
                        body = body.slice(0, precision);
                    }
                    break;

                case "c":
                    numeric = false;
                    // the first whole character (an emoji is one character)
                    body = Array.from(rawArg ?? "")[0] ?? "";
                    break;

                case "d":
                case "i":
                case "u": {
                    const value = toInteger(rawArg);
                    const negative = value < 0n;
                    body = (negative ? -value : value).toString();
                    if (precision !== undefined) {
                        body = body.padStart(precision, "0");
                    }
                    sign = negative ? "-" : (plus ? "+" : (space ? " " : ""));
                    break;
                }

                case "x":
                case "X":
                case "o": {
                    let value = toInteger(rawArg);
                    if (value < 0n) {
                        // as a real printf shows a negative number in hex/
                        // octal: its 64-bit two's-complement pattern
                        value = BigInt.asUintN(64, value);
                    }
                    body = value.toString(letter === "o" ? 8 : 16);
                    if (letter === "X") {
                        body = body.toUpperCase();
                    }
                    if (precision !== undefined) {
                        body = body.padStart(precision, "0");
                    }
                    if (alternate && value !== 0n) {
                        prefix = letter === "o" ? "0" : (letter === "X" ? "0X" : "0x");
                    }
                    break;
                }

                case "f":
                case "e":
                case "E":
                case "g":
                case "G": {
                    const value = toNumber(rawArg);
                    const negative = value < 0 || Object.is(value, -0);
                    const magnitude = Math.abs(value);
                    // toFixed/toExponential accept at most 100 digits
                    const digits = Math.min(precision ?? 6, 100);
                    if (!Number.isFinite(magnitude)) {
                        body = "inf";
                    } else if (letter === "f") {
                        body = magnitude.toFixed(digits);
                    } else if (letter === "e" || letter === "E") {
                        body = fixExponent(magnitude.toExponential(digits));
                    } else {
                        body = formatGeneral(magnitude, digits, alternate);
                    }
                    if (letter === "E" || letter === "G") {
                        body = body.toUpperCase();
                    }
                    sign = negative ? "-" : (plus ? "+" : (space ? " " : ""));
                    break;
                }
            }

            // Padding to the field width. Zero-padding goes between the
            // sign and the digits ("-0042"); it applies to numbers only,
            // and (as in C) not to whole numbers given a precision.
            const integerWithPrecision = "diuxXo".includes(letter) && precision !== undefined;
            const used = sign.length + prefix.length + body.length;
            if (width > used) {
                const fill = width - used;
                if (leftAlign) {
                    return sign + prefix + body + " ".repeat(fill);
                }
                if (zeroPad && numeric && !integerWithPrecision && body !== "inf" && body !== "INF") {
                    return sign + prefix + "0".repeat(fill) + body;
                }
                return " ".repeat(fill) + sign + prefix + body;
            }
            return sign + prefix + body;
        }

        let valueIndex = 0;
        let out = "";
        let iterations = 0;
        const maxIterations = 1000; // safety cap against pathological input

        do {
            let lastEnd = 0;
            specRegex.lastIndex = 0;
            let match;
            let consumedThisPass = false;

            while ((match = specRegex.exec(format)) !== null) {
                out += processEscapes(format.slice(lastEnd, match.index));
                lastEnd = specRegex.lastIndex;

                const [, flags, widthText, precisionText, letter] = match;

                if (letter === "%") {
                    out += "%";
                    continue;
                }

                const rawArg = values[valueIndex];
                valueIndex++;
                consumedThisPass = true;

                out += formatOne(flags, widthText, precisionText, letter, rawArg);
            }
            out += processEscapes(format.slice(lastEnd));

            iterations++;
            if (!hasConversion) break; // nothing to repeat for
            if (valueIndex >= values.length) break; // all arguments consumed
            if (!consumedThisPass) break; // safety: avoid infinite loop
        } while (iterations < maxIterations);

        // Each distinct complaint once, however many arguments caused it
        const uniqueErrors = [...new Set(errors)];
        return {
            stdout: out,
            stderr: uniqueErrors.join("\n"),
            exitCode: uniqueErrors.length ? EXIT_FAILURE : EXIT_SUCCESS
        };
    }
});
