/**
 * TerminalEngine
 * ---------------
 * The central class that owns all terminal state (DOM references, command
 * history, current working directory, environment variables, aliases,
 * the pager, and the full-screen editor) and coordinates boot-up,
 * persistence, and shared helper utilities used by other terminal/*.js
 * files (input.js, execute.js, parser.js, render.js, editor.js, bootstrap.js).
 */
/**
 * Thrown to stop whatever command is running when the user presses
 * Ctrl+C (see requestInterrupt()/checkInterrupt() below). It unwinds out
 * of the running command, through execute(), up to handleEnter() in
 * input.js, which is the one place that catches it. Anything in between
 * that catches errors must re-throw this one - see the catch blocks in
 * execute.js.
 */
class TerminalInterrupt extends Error {
    constructor() {
        super("Interrupted");
        this.name = "TerminalInterrupt";
    }
}

/**
 * Thrown when expanding a command line fails in a way the user has to be
 * told about - at present, an arithmetic error inside $((...)) such as
 * division by zero or a malformed expression. Its message is ready to
 * show. Raised from expandAll() in parser.js and caught in execute()
 * (execute.js), which prints it and skips the command the expansion was
 * part of, as a real shell does.
 */
class ShellExpansionError extends Error {
    constructor(message) {
        super(message);
        this.name = "ShellExpansionError";
    }
}

class TerminalEngine {

    /**
     * The shell's environment variables and aliases, each a table of
     * name -> value. Both are looked up by names the user types
     * (`echo $NAME`, running an alias), so both are always stored as
     * "bare" objects with no prototype: on an ordinary object, a name
     * like "constructor" or "toString" would find one of JavaScript's
     * own built-in properties instead of "not set".
     *
     * These setters are what guarantee it. Any assignment -
     * `terminal.env = { ... }`, a spread, saved settings - is copied
     * into a fresh bare object, so no caller has to remember to.
     */
    get env() {
        return this._env;
    }
    set env(values) {
        this._env = Object.assign(Object.create(null), values);
    }
    get aliases() {
        return this._aliases;
    }
    set aliases(values) {
        this._aliases = Object.assign(Object.create(null), values);
    }

    constructor() {
        // Cache references to the DOM elements the terminal renders into/reads from.
        this.output = document.getElementById("output");
        this.promptEl = document.getElementById("prompt");
        this.commandEl = document.getElementById("command");
        this.cursorEl = document.getElementById("cursor");
        this.hiddenInput = document.getElementById("hidden-input"); // captures real keyboard input
        this.editorContainer = document.getElementById("editor-container");
        this.editorEl = document.getElementById("editor");

        // Current shell input line and command history state
        this.currentInput = "";
        this.history = [];
        this.historyIndex = -1;
        this.cursorPos = 0;

        // Tracks whether the boot sequence has already played (persisted across
        // reloads so returning users don't see the boot animation every time).
        this.hasbooted = 0;

        this.cwd = HOME;                  // current working directory
        this.lastExpansionEmpty = false;  // set by parser when a glob/expansion matched nothing
        this.lastExitCode = EXIT_SUCCESS; // exit status of the last executed command
        this.sessionStart = Date.now();   // when this page/tab session began (used by `neofetch`'s Uptime)

        // True from the moment Enter starts a command until that command
        // has completely finished. While it is set, typing is ignored and
        // Enter can't start a second command on top of the first - see
        // handleEnter() and the keydown handler in input.js.
        this.busy = false;
        // Set by Ctrl+C while a command is running; the command stops at
        // its next checkInterrupt()/sleep(). Cleared when it has stopped.
        this.interruptRequested = false;
        // Cancel functions for delays currently being waited on, so an
        // interrupt can end them immediately instead of waiting them out.
        this._pendingDelays = new Set();

        // Wire up keyboard/DOM event listeners (defined in js/terminal/input.js)
        this.bindEvents();

        this.version = TERMINAL_VERSION;

        // Set whenever something has actually changed the virtual
        // filesystem since it was last persisted (a mutating command ran,
        // an output redirect wrote to a file, the editor saved, ...).
        // saveSettings() only pays the cost of re-serializing the whole
        // FileSystem tree when this is true - see saveSettings() below
        // and the `mutatesFilesystem` flag on command definitions.
        this.fsDirty = false;

        // Tracks, per seed file path (resume.md, contact.md, etc.), the
        // last seedVersion reconciled for this profile - see
        // reconcileSeed() in filesystem.js. Populated from saved settings
        // (or left empty for a fresh profile) in init().
        this.seedSync = {};

        // State for the `more`/`less`-style pager used by commands with long output
        this.pager = {
            active: false,
            linesPrinted: 0,
            pageSize: 0,
            resolver: null // Promise resolver used to pause execution until the user pages through
        };

        // State for the full-screen text editor (see js/terminal/editor.js)
        this.editor = {
            active: false,
            node: null,
            path: "",
            content: "",
            cursor: 0,
            modified: false
        };

        // Default environment variables, mirroring a typical Unix shell
        this.env = {
            HOME: HOME,
            USER: DEFAULT_USER,
            HOSTNAME: HOSTNAME,
            PWD: HOME,
            OLDPWD: HOME,
            SHELL: "/bin/bash",
            PATH: "/bin:/usr/bin",
            EDITOR: "edit",
            SCRIPTDEBUG: "false"
        };

        // Built-in default aliases; user-defined ones merge in on top during init()
        this.aliases = { ...DEFAULT_ALIASES };

        // Reference to the virtual filesystem API (see js/filesystem.js)
        this.fs = FileSystemAPI;
    }

