/**
 * Bash-style `$((...))` arithmetic EVALUATION for TerminalEngine: a
 * tokenizer + small recursive-descent parser/evaluator for integer
 * arithmetic. Split out of parser.js because it's a self-contained
 * subsystem with no dependency on the quote-tracking state shared by
 * everything else in that file.
 *
 * Finding a `$((...))`'s boundaries in a larger string (matchArithmeticClose
 * below) and deciding whether one applies at all (single quotes still
 * suppress it, matching real bash) is handled here too, since paren-
 * balancing for arithmetic doesn't interact with the rest of the line the
 * way command-substitution paren-balancing does. But actually FINDING and
 * expanding every `$((...))` in a string, is expandAll()'s job, in
 * parser.js - not a separate pass here - see the comment on that function
 * for why doing this as a separate pass used to be a real (if subtle)
 * correctness bug.
 *
 * Numbers are 64-bit signed integers, as in bash: every result is exact
 * up to 9223372036854775807, and anything larger wraps around the way it
 * does in bash (so 2**63 is -9223372036854775808 and 2**64 is 0) rather
 * than turning into an approximate "1e+32". They are held as BigInt
 * values, because an ordinary JavaScript number is only exact up to
 * about 9 quadrillion.
 *
 * A malformed expression or a division by zero is an ERROR, reported to
 * the user (see ShellExpansionError in core.js) - it is never quietly
 * turned into 0.
 */
