/**
 * `unset` command.
 * Removes a variable from the shell's environment (terminal.env) by name.
 */
registerCommand("unset", {
    name: "Remove shell variables.",
    synopsis : "unset VARIABLE",
    description: "is a built-in shell utility used to completely remove variables and functions from the current shell's memory.",
    options: [],
    examples: [
        "unset PATH",
        "unset HOST",
        "unset A B C"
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
        if (args.length === 0) {
            return {
                stdout: "",
                stderr: "unset: not enough arguments (usage: unset NAME...)",
                exitCode: EXIT_FAILURE
            };
        }

        // Every name given is removed. As in a real shell, a name that
        // isn't set is not an error - the result is the same either way -
        // but a name that could never be a variable is.
        const errors = [];
        for (const name of args) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
                errors.push(`unset: \`${name}': not a valid identifier`);
                continue;
            }
            delete terminal.env[name];
        }
        return {
            stdout: "",
            stderr: errors.join("\n"),
            exitCode: errors.length ? EXIT_FAILURE : EXIT_SUCCESS
        };
    }
});