    /**
     * Boots the terminal: restores any saved session/filesystem from
     * localStorage, plays (or skips) the boot animation, prints the
     * welcome banner, optionally auto-runs a command from the URL query
     * string, and finally renders the prompt so the user can start typing.
     */
    async init() {
        this.inputMode = INPUT_NORMAL;
        // Collect the boot messages and read them out together at the end,
        // rather than a line at a time while they animate in.
        this._announceHeld = true;

        // The built-in defaults, before anything saved is layered on top.
        const defaultEnv = { ...this.env };
        const defaultAliases = { ...this.aliases };

        // Attempt to restore previous session settings (history, cwd, env, aliases)
        const savedSettings = this.readStorage(STORAGE_KEY_SETTINGS);
        let settingsWereCorrupted = false;
        if (savedSettings) {
            let settings = null;
            try {
                settings = JSON.parse(savedSettings);
            } catch (err) {
                // Corrupted/invalid JSON (e.g. manual edit, partial write) —
                // wipe it out and fall back to defaults rather than throwing
                // and leaving the terminal unable to boot at all.
                this.removeStorage(STORAGE_KEY_SETTINGS);
                this.removeStorage(STORAGE_KEY_FILESYSTEM);
                settingsWereCorrupted = true;
            }

            // Valid JSON isn't necessarily a valid settings object (e.g.
            // `null`, a number, an array) - treat that as corrupted too.
            if (!settingsWereCorrupted &&
                (typeof settings !== "object" || settings === null || Array.isArray(settings))) {
                this.removeStorage(STORAGE_KEY_SETTINGS);
                settings = null;
                settingsWereCorrupted = true;
            }

            if (settings) {
                // Note: there's no version check/wipe here anymore. A
                // saved session from an older TERMINAL_VERSION is merged
                // on top of today's defaults, and any seed CONTENT that
                // changed between versions is reconciled file-by-file
                // below via reconcileSeed().
                //
                // Nothing read from storage is trusted as-is: every field
                // is type-checked by sanitizeSettings() first, and a field
                // that fails falls back to its default.
                const clean = this.sanitizeSettings(settings);
                this.history = clean.history;
                this.historyIndex = clean.historyIndex;
                this.hasbooted = clean.hasbooted;
                this.cwd = clean.cwd;
                this.seedSync = clean.seedSync;

                // Merge saved env/aliases on top of the defaults so new default
                // keys introduced in later versions still show up.
                this.env = { ...this.env, ...clean.env };
                this.aliases = { ...this.aliases, ...clean.aliases };
            }
        }

        // This tab's own shell state, if it has one (it does after a
        // reload; a new tab doesn't). It takes over from the shared copy
        // loaded above for everything that belongs to one terminal
        // window - where it is, what was typed, its variables and
        // aliases - so two tabs never overwrite each other's. What
        // describes the shared filesystem (seedSync) and the "has the
        // boot animation played" flag stay as loaded from the shared copy.
        const tabSession = this.readTabSession();
        if (tabSession) {
            this.history = tabSession.history;
            this.historyIndex = tabSession.historyIndex;
            this.cwd = tabSession.cwd;
            this.env = { ...defaultEnv, ...tabSession.env };
            this.aliases = { ...defaultAliases, ...tabSession.aliases };
            this.hasbooted = Math.max(this.hasbooted, tabSession.hasbooted);
        }

        // Attempt to restore the saved virtual filesystem
        const savedFileSystem = this.readStorage(STORAGE_KEY_FILESYSTEM);
        let filesystemWasCorrupted = false;
        if (savedFileSystem) {
            const restored = FileSystemAPI.restore(savedFileSystem);
            if (!restored) {
                // Restore failed (e.g. corrupted/invalid JSON) — fall back to defaults
                this.removeStorage(STORAGE_KEY_FILESYSTEM);
                filesystemWasCorrupted = true;
            }
        }

        // Bring the starter seed files (resume.md, contact.md, etc.) up to
        // date with whatever this version of the code ships, without
        // touching anything else in the user's filesystem - see
        // reconcileSeed()'s own docs in filesystem.js for the exact rules
        // (missing/outdated files are (re)written from the current seed
        // content whenever their seedVersion moves forward, even if the
        // user had edited or deleted them; everything else is untouched).
        //
        // First, though: if the home directory was wiped out on an
        // earlier visit, put it back (see repairHomeIfWiped()). Seed
        // reconciliation can't add files to a directory that isn't there.
        const homeRestoredMessage = this.repairHomeIfWiped({ announce: false });
        const { seedSync, changes: seedChanges } = FileSystemAPI.reconcileSeed(this.seedSync);
        this.seedSync = seedSync;

        // From here on, hear about changes other tabs make to the shared
        // filesystem (see onStorageEvent()).
        window.addEventListener("storage", (event) => this.onStorageEvent(event));

        // The saved working directory has to still exist as a directory in
        // the filesystem that was actually restored (the two are saved
        // separately, so they can disagree). If it doesn't, start from
        // home - or from / if home itself was deleted.
        if (!this.fs.isDirectory(this.cwd, ROOT)) {
            this.cwd = this.fs.isDirectory(HOME, ROOT) ? HOME : ROOT;
        }
        this.env.PWD = this.cwd;

        const params = new URLSearchParams(window.location.search);
        await this.write(`Torvos v${this.version}`, {color: "#c707ce"});
        if (settingsWereCorrupted) {
            await this.write(`[WARN] Saved session settings were corrupted, restored defaults..[FAIL]`, {color: COLOR_WARNING});
        }
        if (filesystemWasCorrupted) {
            await this.write(`[WARN] Saved filesystem was corrupted, restored defaults..[FAIL]`, {color: COLOR_WARNING});
        }
        if (homeRestoredMessage) {
            await this.write(`[INFO] ${homeRestoredMessage}`, {color: COLOR_STDOUT});
        }
        for (const change of seedChanges) {
            const verb = change.action === "added" ? "added" : "updated";
            await this.write(`[INFO] ${change.path} was ${verb} by the developer.......[ OK ]`, {color: COLOR_STDOUT});
        }

        // `?quickboot` query param lets you skip straight to a "resumed session" state
        if (params.has("quickboot")){
            this.hasbooted = 1;
        }

        if (this.hasbooted === 1){
            // Returning session: skip the animated boot sequence
            await this.write(`[INFO] Resuming previous session.................[ OK ]`, {color: COLOR_STDOUT});
        } else if (this.hasbooted === 0) {
            // First-ever boot: play the animated "typing" boot sequence
            await this.typeItOut(`Initializing kernel................ [ OK ]`);
            await this.typeItOut(`Mounting virtual filesystem........ [ OK ]`);
            await this.typeItOut(`Starting network stack............. [ OK ]`);
            await this.typeItOut(`Loading user profile............... [ OK ]`);
            await this.typeItOut(`Establishing secure session........ [ OK ]`);
            this.hasbooted = 1;
        }

        // Seed the virtual filesystem with standard /bin and /dev entries
        createVirtualBin();
        createVirtualDev();

        // Print the ASCII-art welcome banner. It is a picture made of
        // characters, which a screen reader would read out symbol by
        // symbol, so every line of it is hidden from screen readers and
        // they get the one line of real text in it instead.
        this.writeForScreenReaders("Welcome to Torvos.ca");
        await this.write(`+------------------------------------------------------+`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`| ████████╗ ██████╗ ██████╗ ██╗   ██╗ ██████╗ ███████╗ |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`| ╚══██╔══╝██╔═══██╗██╔══██╗██║   ██║██╔═══██╗██╔════╝ |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`|    ██║   ██║   ██║██████╔╝██║   ██║██║   ██║███████╗ |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`|    ██║   ██║   ██║██╔══██╗╚██╗ ██╔╝██║   ██║╚════██║ |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`|    ██║   ╚██████╔╝██║  ██║ ╚████╔╝ ╚██████╔╝███████║ |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`|    ╚═╝    ╚═════╝ ╚═╝  ╚═╝  ╚═══╝   ╚═════╝ ╚══════╝ |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`|                Welcome to Torvos.ca                  |`, {color: COLOR_STDOUT, ariaHidden: true});
        await this.write(`+------------------------------------------------------+`, {color: COLOR_STDOUT, ariaHidden: true});

        // Short getting-started message: how to interact + the quick-look aliases
        // (defined in DEFAULT_ALIASES in constants.js).
        await this.write(``, {color: COLOR_STDOUT});
        await this.write(`This is an interactive terminal: type a command and`, {color: COLOR_STDOUT});
        await this.write(`press Enter. Tab completes names. Try these:`, {color: COLOR_STDOUT});
        await this.write([
            {text: `  resume   `, color: COLOR_HEADING},
            {text: `read my resume`, color: COLOR_STDOUT}
        ]);
        await this.write([
            {text: `  about    `, color: COLOR_HEADING},
            {text: `about this site`, color: COLOR_STDOUT}
        ]);
        await this.write([
            {text: `  contact  `, color: COLOR_HEADING},
            {text: `how to reach me`, color: COLOR_STDOUT}
        ]);
        await this.write(`Type 'help' for more commands.`, {color: COLOR_STDOUT});
        await this.write(``, {color: COLOR_STDOUT});

        // Compute how many output lines fit on screen, used by the pager
        const style = getComputedStyle(document.documentElement);
        const lineHeight = parseFloat(style.lineHeight) || parseFloat(getComputedStyle(document.body).lineHeight);
        this.pager.pageSize = Math.floor(document.getElementById("terminal").clientHeight / lineHeight) - 1;
        
        this.renderPrompt();     
        this.renderInput();   
        // Boot-time save: always persist the filesystem here, since seed
        // reconciliation above may have added/updated files even on a
        // returning session where nothing else would otherwise mark
        // fsDirty this turn.
        this.saveSettings({ forceFs: true });
        this.focusWithoutScrolling(this.hiddenInput);

        this._announceHeld = false;
        this.flushAnnouncements();

        // `?run=cat FILE` / `?run=more FILE` in the page address shows a
        // file as soon as the page has loaded - a way to hand someone a
        // link straight to, say, contact.md without them needing to know
        // any commands. Nothing else is accepted: see parseRunLink().
        //
        // This is deliberately the LAST step of booting, and is awaited:
        // the command runs exactly as if it had been typed at the
        // finished prompt, with the pager size, prompt and boot-time save
        // above already in place, and init() only resolves once the
        // command has finished (handleEnter() does its own save then).
        if (params.has("run")) {
            const command = this.parseRunLink(params.get("run"));
            if (command) {
                this.currentInput = command;
                this.cursorPos = command.length;
                this.renderInput();
                await this.handleEnter({ fromLink: true });
            } else {
                this.write(
                    "[INFO] The link that brought you here asked to run a command, which was ignored: links may only show a file ('cat FILE', 'more FILE', 'resume', 'about' or 'contact').",
                    {color: COLOR_STDOUT}
                );
            }
        }
    }

