/**
 * `reset` command.
 * Erases everything the site has saved (files and settings) and reloads the page. The work is done by resetSession() in js/terminal/core.js. A plain `reset` typed at the prompt is intercepted earlier, in input.js's handleEnter; this handler covers --help and every other way of reaching the command.
 */
registerCommand("reset", {
    name: "Reset the terminal state.",
    synopsis : "reset",
    description: "reinitializes the terminal back to its default, working state",
    options: [],
    examples: [
        "reset"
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
        // `reset` takes no options. Anything extra (`reset --hard`,
        // `reset now`) is refused rather than guessed at - this command
        // deletes every saved file, so it should only ever run when the
        // line plainly says so.
        if (args.length > 0) {
            return {
                stdout: "",
                stderr: `reset: unexpected argument '${args[0]}' (type 'reset' on its own to erase all saved files and settings)`,
                exitCode: EXIT_FAILURE
            };
        }
        // Likewise only when someone is at the prompt to mean it - not
        // from inside a pipe, a redirect or $(...).
        if (terminal._pipeOutputConsumed) {
            return {
                stdout: "",
                stderr: "reset: no interactive terminal available",
                exitCode: EXIT_FAILURE
            };
        }
        // A plain `reset` typed at the prompt never gets this far: it is
        // handled in handleEnter() (input.js) before the line is even
        // recorded. This covers the other ways to reach it - through an
        // alias, after a `;`, from a script.
        terminal.resetSession();
        return {
            stdout: "",
            stderr: "",
            exitCode: EXIT_SUCCESS
        };
    }  
});