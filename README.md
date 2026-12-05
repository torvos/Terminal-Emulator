# Terminal Emulator

A Unix-style terminal that runs entirely in the browser. It powers
[torvos.ca](https://torvos.ca), where it serves as a personal site: visitors
land at a shell prompt and explore the résumé, contact details and other
content by typing commands such as `ls`, `cat resume.md` or `help`.

There is no backend, no build step and no dependencies. It is plain HTML, CSS
and JavaScript served as static files, with the session saved in the visitor's
own browser.

## Features

- **A real shell pipeline.** Pipes (`|`), `&&` / `||` / `;`, redirection
  (`>`, `>>`, `<`, `2>`, `2>>`), quoting and escaping, globbing (`*`, `?`),
  brace expansion (`file{1,2}.txt`), variables (`$VAR`, `${VAR}`, `$?`),
  command substitution (`$(...)`) and arithmetic (`$((...))`).
- **85 commands**, each with `--help` and a `man` page.
- **A virtual filesystem** with directories, files, symlinks, protected system
  paths (`/bin`, `/dev`) and working device files (`/dev/null`, `/dev/zero`,
  `/dev/random`, `/dev/urandom`, `/dev/full`).
- **Real permissions.** Every file and directory has an owner and a mode, and
  commands obey them the way Unix does: `r` to read a file or list a
  directory, `w` to change a file or add and remove entries in a directory,
  `x` to run a script or enter a directory. The visitor is the user `guest`;
  `/` and `/home` belong to `root`.
- **Shell scripting** through `sh`: `if`/`elif`/`else`, `for` and `while`
  loops, `break`/`continue`, `exit`, positional parameters and `[ ]` tests
  (including `-e -f -d -r -w -x`).
- **A built-in text editor** (`edit <file>`): Ctrl+S saves, Ctrl+X saves and
  exits, Esc exits without saving (asking first if there are unsaved
  changes), and Tab indents.
- **Readline-style input**: history with the arrow keys and `!!` / `!N`, Tab
  completion for commands and paths (listing the choices when there are
  several), and Ctrl+A / E / U / K / W / L. Ctrl+C stops a running command,
  or copies when text is selected.
- **Aliases and environment variables**, including the site shortcuts
  `resume`, `about` and `contact`.
- **Links in the output are clickable**, and `open` opens them from the
  keyboard.
- **Persistent sessions.** The filesystem is saved to `localStorage` and
  restored on the next visit. Several open tabs work like several terminal
  windows on one computer: they share the files, while each tab keeps its
  own working directory, history, variables and aliases. `reset` returns
  everything to the defaults.
- **Self-repairing home.** If a visitor wipes out their home directory, it is
  put back automatically (with a remark).
- **Mobile support**, with on-screen buttons for the keys touch keyboards
  lack: Tab, Ctrl+C, and Save, Save & Exit and Esc in the editor.
- **Accessibility**: output is announced to screen readers, and the
  typewriter and scrolling animations switch off for visitors who have
  asked their system to reduce motion.
- **A plain version.** `plain.html` has the same content as ordinary HTML,
  for visitors without JavaScript, search engines and link previews.

## Commands

| Area | Commands |
| --- | --- |
| Navigation and files | `ls` `cd` `pwd` `tree` `find` `stat` `du` `df` `mkdir` `rmdir` `touch` `cp` `mv` `rm` `ln` `chmod` `basename` `dirname` |
| Viewing and editing | `cat` `head` `tail` `more` `less` `nl` `edit` `open` |
| Text processing | `grep` `sed` `sort` `uniq` `cut` `tr` `wc` `rev` `diff` `tee` `xargs` `seq` `expr` `echo` `printf` `base64` `md5sum` `sha256sum` |
| Shell and environment | `sh` `exit` `alias` `unalias` `export` `unset` `env` `printenv` `history` `which` `true` `false` `sleep` `clear` `reset` |
| System information | `whoami` `id` `hostname` `uname` `uptime` `date` `cal` `ps` `free` `kill` `neofetch` |
| Help | `help` `man` |
| Simulated (always refused for the guest user) | `curl` `wget` `ping` `dig` `nslookup` `whois` `nmap` `finger` `sudo` `login` |
| Fun | `cowsay` `fortune` `sl` |

The network and privilege commands never make real requests. They exist so
the terminal answers in character.

## Running it locally

Serve the project root with any static file server and open it in a browser:

```bash
python3 -m http.server
```

Then visit `http://localhost:8000`. Add `?quickboot` to the URL to skip the
boot animation.

### Linking to a file

`?run=` opens the site with a file already on screen, so you can send
someone straight to it without them needing to know any commands:

```
https://torvos.ca/?run=resume
https://torvos.ca/?run=cat%20contact.md
https://torvos.ca/?quickboot&run=more%20resume.md
```

Because anyone can make such a link, it may only *show one file*: `cat FILE`,
`more FILE`, or one of the shortcuts `resume`, `about` and `contact`. A
relative path is taken from the home directory. Anything else (another
command, options, a second file, or any character the shell treats
specially) is ignored, and the visitor is told so.

## Deploying

The live site is deployed with GitHub Pages straight from this repository;
`CNAME` sets the custom domain. `_config.yml` lists the files that are part
of the repository but not of the site (`README.md`, `LICENSE`, `test.html`,
`tests/` and `tools/`), so Pages leaves them out.

`index.html` sets a strict Content-Security-Policy: it only allows scripts,
styles, images and the background worker from the site itself, and nothing
inline. If you add something from elsewhere (a web font, an analytics script,
an image hosted on another site) it will be blocked until you allow it in
that policy; the browser console names what was refused.

## How it works

`index.html` loads every script with a plain `<script>` tag, in dependency
order. There are no modules and no bundler; the pieces share a small set of
globals.

```
index.html              Page shell, script load order and security policy
plain.html              Static copy of the content (generated - see below)
css/                    Terminal styling and animations; plain.css styles plain.html
js/
  constants.js          Version, colours, exit codes, storage keys, size limits, default aliases
  regex-worker.js       Runs sed's regular expressions in the background, so a runaway one can be stopped
  commands.js           Command registry (registerCommand) and shared input helper
  app.js                Entry point: creates the TerminalEngine and boots it
  commands/             One file per command
  filesystem/
    seed.js             Default filesystem tree, including the site's content
    fileapi.js          FileSystemAPI: path resolution, read/write, permissions, limits, save/restore
    nodes.js            Node constructors
    mode.js             Permission modes
    format.js           Formatting helpers
    devices.js          Handlers for the /dev files
  terminal/
    core.js             TerminalEngine: state, boot and welcome banner, persistence, flag parsing
    parser.js           Tokenising, quoting, expansions, redirect parsing, aliases
    arithmetic.js       Evaluator for $((...))
    execute.js          Pipeline: sequencing, pipes, redirects, command dispatch
    input.js            Keyboard handling, history, Tab completion
    render.js           Output, prompt, cursor, typewriter effect, pager
    editor.js           Full-screen editor
    bootstrap.js        Builds the virtual /bin and /dev
tools/
  build-plain.js        Generates plain.html from the content in seed.js
tests/                  Regression suite (see tests/README.md)
test.html               Browser test runner
_config.yml             GitHub Pages settings, including what not to publish
```

A typed line travels through the engine like this:

1. `input.js` collects keystrokes and, on Enter, handles history expansion
   and passes the line to `execute()`.
2. `parser.js` expands aliases, braces, `~` and every `$` expansion, then
   splits the line into statements, and-or lists and pipeline stages.
3. `execute.js` opens each stage's redirects, expands wildcards, looks the
   command up in `window.Commands` and runs it, feeding each stage's output
   to the next. File permissions are enforced while the command runs.
4. The command returns `{ stdout, stderr, exitCode }`, which `render.js`
   prints or the pipeline passes on.
5. If anything changed, `core.js` saves the settings and filesystem to
   `localStorage` (and this tab's own state to `sessionStorage`), which also
   tells any other open tabs to pick up the new files.

### Persistence and limits

The whole filesystem is stored as a single JSON string, so it is capped to
stay inside the browser's `localStorage` quota: 250,000 characters per file,
750,000 in total, 2,000 entries, 255 characters per name and 64 directory
levels. Saved data is validated when it is read back, and a corrupted save
falls back to the defaults instead of breaking the page. The limits are in
`js/constants.js`.

Files in `seed.js` that carry a `seedVersion` are refreshed for returning
visitors when that number is bumped, so content updates reach people who
already have a saved session without wiping the rest of their files.

Write each paragraph of a content file as one long line. The terminal wraps
long lines to fit the screen; a line break typed inside a paragraph is kept
as-is and leaves ragged short lines on a phone.

## Adding a command

1. Create `js/commands/<name>.js`:

   ```js
   registerCommand("hello", {
       name: "Print a greeting.",
       synopsis: "hello [NAME]",
       description: "Greets NAME, or the world if no name is given.",
       options: [],
       examples: ["hello Ada"],
       async execute(terminal, args, stdin) {
           return {
               stdout: `Hello, ${args[0] || "world"}!`,
               stderr: "",
               exitCode: EXIT_SUCCESS
           };
       }
   });
   ```

2. Add a matching `<script src="js/commands/hello.js"></script>` tag to both
   `index.html` and `test.html`.
3. Set `mutatesFilesystem: true` on the command if it changes files, so the
   filesystem is saved after it runs.
4. To list it in `help`, add it to `HELP_SECTIONS` in `js/commands/help.js`.

The metadata fields feed `man` and `--help`. Look files up through
`terminal.fs` (for example `terminal.fs.get()` and `terminal.fs.readContent()`)
and the visitor's permissions are checked for you; a refusal becomes
`hello: FILE: Permission denied` automatically.

## Making it your own

The engine is not tied to torvos.ca. To reuse it for your own site:

- Replace the content under `/home/guest` in `js/filesystem/seed.js`, then
  run `node tools/build-plain.js` to regenerate `plain.html` (the tests fail
  until you do).
- Change `HOSTNAME`, `DEFAULT_USER` and `DEFAULT_ALIASES` in `js/constants.js`.
- Edit the welcome banner in `js/terminal/core.js` and the `help` text
  in `js/commands/help.js`.
- Replace `torvos.ca` everywhere it is written out: the canonical link and
  link-preview tags in `index.html`, `robots.txt`, `sitemap.xml`, and
  `SITE_NAME` in `tools/build-plain.js`. Replace `og-image.png` (the picture
  shown in link previews) and the favicons, update the page title and
  description in `index.html`, and replace or remove `CNAME`.

## Tests

The suite boots the real app and drives it through the actual command
pipeline. It needs only Node, with nothing to install:

```bash
node tests/run-tests.js
```

It can also run in a browser by opening `/test.html` from a local server,
which uses an isolated in-memory store so it never touches a saved session.
[tests/README.md](tests/README.md) covers how to add tests.

## License

The code is released under the [MIT License](LICENSE): you are welcome to
use, change and share the terminal engine, including for your own site.

The personal content is **not** covered by that licence, and remains
© Philippe Thibault (Torvos), all rights reserved. That is:

- the text of the résumé, contact details and about page - the starter files
  `resume.md`, `contact.md` and `readme.md` under `/home/guest` in
  `js/filesystem/seed.js`;
- `plain.html`, which is generated from that text;
- `og-image.png`, the link-preview picture of the site;
- the name Torvos and the torvos.ca welcome banner.

If you build your own site from this code, replace those with your own (see
[Making it your own](#making-it-your-own)).