    /**
     * Decides what, if anything, a `?run=` value in the page address is
     * allowed to do. The address of a page is controlled by whoever made
     * the link, not by the visitor - so it is treated as untrusted, and
     * the only thing it may ask for is to SHOW ONE FILE:
     *
     *     cat FILE        or        more FILE
     *
     * or one of the site's built-in shortcuts that does exactly that
     * (resume, about, contact - see below).
     *
     * where FILE is a plain path made of letters, digits and . _ - /
     * (optionally starting with ~/). Anything else is refused outright:
     * other commands, options, a second argument, and every character
     * the shell gives meaning to - spaces in the path, quotes, $ ` ; | &
     * < > * ? ! { } ( ) \ and so on. There is deliberately no attempt to
     * "clean up" a value that doesn't fit; it is simply not run.
     *
     * Both commands only read, so a link can never change, create or
     * delete anything, and can't start something that doesn't end.
     *
     * A relative path is taken from the home directory (not from
     * wherever a returning visitor last left their terminal), so
     * `?run=cat contact.md` works for everyone.
     *
     * @param {*} value - The raw `run` parameter.
     * @returns {string|null} The exact command to run, or null to run nothing.
     */
    parseRunLink(value) {
        if (typeof value !== "string" || value.length > 300) {
            return null;
        }

        // The site's built-in shortcuts - `resume`, `about`, `contact` -
        // are allowed too, so a link can be as simple as ?run=resume.
        // Each is taken from the built-in list (DEFAULT_ALIASES in
        // constants.js), NEVER from this browser's saved aliases, and is
        // only accepted if what it stands for is itself an allowed link
        // (a `cat` or `more` of one file). So a shortcut that shows a file
        // works as a link automatically; one like `ll` (ls -la) never does.
        const name = value.trim();
        if (Object.prototype.hasOwnProperty.call(DEFAULT_ALIASES, name)) {
            const expansion = DEFAULT_ALIASES[name];
            return Object.prototype.hasOwnProperty.call(DEFAULT_ALIASES, expansion.trim())
                ? null // (can't happen with the built-in list; stops any loop)
                : this.parseRunLink(expansion);
        }
        const match = /^(cat|more)[ \t]+((?:~\/|\/)?[A-Za-z0-9._\/-]{1,200})$/.exec(value.trim());
        if (!match) {
            return null;
        }
        const command = match[1];
        let path = match[2];
        if (path.startsWith("-")) {
            return null; // would be read as an option, not a file
        }
        if (path.startsWith("~/")) {
            path = `${HOME}/${path.slice(2)}`;
        } else if (!path.startsWith(ROOT)) {
            path = `${HOME}/${path}`;
        }
        return `${command} ${path}`;
    }

