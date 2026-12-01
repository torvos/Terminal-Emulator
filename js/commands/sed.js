/**
 * `sed` command.
 * A minimal stream-editor implementation supporting two script forms:
 *   - "s/pattern/replacement/[g]" - substitute (optionally with a leading
 *     line-number address, e.g. "4s/apple/orange/", and an optional
 *     alternate delimiter character in place of "/")
 *   - "p" - print matching lines (optionally address-restricted)
 * With -i, writes the result back into the source file instead of
 * printing it; with -n, suppresses the normal auto-print of the result.
 */
registerCommand("sed", {
    name: "Perform stream editing on text.",
    synopsis : "sed [OPTIONS] 'command' file_name",
    description: "is a powerful command-line tool used to parse, filter, and transform text line-by-line. It is most commonly used for finding and replacing text without opening the file.",
    options: [
        "-i    Modifies the original file directly.",
        "-n    Suppresses automatic printing of the pattern space."
    ],
    examples: [
        "sed 's/apple/orange/' fruits.txt",
        "sed 's/apple/orange/g' fruits.txt",
        "sed '4s/apple/orange/' fruits.txt",
        "sed -n '2p' fruits.txt"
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
        const parsed = terminal.parseFlags(args, {i: false, n: false});
        const inPlace = parsed.flags.has("i");
        const silent = parsed.flags.has("n");

        if (parsed.args.length === 0) {
            return {
                stdout: "",
                stderr: "sed: missing script",
                exitCode: EXIT_FAILURE
            };
        }

        const script = parsed.args[0];
        const target = parsed.args[1];
        let content = "";
        let node = null;

        if (target) {

            node = terminal.fs.get(target, terminal.cwd);
            if (!node) {
                return {
                    stdout: "",
                    stderr: `sed: ${target}: no such file`,
                    exitCode: EXIT_FAILURE
                };
            }

            if (terminal.fs.isProtected(target, terminal.cwd) && !terminal.fs.isDevice(node)) {
                return {
                    stdout: "",
                    stderr: `sed: ${target}: Permission denied`,
                    exitCode: EXIT_FAILURE
                };
            }

            if (terminal.fs.isDirectory(node)) {
                return {
                    stdout: "",
                    stderr: `sed: ${target}: is a directory`,
                    exitCode: EXIT_FAILURE
                };
            }

            node.accessed = Date.now();
            content = terminal.fs.readContent(node);

        } else {
            // No file given - operate on piped stdin instead
            if (stdin == null) {
                return {
                    stdout: "",
                    stderr: "sed: no input",
                    exitCode: EXIT_FAILURE
                };
            }
            content = stdin;
        }

        let lines = content.split(/\r?\n/);

        let address = null;
        let command = script;

        // Optional leading line-number address, e.g. "4s/.../.../ " -> address 4
        const addressMatch = command.match(/^(\d+)(.*)$/);

        if (addressMatch) {
            address = parseInt(addressMatch[1], 10);
            command = addressMatch[2];
        }

        // Parses "s<delim>pattern<delim>replacement<delim>flags" using
        // whatever character immediately follows "s" as the delimiter
        // (so both "s/a/b/" and "s#a#b#" work)
        const substitute = command.match(/^s(.)(.*?)\1(.*?)(?:\1([g]*))?$/);
                                        
        if (substitute) {

            const delimiter = substitute[1];
            const pattern = substitute[2];
            const replacement = substitute[3];
            const flags = substitute[4];

            const regexFlags = flags?.includes("g") ? "g" : "";

            // Check the expression is valid before doing anything with it
            try {
                new RegExp(pattern, regexFlags);
            } catch {
                return {
                    stdout: "",
                    stderr: "sed: invalid regular expression",
                    exitCode: EXIT_FAILURE
                };
            }

            // Apply the substitution to every line, unless a line-number
            // address restricts it to just one specific line. This goes
            // through regexReplaceLines() (js/terminal/core.js) rather
            // than calling replace() here, so that an expression that
            // would take forever is stopped instead of freezing the page.
            try {
                lines = await terminal.regexReplaceLines({
                    lines,
                    pattern,
                    flags: regexFlags,
                    replacement,
                    address
                });
            } catch (err) {
                if (err instanceof TerminalInterrupt) {
                    throw err; // Ctrl+C - not an error to report
                }
                return {
                    stdout: "",
                    stderr: `sed: ${err.message}`,
                    exitCode: EXIT_FAILURE
                };
            }

        }

        else if (command === "p") {
            // "p" command: print the addressed line(s) - or every line,
            // if no address was given - IN ADDITION to sed's normal
            // printing of every line. So, as in real sed:
            //   sed p        every line twice
            //   sed 2p       every line, with line 2 twice
            //   sed -n p     every line once  (-n turns off the normal printing)
            //   sed -n 2p    just line 2
            // An address past the end of the input matches nothing, so
            // `sed 5p` on three lines simply prints the three lines.
            //
            // Text ending in a newline splits into its lines plus one
            // empty piece after the last newline. That piece is not a
            // line, so it is set aside here (it would otherwise be
            // "printed" too, adding blank lines) and the final newline
            // is put back afterwards.
            const endsWithNewline = lines.length > 1 && lines[lines.length - 1] === "";
            const realLines = endsWithNewline ? lines.slice(0, -1) : lines;
            const output = [];
            realLines.forEach((line, index) => {
                const addressed = address === null || address === index + 1;
                if (!silent) {
                    output.push(line);
                }
                if (addressed) {
                    output.push(line);
                }
            });
            const printed = output.join("\n") + (endsWithNewline && output.length > 0 ? "\n" : "");

            if (inPlace && node) {
                const wrote = terminal.fs.writeContent(node, printed);
                if (!wrote) {
                    return {
                        stdout: "",
                        stderr: `sed: ${target}: No space left on device`,
                        exitCode: EXIT_FAILURE
                    };
                }
                terminal.fsDirty = true;
                return {
                    stdout: "",
                    stderr: "",
                    exitCode: EXIT_SUCCESS
                };
            }
            return {
                stdout: printed,
                stderr: "",
                exitCode: EXIT_SUCCESS
            };
        }
        else {
            // Anything else is a script form this minimal sed doesn't support
            return {
                stdout: "",
                stderr: `sed: unsupported script '${script}'`,
                exitCode: EXIT_FAILURE
            };

        }
        const output = lines.join("\n");

        if (inPlace && node) {
            // -i: write the transformed content back into the file instead of printing it
            const wrote = terminal.fs.writeContent(node, output);
            if (!wrote) {
                return {
                    stdout: "",
                    stderr: `sed: ${target}: No space left on device`,
                    exitCode: EXIT_FAILURE
                };
            }
            // Only -i actually touches the filesystem - plain `sed` just
            // transforms stdout, so this is set here rather than via a
            // blanket `mutatesFilesystem: true` on the command (which
            // would mark every ordinary sed call dirty too).
            terminal.fsDirty = true;
            return {
                stdout: "",
                stderr: "",
                exitCode: EXIT_SUCCESS
            };
        }

        return {
            stdout: silent ? "" : output,
            stderr: "",
            exitCode: EXIT_SUCCESS
        };
    }
});
