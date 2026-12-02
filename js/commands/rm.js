/**
 * `rm` command.
 * Removes a file, symlink, or (with -r) a directory and everything under
 * it. Refuses to remove directories without -r, and refuses to remove
 * "/" entirely regardless of flags. With -f, a missing target is treated
 * as success rather than an error (matches real `rm -f` semantics).
 */
registerCommand("rm", {
    name: "Remove files/directories.",
    synopsis : "rm [OPTIONS] FILE_OR_DIRECTORY",
    description: "is used to permanently delete files and directories from the filesystem.",
    // Tells the executor to persist the filesystem after this command
    // runs - see the `mutatesFilesystem` check in execute.js.
    mutatesFilesystem: true,
    options: [
        "-f    force the deletion of the files or directory.",
        "-r    apply permissions recursively to contents of a folder."
    ],
    examples: [
        "rm -rf /",
        "rm resume.md"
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
        const parsed = terminal.parseFlags(args,{f: false,r: false});
        const force = parsed.flags.has("f");
        const recursive = parsed.flags.has("r");
        const targets = parsed.args;

        if (targets.length === 0) {
            return {
                stdout: "",
                stderr: `rm: missing operand`,
                exitCode: EXIT_FAILURE
            };    
        }

        // Recursively deletes every descendant entry of `dir` before the
        // directory itself gets removed by the caller below.
        // Empties a directory, recursively, as far as permissions allow -
        // the way `rm -r` really behaves: it removes everything it is
        // allowed to and reports the rest.
        //   - going into a directory needs "r" (to see what is there)
        //     and "x" on it;
        //   - removing an entry from it also needs "w" on it.
        // Anything that can't be removed stays where it is, and so does
        // every directory above it, since a directory with something
        // still in it can't be removed either.
        // Returns the error messages (an empty list if everything went).
        function removeChildren(dir, path) {
            const fs = terminal.fs;
            if (!dir.children || Object.keys(dir.children).length === 0) {
                return [];
            }
            if (!fs.permits(dir, "r") || !fs.permits(dir, "x")) {
                return [`rm: cannot remove '${path}': Permission denied`];
            }
            const canRemoveEntries = fs.permits(dir, "w");

            const problems = [];
            let removedAny = false;
            for (const key of Object.keys(dir.children)) {
                const child = dir.children[key];
                const childPath = `${path.replace(/\/$/, "")}/${key}`;

                if (fs.isDirectory(child)) {
                    const inner = removeChildren(child, childPath);
                    if (inner.length > 0) {
                        problems.push(...inner);
                        continue; // not empty - it has to stay
                    }
                }
                if (!canRemoveEntries) {
                    problems.push(`rm: cannot remove '${childPath}': Permission denied`);
                    continue;
                }
                delete dir.children[key];
                removedAny = true;
            }
            if (removedAny) {
                dir.modified = Date.now();
            }
            return problems;
        }

        function removeOne(target) {
            if (target === ROOT) {
                return "rm: prohibited to use on '/'";
            }

            if (terminal.fs.isProtected(target, terminal.cwd)) {
                return `rm: cannot remove '${target}': Permission denied`;
            }

            const result = terminal.fs.getParent(target, terminal.cwd);

            if (!result || !result.parent.children[result.name]) {
                // File doesn't exist: an error normally, silently fine with -f
                if (force) {
                    return null;
                }
                return `rm: cannot remove '${target}': No such file or directory`;
            }

            const node = result.parent.children[result.name];
            // Removing an entry depends on the directory it is in ("w" and
            // "x" there), not on the entry's own mode - which is why a
            // read-only file in your own directory can still be deleted.
            const parentRefusal = terminal.fs.checkRemove(result.parent);
            const denied = `rm: cannot remove '${target}': Permission denied`;

            if (terminal.fs.isSymlink(node)) {
                if (parentRefusal) return denied;
                // Remove the link itself, not whatever it points to
                result.parent.modified = Date.now();
                delete result.parent.children[result.name];
                return null;
            }

            if (terminal.fs.isDirectory(node)) {
                if (!recursive) {
                    return `rm: cannot remove '${target}': Is a directory`;
                }
                // Empty it first. This happens even when the directory
                // itself can't be removed afterwards - as with `rm -rf ~`,
                // where everything in the home directory goes but the
                // directory stays, because /home isn't the visitor's.
                const problems = removeChildren(node, target);
                if (problems.length > 0) {
                    return problems.join("\n");
                }
                if (parentRefusal) return denied;
                result.parent.modified = Date.now();
                delete result.parent.children[result.name];
                return null;
            }

            if (parentRefusal) return denied;
            result.parent.modified = Date.now();
            delete result.parent.children[result.name];
            return null;
        }

        const errors = [];
        for (const target of targets) {
            const error = removeOne(target);
            if (error) {
                errors.push(error);
            }
        }

        return {
            stdout: "",
            stderr: errors.join("\n"),
            exitCode: errors.length ? EXIT_FAILURE : EXIT_SUCCESS
        };
    }
});