    /**
     * Reads a saved value from the browser's localStorage.
     *
     * Just touching `localStorage` can throw - some browsers refuse
     * access outright when site data is blocked (certain privacy
     * settings, some embedded/in-app browsers). That must not stop the
     * terminal from starting: it simply runs without a saved session,
     * exactly as on a first visit, and saveSettings() tells the visitor
     * once that nothing will be kept.
     * @param {string} key
     * @returns {string|null} The saved value, or null if there is none or
     *   storage can't be used.
     */
    readStorage(key) {
        try {
            return localStorage.getItem(key);
        } catch (err) {
            return null;
        }
    }

    /**
     * The `reset` command: deletes everything this site has saved - the
     * shared filesystem and settings, and this tab's own shell state -
     * and reloads the page, which then starts from the defaults.
     */
    resetSession() {
        this._resetting = true; // stops saveSettings() writing anything back
        this.removeStorage(STORAGE_KEY_SETTINGS);
        this.removeStorage(STORAGE_KEY_FILESYSTEM);
        try {
            sessionStorage.removeItem(STORAGE_KEY_TAB_SESSION);
        } catch (err) {
            // No per-tab storage - nothing to clear.
        }
        location.reload();
    }

    /**
     * Reads this tab's own saved shell state (see STORAGE_KEY_TAB_SESSION
     * in constants.js) and checks it the same way the shared settings
     * are checked.
     * @returns {Object|null} The sanitized settings (see
     *   sanitizeSettings()), or null if this tab has none - a new tab, a
     *   browser without per-tab storage, or unreadable data.
     */
    readTabSession() {
        let raw;
        try {
            raw = sessionStorage.getItem(STORAGE_KEY_TAB_SESSION);
        } catch (err) {
            return null;
        }
        if (!raw) {
            return null;
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            return null;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return null;
        }
        return this.sanitizeSettings(parsed);
    }

    /**
     * Called when ANOTHER tab changes this site's localStorage (the
     * browser's "storage" event - it never fires in the tab that made
     * the change). Only the shared filesystem matters here: when another
     * tab saves it, this tab loads that version, so a file created in
     * one terminal window shows up in the others, like windows on the
     * same computer.
     *
     * If a command is running in this tab right now, the update waits
     * until it finishes (see finishCommand()), so the filesystem doesn't
     * change underneath it half-way through.
     * @param {StorageEvent} event
     */
    onStorageEvent(event) {
        // Only changes to the storage this terminal actually reads from
        // count. The browser reports changes to the site's real
        // localStorage; a page that uses a stand-in for it (test.html,
        // which swaps in a private in-memory store so the tests can never
        // touch a visitor's saved session) must not react to the real
        // site's saves - otherwise the site open in another tab would
        // reset the tests' files part-way through a test.
        if (event.storageArea && event.storageArea !== this.storageInUse()) {
            return;
        }
        // key is null when the other tab cleared everything at once
        if (event.key !== STORAGE_KEY_FILESYSTEM && event.key !== null) {
            return;
        }
        if (this.busy) {
            this._fsSyncPending = true;
            return;
        }
        this.syncFilesystemFromStorage();
    }

