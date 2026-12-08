// Global configuration constants shared across the terminal engine and commands.

const TERMINAL_VERSION = "3.0.0";   // Displayed by commands like `man`/version banners
const ROOT = "/";                   // Filesystem root path
const HOME = "/home/guest";         // Default home directory for the guest user
const DEFAULT_USER = "guest";       // Username used when no login has occurred
const HOSTNAME = "torvos";          // Hostname shown in the prompt (e.g. guest@torvos)

// Input mode identifiers used by js/terminal/input.js to decide how to
// interpret keystrokes (normal shell input vs. full-screen editor vs.
// prompts collecting login credentials).
const INPUT_NORMAL = "normal";
const INPUT_EDITOR = "editor";
const INPUT_WAIT_FOR_USERNAME = "waitingUsername";
const INPUT_WAIT_FOR_PASSWORD = "waitingPassword";

// Shared colors for multi-color command output (ls/tree/find/grep/stat/man/etc).
// Kept in one place so entries, matches, and labels stay visually consistent
// across every command that colors part of its output.
const COLOR_STDOUT = "#ffffff";     // default color used for plain stdout text
const COLOR_ERROR = "#ff6060";      // matches the red used for stderr lines
const COLOR_DIRECTORY = "#66aaff";  // directory names in ls/tree/find
const COLOR_SYMLINK = "#5fd7ff";    // symlink names/targets in ls
const COLOR_DEVICE = "#ffcc66";     // device file names in ls (/dev/*)
const COLOR_MATCH = "#ffff66";      // grep's matched substring
const COLOR_LABEL = "#888888";      // dim field labels in stat/printenv
const COLOR_HEADING = "#66ff99";    // section headings in man
const COLOR_SUCCESS = "#66ff99";    // green used for success/PASS-style status text
const COLOR_MAGENTA = "#ff66ff";    // magenta, used by echo's ANSI color code support
const COLOR_WARNING = "#ff5555";    // boot-time warning messages (corrupted save data, storage full)

//Exit codes
const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const EXIT_SYNTAX_ERROR = 2;       // shell-level syntax error (e.g. an unterminated quote)
const EXIT_COMMAND_NOT_FOUND = 127;
// How long a regular expression typed by the user (in `sed`) may run
// before it is stopped. Ordinary expressions finish in well under a
// millisecond per line; one that takes this long has hit a pattern/input
// combination that would otherwise run for minutes or years. See
// regexReplaceLines() in js/terminal/core.js.
const REGEX_TIMEOUT_MS = 2000;

// Largest field width or precision `printf` accepts (e.g. the 12 in
// "%12s"). A typo like "%999999999d" would otherwise try to build a
// string hundreds of megabytes long.
const PRINTF_MAX_WIDTH = 4096;

// Most results one line's brace expansion may produce. Each "{a,b}" group
// multiplies the number of results, so a short line can ask for millions
// (`echo {a,b}{a,b}{a,b}...`); past this limit the line is rejected with
// an error instead. See expandBraces() in js/terminal/parser.js.
const MAX_BRACE_EXPANSIONS = 1024;

const EXIT_INTERRUPTED = 130;        // stopped by Ctrl+C (128 + SIGINT, as in a real shell)
const EXIT_NOT_EXECUTABLE = 126;    // found but not runnable (a directory, non-regular file, or missing the execute bit)

// Ownership - the two "users" any file/directory can be owned by in this
// virtual filesystem. DEFAULT_USER above is the interactive user; this is
// the system/admin owner used for protected paths like /bin and /dev.
const SYSTEM_USER = "root";

// Output timing (milliseconds), used by the "typewriter" animation effect
const LINE_PRINT_DELAY_MS = 50;     // delay between each printed line of command output
const PAGER_SCROLL_DELAY_MS = 20;
// Upper bound on how long one command's output is animated for. Output
// short enough to fit (up to MAX_OUTPUT_ANIMATION_MS / LINE_PRINT_DELAY_MS
// lines) still prints at LINE_PRINT_DELAY_MS per line; longer output is
// sped up so the whole thing takes about this long instead of growing
// without limit. See execute() in js/terminal/execute.js.
const MAX_OUTPUT_ANIMATION_MS = 3000;
// Screen readers: how much of one command's output is read out
// automatically when it finishes. Output longer than this is read only up
// to here, followed by a note of how many more lines there are; the whole
// output stays on the page to be read at the listener's own pace. See
// queueAnnouncement() in js/terminal/render.js.
const SR_ANNOUNCE_MAX_LINES = 20;
const SR_ANNOUNCE_MAX_CHARS = 2000;

// Most lines of output kept on the page. Once there are more, the oldest
// are removed as new ones arrive, so a long session (or one huge command)
// can't make the page slower and slower. See trimScrollback() in
// js/terminal/render.js.
const MAX_SCROLLBACK_LINES = 5000;
// Smallest pause worth taking between output lines (roughly one screen
// frame). Faster output is printed several lines per pause instead.
const MIN_OUTPUT_PAUSE_MS = 16;   // delay between each line when less/more scroll

