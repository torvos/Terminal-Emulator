/**
 * Shell-parsing utilities for TerminalEngine: brace expansion, quote-aware
 * tokenizing/splitting, I/O redirection parsing, and alias expansion, plus
 * expandAll() - the single unified pass that resolves every `$`-expansion
 * ($?, $((arithmetic)), $(command substitution), $VAR/${VAR}) in a raw
 * command-line string. These are used by execute.js to turn a raw typed
 * command line into something that can actually be run.
 *
 * `$((...))`'s actual evaluator (parsing/computing the arithmetic itself,
 * once expandAll() below has already resolved any nested `$`-expansions
 * inside it) lives in js/terminal/arithmetic.js - it's a self-contained
 * tokenizer/evaluator with no dependency on the quote-tracking state
 * shared by everything else in this file.
 */
Object.assign(TerminalEngine.prototype, {

    /**
     * Expands brace patterns like "file{1,2,3}.txt" into
     * ["file1.txt", "file2.txt", "file3.txt"]. Recurses to support both
     * multiple brace groups in one string (e.g. "a{1,2}{x,y}") and nested
     * groups (e.g. "a{1,{2,3}}" -> "a1", "a2", "a3").
     *
     * Only considers a "{...}" group that appears OUTSIDE any quotes -
     * matching real bash, where quoting (either kind) suppresses brace
     * expansion entirely: `echo {a,b}` expands, but `echo "{a,b}"` prints
     * `{a,b}` literally. An escaped "{" or "}" (e.g. `echo \{a,b\}`)
     * is likewise left alone rather than treated as a real brace group.
     *
     * Matching real bash, a "{...}" group with no top-level comma inside it
     * (e.g. "file{bar}") is NOT a real brace expansion and is left as
     * literal text - `echo foo{bar}` prints `foo{bar}`, not `foobar`.
     *
     * The number of results is limited to MAX_BRACE_EXPANSIONS (see
     * constants.js), because every extra group multiplies it.
     * @param {string} input - Input string possibly containing a {a,b,c} group.
     * @param {{count: number}} [budget] - Running total of results produced
     *   so far. Only passed by this function's own recursive calls; outside
     *   callers leave it out.
     * @returns {string[]} All expanded variants (or [input] if no braces found).
     * @throws {Error} If the expansion would produce more than
     *   MAX_BRACE_EXPANSIONS results. execute() turns this into an
     *   ordinary shell error message.
     */
    expandBraces(input, budget = { count: 0 }) {
        const group = this.findBraceGroup(input);
        if (!group) {
            // One finished result. Counting here, as each result is
            // produced, stops an oversized expansion early instead of
            // after it has already been built.
            if (++budget.count > MAX_BRACE_EXPANSIONS) {
                throw new Error(`brace expansion: too many results (the limit is ${MAX_BRACE_EXPANSIONS})`);
            }
            return [input];
        }

        const { start, end, inner } = group;
        const alternatives = this.splitBraceAlternatives(inner);

        if (alternatives.length < 2) {
            // No top-level comma inside the braces - not a real expansion.
            // Leave this group exactly as-is and keep looking for a real
            // one later in the string.
            const tailResults = this.expandBraces(input.slice(end + 1), budget);
            const prefix = input.slice(0, end + 1);
            return tailResults.map(tail => prefix + tail);
        }

        const results = [];
        for (const alt of alternatives) {
            const expanded =
                input.slice(0, start) + alt.trim() + input.slice(end + 1);
            // Recurse over the whole reconstructed string: this picks up
            // both any further sibling groups ("a{1,2}{x,y}") and any
            // brace group that was nested inside this alternative
            // ("a{1,{2,3}}" - once "{2,3}" is substituted in, the next
            // call finds it as an ordinary top-level group of its own).
            for (const result of this.expandBraces(expanded, budget)) {
                results.push(result);
            }
        }
        return results;
    },

    /**
     * Finds the first top-level (unquoted, unescaped) "{...}" group in
     * `input`, matching nested braces by depth so e.g. "{1,{2,3}}" is
     * found as a single group spanning the outer braces rather than
     * stopping at the first inner "}".
     * @param {string} input
     * @returns {{start: number, end: number, inner: string}|null} Index of
     *   the opening "{", index of the matching closing "}", and the text
     *   between them - or null if there's no complete top-level group.
     */
    findBraceGroup(input) {
        let inSingle = false;
        let inDouble = false;
        let start = -1;
        let depth = 0;

        for (let i = 0; i < input.length; i++) {
            const ch = input[i];

            if (!inSingle && ch === "\\" && i + 1 < input.length) {
                const next = input[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    i++; // an escaped character can't start/end a brace group
                    continue;
                }
            }

            if (inSingle) {
                if (ch === "'") inSingle = false;
                continue;
            }
            if (inDouble) {
                if (ch === '"') inDouble = false;
                continue;
            }
            if (ch === "'") { inSingle = true; continue; }
            if (ch === '"') { inDouble = true; continue; }

            if (ch === "{") {
                if (start === -1) start = i;
                depth++;
            } else if (ch === "}" && start !== -1) {
                depth--;
                if (depth === 0) {
                    return { start, end: i, inner: input.slice(start + 1, i) };
                }
            }
        }

        return null; // no group found, or an unbalanced "{" with no match
    },

    /**
     * Splits the inside of a brace group on top-level commas - i.e. commas
     * that aren't themselves inside a nested "{...}" group or a quoted
     * section. Used so "{a,{b,c},d}"'s inner text "a,{b,c},d" splits into
     * ["a", "{b,c}", "d"] rather than breaking the nested group apart.
     * @param {string} str - Text between a brace group's outer { and }.
     * @returns {string[]} The comma-separated alternatives.
     */
    splitBraceAlternatives(str) {
        const parts = [];
        let current = "";
        let inSingle = false;
        let inDouble = false;
        let depth = 0;

        for (let i = 0; i < str.length; i++) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    current += ch + next;
                    i++;
                    continue;
                }
            }

            if (inSingle) {
                current += ch;
                if (ch === "'") inSingle = false;
                continue;
            }
            if (inDouble) {
                current += ch;
                if (ch === '"') inDouble = false;
                continue;
            }
            if (ch === "'") { inSingle = true; current += ch; continue; }
            if (ch === '"') { inDouble = true; current += ch; continue; }

            if (ch === "{") { depth++; current += ch; continue; }
            if (ch === "}") { depth--; current += ch; continue; }

            if (ch === "," && depth === 0) {
                parts.push(current);
                current = "";
                continue;
            }

            current += ch;
        }
        parts.push(current);
        return parts;
    },

    /**
     * Splits `str` on `delimiter`, but ignores delimiters that appear inside
     * single or double quotes (so quoted content is never split apart).
     * Backslash-escaped characters are skipped over as a pair so an escaped
     * quote (e.g. the `\"` in `"a\";b"`) doesn't look like it closes the
     * quote early - which would otherwise make the `;` right after it look
     * like a real top-level delimiter instead of quoted text.
     * @param {string} str - String to split.
     * @param {string} delimiter - Single character to split on.
     * @returns {string[]} The split parts, quotes left intact.
     */
    /**
     * Checks whether `str` has a `'` or `"` that never finds a matching
     * close before the end of the string - e.g. `echo "hello` or
     * `echo 'hello`. Used to reject a whole command line up front as a
     * syntax error, since every quote-aware scanner elsewhere in this file
     * (tokenize, splitTopLevel, expandAll, findCommandSubstitution,
     * ...) has no other way to notice this: they just run off the end of
     * the string with their quote flag still set, and silently treat
     * whatever was accumulated as if the closing quote had been there all
     * along - a real shell instead either waits for more input (PS2) or,
     * for a one-shot command line like this terminal only ever runs,
     * refuses to run any of it. Escape handling mirrors every other
     * scanner here: a backslash escapes the very next character outside
     * single quotes, and inside double quotes only escapes $ ` " \ and
     * newline.
     * @param {string} str
     * @returns {boolean} true if there's an unterminated quote.
     */
    hasUnterminatedQuotes(str) {
        let inSingle = false;
        let inDouble = false;

        for (let i = 0; i < str.length; i++) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    i++;
                    continue;
                }
            }

            if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
            if (ch === '"' && !inSingle) { inDouble = !inDouble; continue; }
        }

        return inSingle || inDouble;
    },

    /**
     * Checks whether `text` has a "|", "&&", or "||" operator with a
     * missing command on either side - a leading one ("| cmd", "&& cmd"),
     * a trailing one ("cmd |", "cmd &&"), or two with nothing meaningful
     * between them ("cmd | | cmd2", "cmd && && cmd2"). All of these are a
     * genuine syntax error in a real shell ("syntax error near unexpected
     * token `|'"/`&&'`), which refuses to run anything on the line - not
     * something that should silently drop the empty stage and run
     * whatever commands DID appear, which is what naively filtering out
     * blank entries after splitting on these operators would otherwise do.
     * (An empty STATEMENT with no operator involved, like the no-op
     * between the two ";" in `true;;true`, is a different, legitimate
     * case and is deliberately not flagged here - only a stage/segment
     * that's empty because it sits next to an actual "|"/"&&"/"||" is.)
     *
     * Used to reject a whole (post-alias/brace-expansion, but still
     * PRE-variable-expansion and PRE-$(...) substitution) command line up
     * front, the same way hasUnterminatedQuotes() above is: real shells
     * determine a command's structure - where its pipes, and-ors, and
     * statement separators are - while parsing, entirely before any
     * expansion happens, so this must too. Checking post-expansion text
     * instead would risk an operator character that only exists because
     * some unrelated $(...) substitution's OUTPUT happened to contain one
     * being flagged as if the user had typed it.
     * @param {string} text
     * @returns {string|null} The offending operator ("|", "&&", or "||")
     *   found malformed, or null if the syntax is fine.
     */
    findMalformedShellSyntax(text) {
        for (const statement of this.splitTopLevel(text, ";")) {
            const segments = this.splitAndOr(statement);
            const badAndOr = segments.find(seg => seg.text === "");
            if (segments.length > 1 && badAndOr) {
                // The empty segment's OWN op is null for a leading operator
                // (nothing before it), so in that case the next segment's
                // op - the operator immediately after the empty gap - is
                // the one actually at fault ("&& cmd" flags on the "&&").
                const index = segments.indexOf(badAndOr);
                return badAndOr.op ?? segments[index + 1]?.op ?? "&&";
            }
            for (const segment of segments) {
                const stages = this.splitTopLevel(segment.text, "|");
                if (stages.length > 1 && stages.some(stage => stage.trim() === "")) {
                    return "|";
                }
            }
        }
        return null;
    },

    /**
     * If a `$(...)` or `$((...))` construct starts at `str[i]` (the "$"),
     * returns the index just past its matching close - so a caller that
     * needs to treat the WHOLE span as one atomic, non-splittable unit
     * (the same way a quoted string already is to splitTopLevel/
     * splitAndOr below) can jump straight over it, rather than walking
     * into it character by character and mistaking something inside -
     * a ";", "|", "&&" - for a real top-level operator. That distinction
     * matters because a command's structure (where its statement
     * separators, pipes, and and-ors are) is determined by a real shell
     * BEFORE any expansion happens, and a "$(...)"'s contents are exactly
     * as opaque to that determination as a quoted string's are: whatever
     * ends up inside is that substitution's OWN business, resolved
     * separately (recursively re-parsed in full, structure included, when
     * the substitution itself runs) - never the enclosing line's.
     * Returns null if `str[i]` doesn't start one of these constructs, or
     * if it does but its parens never balance - in which case the caller
     * should just fall through to treating `str[i]` as an ordinary
     * character, the same as an unmatched quote is left as literal text
     * elsewhere in this file.
     * @param {string} str
     * @param {number} i - Index of the "$".
     * @returns {number|null}
     */
    skipDollarParen(str, i) {
        if (str[i] !== "$" || str[i + 1] !== "(") return null;
        if (str[i + 2] === "(") {
            return this.matchArithmeticClose(str, i + 3);
        }
        return this.matchSubstitutionClose(str, i + 2);
    },

    splitTopLevel(str, delimiter) {
        const parts = [];
        let current = "";
        let inSingle = false;
        let inDouble = false;

        for (let i = 0; i < str.length; i++) {
            const ch = str[i];

            // Backslash escaping (bash rules): outside quotes, "\" escapes
            // ANY next character. Inside double quotes, it only escapes
            // $ ` " \ and newline - anything else is left as a literal
            // backslash and falls through to the normal handling below.
            // Single quotes (checked next) never allow escapes at all.
            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    current += ch + next;
                    i++;
                    continue;
                }
            }

            if (inSingle) {
                current += ch;
                if (ch === "'") inSingle = false;
                continue;
            }
            if (inDouble) {
                current += ch;
                if (ch === '"') inDouble = false;
                continue;
            }
            if (ch === "'") {
                inSingle = true;
                current += ch;
                continue;
            }
            if (ch === '"') {
                inDouble = true;
                current += ch;
                continue;
            }
            if (ch === "$") {
                const end = this.skipDollarParen(str, i);
                if (end !== null) {
                    current += str.slice(i, end);
                    i = end - 1; // the for-loop's i++ lands exactly on `end`
                    continue;
                }
            }
            if (ch === delimiter) {
                parts.push(current);
                current = "";
                continue;
            }
            current += ch;
        }
        parts.push(current);
        return parts;
    },

    /**
     * Splits `str` into a list of {op, text} segments on top-level
     * (unquoted, unescaped) "&&" and "||" operators - the pieces of an
     * AND-OR list, evaluated left to right with short-circuiting based on
     * each segment's exit code (see the matching loop in execute.js).
     * `op` is null for the first segment, and "&&"/"||" for every segment
     * after that (the operator that PRECEDES it, i.e. the one deciding
     * whether that segment runs at all). Quote/escape handling mirrors
     * splitTopLevel() exactly, so e.g. `echo "a && b"` is one segment,
     * not two - and so is `echo $(a && b)`, via the same skipDollarParen()
     * atomic-span handling.
     * @param {string} str - Input string, e.g. "cmd1 && cmd2 || cmd3".
     * @returns {{op: string|null, text: string}[]}
     */
    splitAndOr(str) {
        const parts = [];
        let current = "";
        let currentOp = null;
        let inSingle = false;
        let inDouble = false;

        for (let i = 0; i < str.length; i++) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    current += ch + next;
                    i++;
                    continue;
                }
            }

            if (inSingle) {
                current += ch;
                if (ch === "'") inSingle = false;
                continue;
            }
            if (inDouble) {
                current += ch;
                if (ch === '"') inDouble = false;
                continue;
            }
            if (ch === "'") {
                inSingle = true;
                current += ch;
                continue;
            }
            if (ch === '"') {
                inDouble = true;
                current += ch;
                continue;
            }
            if (ch === "$") {
                const end = this.skipDollarParen(str, i);
                if (end !== null) {
                    current += str.slice(i, end);
                    i = end - 1;
                    continue;
                }
            }

            if ((ch === "&" || ch === "|") && str[i + 1] === ch) {
                parts.push({ op: currentOp, text: current.trim() });
                currentOp = ch + ch; // "&&" or "||"
                current = "";
                i++; // consume the second character of the operator too
                continue;
            }

            current += ch;
        }
        parts.push({ op: currentOp, text: current.trim() });
        return parts;
    },

    /**
     * Replaces every character inside single/double quotes with "x", while
     * leaving quote characters and unquoted text untouched. Used so regexes
     * like the redirect-operator matcher can safely scan for unquoted
     * special characters without accidentally matching inside a quoted string.
     * A backslash-escaped character (e.g. the `\"` in `"a\";b"`, or an
     * unquoted `\>`) is masked as a pair too, for the same reason
     * splitTopLevel() treats it as a pair: an escaped quote shouldn't be
     * read as closing the quote, and an escaped operator character
     * shouldn't be read as a real operator.
     * @param {string} str - Input string.
     * @returns {string} Same length string with quoted contents masked.
     */
    maskQuotes(str) {
        let masked = "";
        let inSingle = false;
        let inDouble = false;

        for (let i = 0; i < str.length; i++) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    masked += "xx";
                    i++;
                    continue;
                }
            }

            if (inSingle) {
                masked += "x";
                if (ch === "'") inSingle = false;
                continue;
            }
            if (inDouble) {
                masked += "x";
                if (ch === '"') inDouble = false;
                continue;
            }
            if (ch === "'") {
                inSingle = true;
                masked += "x";
                continue;
            }
            if (ch === '"') {
                inDouble = true;
                masked += "x";
                continue;
            }
            masked += ch;
        }
        return masked;
    },

    /**
     * Finds the end of the shell "word" starting at index `start` in `str`
     * - the same unit tokenize() would treat as one token, EXCEPT this
     * additionally treats a `$(...)`/`$((...))` construct as atomic (its
     * un-expanded inner text can contain whitespace without ending the
     * word early), via skipDollarParen()'s own paren/quote-aware matching.
     * That extra step is specifically what lets splitLeadingAssignments()
     * below tell where a `NAME=$(cmd a b)` or `NAME=$((a + b))` prefix
     * assignment's value actually ends, without prematurely running the
     * substitution/evaluating the expression itself (real bash doesn't
     * word-split the right-hand side of an assignment, so the eventual
     * result isn't relevant to finding this boundary - only literal,
     * unquoted whitespace in the WRITTEN command text is).
     * @param {string} str
     * @param {number} start
     * @returns {number} Index just past the word (str.length at the end of input).
     */
    wordEnd(str, start) {
        let i = start;
        let inSingle = false;
        let inDouble = false;

        while (i < str.length) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                i += 2;
                continue;
            }
            if (ch === "'" && !inDouble) {
                inSingle = !inSingle;
                i++;
                continue;
            }
            if (ch === '"' && !inSingle) {
                inDouble = !inDouble;
                i++;
                continue;
            }
            if (!inSingle && ch === "$") {
                const end = this.skipDollarParen(str, i);
                if (end !== null) {
                    i = end;
                    continue;
                }
            }
            if (!inSingle && !inDouble && /\s/.test(ch)) break;
            i++;
        }

        return i;
    },

    /**
     * Splits any number of leading "NAME=value" prefix assignment words off
     * the front of `str` - e.g. for `FOO=hello BAR=world echo hi`, returns
     * `{ assignments: [{name:"FOO",rawValue:"hello"},
     * {name:"BAR",rawValue:"world"}], rest: "echo hi" }`. Word boundaries
     * are found with wordEnd() above, so a value can itself contain quoted
     * whitespace or a `$(...)` substitution without being mistaken for the
     * end of the assignment. Stops at the first word that ISN'T of the
     * form NAME=..., which becomes (the start of) `rest`; `rest` is
     * untouched/unexpanded, exactly as it appeared in `str` (including any
     * whitespace before it) - it's the caller's job to decide what to do
     * with it (run it as a command, or treat a fully-consumed `str` with
     * an empty `rest` as a plain, persistent variable assignment).
     * @param {string} str
     * @returns {{assignments: Array<{name:string, rawValue:string}>, rest: string}}
     */
    splitLeadingAssignments(str) {
        const assignments = [];
        let i = 0;

        while (true) {
            let wordStart = i;
            while (wordStart < str.length && /\s/.test(str[wordStart])) wordStart++;
            if (wordStart >= str.length) {
                i = wordStart;
                break;
            }
            const end = this.wordEnd(str, wordStart);
            const word = str.slice(wordStart, end);
            const match = word.match(/^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/);
            if (!match) break; // not an assignment word - `rest` starts here (i unchanged)
            assignments.push({ name: match[1], rawValue: match[2] });
            i = end;
        }

        return { assignments, rest: str.slice(i) };
    },

    /**
     * Strips the quoting wrapper off an already command-substituted
     * assignment value - either a full pair of matching quotes (`"a b"` or
     * `'a b'`) or a `$'...'` ANSI-C-quoted string (which also has its
     * backslash escapes like `\n`/`\t` expanded). Shared by every place
     * that resolves an assignment's right-hand side (a plain `x=...`, and
     * each prefix assignment before a command) so they treat quoting
     * identically.
     * @param {string} value - Already through expandAll().
     * @returns {string}
     */
    dequoteAssignmentValue(value) {
        const isAnsiC = value.startsWith("$'") && value.endsWith("'") && value.length >= 3;
        const isQuoted =
            (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
            (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
        if (isAnsiC) {
            return this.expandAnsiCEscapes(value.slice(2, -1));
        }
        if (isQuoted) {
            return value.slice(1, -1);
        }
        return value;
    },

    /**
     * Parses a single command string into its command name, arguments, and
     * every I/O redirection it contains (>, >>, 2>, 2>>, <) - a command can
     * have more than one, and (unlike a real shell's fd model, which this
     * doesn't fully replicate) they can appear ANYWHERE in the command, not
     * just trailing it, e.g. `echo hi > a > b`, `echo > a hi`, and
     * `cat < in.txt > out.txt` are all recognized. `redirects` is returned
     * as an array in the same left-to-right order they were written in,
     * since that order matters: real shells set up each redirect in
     * sequence, so when two redirects target the same stream (like the
     * `> a > b` above), the later one is the one that actually ends up
     * receiving the output - see execute.js for how that's applied.
     * Redirection is detected via maskQuotes so operators inside quotes
     * aren't mistaken for real redirects, and the operator/target text is
     * pulled out via tokenize() so a quoted target (`> "my file"`) comes
     * through already dequoted, exactly like any other argument would.
     * @param {string} command - Raw command text (aliases/vars already expanded).
     * @returns {{cmd: string, args: string[], redirects: Array<{operator: string, target: string}>}}
     */
    parseCommand(command) {
        // Longest-operator-first, so "2>>"/"2>" aren't mistaken for a
        // trailing ">"/">>" starting one character later.
        const OPERATORS = ["2>>", "2>", ">>", ">", "<"];
        // Real operators are replaced with this private-use marker plus an index
        // into `operatorMarks` before tokenizing. Tokenizing dequotes text, so a
        // quoted '>' ends up as the plain token ">" and would otherwise be
        // mistaken for a redirect. The marker can't come from user input.
        const OP_MARK = "\uE100";
        const operatorMarks = [];
        const masked = this.maskQuotes(command);

        // Walk the string once, copying it through unchanged EXCEPT that
        // every unquoted/unescaped redirect operator (per `masked`) gets
        // padded with a space on each side. This turns an operator that's
        // jammed up against neighboring text (e.g. "hi>out" or ">a") into
        // its own whitespace-delimited word, so the tokenizer below - which
        // otherwise has no idea "<"/">" are special - naturally splits it
        // out as a separate token wherever it appears in the command, not
        // just at the very end.
        let spaced = "";
        for (let i = 0; i < command.length; ) {
            const op = OPERATORS.find(candidate => masked.startsWith(candidate, i));
            if (op) {
                operatorMarks.push(op);
                spaced += ` ${OP_MARK}${operatorMarks.length - 1} `;
                i += op.length;
            } else {
                spaced += command[i];
                i++;
            }
        }

        const tokens = this.tokenize(spaced);
        const redirects = [];
        const remaining = [];
        let syntaxError = null;
        const operatorAt = (index) => {
            const token = tokens[index];
            if (token === undefined || !token.startsWith(OP_MARK)) return null;
            const markIndex = Number(token.slice(OP_MARK.length));
            return Number.isInteger(markIndex) ? operatorMarks[markIndex] : null;
        };

        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            const markIndex = token.startsWith(OP_MARK) ? Number(token.slice(OP_MARK.length)) : NaN;
            if (Number.isInteger(markIndex)) {
                // A redirect operator must be followed by the file it
                // points at. If the line ends there (`echo hi >`), or
                // another operator follows (`echo a > > f`), that is a
                // syntax error, named the way bash names it.
                const nextOperator = operatorAt(i + 1);
                if (tokens[i + 1] === undefined || nextOperator !== null) {
                    syntaxError = syntaxError ?? (nextOperator ?? "newline");
                    continue;
                }
                redirects.push({ operator: operatorMarks[markIndex], target: tokens[i + 1] });
                i++; // consume the target too, it's not a plain argument
                continue;
            }
            remaining.push(token);
        }

        return {
            // undefined when the line is only redirects (`> file`)
            cmd: remaining[0],
            args: remaining.slice(1),
            redirects,
            // null, or the token bash would complain about
            syntaxError
        };
    },

    /**
     * The value of a variable by name, or undefined if it isn't set.
     * RANDOM is special, as in bash: a new random number (0-32767) each
     * time it is used.
     * @param {string} name
     * @returns {string|undefined}
     */
    variableValue(name) {
        if (name === "RANDOM") {
            return String(Math.floor(Math.random() * 32768));
        }
        return Object.prototype.hasOwnProperty.call(this.env, name) ? this.env[name] : undefined;
    },

    /**
     * The value of one of the shell's special parameters, as typed at the
     * prompt, or undefined if it is not set:
     *   $$      this shell's process number (a made-up one, fixed for the tab)
     *   $?      the exit status of the last command
     *   $#      how many arguments there are - none at the prompt, so 0
     *   $0      the shell's name, "bash"
     *   $1...   the arguments - none at the prompt, so not set
     *   $@ $*   all the arguments - none, so empty
     *   $!      the last background job - there are none, so not set
     * @param {string} name - The character(s) after the "$".
     * @returns {string|undefined}
     */
    specialParameter(name) {
        switch (name) {
            case "$":
                if (this._shellPid === undefined) {
                    this._shellPid = 1000 + Math.floor(Math.random() * 30000);
                }
                return String(this._shellPid);
            case "?": return String(this.lastExitCode ?? 0);
            case "#": return "0";
            case "0": return "bash";
            case "@":
            case "*": return "";
            default: return undefined; // $!, and $1, $2... - not set at the prompt
        }
    },

    /**
     * Given the index just after a "${", finds its closing "}" - skipping
     * over any "${...}" nested inside it, as in ${A:-${B}}.
     * @returns {number|null} The index of the "}", or null if there is none.
     */
    matchBraceParameterClose(str, start) {
        let depth = 0;
        for (let i = start; i < str.length; i++) {
            if (str[i] === "\\") { i++; continue; }
            if (str[i] === "$" && str[i + 1] === "{") { depth++; i++; continue; }
            if (str[i] === "}") {
                if (depth === 0) return i;
                depth--;
            }
        }
        return null;
    },

    /**
     * Expands what is inside "${...}". Supported, as in bash:
     *
     *   ${NAME}            the value
     *   ${#NAME}           its length, in characters
     *   ${NAME:-word}      the value, or word if NAME is unset or empty
     *   ${NAME:=word}      the same, and also sets NAME to word
     *   ${NAME:+word}      word if NAME is set and not empty, otherwise nothing
     *   ${NAME:?message}   the value, or stop with message if unset or empty
     *   ${NAME:offset}     the value from that character on
     *   ${NAME:offset:len} len characters from there (a negative offset, written
     *                      with a space - ${NAME: -3} - counts from the end)
     *
     * Without the colon (${NAME-word} and so on) "empty" counts as set, and
     * only a truly unset variable gets the word. NAME may also be one of the
     * special parameters (${?}, ${#}, ${1}...). The word is only expanded if
     * it is used, so ${X:-$(cmd)} runs cmd only when X is empty.
     *
     * Anything else - including bash forms this shell doesn't have, such as
     * ${NAME/a/b} - stops the command with "bad substitution", rather than
     * quietly printing the text as it was typed.
     *
     * @param {string} body - The text between "${" and "}".
     * @returns {Promise<string>} The text to put in its place.
     * @throws {ShellExpansionError} For ${NAME:?...} and bad substitutions.
     */
    async expandBraceParameter(body) {
        const bad = () => new ShellExpansionError(`\${${body}}: bad substitution`);
        const protect = (text) => this.protectExpansionChars(text);
        const isVariable = (name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
        const valueOf = (name) => (isVariable(name) ? this.variableValue(name) : this.specialParameter(name));

        // ${#NAME}: length (but ${#} on its own is the special parameter #)
        if (body.length > 1 && body.startsWith("#")) {
            const name = body.slice(1);
            if (!isVariable(name) && !/^(?:[0-9]+|[$?#!@*])$/.test(name)) throw bad();
            return String(Array.from(valueOf(name) ?? "").length);
        }

        const head = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[$?#!@*])/.exec(body);
        if (!head) throw bad();
        const name = head[0];
        const rest = body.slice(name.length);
        // Multi-digit positional parameters (${10}) - none at the prompt
        const value = /^[0-9]{2,}$/.test(name) ? undefined : valueOf(name);

        if (rest === "") {
            return protect(value ?? "");
        }

        // ${NAME:-word} ${NAME-word} and the other three operators
        const operator = /^(:?)([-=+?])/.exec(rest);
        if (operator) {
            const colon = operator[1] === ":";
            const word = rest.slice(operator[0].length);
            const missing = value === undefined || (colon && value === "");
            const expandWord = () => this.expandAll(word);
            switch (operator[2]) {
                case "-":
                    return missing ? await expandWord() : protect(value);
                case "+":
                    return missing ? "" : await expandWord();
                case "=": {
                    if (!missing) return protect(value);
                    if (!isVariable(name)) {
                        throw new ShellExpansionError(`$${name}: cannot assign in this way`);
                    }
                    const assigned = this.restoreGlobChars(this.dequoteAssignmentValue(await expandWord()));
                    this.env[name] = assigned;
                    return protect(assigned);
                }
                case "?": {
                    if (!missing) return protect(value);
                    const message = word === ""
                        ? (value === undefined ? "parameter not set" : "parameter null or not set")
                        : this.restoreGlobChars(this.dequoteAssignmentValue(await expandWord()));
                    throw new ShellExpansionError(`${name}: ${message}`);
                }
            }
        }

        // ${NAME:offset} and ${NAME:offset:length}
        const substring = /^:[ \t]*(-?\d+)(?::[ \t]*(-?\d+))?$/.exec(rest);
        if (substring) {
            const characters = Array.from(value ?? "");
            let start = parseInt(substring[1], 10);
            if (start < 0) start = Math.max(0, characters.length + start);
            start = Math.min(start, characters.length);
            let end = characters.length;
            if (substring[2] !== undefined) {
                const length = parseInt(substring[2], 10);
                end = length < 0 ? characters.length + length : start + length;
                if (end < start) {
                    throw new ShellExpansionError(`${substring[2]}: substring expression < 0`);
                }
            }
            return protect(characters.slice(start, end).join(""));
        }

        throw bad();
    },

    /**
     * Tilde expansion: an unquoted "~" at the start of a word, standing
     * alone or followed by "/", is replaced by the home directory - so
     * `echo ~` prints /home/guest and `ls ~/docs` lists that folder, as
     * in a real shell. (Commands that take a path already understood a
     * leading "~" themselves; this makes it work everywhere, including
     * for commands like echo that never look at the filesystem.)
     *
     * Left alone: a "~" inside quotes, one escaped with a backslash, one
     * in the middle of a word ("notes.txt~", "a~b"), and "~name" forms.
     *
     * Runs before $-expansion, as in bash, so a "~" that comes out of a
     * variable is not expanded.
     * @param {string} text - One command (or assignment value), unexpanded.
     * @returns {string}
     */
    expandTilde(text) {
        if (!text.includes("~")) {
            return text;
        }
        const home = typeof this.env.HOME === "string" && this.env.HOME !== "" ? this.env.HOME : HOME;
        // The home path is a value, not syntax: shield any character in
        // it that later parsing stages would otherwise act on.
        const replacement = this.protectExpansionChars(home);
        const WORD_BREAK = " \t\n|<>(";   // a "~" right after one of these starts a word
        const AFTER_OK = " \t\n/|<>);&";  // ...and must be followed by one of these, or the end

        let result = "";
        let inSingle = false;
        let inDouble = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (!inSingle && ch === "\\" && i + 1 < text.length) {
                result += ch + text[i + 1]; // an escaped character is never special
                i++;
                continue;
            }
            if (inSingle) {
                if (ch === "'") inSingle = false;
                result += ch;
                continue;
            }
            if (inDouble) {
                if (ch === '"') inDouble = false;
                result += ch;
                continue;
            }
            if (ch === "'") { inSingle = true; result += ch; continue; }
            if (ch === '"') { inDouble = true; result += ch; continue; }

            if (ch === "~") {
                const startsWord = i === 0 || WORD_BREAK.includes(text[i - 1]);
                const endsCleanly = i + 1 >= text.length || AFTER_OK.includes(text[i + 1]);
                if (startsWord && endsCleanly) {
                    result += replacement;
                    continue;
                }
            }
            result += ch;
        }
        return result;
    },

    // Expands backslash escapes the way bash's $'...' (ANSI-C quoting) does:
    // \n -> newline, \t -> tab, etc. Unrecognized escapes are left as-is.
    expandAnsiCEscapes(str) {
        const map = {
            n: "\n", t: "\t", r: "\r", "\\": "\\",
            "'": "'", '"': '"', "0": "\0",
            a: "\x07", b: "\b", f: "\f", v: "\v"
        };
        let result = "";
        for (let i = 0; i < str.length; i++) {
            if (str[i] === "\\" && i + 1 < str.length && map[str[i + 1]] !== undefined) {
                result += map[str[i + 1]];
                i++;
            } else {
                result += str[i];
            }
        }
        return result;
    },

    /**
     * Reverses two separate placeholder substitutions, both swapped back
     * to their real characters at the same point: a quoted or
     * backslash-escaped "*"/"?" that tokenize() protected from wildcard
     * expansion (see the comment there), and every character
     * protectExpansionChars() protected within an expanded value (see the
     * comment on expandAll() above) so it couldn't be mistaken for real
     * syntax by tokenize()/splitTopLevel()/splitAndOr()/parseCommand() in
     * between. Called on the command name and every argument right after
     * wildcard expansion has had its chance to run, so a command actually
     * receives the literal characters it was given (e.g. find's own
     * -name matching, a filename to create, or a value that happens to
     * contain a quote or pipe character) rather than any placeholder.
     * @param {string} str
     * @returns {string}
     */
    restoreGlobChars(str) {
        return str
            .replace(new RegExp(GLOB_STAR_PLACEHOLDER, "g"), "*")
            .replace(new RegExp(GLOB_QUESTION_PLACEHOLDER, "g"), "?")
            .replace(new RegExp(OPAQUE_DQUOTE_PLACEHOLDER, "g"), '"')
            .replace(new RegExp(OPAQUE_SQUOTE_PLACEHOLDER, "g"), "'")
            .replace(new RegExp(OPAQUE_BACKSLASH_PLACEHOLDER, "g"), "\\")
            .replace(new RegExp(OPAQUE_DOLLAR_PLACEHOLDER, "g"), "$")
            .replace(new RegExp(OPAQUE_SEMICOLON_PLACEHOLDER, "g"), ";")
            .replace(new RegExp(OPAQUE_PIPE_PLACEHOLDER, "g"), "|")
            .replace(new RegExp(OPAQUE_AMP_PLACEHOLDER, "g"), "&")
            .replace(new RegExp(OPAQUE_GT_PLACEHOLDER, "g"), ">")
            .replace(new RegExp(OPAQUE_LT_PLACEHOLDER, "g"), "<");
    },


    /**
     * Splits a command line into individual argument tokens, honoring
     * single quotes (literal, no escapes at all), double quotes (mostly
     * literal, but "\" still escapes $ ` " \ and newline), bash-style
     * $'...' ANSI-C quoting (which expands backslash escapes like \n),
     * and backslash-escaping outside quotes (escapes any next character,
     * e.g. `a\ b` is one token "a b", `a\;b` is one token "a;b"). This
     * mirrors bash's actual escaping rules rather than treating "\" as an
     * ordinary character - without it, something like `echo "a\";b"`
     * would see the `\"` as closing the quote early instead of as an
     * escaped literal `"`, corrupting both this token and (via
     * splitTopLevel, which uses the same rules) how the line gets split
     * on `;`/`|` in the first place.
     * Whitespace outside quotes separates tokens.
     * @param {string} command - Raw command text.
     * @returns {string[]} Array of parsed tokens (command name + args combined).
     */
    tokenize(command) {
        const parts = [];
        let current = "";
        let inSingle = false;
        let inDouble = false;
        let hasToken = false; // tracks whether `current` holds a token-in-progress (handles "")

        // A "*" or "?" that came from inside quotes or via backslash-
        // escape is real, literal text - not a wildcard - so it's
        // substituted with an inert placeholder here and swapped back to
        // the real character right before a command actually receives
        // the argument (see restoreGlobChars() in execute.js). Without
        // this, something like `find . -name "*.txt"` can't tell its
        // quoted "*" apart from an unquoted one, and ends up having it
        // expanded against real filenames before find.js ever sees it -
        // exactly backwards from what quoting a glob pattern is for.
        const protectGlob = (ch) =>
            ch === "*" ? GLOB_STAR_PLACEHOLDER : ch === "?" ? GLOB_QUESTION_PLACEHOLDER : ch;

        for (let i = 0; i < command.length; i++) {
            const ch = command[i];

            if (inSingle) {
                if (ch === "'") {
                    inSingle = false;
                } else {
                    current += protectGlob(ch);
                }
                continue;
            }

            // Backslash escaping (bash rules): outside quotes, "\" escapes
            // ANY next character. Inside double quotes, it only escapes
            // $ ` " \ and newline - anything else is left as a literal
            // backslash and falls through to the plain double-quote
            // handling below. Single quotes (handled above) never escape.
            if (ch === "\\" && i + 1 < command.length) {
                const next = command[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    current += protectGlob(next);
                    hasToken = true;
                    i++;
                    continue;
                }
            }

            if (inDouble) {
                if (ch === '"') {
                    inDouble = false;
                } else {
                    current += protectGlob(ch);
                }
                continue;
            }
            // $'...' ANSI-C quoting: backslash escapes (\n, \t, ...) become
            // real characters, e.g. echo $'line1\nline2'
            if (ch === "$" && command[i + 1] === "'") {
                hasToken = true;
                let j = i + 2;
                let raw = "";
                while (j < command.length && command[j] !== "'") {
                    if (command[j] === "\\" && j + 1 < command.length) {
                        raw += command[j] + command[j + 1];
                        j += 2;
                    } else {
                        raw += command[j];
                        j++;
                    }
                }
                current += this.expandAnsiCEscapes(raw)
                    .replace(/\*/g, GLOB_STAR_PLACEHOLDER)
                    .replace(/\?/g, GLOB_QUESTION_PLACEHOLDER);
                i = j;
                continue;
            }
            if (ch === "'") {
                inSingle = true;
                hasToken = true;
                continue;
            }
            if (ch === '"') {
                inDouble = true;
                hasToken = true;
                continue;
            }
            if (/\s/.test(ch)) {
                if (hasToken) {
                    parts.push(current);
                    current = "";
                    hasToken = false;
                }
                continue;
            }
            current += ch;
            hasToken = true;
        }

        if (hasToken) {
            parts.push(current);
        }
        return parts;
    },

    /**
     * Swaps every character in `str` that's syntactically significant to
     * something downstream of expansion (see the block comment on the
     * OPAQUE_*_PLACEHOLDER constants in constants.js for the full list and
     * why) for its inert placeholder. Used by expandAll() below on every
     * value it splices in - a variable's stored value, or a command
     * substitution's captured stdout - so none of THOSE characters can
     * ever be mistaken for real, user-typed syntax by tokenize(),
     * splitTopLevel()/splitAndOr(), or parseCommand()'s redirect-operator
     * detection.
     * @param {string} str
     * @returns {string}
     */
    protectExpansionChars(str) {
        let result = "";
        for (const ch of str) {
            switch (ch) {
                case '"': result += OPAQUE_DQUOTE_PLACEHOLDER; break;
                case "'": result += OPAQUE_SQUOTE_PLACEHOLDER; break;
                case "\\": result += OPAQUE_BACKSLASH_PLACEHOLDER; break;
                case "$": result += OPAQUE_DOLLAR_PLACEHOLDER; break;
                case ";": result += OPAQUE_SEMICOLON_PLACEHOLDER; break;
                case "|": result += OPAQUE_PIPE_PLACEHOLDER; break;
                case "&": result += OPAQUE_AMP_PLACEHOLDER; break;
                case ">": result += OPAQUE_GT_PLACEHOLDER; break;
                case "<": result += OPAQUE_LT_PLACEHOLDER; break;
                default: result += ch;
            }
        }
        return result;
    },

    /**
     * The single, unified pass that resolves every `$`-expansion in a raw
     * command-line string - `$?`, `$((arithmetic))`, `$(command
     * substitution)`, and `$VAR`/`${VAR}` - by walking `input` exactly
     * ONCE. This replaces what used to be three separate sequential
     * text-substitution passes (expandVariables(), expandArithmetic(),
     * expandCommandSubstitution()), each scanning the PREVIOUS pass's
     * OUTPUT - which mattered, because that meant a stored value that
     * happened to contain shell-syntax-looking characters got treated as
     * REAL, live syntax the second time around: effectively an
     * unintentional "eval" of arbitrary stored data. For example
     * `x='$(rm -rf /)'; echo $x` would ACTUALLY RUN `rm -rf /`, because
     * expandVariables (pass 1) spliced the literal text "$(rm -rf /)"
     * into the line as plain text, and expandCommandSubstitution (pass 2,
     * scanning that ALREADY-substituted text with no way to tell where it
     * came from) found what looked like an ordinary, freshly-typed
     * command substitution. The same flaw let a stray quote character in
     * a value corrupt later tokenizing, and let a stray `|`/`>` in a
     * value get mistaken for a real pipe/redirect.
     *
     * Scanning the ORIGINAL text exactly once fixes the root cause: this
     * loop only ever advances over ORIGINAL input positions, so whatever
     * it splices into `result` for a resolved construct is never
     * revisited by the loop itself. But every OTHER stage downstream of
     * this function (tokenize(), splitTopLevel()/splitAndOr(),
     * parseCommand()'s redirect-operator detection) still walks the
     * fully-expanded RESULT text independently - so a value's characters
     * are protected (see protectExpansionChars() above) before being
     * spliced in, specifically so those later stages see only inert
     * placeholder text where a value's quotes/operators would otherwise
     * have been. restoreGlobChars() - already called on every command
     * name/argument right before a command actually runs, alongside its
     * existing job of un-protecting quoted glob characters - swaps the
     * real characters back in at the very end. A LITERAL quote/pipe/etc.
     * the user actually typed, by contrast, never passes through
     * protectExpansionChars() at all, so it's completely unaffected.
     *
     * Quote handling matches the three replaced functions exactly: single
     * quotes suppress ALL expansion (`echo '$HOME'` -> literal "$HOME"),
     * double quotes still allow expansion (`echo "$HOME"` -> the value),
     * and a backslash-escaped `$` (outside single quotes) is left alone.
     * `$((...))`'s inner expression, and a `$(...)`'s inner command text,
     * are each recursively run back through this SAME function before
     * being evaluated/executed - so nested expansions inside either one
     * (`$(( $(echo 3) + 1 ))`, `$(echo $HOME)`) now resolve correctly too,
     * rather than only being resolvable at the top level.
     * @param {string} input
     * @returns {Promise<string>}
     */
    async expandAll(input) {
        let result = "";
        let inSingle = false;
        let inDouble = false;

        for (let i = 0; i < input.length; i++) {
            const ch = input[i];

            if (!inSingle && ch === "\\" && i + 1 < input.length) {
                const next = input[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    result += ch + next;
                    i++;
                    continue;
                }
            }

            if (ch === "'" && !inDouble) {
                inSingle = !inSingle;
                result += ch;
                continue;
            }
            if (ch === '"' && !inSingle) {
                inDouble = !inDouble;
                result += ch;
                continue;
            }

            if (inSingle) {
                // No expansion at all inside single quotes - copy through as-is
                result += ch;
                continue;
            }

            if (ch === "$" && input[i + 1] === "?") {
                result += String(this.lastExitCode ?? 0);
                i++; // skip the "?"
                continue;
            }

            if (ch === "$" && input[i + 1] === "(") {
                if (input[i + 2] === "(") {
                    // $((...)) arithmetic expansion.
                    const end = this.matchArithmeticClose(input, i + 3);
                    if (end !== null) {
                        const innerRaw = input.slice(i + 3, end - 2);
                        const innerExpanded = await this.expandAll(innerRaw);
                        let value;
                        try {
                            value = this.evaluateArithmetic(innerExpanded);
                        } catch (err) {
                            // A bad expression is an error the user needs
                            // to see (division by zero, a typo...), not a
                            // silent 0. execute() catches this, prints it
                            // and skips the command - see
                            // ShellExpansionError in core.js.
                            throw new ShellExpansionError(`${innerRaw.trim()}: ${err.message}`);
                        }
                        result += String(value); // a number - never needs protecting
                        i = end - 1;
                        continue;
                    }
                    // Unbalanced - bash commits to arithmetic syntax as soon
                    // as it sees "$((" and would report this as a syntax
                    // error rather than falling back to command
                    // substitution; closest tolerable behavior here is to
                    // just leave the "$" (and everything else) as literal
                    // text, same as an unmatched quote is left as literal
                    // text elsewhere in this file.
                } else {
                    // $(...) command substitution.
                    const end = this.matchSubstitutionClose(input, i + 2);
                    if (end !== null) {
                        const innerRaw = input.slice(i + 2, end - 1);
                        const captured = await this.runCaptured(innerRaw);
                        // Only stdout is substituted into the string -
                        // stderr from the inner command is NEVER part of
                        // $(...)'s value, in bash or here. Real bash still
                        // lets that stderr reach the terminal directly
                        // (e.g. `echo $(cmd 2>&1 1>/dev/null)` captures
                        // nothing but still prints cmd's stderr to the
                        // screen), so it's written out immediately as each
                        // substitution runs, rather than being silently
                        // dropped.
                        if (captured.stderr) {
                            for (const line of captured.stderr.split(/\r?\n/)) {
                                if (line) this.write(this.formatErrorLine(line));
                            }
                        }
                        // bash strips trailing newlines from $(...) output,
                        // but keeps internal newlines intact
                        const text = (captured.stdout ?? "").replace(/\r?\n+$/, "");
                        result += this.protectExpansionChars(text);
                        i = end - 1;
                        continue;
                    }
                    // Unbalanced - leave as literal, same reasoning.
                }
            }

            // ${...}: a variable, plus the common bash forms of it - see
            // expandBraceParameter() below.
            if (ch === "$" && input[i + 1] === "{") {
                const closeIndex = this.matchBraceParameterClose(input, i + 2);
                if (closeIndex !== null) {
                    result += await this.expandBraceParameter(input.slice(i + 2, closeIndex));
                    i = closeIndex;
                    continue;
                }
                // No closing "}" at all - left as literal text
            }

            // The shell's special parameters: $$ $# $0 $! $1-$9 $@ $*
            // (In a script, sh.js has already put in the script's own $0,
            // $1..., $# and $@ before this runs; these are the values at
            // the prompt, where there are no arguments.)
            if (ch === "$" && /[$#!@*0-9]/.test(input[i + 1] ?? "")) {
                result += this.protectExpansionChars(this.specialParameter(input[i + 1]) ?? "");
                i++;
                continue;
            }

            if (ch === "$") {
                const nameMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(input.slice(i + 1));
                if (nameMatch) {
                    result += this.protectExpansionChars(this.variableValue(nameMatch[0]) ?? "");
                    i += nameMatch[0].length; // the leading "$" itself is consumed by the loop's own i++
                    continue;
                }
            }

            result += ch;
        }

        return result;
    },

    /**
     * Finds the first `$(...)` command-substitution pattern in `str`
     * starting at index `from`, correctly matching nested parentheses.
     * Distinguishes `$((...))` arithmetic expansion (skipped, not a command
     * substitution) from a genuine `$(...)` command substitution.
     *
     * Quote/escape-aware, matching real bash: a `$(` inside single quotes
     * is never a substitution (single quotes suppress ALL expansion, e.g.
     * `echo '$(echo PWN)'` prints the literal text), a `$(` inside double
     * quotes still IS a substitution (double quotes only suppress word
     * splitting/globbing, not substitution), and a backslash-escaped `\$(`
     * (outside single quotes) is left alone entirely, same as `\$` is for
     * plain variable expansion.
     * @returns {{start:number, end:number, inner:string}|null} Position info
     *   and the inner command text, or null if none/unbalanced.
     */
    findCommandSubstitution(str, from = 0) {
        let inSingle = false;
        let inDouble = false;

        for (let i = from; i < str.length; i++) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    i++; // an escaped "$" can't start a substitution
                    continue;
                }
            }

            if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
            if (ch === '"' && !inSingle) { inDouble = !inDouble; continue; }

            if (inSingle) continue; // single quotes suppress substitution entirely

            if (ch === "$" && str[i + 1] === "(") {
                if (str[i + 2] === "(") {
                    // "$((" - arithmetic expansion, not command substitution.
                    // Skip past it and keep looking (this function only
                    // ever runs on still-RAW, unexpanded text - via
                    // wordEnd() above, for finding a prefix assignment's
                    // word boundary before anything has been resolved yet -
                    // so a "$((" here is genuinely arithmetic syntax, not a
                    // stray case to guard against).
                    continue;
                }
                const end = this.matchSubstitutionClose(str, i + 2);
                if (end === null) return null; // unbalanced - leave as-is
                return { start: i, end, inner: str.slice(i + 2, end - 1) };
            }
        }

        return null;
    },

    /**
     * Given the index right after a `$(`'s opening paren, scans forward to
     * find the index just past its matching closing paren - counting depth
     * for nested parens, but (quote-aware, like findCommandSubstitution
     * itself) ignoring parens and escapes that fall inside a nested quoted
     * section, so e.g. `$(echo "(hi)")` isn't miscounted as unbalanced.
     * @returns {number|null} Index just past the matching ")", or null if
     *   the parens never balance out.
     */
    matchSubstitutionClose(str, start) {
        let depth = 1;
        let inSingle = false;
        let inDouble = false;
        let i = start;

        for (; i < str.length && depth > 0; i++) {
            const ch = str[i];

            if (!inSingle && ch === "\\" && i + 1 < str.length) {
                const next = str[i + 1];
                if (!inDouble || "$`\"\\\n".includes(next)) {
                    i++;
                    continue;
                }
            }

            if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
            if (ch === '"' && !inSingle) { inDouble = !inDouble; continue; }
            if (inSingle || inDouble) continue;

            if (ch === "(") depth++;
            else if (ch === ")") depth--;
        }

        return depth === 0 ? i : null;
    },

    /**
     * If the first word of `input` matches a defined alias, substitutes it
     * with the alias's expansion (e.g. "ll" -> "ls -la"). Only the first
     * word is checked/replaced, matching simple shell alias semantics.
     */
    expandAlias(input) {
        const parts = input.trim().split(/\s+/);
        if (!parts.length)
            return input;
        if (this.aliases[parts[0]]) {
            parts[0] = this.aliases[parts[0]];
            return parts.join(" ");
        }
        return input;
    }

});