    /**
     * Replaces this tab's filesystem with the one currently saved in
     * localStorage (i.e. the version another tab just saved).
     *
     * This tab never has unsaved filesystem changes of its own when this
     * runs - every command saves as it finishes - so nothing is lost by
     * taking the other tab's version whole.
     * @returns {boolean} true if the filesystem was replaced.
     */
    syncFilesystemFromStorage() {
        const saved = this.readStorage(STORAGE_KEY_FILESYSTEM);
        if (saved === null) {
            // Another tab ran `reset`: the shared filesystem is back to
            // its defaults, so this one is too.
            FileSystemAPI.resetToDefault();
        } else if (!FileSystemAPI.replaceIfValid(saved)) {
            return false; // unreadable - keep what we have
        }
        // /bin and /dev are built by the app, not saved by hand
        createVirtualBin();
        createVirtualDev();
        this.fsDirty = false;

        // A file open in the editor: point the editor at that file in
        // the new tree (saveEditor() copes if it has been deleted).
        if (this.editor.active) {
            const node = this.fs.get(this.editor.path, ROOT);
            if (node) {
                this.editor.node = node;
            }
        }
        return true;
    }

    /**
     * Housekeeping after a command has finished, before the session is
     * saved: applies a filesystem update from another tab that arrived
     * while the command was running, and repairs a wiped home directory.
     * Called from handleEnter() in input.js.
     */
    finishCommand() {
        if (this._fsSyncPending) {
            this._fsSyncPending = false;
            // If the command that just ran changed files itself, this
            // tab's version is the newer one and is about to be saved,
            // so it wins. (Two tabs changing files at the very same
            // moment is the one case where one of the changes is lost.)
            if (!this.fsDirty) {
                this.syncFilesystemFromStorage();
            }
        }
        this.repairHomeIfWiped();
    }

    /**
     * If the home directory has been wiped out - deleted outright
     * (`rm -rf ~`, `rm -rf /home`) or emptied of all its starter files -
     * puts it back and says so, with a suitably unimpressed message.
     * Deleting just one or two files is left alone; that is tidying up,
     * not a wipe.
     *
     * The site's whole point is in that directory (`resume`, `about` and
     * `contact` all read files from it), and before this existed one
     * `rm -rf ~` left them broken until the visitor thought to type
     * `reset`.
     *
     * @param {Object} [options]
     * @param {boolean} [options.announce=true] - Print the message. init()
     *   passes false and prints the returned message itself, so that it
     *   appears with the other boot notices.
     * @returns {string|null} The message, or null if nothing needed repair.
     */
    repairHomeIfWiped({ announce = true } = {}) {
        if (this.fs.homeState() === "ok") {
            return null;
        }
        this.fs.repairHome();
        this.fsDirty = true;

        // If the wipe took the current directory with it, go home.
        if (!this.fs.isDirectory(this.cwd, ROOT)) {
            this.cwd = HOME;
            this.env.PWD = HOME;
        }

        const message = HOME_RESTORED_MESSAGES[Math.floor(Math.random() * HOME_RESTORED_MESSAGES.length)];
        if (announce) {
            this.write(message, { color: COLOR_WARNING });
            this.renderPrompt();
        }
        return message;
    }

    /**
     * The localStorage object this terminal reads and writes, or null if
     * the browser won't allow it. See onStorageEvent().
     * @returns {Storage|Object|null}
     */
    storageInUse() {
        try {
            return window.localStorage;
        } catch (err) {
            return null;
        }
    }

    /**
     * Deletes a saved value from localStorage; does nothing if storage
     * can't be used (see readStorage()).
     * @param {string} key
     */
    removeStorage(key) {
        try {
            localStorage.removeItem(key);
        } catch (err) {
            // Nothing was stored, so there is nothing to remove.
        }
    }

