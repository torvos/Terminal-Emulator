/**
 * `history` command.
 * Prints the shell's recorded command history, one numbered entry per
 * line (e.g. "  1  ls"), matching real `history`'s default output.
 */
registerCommand("history", {
    name: "Display command history",
    synopsis : "history [N] | history -c",
    description: "is a shell built-in utility that displays and manages a numbered list of previously executed commands. It helps you recall complex syntax, audit past actions, and re-run commands quickly without retyping them.",
    options: [
        "N     Show only the last N commands.",
        "-c    Clear the history."
    ],
    examples: [
        "history",
        "history 10",
        "history -c"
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
        // history -c : forget everything
        if (args.length === 1 && args[0] === "-c") {
            terminal.history = [];
            terminal.historyIndex = 0;
            return { stdout: "", stderr: "", exitCode: EXIT_SUCCESS };
        }

        // history N : only the last N entries (keeping their real numbers)
        let first = 0;
        if (args.length === 1 && /^\d+$/.test(args[0])) {
            first = Math.max(0, terminal.history.length - parseInt(args[0], 10));
        } else if (args.length > 0) {
            const problem = args.length > 1
                ? "too many arguments"
                : (args[0].startsWith("-") ? `${args[0]}: invalid option` : `${args[0]}: numeric argument required`);
            return {
                stdout: "",
                stderr: `history: ${problem} (usage: history [N] | history -c)`,
                exitCode: EXIT_FAILURE
            };
        }

        return {
            stdout: terminal.history
                .map((cmd, index) => `  ${index + 1}  ${cmd}`)
                .slice(first)
                .join("\n"),
            stderr: "",
            exitCode: EXIT_SUCCESS
        };
    }
});