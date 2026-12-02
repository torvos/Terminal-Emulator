/**
 * `exit` command.
 * Inside a script, stops that script - the rest of it does not run, and
 * the script's exit status is the given number (or that of the last
 * command, if none is given). See _scriptExit in js/commands/sh.js for
 * how the script runner notices.
 *
 * At the prompt there is nothing to exit to: this shell is the page, and
 * a page is not allowed to close its own browser tab. So it says so.
 */
registerCommand("exit", {
    name: "Leave the shell, or stop a script.",
    synopsis: "exit [STATUS]",
    description: "ends the script it is used in, with STATUS (a number from 0 to 255) as the script's exit status - or the status of the last command if none is given. Typed at the prompt it cannot close the terminal, because the terminal is this browser tab; close the tab to leave.",
    options: [],
    examples: [
        "exit",
        "exit 1"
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

        if (args.length > 1) {
            return { stdout: "", stderr: "exit: too many arguments", exitCode: EXIT_FAILURE };
        }
        let status = terminal.lastExitCode ?? EXIT_SUCCESS;
        if (args.length === 1) {
            if (!/^[-+]?\d+$/.test(args[0])) {
                return {
                    stdout: "",
                    stderr: `exit: ${args[0]}: numeric argument required`,
                    exitCode: EXIT_SYNTAX_ERROR
                };
            }
            // An exit status is one byte: 256 wraps to 0, -1 to 255
            status = ((parseInt(args[0], 10) % 256) + 256) % 256;
        }

        // In a script: ask the script runner to stop the script.
        if (terminal._scriptStack && terminal._scriptStack.length > 0) {
            terminal._scriptExit = { code: status };
            return { stdout: "", stderr: "", exitCode: status };
        }

        // At the prompt.
        return {
            stdout: "logout\nThis shell lives in your browser tab - close the tab to leave. Your files are saved.",
            stderr: "",
            exitCode: status
        };
    }
});