Object.assign(TerminalEngine.prototype, {

    /**
     * Given the index right after a `$((`'s two opening parens, scans
     * forward for the matching `))` - counting depth so any parens WITHIN
     * the expression itself (e.g. the `(2+3)` in `$((1+(2+3)))`) are
     * tracked and skipped rather than mistaken for the wrapper's own close.
     * @param {string} str
     * @param {number} start
     * @returns {number|null} Index just past the matching "))", or null if
     *   the parens never balance out.
     */
    matchArithmeticClose(str, start) {
        let depth = 0;

        for (let i = start; i < str.length; i++) {
            const ch = str[i];
            if (ch === "(") {
                depth++;
            } else if (ch === ")") {
                if (depth === 0) {
                    // This ")" is the wrapper's own first closing paren -
                    // it must be immediately followed by the second one.
                    return str[i + 1] === ")" ? i + 2 : null;
                }
                depth--;
            }
        }

        return null; // never closed
    },

    /**
     * Tokenizes an arithmetic expression string into numbers and operator/
     * paren tokens, for use by evaluateArithmetic's recursive-descent parser.
     * Each token is { text, at } where `at` is its position in `str`, used
     * to quote the offending part of the expression in error messages.
     * @throws {Error} If an unexpected character is encountered.
     */
    tokenizeArithmetic(str) {
        const tokens = [];
        let i = 0;
        while (i < str.length) {
            const ch = str[i];
            if (/\s/.test(ch)) {
                i++;
                continue;
            }
            if (/\d/.test(ch)) {
                const at = i;
                let num = "";
                while (i < str.length && /\d/.test(str[i])) {
                    num += str[i++];
                }
                tokens.push({ text: num, at });
                continue;
            }
            if (ch === "*" && str[i + 1] === "*") {
                tokens.push({ text: "**", at: i });
                i += 2;
                continue;
            }
            if ("+-*/%()".includes(ch)) {
                tokens.push({ text: ch, at: i });
                i++;
                continue;
            }
            throw new Error(`syntax error: invalid arithmetic operator (error token is "${str.slice(i).trim()}")`);
        }
        return tokens;
    },

    /**
     * Evaluates an arithmetic expression: integers, + - * / %, ** (power),
     * parentheses and unary +/-, with the same precedence as bash (unary
     * signs bind tightest, then **, then * / %, then + -).
     *
     * Variable names inside the expression stand for their values, as in
     * bash's `$((x + 1))`: an unset or empty variable is 0, a variable
     * holding a number is that number, and a variable holding an
     * expression (x="2+3") is evaluated as one.
     *
     * @param {string} expr - The raw expression inside $(( ... )).
     * @param {number} [depth=0] - How many variables deep this evaluation
     *   is; only passed by this function's own recursive calls, to stop
     *   variables that refer to each other in a circle.
     * @returns {bigint} The result, as a 64-bit signed integer.
     * @throws {Error} On malformed expressions, division/modulo by zero or
     *   a negative exponent. The message is fit to show the user.
     */
    evaluateArithmetic(expr, depth = 0) {
        const MAX_VARIABLE_DEPTH = 10;
        // Keeps a value within 64-bit signed range, wrapping like bash.
        const wrap = (value) => BigInt.asIntN(64, value);

        const substituted = expr.replace(
            /\$?([A-Za-z_][A-Za-z0-9_]*)/g,
            (_, name) => {
                const value = this.env[name];
                if (value === undefined || String(value).trim() === "") {
                    return "0";
                }
                const text = String(value).trim();
                // Parenthesized so a negative value can't merge with an
                // operator in front of it ("3-" + "-5").
                if (/^[-+]?\d+$/.test(text)) {
                    return `(${text})`;
                }
                if (depth >= MAX_VARIABLE_DEPTH) {
                    throw new Error(`${name}: expression recursion level exceeded`);
                }
                return `(${this.evaluateArithmetic(text, depth + 1)})`;
            }
        );

        const tokens = this.tokenizeArithmetic(substituted);
        let pos = 0;

        const peek = () => tokens[pos]?.text;
        const advance = () => tokens[pos++]?.text;
        // The part of the expression from the current token on, for
        // messages like: syntax error: operand expected (error token is "+")
        const rest = () => (pos < tokens.length ? substituted.slice(tokens[pos].at).trim() : "");
        const syntaxError = (what) => {
            const remaining = rest();
            throw new Error(remaining === ""
                ? `syntax error: ${what}`
                : `syntax error: ${what} (error token is "${remaining}")`);
        };

        // primary := '(' expr ')' | NUMBER
        const parsePrimary = () => {
            if (peek() === "(") {
                advance();
                const value = parseExpr();
                if (peek() !== ")") {
                    syntaxError("missing `)'");
                }
                advance();
                return value;
            }
            if (peek() === undefined || !/^\d+$/.test(peek())) {
                syntaxError("operand expected");
            }
            return wrap(BigInt(advance()));
        };

        // unary := ('+' | '-') unary | primary
        const parseUnary = () => {
            if (peek() === "+") {
                advance();
                return parseUnary();
            }
            if (peek() === "-") {
                advance();
                return wrap(-parseUnary());
            }
            return parsePrimary();
        };

        // power := unary ('**' power)?        (right-associative: 2**3**2 is 2**9)
        const parsePower = () => {
            const base = parseUnary();
            if (peek() !== "**") {
                return base;
            }
            advance();
            const exponent = parsePower();
            if (exponent < 0n) {
                throw new Error("exponent less than 0");
            }
            // Square-and-multiply, wrapping at every step, so even an
            // enormous exponent costs at most 64 small multiplications
            // instead of building a number with millions of digits.
            let result = 1n;
            let factor = base;
            let remaining = exponent;
            while (remaining > 0n) {
                if (remaining & 1n) {
                    result = wrap(result * factor);
                }
                factor = wrap(factor * factor);
                remaining >>= 1n;
            }
            return result;
        };

        // term := power (('*' | '/' | '%') power)*
        const parseTerm = () => {
            let value = parsePower();
            while (peek() === "*" || peek() === "/" || peek() === "%") {
                const op = advance();
                const rhs = parsePower();
                if ((op === "/" || op === "%") && rhs === 0n) {
                    throw new Error("division by 0");
                }
                // BigInt division already truncates toward zero, and %
                // takes the sign of the left side - both as in bash.
                if (op === "*") value = wrap(value * rhs);
                else if (op === "/") value = wrap(value / rhs);
                else value = wrap(value % rhs);
            }
            return value;
        };

        // expr := term (('+' | '-') term)*
        const parseExpr = () => {
            let value = parseTerm();
            while (peek() === "+" || peek() === "-") {
                const op = advance();
                const rhs = parseTerm();
                value = wrap(op === "+" ? value + rhs : value - rhs);
            }
            return value;
        };

        // An empty expression, $(( )), is 0 - as in bash.
        const result = tokens.length === 0 ? 0n : parseExpr();

        if (pos !== tokens.length) {
            // Not all tokens were consumed -> something unexpected follows
            syntaxError("unexpected text");
        }

        return result;
    },

});