    /**
     * Turns whatever was parsed out of the saved-settings JSON into a
     * settings object that is safe to use: every field is checked for the
     * right type and a sensible size, and anything that fails is replaced
     * by its default (or, inside a list/map, just that one entry is
     * dropped). Never throws, whatever it is given.
     *
     * The settings come from localStorage, which the visitor - or any
     * script that ever ran on this origin - can edit freely, so they are
     * treated as untrusted input, the same way FileSystemAPI.restore()
     * treats the saved filesystem.
     *
     * Note: `cwd` is only checked for being a plausible path here. Whether
     * it actually exists is checked in init(), once the filesystem has
     * been restored.
     *
     * @param {*} raw - The parsed JSON value.
     * @returns {{history: string[], historyIndex: number, hasbooted: number,
     *   cwd: string, seedSync: Object, env: Object, aliases: Object}}
     */
    sanitizeSettings(raw) {
        const isPlainObject = (value) =>
            typeof value === "object" && value !== null && !Array.isArray(value);
        const source = isPlainObject(raw) ? raw : {};

        // Names that must never become keys of env/aliases/seedSync.
        const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

        // Keeps only string -> string entries with safe, reasonably sized
        // keys and values (used for both env and aliases).
        const cleanStringMap = (value) => {
            const result = {};
            if (!isPlainObject(value)) return result;
            let kept = 0;
            for (const [key, entry] of Object.entries(value)) {
                if (kept >= MAX_SETTINGS_ENTRIES) break;
                if (key === "" || key.length > FS_MAX_NAME_LENGTH || UNSAFE_KEYS.has(key)) continue;
                if (typeof entry !== "string" || entry.length > MAX_SETTINGS_VALUE_CHARS) continue;
                result[key] = entry;
                kept++;
            }
            return result;
        };

        const history = Array.isArray(source.history)
            ? source.history
                .filter(entry => typeof entry === "string" && entry !== "" && entry.length <= MAX_HISTORY_ENTRY_CHARS)
                .slice(-MAX_HISTORY)
            : [];

        const historyIndex =
            Number.isInteger(source.historyIndex) &&
            source.historyIndex >= -1 &&
            source.historyIndex <= history.length
                ? source.historyIndex
                : history.length;

        const cwd =
            typeof source.cwd === "string" && source.cwd.startsWith(ROOT) && source.cwd.length <= 4096
                ? source.cwd
                : HOME;

        const seedSync = {};
        if (isPlainObject(source.seedSync)) {
            for (const [path, version] of Object.entries(source.seedSync)) {
                if (UNSAFE_KEYS.has(path) || !path.startsWith(ROOT)) continue;
                if (!Number.isFinite(version)) continue;
                seedSync[path] = version;
            }
        }

        return {
            history,
            historyIndex,
            hasbooted: source.hasbooted === 1 ? 1 : 0,
            cwd,
            seedSync,
            env: cleanStringMap(source.env),
            aliases: cleanStringMap(source.aliases)
        };
    }

    /**
     * Persists terminal session state (history, cwd, env, aliases, etc.)
     * to localStorage, and - only when needed - the virtual filesystem
     * too, so both survive page reloads.
     *
     * The session settings are cheap (a small object) and are always
     * saved. Serializing the FileSystem tree is comparatively expensive
     * and grows with however much the user has created/edited, so it's
     * only done when `this.fsDirty` is set (or `forceFs` is passed) -
     * otherwise this would re-serialize and rewrite the entire virtual
     * filesystem after every single command, including plain reads like
     * `ls` or `cat` that never touched it.
     * @param {Object} [options]
     * @param {boolean} [options.forceFs=false] - Save the filesystem even
     *   if `fsDirty` is false (used at boot, right after seed reconciliation
     *   may have changed it).
     */
    saveSettings({ forceFs = false } = {}){
        // A reset is under way (see resetSession()): the saved data has
        // just been deleted on purpose and the page is about to reload,
        // so nothing must be written back.
        if (this._resetting) {
            return;
        }
        const terminalSettings = {
            history: this.history,
            historyIndex: this.historyIndex,
            cursorPos: this.cursorPos,
            hasbooted: this.hasbooted,
            version: this.version,
            cwd: this.cwd,
            env: this.env,
            aliases: this.aliases,
            seedSync: this.seedSync
        };

        // localStorage.setItem can throw (quota exceeded, private-browsing
        // mode, storage disabled, etc.) — catch it so a save failure just
        // means "this session isn't persisted", not "the terminal breaks".
        const settingsJson = JSON.stringify(terminalSettings);

        // This tab's own copy (see STORAGE_KEY_TAB_SESSION in
        // constants.js). Separate from the shared saves below so that one
        // failing doesn't stop the other; a tab that can't keep its own
        // copy simply starts from the shared one after a reload.
        try {
            sessionStorage.setItem(STORAGE_KEY_TAB_SESSION, settingsJson);
        } catch (err) {
            // No per-tab storage available - nothing else to do.
        }

        try {
            localStorage.setItem(STORAGE_KEY_SETTINGS, settingsJson);
            if (forceFs || this.fsDirty) {
                localStorage.setItem(STORAGE_KEY_FILESYSTEM, FileSystemAPI.serialize());
                this.fsDirty = false;
            }
        } catch (err) {
            console.error("Torvos: failed to save session to localStorage", err);
            if (!this._storageWriteWarned) {
                this._storageWriteWarned = true;
                this.write(
                    `[WARN] Unable to save session (storage full or unavailable) - your changes won't persist across reloads.`,
                    {color: COLOR_WARNING}
                );
            }
        }
    }

    /**
     * Parses a command's argument array into long/short flags, options with
     * values, and remaining positional arguments — similar to a lightweight
     * getopt. Supports:
     *   - `--` to stop flag parsing and treat the rest as positional args
     *   - `--name=value` and `--name value` long options
     *   - `-x` short boolean flags, including clustered flags like `-la`
     *   - `-xVALUE` / `-x VALUE` short options that take a value
     *
     * @param {string[]} args - Raw argument tokens (command name excluded).
     * @param {Object} [flagSpec] - Map of flag/option name -> true if it expects
     *   a value (e.g. `{n: true}` for `-n <num>`), or omitted/false for a
     *   plain boolean flag.
     * @returns {{flags: Set<string>, options: Object, args: string[]}}
     *   flags: boolean flags that were present (without leading dashes)
     *   options: flag name -> string value, for flags that take a value
     *   args: remaining non-flag positional arguments
     */
    parseFlags(args, flagSpec = {}) {
        const flags = new Set();
        const options = {};
        const remaining = [];
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];