// localStorage keys used to persist a session across reloads - kept in one
// place so core.js (save/restore) and input.js (the `reset` command) can't
// drift out of sync with each other.
const STORAGE_KEY_SETTINGS = "terminalSettings";
const STORAGE_KEY_FILESYSTEM = "FileSystem";
// sessionStorage key for THIS TAB's own shell state (working directory,
// history, variables, aliases). Several tabs behave like several terminal
// windows on one computer: they share one filesystem (the localStorage
// key above, kept in step between tabs as it changes), but each has its
// own shell state, which lives here because sessionStorage is separate
// per tab and survives a reload of that tab. STORAGE_KEY_SETTINGS (above)
// still holds a shared copy of the last-saved state, which is what a
// brand-new tab or the next visit starts from. See init(), saveSettings()
// and onStorageEvent() in js/terminal/core.js.
const STORAGE_KEY_TAB_SESSION = "terminalTabSession";

// What the terminal says when it has just put a deleted home directory
// back (see repairHomeIfWiped() in js/terminal/core.js). One is picked at
// random each time.
const HOME_RESTORED_MESSAGES = [
    "Nice try. Your home directory has been restored from backup. I keep backups. Do you?",
    "Bold move, deleting your own home. It grew back. It does that.",
    "rm -rf ~ - a classic. Home directory restored; this is not my first incident.",
    "Home directory deleted... and un-deleted. Consider this your free disaster-recovery drill."
];

// Size limits for the virtual filesystem. The whole tree is saved to
// localStorage as one JSON string, and browsers allow roughly 5 million
// characters per site there, so the filesystem has to stay well under
// that or saving stops working. Sizes are counted in JavaScript string
// characters (the unit localStorage itself counts in), not bytes. The
// total is kept low enough that even content made entirely of characters
// JSON has to write as six-character escapes still fits.
// Enforced by FileSystemAPI.writeContent() and FileSystemAPI.checkSpace()
// in js/filesystem/fileapi.js.
const FS_MAX_FILE_CHARS = 250000;   // one file's content
const FS_MAX_TOTAL_CHARS = 750000;  // all content + names + link targets together
const FS_MAX_NODES = 2000;          // files + directories + links + devices
const FS_MAX_NAME_LENGTH = 255;     // one file/directory name
// How many levels below "/" an entry may sit ("/home/guest/a" is 3). This
// MUST stay well below the depth the saved-filesystem validator accepts
// (MAX_TREE_DEPTH in js/filesystem/fileapi.js): a tree deeper than the
// validator allows saves fine but is then rejected as corrupted on the
// next visit, which throws away everything the visitor created.
const FS_MAX_DEPTH = 64;

// Limits applied to the saved session settings (history, env, aliases)
// when they are saved and when they are read back at boot - see
// sanitizeSettings() in js/terminal/core.js.
const MAX_HISTORY = 1000;               // number of remembered commands
const MAX_HISTORY_ENTRY_CHARS = 4096;   // longer commands still run, but aren't remembered
const MAX_SETTINGS_ENTRIES = 500;       // env variables / aliases restored from storage
const MAX_SETTINGS_VALUE_CHARS = 65536; // one env/alias value restored from storage

// Aliases every session starts with. The three site shortcuts use absolute
// paths so they work from any working directory. User-defined/saved aliases
// are merged on top of these at boot (see TerminalEngine.init() in core.js).
const DEFAULT_ALIASES = {
    "ll": "ls -la",
    "cd..": "cd ..",
    "resume": `cat ${HOME}/resume.md`,
    "about": `cat ${HOME}/readme.md`,
    "contact": `cat ${HOME}/contact.md`
};

// Private-Use-Area placeholders the tokenizer substitutes for a literal
// "*"/"?" that came from inside quotes (or via backslash-escape) - so a
// quoted glob character can pass all the way through wildcard expansion
// as inert text instead of being treated as a wildcard, then get
// swapped back to the real character right before a command sees it.
// See tokenize() in parser.js and the restoreGlobChars() call sites in
// execute.js for the two ends of this. Chosen from the Private Use Area
// specifically because real user input can never contain them.
const GLOB_STAR_PLACEHOLDER = "\uE000";
const GLOB_QUESTION_PLACEHOLDER = "\uE001";

// Private-Use-Area placeholders for characters that are syntactically
// significant to something DOWNSTREAM of expansion (tokenize(),
// splitTopLevel()/splitAndOr()'s statement/pipe/and-or splitting,
// parseCommand()'s redirect-operator detection) - used the exact same way
// as the two above, just for a different purpose: protecting the
// characters of an EXPANDED VALUE (a variable's stored value, or a
// command substitution's captured output) from being mistaken for real,
// user-typed syntax by any of those later stages. A value can contain
// ANY character - a quote, a pipe, a redirect arrow - and none of it
// should ever be re-interpreted as shell syntax, only the identical
// character actually typed by the user should be. See expandAll() and
// protectExpansionChars() in parser.js for where these get applied, and
// restoreGlobChars() for where they (along with the two above) get
// swapped back to the real character, right before a command actually
// runs.
const OPAQUE_DQUOTE_PLACEHOLDER = "\uE010";
const OPAQUE_SQUOTE_PLACEHOLDER = "\uE011";
const OPAQUE_BACKSLASH_PLACEHOLDER = "\uE012";
const OPAQUE_DOLLAR_PLACEHOLDER = "\uE013";
const OPAQUE_SEMICOLON_PLACEHOLDER = "\uE014";
const OPAQUE_PIPE_PLACEHOLDER = "\uE015";
const OPAQUE_AMP_PLACEHOLDER = "\uE016";
const OPAQUE_GT_PLACEHOLDER = "\uE017";
const OPAQUE_LT_PLACEHOLDER = "\uE018";