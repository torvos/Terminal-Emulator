/**
 * `which` command.
 * Reports the /bin path a given command name resolves to, if it's a
 * registered command (every command is virtually "installed" in /bin
 * by bootstrap.js's createVirtualBin).
 */
registerCommand("which", {
    name: "Locate a command.",
    synopsis : "which [OPTIONS] COMMAND",
    description: "is a utility used to locate the full file path of an executable binary that runs when you type a command into your terminal.",
    options: [
        "-a.   display all matching commands"
    ],
    examples: [
        "which ls",
        "which -a cd"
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
        const parsed = terminal.parseFlags(args, {a: false, all: false});
        // (-a, "show every match", is accepted; each command exists in
        // exactly one place here, so it changes nothing.)
        // The names to look up: the arguments, or - with none - whatever
        // was piped in (`echo ls | which`). Each one is answered: the path
        // of every command found, "NAME: not found" for every one that
        // isn't, and a failing exit status if any was missing.
        let names = parsed.args;
        if (names.length === 0 && stdin !== undefined && stdin !== null) {
            names = stdin.split(/\s+/).filter(Boolean);
        }
        if (names.length === 0) {
            return {
                stdout: "",
                stderr: "which: missing operand",
                exitCode: EXIT_FAILURE
            };
        }

        const found = [];
        const missing = [];
        for (const name of names) {
            const path = `/bin/${name}`;
            if (!name.includes("/") && terminal.fs.get(path)) {
                found.push(path);
            } else {
                missing.push(`${name}: not found`);
            }
        }
        return {
            stdout: found.join("\n"),
            stderr: missing.join("\n"),
            exitCode: missing.length ? EXIT_FAILURE : EXIT_SUCCESS
        };
    }
});