            // `--` ends flag parsing; everything after is positional
            if (arg === "--") {
                remaining.push(...args.slice(i + 1));
                break;
            }

            if (arg.startsWith("--")) {
                // Long option, e.g. --color or --color=auto
                const eq = arg.indexOf("=");
                if (eq !== -1) {
                    const name = arg.substring(2, eq);
                    const value = arg.substring(eq + 1);
                    if (flagSpec[name] === true) {
                        options[name] = value;
                    } else {
                        flags.add(name);
                    }
                } else {
                    const name = arg.substring(2);
                    if (flagSpec[name] === true) {
                        // Expects a value from the next argument
                        if (i + 1 >= args.length) {
                            throw new Error(`Missing value for --${name}`);
                        }
                        options[name] = args[++i];
                    } else {
                        flags.add(name);
                    }
                }
                continue;
            }

            // Not a flag at all (bare "-" or doesn't start with "-") -> positional arg
            if (arg === "-" || !arg.startsWith("-")) {
                remaining.push(arg);
                continue;
            }

            // Short flag or cluster of short flags, e.g. -l, -la, -n5
            const wholeFlag = arg.substring(1);

            if (flagSpec.hasOwnProperty(wholeFlag)) {
                // The whole thing after "-" matches a single known flag/option name
                if (flagSpec[wholeFlag] === true) {
                    if (i + 1 >= args.length) {
                        throw new Error(`Missing value for -${wholeFlag}`);
                    }
                    options[wholeFlag] = args[++i];
                } else {
                    flags.add(wholeFlag);
                }
                continue;
            }

