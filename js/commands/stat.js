/**
 * `stat` command.
 * Prints detailed metadata (type, size, mode, owner/group, timestamps)
 * for one or more files/directories. With -R, recurses into subdirectories
 * and prints an entry for every descendant too.
 */
registerCommand("stat", {
    name: "Display detailed file metadata.",
    synopsis : "stat [OPTIONS] [FILE_OR_DIRECTORY]",
    description: "is a built-in command-line utility used to display detailed metadata about files, directories, or filesystems.",
    options: [
        "-R    apply recursively to contents of a directory."
    ],
    examples: [
        "stat resume.md",
        "stat -R ~"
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
        const parsed = terminal.parseFlags(args, { R: false });
        const recursive = parsed.flags.has("R");
        args = parsed.args;

        let funcStdout = "";
        let funcStdoutSegments = [];
        let funcStderr = "";
        let funcExitCode = EXIT_SUCCESS;

        let text = "";

        if (args.length === 0) {
            funcStderr = "stat: missing operand";
            funcExitCode = EXIT_FAILURE;            
        }
        else{
            for (const target of args) {

                const node = terminal.fs.get(target, terminal.cwd);

                if (!node) {
                    funcStderr += `stat: no such file: ${target}\n`;
                    funcExitCode = EXIT_FAILURE;
                    continue;
                }
                // Note: unlike cat/wc/etc., stat is deliberately NOT
                // gated by isProtected() - showing that something exists
                // and its metadata (size/mode/owner/timestamps) is the
                // whole "you can see it's there" half of the /bin and
                // /dev design; it's reading actual CONTENT that's
                // restricted, same as ls/find/tree are already
                // unrestricted for these paths.

                // Appends a formatted metadata block for a single item to funcStdout
                function printStat(name, item) {
                    const rows = [
                        ["    File", name],
                        ["    Type", item.type],
                        ["    Size", terminal.fs.getDirectorySize(item)],
                        ["    Mode", item.mode],
                        ["   Owner", item.owner],
                        ["   Group", item.group],
                        [" Created", terminal.fs.formatDate(item.created)],
                        ["Modified", terminal.fs.formatDate(item.modified)],
                        ["Accessed", terminal.fs.formatDate(item.accessed)]
                    ];
                    for (const [label, value] of rows) {
                        funcStdout += `${label}: ${value}\n`;
                        funcStdoutSegments.push([
                            { text: `${label}: `, color: COLOR_LABEL },
                            { text: `${value}`, color: COLOR_STDOUT }
                        ]);
                    }
                    funcStdout += "\n";
                    funcStdoutSegments.push(undefined);
                }


                // Prints stat info for `item`, and (when recursive) walks
                // into every descendant, building up its full path as it goes.
                function walkStat(item, path) {

                    printStat(path, item);

                    if (recursive && terminal.fs.isDirectory(item) && item.children) {

                        // Going into a directory needs "r" (to list what is
                        // in it) and "x" (to reach it) - the same rule
                        // `ls -R`, `find` and `du` follow. A directory that
                        // doesn't allow it is reported and skipped; its own
                        // details (printed above) come from its parent, so
                        // they are still shown.
                        if (!terminal.fs.permits(item, "r") || !terminal.fs.permits(item, "x")) {
                            if (Object.keys(item.children).length > 0) {
                                funcStderr += `stat: cannot read directory '${path}': Permission denied\n`;
                                funcExitCode = EXIT_FAILURE;
                            }
                            return;
                        }

                        for (const [childName, childNode] of Object.entries(item.children)) {

                            walkStat(
                                childNode,
                                `${path}/${childName}`
                            );
                        }
                    }
                }


                walkStat(node, target);
            }
        }
        return {
            stdout: funcStdout.replace(/\r?\n$/, ""),
            stdoutSegments: funcStdoutSegments,
            stderr: funcStderr.replace(/\r?\n$/, ""),
            exitCode: funcExitCode
        };
    }
});
