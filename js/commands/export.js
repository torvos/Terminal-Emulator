/**
 * `export` command.
 * Sets or updates an environment variable given a "NAME=VALUE" argument.
 * Note: bare "NAME=VALUE" (without the export keyword) is actually handled
 * separately as a direct assignment in execute.js - this command exists for
 * explicit `export NAME=VALUE` invocations.
 */
registerCommand("export", {
    name: "Set or update environment variables.",
    synopsis : "export NAME=VALUE...",
    description: "Create or modify an environment variable that will be available to subsequently executed commands. A bare NAME=VALUE (without 'export') works the same way.",
    options: [],
    examples: [
        "export EDITOR=vim",
        "export PATH=/bin",
        "NAME=world",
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
                stderr: "export: missing operand",
                exitCode: EXIT_FAILURE
            };
        }

        // Each argument is NAME=VALUE (set it) or a bare NAME (in a real
        // shell: mark an existing variable for export; every variable
        // here already is, so there is nothing to do). A name must look
        // like a variable name - letters, digits and underscores, not
        // starting with a digit - or it is refused, as bash does, while
        // the other arguments are still applied.
        const errors = [];
        for (const assignment of args) {
            const eq = assignment.indexOf("=");
            const name = eq === -1 ? assignment : assignment.slice(0, eq);
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
                errors.push(`export: \`${assignment}': not a valid identifier`);
                continue;
            }
            if (eq !== -1) {
                terminal.env[name] = assignment.slice(eq + 1);
            }
        }

        return {
            stdout: "",
            stderr: errors.join("\n"),
            exitCode: errors.length ? EXIT_FAILURE : EXIT_SUCCESS
        };
    }
});