            // Otherwise treat it as a cluster of single-character flags (e.g. -la = -l -a)
            const cluster = wholeFlag;
            for (let j = 0; j < cluster.length; j++) {
                const flag = cluster[j];
                if (flagSpec[flag] === true) {
                    if (j < cluster.length - 1) {
                        // Remainder of the cluster is treated as this flag's inline value,
                        // e.g. -n5 -> flag "n" with value "5"
                        options[flag] = cluster.substring(j + 1);
                        break;
                    }
                    // Value-taking flag was the last char in the cluster -> take next arg
                    if (i + 1 >= args.length) {
                        throw new Error(`Missing value for -${flag}`);
                    }
                    options[flag] = args[++i];
                    break;
                } else {
                    flags.add(flag);
                }
            }
        }

        return {
            flags,
            options,
            args: remaining
        };
    }

    /**
     * Returns a Promise that resolves after the given delay.
     * Used to animate boot text / simulate latency for commands like ping.
     * Ends early, by throwing TerminalInterrupt, if Ctrl+C is pressed
     * while a command is running.
     * @param {number} ms - Milliseconds to wait.
     */
    sleep(ms) {
        return this.interruptibleDelay(ms);
    }

    /**
     * Whether the visitor has asked their system for less motion
     * (the "Reduce motion" accessibility setting on macOS/iOS/Windows/
     * Android, exposed to pages as prefers-reduced-motion). Checked each
     * time it's needed, so changing the setting takes effect at once.
     * @returns {boolean}
     */
    prefersReducedMotion() {
        return typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }

    /**
     * A pause that exists purely for visual effect (the typewriter boot
     * text, the line-by-line reveal of command output, the pager's
     * scrolling). Skipped entirely for visitors who prefer reduced
     * motion, so their output simply appears. Use sleep() instead for a
     * wait that is part of what a command does.
     * @param {number} ms - Milliseconds to wait.
     */
    async animationDelay(ms) {
        if (this.prefersReducedMotion()) {
            this.checkInterrupt();
            return;
        }
        await this.sleep(ms);
    }

    /**
     * The real implementation behind sleep(). Kept separate so the `sleep`
     * command can call it directly: the test harness replaces sleep() with
     * a no-op to skip animation delays, which must not turn `sleep 2`
     * itself into a no-op.
     * @param {number} ms - Milliseconds to wait.
     * @returns {Promise<void>} Resolves after the delay; rejects with
     *   TerminalInterrupt if the running command is interrupted first.
     */
    interruptibleDelay(ms) {
        if (this.interruptRequested) {
            return Promise.reject(new TerminalInterrupt());
        }
        return new Promise((resolve, reject) => {
            const cancel = () => {
                clearTimeout(timer);
                this._pendingDelays.delete(cancel);
                reject(new TerminalInterrupt());
            };
            const timer = setTimeout(() => {
                this._pendingDelays.delete(cancel);
                resolve();
            }, ms);
            this._pendingDelays.add(cancel);
        });
    }

    /**
     * Creates the background worker used for regular expressions (see
     * js/regex-worker.js), or returns null where that isn't possible:
     * no Worker support, a page opened straight from disk (file://), or
     * a Content-Security-Policy that doesn't allow workers.
     * Kept as its own method so tests can substitute a stand-in.
     * @returns {Worker|null}
     */
    createRegexWorker() {
        if (typeof Worker !== "function") {
            return null;
        }
        try {
            return new Worker("js/regex-worker.js");
        } catch (err) {
            return null;
        }
    }

    /**
     * Runs a regular-expression search-and-replace over `lines` without
     * letting a pathologically slow expression freeze the page.
     *
     * A pattern with no repetition in it (no * + ? or {n}) can't be
     * slow, so it is simply run here. Anything else goes to a background
     * worker, and this waits for the answer for at most
     * REGEX_TIMEOUT_MS. If the time runs out - or the user presses
     * Ctrl+C - the worker is shut down, which is the only way to stop a
     * regular expression that is already running.
     *
     * @param {Object} job - See applyRegexReplace() in js/regex-worker.js:
     *   { lines, pattern, flags, replacement, address }.
     * @returns {Promise<string[]>} The lines after replacement.
     * @throws {Error} With a message fit to show the user if the
     *   expression took too long.
     * @throws {TerminalInterrupt} If interrupted with Ctrl+C.
     */
    async regexReplaceLines(job) {
        const cannotBeSlow = !/[*+?{]/.test(job.pattern);
        if (cannotBeSlow) {
            return applyRegexReplace(job);
        }
        if (!this._regexWorker) {
            this._regexWorker = this.createRegexWorker();
        }
        const worker = this._regexWorker;
        if (!worker) {
            return applyRegexReplace(job); // no worker available - run it here
        }

        this.checkInterrupt();
        const id = (this._regexJobId = (this._regexJobId ?? 0) + 1);

        return new Promise((resolve, reject) => {
            // Whatever happens, tidy up exactly once.
            const finish = (settle, value) => {
                clearTimeout(timer);
                this._pendingDelays.delete(cancel);
                worker.onmessage = null;
                worker.onerror = null;
                settle(value);
            };
            // A stuck worker can't be reused: shut it down, and let the
            // next job start a fresh one.
            const abandonWorker = () => {
                worker.terminate();
                this._regexWorker = null;
            };
            // Ctrl+C (requestInterrupt() calls every pending canceller)
            const cancel = () => {
                abandonWorker();
                finish(reject, new TerminalInterrupt());
            };
            const timer = setTimeout(() => {
                abandonWorker();
                const seconds = REGEX_TIMEOUT_MS / 1000;
                finish(reject, new Error(
                    `regular expression took too long (stopped after ${seconds} second${seconds === 1 ? "" : "s"})`
                ));
            }, REGEX_TIMEOUT_MS);

            worker.onmessage = (event) => {
                const reply = event.data;
                if (!reply || reply.id !== id) {
                    return; // an answer to an earlier, abandoned job
                }
                if (reply.error !== undefined) {
                    finish(reject, new Error(reply.error));
                } else {
                    finish(resolve, reply.lines);
                }
            };
            // The worker itself failed (e.g. its script couldn't be
            // loaded): fall back to running the job here.
            worker.onerror = (event) => {
                if (event && typeof event.preventDefault === "function") {
                    event.preventDefault();
                }
                abandonWorker();
                this.createRegexWorker = () => null; // don't keep retrying
                try {
                    finish(resolve, applyRegexReplace(job));
                } catch (err) {
                    finish(reject, err);
                }
            };

            this._pendingDelays.add(cancel);
            worker.postMessage({ id, job });
        });
    }

    /**
     * Stops the running command if Ctrl+C has been pressed, by throwing
     * TerminalInterrupt. Called at the points where it is safe to stop:
     * before each command in a pipeline, before each printed line, and on
     * every loop iteration of a script. Does nothing otherwise.
     */
    checkInterrupt() {
        if (this.interruptRequested) {
            throw new TerminalInterrupt();
        }
    }

    /**
     * Asks the running command to stop (Ctrl+C). Ends any delay it is
     * waiting on and closes a "--More--" pager prompt if one is open, so
     * the command reaches a checkInterrupt() right away.
     * @returns {boolean} true if a command was running, false if there
     *   was nothing to interrupt.
     */
    requestInterrupt() {
        if (!this.busy) {
            return false;
        }
        this.interruptRequested = true;
        for (const cancel of [...this._pendingDelays]) {
            cancel();
        }
        if (this.pager.active) {
            this.output.lastChild?.remove(); // the "--More--" line
            this.pager.active = false;
            this.pager.linesPrinted = 0;
            this.pager.resolver(false);
        }
        return true;
    }

    /**
     * Calculates how many text lines currently fit in the visible terminal
     * area, used by the pager to decide when to pause output ("--More--").
     * @returns {number} Number of lines that fit on screen (minus one for the prompt).
     */
    getPageSize() {
        const terminal = document.getElementById("terminal");
        const lineHeight = parseFloat(getComputedStyle(document.body).lineHeight);

        return Math.floor(terminal.clientHeight / lineHeight) - 1;
    }

    /**
     * Calculates how many characters fit on one line of the terminal at
     * its current size and font. Commands with fixed-width layouts (e.g.
     * `help`) use this to pick a layout that fits instead of one that
     * wraps on a narrow (phone) screen.
     * @returns {number} Characters per line, or 80 if it can't be
     *   measured (e.g. there is no real page, as in the Node tests).
     */
    getColumns() {
        const FALLBACK_COLUMNS = 80;
        try {
            const terminal = document.getElementById("terminal");
            // Measure the real width of a character in the output font by
            // briefly adding an invisible run of them to the output.
            const SAMPLE = 50;
            const probe = document.createElement("span");
            probe.textContent = "0".repeat(SAMPLE);
            probe.style.visibility = "hidden";
            probe.style.position = "absolute";
            probe.style.whiteSpace = "pre";
            this.output.appendChild(probe);
            const charWidth = probe.getBoundingClientRect()?.width / SAMPLE;
            probe.remove();

            const style = getComputedStyle(terminal);
            const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
            const columns = Math.floor((terminal.clientWidth - padding) / charWidth);
            return Number.isFinite(columns) && columns > 0 ? columns : FALLBACK_COLUMNS;
        } catch {
            return FALLBACK_COLUMNS;
        }
    }
}
