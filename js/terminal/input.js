/**
 * Keyboard/pointer input handling for TerminalEngine: binds all DOM event
 * listeners (focus management, key handling for normal input/pager/editor
 * shortcuts, paste handling), plus the Enter-key command dispatch, command
 * history navigation, and Tab autocompletion.
 */
Object.assign(TerminalEngine.prototype, {

    /**
     * Finds where the character next to a position in the input line
     * begins or ends, so the cursor moves - and Backspace deletes - by
     * one character as the user sees it.
     *
     * A JavaScript string is a sequence of 16-bit units, and one visible
     * character is not always one unit: most emoji take two, and some
     * characters are built from several pieces (a letter plus a
     * combining accent, a flag, a family emoji joined from several
     * people). Stepping by one unit can leave the cursor in the middle
     * of such a character; deleting from there removes half of it and
     * corrupts the line.
     *
     * @param {number} position - A position in this.currentInput.
     * @param {number} direction - -1 for the boundary before `position`,
     *   1 for the boundary after it.
     * @returns {number} The nearest character boundary in that direction
     *   (0 or the line's length at the ends).
     */
    characterBoundary(position, direction) {
        const text = this.currentInput;
        position = Math.max(0, Math.min(text.length, position));

        // Start positions of every visible character, plus the end.
        let boundaries;
        if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
            if (!this._graphemeSegmenter) {
                this._graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
            }
            boundaries = [...this._graphemeSegmenter.segment(text)].map(part => part.index);
        } else {
            // Older browsers: at least keep the two halves of an emoji
            // (a "surrogate pair") together.
            boundaries = [];
            for (let i = 0; i < text.length; i++) {
                const isSecondHalf = i > 0 &&
                    text.charCodeAt(i) >= 0xDC00 && text.charCodeAt(i) <= 0xDFFF &&
                    text.charCodeAt(i - 1) >= 0xD800 && text.charCodeAt(i - 1) <= 0xDBFF;
                if (!isSecondHalf) {
                    boundaries.push(i);
                }
            }
        }
        boundaries.push(text.length);

        if (direction < 0) {
            let previous = 0;
            for (const boundary of boundaries) {
                if (boundary >= position) break;
                previous = boundary;
            }
            return previous;
        }
        for (const boundary of boundaries) {
            if (boundary > position) return boundary;
        }
        return text.length;
    },

    /**
     * Moves focus to an input without letting the browser scroll the page
     * to it. (On a phone that scroll is what pushed the terminal out of
     * view; the terminal keeps its own prompt in sight instead - see
     * bindEvents().)
     * @param {HTMLElement} element
     */
    focusWithoutScrolling(element) {
        // Always call focus(), even when the element already has focus:
        // on iPhone the field keeps focus after the keyboard is put away,
        // and only a focus() call made during a tap brings the keyboard
        // back. (If that resets the field's cursor, the selectionchange
        // handler in bindEvents() puts it back.)
        try {
            element.focus({ preventScroll: true });
        } catch (err) {
            element.focus(); // a browser too old for the option
        }
    },

    /**
     * Whether any text on the page is currently selected (highlighted)
     * with the mouse or keyboard. Used to tell "click to focus" from
     * "finished selecting", and Ctrl+C "copy" from Ctrl+C "interrupt".
     * @returns {boolean}
     */
    hasTextSelection() {
        const selection = typeof window.getSelection === "function"
            ? window.getSelection()
            : null;
        return !!selection && !selection.isCollapsed && selection.toString() !== "";
    },

    /**
     * Sets up all event listeners used by the terminal: viewport resize
     * handling (for mobile keyboards), click-to-focus behavior, the main
     * keydown handler for the hidden input field (which drives typing,
     * history, pager, and readline-style shortcuts), and paste handling.
     * Called once from the constructor.
     */
    bindEvents() {

        // ---- Fitting the terminal into the visible part of the screen ----
        //
        // On a phone the on-screen keyboard covers the bottom of the page.
        // iPhone Safari (and Chrome on Android, by default) don't shrink
        // the page for it: they shrink only the "visual viewport" - the
        // part you can see - and may scroll the page to keep the focused
        // field in view, which pushed the whole terminal up out of sight.
        //
        // So the terminal is sized and placed from the visual viewport
        // itself: --vv-top and --vv-height (used in terminal.css) are the
        // visible area's position and height, kept up to date as the
        // keyboard opens, closes or the screen turns. The terminal then
        // always fills exactly the space above the keyboard, with the
        // prompt and the touch buttons just above it.
        let viewportFrame = null;
        let lastViewportHeight = null;
        const updateViewport = () => {
            viewportFrame = null;
            const viewport = window.visualViewport;
            const height = viewport ? viewport.height : window.innerHeight;
            const top = viewport ? viewport.offsetTop : 0;
            const root = document.documentElement;
            root.style.setProperty("--vv-height", `${height}px`);
            root.style.setProperty("--vv-top", `${top}px`);
            // Keyboard open (the visible area is much shorter than the
            // page): the space kept for the iPhone's home indicator isn't
            // needed, since the keyboard covers that edge.
            root.classList.toggle("keyboard-open", window.innerHeight - height > 120);
            // Very little height - a phone held sideways with the keyboard
            // open: give the space to text (see .short-screen in
            // terminal.css). Upright phones with the keyboard open still
            // have about 290px or more, and keep full-size buttons.
            root.classList.toggle("short-screen", height < 240);

            if (height !== lastViewportHeight) {
                lastViewportHeight = height;
                this.pager.pageSize = this.getPageSize();
                // Typing: keep the prompt in view above the keyboard.
                if (document.activeElement === this.hiddenInput) {
                    this.scrollToBottom();
                }
            }
        };
        const scheduleViewportUpdate = () => {
            if (viewportFrame === null) {
                viewportFrame = requestAnimationFrame(updateViewport);
            }
        };
        if (window.visualViewport) {
            window.visualViewport.addEventListener("resize", scheduleViewportUpdate);
            window.visualViewport.addEventListener("scroll", scheduleViewportUpdate);
        }
        window.addEventListener("resize", scheduleViewportUpdate);
        window.addEventListener("orientationchange", scheduleViewportUpdate);
        document.addEventListener("focusin", scheduleViewportUpdate);
        document.addEventListener("focusout", scheduleViewportUpdate);
        if (typeof requestAnimationFrame === "function") {
            scheduleViewportUpdate();
        }
        // The page itself never scrolls (see terminal.css); if a browser
        // scrolls it anyway to show the focused field, put it back.
        window.addEventListener("scroll", () => {
            if (window.scrollX !== 0 || window.scrollY !== 0) {
                window.scrollTo(0, 0);
            }
        });

        // ---- Focus: where typing goes ----
        //
        // Clicking anywhere in the page refocuses whichever input surface
        // is active (the hidden text input for normal shell use, or the
        // editor textarea when the full-screen editor is open).
        //
        // Exceptions:
        //   - the end of a text selection (a drag, or a double-click on a
        //     word): focusing an input clears the selection, which would
        //     make it impossible to copy anything from the output. The
        //     document-level keydown listener further down brings focus
        //     back as soon as a key is pressed.
        //   - on a touch screen, focusing opens the on-screen keyboard, so
        //     it only happens on a deliberate TAP: not when a finger
        //     scrolls the output to read it, not on a long press (that is
        //     how text is selected on a phone), and not on a link or a
        //     button, which do their own thing.
        const focusActiveInput = () => {
            if (this.inputMode === INPUT_EDITOR) {
                this.focusWithoutScrolling(this.editorEl);
            } else {
                this.focusWithoutScrolling(this.hiddenInput);
            }
        };

        let lastPointerType = "mouse";

        // Mouse: focus on press (and again on click, below), as always.
        document.addEventListener("pointerdown", (e) => {
            lastPointerType = e.pointerType || "mouse";
            if (lastPointerType === "mouse") {
                focusActiveInput();
            }
        });

        document.addEventListener("click", () => {
            // Touch taps are handled below; this is for mouse clicks.
            if (lastPointerType !== "mouse" || this.hasTextSelection()) {
                return;
            }
            focusActiveInput();
        });

        // Touch: a tap is a touch that ends quickly, where it started.
        // Anything that moves (a scroll) or lasts (a long press, which is
        // how a phone selects text) is left to the browser.
        //
        // The focus happens inside touchend itself, because iPhone only
        // opens the keyboard when focus moves during the touch event. And
        // the tap's default action is cancelled there, because otherwise
        // the browser goes on to handle the tap as a click on the page,
        // which moves focus away again and closes the keyboard. Links,
        // buttons and the editor's text area keep their normal behaviour:
        // they are never cancelled.
        let touchStart = null;
        document.addEventListener("touchstart", (e) => {
            if (e.touches.length !== 1) {
                touchStart = null; // two fingers: a pinch, not a tap
                return;
            }
            const t = e.touches[0];
            touchStart = { x: t.clientX, y: t.clientY, time: Date.now(), moved: false };
        }, { passive: true });

        document.addEventListener("touchmove", (e) => {
            if (!touchStart || e.touches.length !== 1) return;
            const t = e.touches[0];
            if (Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) > 10) {
                touchStart.moved = true;
            }
        }, { passive: true });

        document.addEventListener("touchend", (e) => {
            const start = touchStart;
            touchStart = null;
            if (!start || start.moved || Date.now() - start.time > 600) {
                return; // a scroll or a long press, not a tap
            }
            const target = e.target;
            if (target && typeof target.closest === "function" &&
                target.closest("a, button, input, textarea, select")) {
                return;
            }
            if (this.hasTextSelection()) {
                return;
            }
            e.preventDefault();
            focusActiveInput();
        }, { passive: false });

        // Keydown handler used while the full-screen editor is active
        // (wired up separately in editor.js when the editor opens).
        this.editorKeyHandler = (event) => {

            // Tab: indent, rather than moving focus out of the editor
            // (the browser's default for Tab in a text area). Shift+Tab
            // would move focus backwards, so it is stopped too. Esc is
            // the way out of the editor - the header says so.
            if (event.key === "Tab") {
                event.preventDefault();
                if (!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
                    this.insertIntoEditor("\t");
                }
                return;
            }

            // Ctrl+S: save the file being edited
            if (event.ctrlKey && event.key.toLowerCase() === "s") {
                event.preventDefault();
                this.saveEditor();
                return;
            }

            // Ctrl+X: save and exit the editor
            if (event.ctrlKey && event.key.toLowerCase() === "x") {
                event.preventDefault();
                this.closeEditor(true);
                return;
            }

            // Escape: exit the editor without saving. If there are unsaved
            // changes the first press only asks, and a second press
            // confirms - see closeEditor() in editor.js.
            if (event.key === "Escape") {
                event.preventDefault();
                this.closeEditor(false);
                return;
            }

            // A modifier key on its own (e.g. the Ctrl of a coming Ctrl+S)
            // is not an answer to anything.
            if (["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"].includes(event.key)) {
                return;
            }

            // Any other key means "keep editing": it withdraws a pending
            // "press Esc again to discard" question.
            this.resumeEditing();
            this.editor.modified = true;
        };

        // Text arriving in the editor without a usable keydown (touch
        // keyboards, dictation, paste from a menu) also means "keep
        // editing". Attached/detached alongside editorKeyHandler in
        // editor.js.
        this.editorInputHandler = () => {
            this.resumeEditing();
            this.editor.modified = true;
        };

        // Main keydown handler for normal shell input (also handles pager
        // keys). Kept as a named function because two listeners feed it:
        // the hidden input's own keydown, and the document-level one
        // below for keys pressed while the hidden input isn't focused.
        //
        // Browser shortcuts: a key combination is only taken away from the
        // browser (preventDefault) when the terminal actually does
        // something with it. Everything else - Ctrl+R reload, Ctrl+F
        // find, Ctrl+plus/minus zoom, Ctrl+P print, F5, F12 and so on -
        // is left alone.
        this.handleKeyDown = (e) => {

            // Ctrl+C with text selected means "copy", as in most modern
            // terminals: leave it to the browser and don't treat it as an
            // interrupt. With nothing selected it keeps its terminal
            // meaning (stop the running command / clear the typed line).
            const isCtrlC = e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "c";
            if (isCtrlC && this.hasTextSelection()) {
                return;
            }
            const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

            // While the pager ("--More--") is showing, only space/enter (advance)
            // and 'q' (quit paging) are meaningful; swallow every other
            // plain key (browser shortcuts still work).
            if (this.pager.active) {
                // Ctrl+C at a "--More--" prompt stops the command outright
                // (requestInterrupt() also closes the prompt).
                if (isCtrlC) {
                    e.preventDefault();
                    this.requestInterrupt();
                    return;
                }
                if (hasModifier) {
                    return;
                }
                e.preventDefault();

                if (e.key === " " || e.key === "Enter") {
                    this.output.lastChild.remove(); // remove the "--More--" line
                    this.pager.active = false;
                    this.pager.linesPrinted = 0;
                    this.pager.resolver();
                }

                if (e.key === "q") {
                    this.output.lastChild.remove();
                    this.pager.active = false;
                    this.pager.linesPrinted = 0;
                    this.pager.resolver(false); // signal "quit early" to the pager consumer
                }
                return;
            }

            // While an IME/predictive-text composition is in progress (common
            // on Android keyboards, and required for CJK input methods), let
            // it finish uninterrupted. The composed result will show up via
            // the "input" listener below rather than being built here from
            // individual keydown events, which mobile keyboards often don't
            // fire in a usable form (e.key === "Unidentified", etc.).
            if (e.isComposing || e.keyCode === 229) {
                return;
            }

            // Readline-style Ctrl+<key> shortcuts (Ctrl+C, Ctrl+L, Ctrl+A, etc.)
            // A command is still running. Ctrl+C stops it; every other key
            // is ignored until it finishes, so nothing typed in the
            // meantime can pile up or start a second command on top of
            // the first. (Browser shortcuts - anything with Ctrl, Cmd or
            // Alt held - are left alone.)
            if (this.busy) {
                if (isCtrlC) {
                    e.preventDefault();
                    this.requestInterrupt();
                    return;
                }
                if (!hasModifier) {
                    e.preventDefault();
                }
                return;
            }

            if (e.ctrlKey && !e.metaKey && !e.altKey) {
                switch (e.key.toLowerCase()) {
                    case "c": // Ctrl+C: cancel the current input line
                        e.preventDefault();
                        this.cancelCommand();
                        this.syncHiddenInput();
                        this.renderInput();
                        return;

                    case "l": // Ctrl+L: clear the screen
                        e.preventDefault();
                        this.clearScreen();
                        this.renderInput();
                        return;

                    case "v": // Ctrl+V: let the browser's native paste event handle it
                        return;

                    case "a": // Ctrl+A: move cursor to start of line
                        e.preventDefault();
                        this.cursorPos = 0;
                        this.syncHiddenInput();
                        this.renderInput();
                        return;

                    case "e": // Ctrl+E: move cursor to end of line
                        e.preventDefault();
                        this.cursorPos = this.currentInput.length;
                        this.syncHiddenInput();
                        this.renderInput();
                        return;

                    case "u": // Ctrl+U: delete from cursor to start of line
                        e.preventDefault();
                        this.currentInput = this.currentInput.slice(this.cursorPos);
                        this.cursorPos = 0;
                        this.syncHiddenInput();
                        this.renderInput();
                        return;

                    case "k": // Ctrl+K: delete from cursor to end of line
                        e.preventDefault();
                        this.currentInput = this.currentInput.slice(0, this.cursorPos);
                        this.syncHiddenInput();
                        this.renderInput();
                        return;

                    case "w": { // Ctrl+W: delete the word immediately before the cursor
                        e.preventDefault();
                        const before = this.currentInput.slice(0, this.cursorPos);
                        const after = this.currentInput.slice(this.cursorPos);
                        // Strip trailing whitespace, then strip the trailing "word"
                        const trimmedBefore = before.replace(/\s+$/, "").replace(/\S+$/, "");
                        this.currentInput = trimmedBefore + after;
                        this.cursorPos = trimmedBefore.length;
                        this.syncHiddenInput();
                        this.renderInput();
                        return;
                    }

                    default:
                        // Not a terminal shortcut: leave it to the browser
                        // (reload, find, zoom, print, ...). Returning here
                        // also keeps the letter from being typed.
                        return;
                }
            }

            switch (e.key) {

                case "Enter":
                    this.handleEnter();
                    break;

                case "Backspace": {
                    e.preventDefault();
                    if (this.cursorPos === 0) break;
                    // Delete one whole character as the user sees it -
                    // which for an emoji or an accented letter can be
                    // several units of the underlying string. See
                    // characterBoundary() below.
                    const start = this.characterBoundary(this.cursorPos, -1);
                    this.currentInput =
                        this.currentInput.slice(0, start) +
                        this.currentInput.slice(this.cursorPos);
                    this.cursorPos = start;
                    break;
                }

                case "ArrowUp":
                    this.historyUp();
                    break;

                case "ArrowDown":
                    this.historyDown();
                    break;

                // Left/Right step over one whole character at a time, so
                // the cursor can never stop in the middle of an emoji.
                // The terminal moves the cursor itself, so the browser
                // mustn't move the hidden field's cursor as well: some
                // browsers would report that second move as a separate
                // cursor change and the cursor would step twice.
                case "ArrowLeft":
                    e.preventDefault();
                    this.cursorPos = this.characterBoundary(this.cursorPos, -1);
                    break;

                case "ArrowRight":
                    e.preventDefault();
                    this.cursorPos = this.characterBoundary(this.cursorPos, 1);
                    break;

                case "Tab":
                    e.preventDefault();
                    this.autocomplete();
                    break;

                default:
                    // While waiting for a password, ignore printable keys entirely
                    // (password input isn't echoed/stored by this handler).
                    if (this.inputMode === INPUT_WAIT_FOR_PASSWORD){break;}

                    // Any single printable character (no modifier keys) gets
                    // inserted into currentInput at the cursor position.
                    // Recognized here means a normal physical-keyboard keydown
                    // reported a real, single-character e.key; anything else
                    // (predictive text, swipe-typing, autocorrect, IME
                    // composition - common on mobile keyboards, where e.key is
                    // often "Unidentified" or the event doesn't fire per
                    // character) is left for the "input" listener below to
                    // pick up from the native input value instead.
                    if (e.key.length === 1 &&
                        !e.metaKey &&
                        !e.altKey &&
                        !e.ctrlKey) {
                            e.preventDefault();
                            this.currentInput =
                                this.currentInput.slice(0, this.cursorPos) +
                                e.key +
                                this.currentInput.slice(this.cursorPos);
                            this.cursorPos++;
                        }
                    break;
            }
            // Keep the native hidden input's value/caret aligned with
            // whatever we just did above (including Arrow-key cursor moves,
            // which the browser also moves natively but we treat our own
            // tracking as the source of truth for consistency).
            this.syncHiddenInput();
            this.renderInput();
        };

        this.hiddenInput.addEventListener("keydown", this.handleKeyDown);

        // Keys pressed while the hidden input does NOT have focus. That
        // happens after selecting text in the output with the mouse (see
        // the click listener above, which deliberately leaves the input
        // unfocused then). Typing should simply work again, so focus goes
        // back to the hidden input and the key is handled as usual -
        // except for keys that act on the selection itself, which must
        // not move focus (moving it clears the selection):
        //   - a modifier key on its own (the "Ctrl" of a coming Ctrl+C)
        //   - anything with Cmd held (Cmd+C / Cmd+A on macOS)
        //   - Ctrl+C / Ctrl+Insert / Ctrl+A with text selected
        //   - Shift+arrows (extend the selection) and the scrolling keys
        const SELECTION_KEYS = new Set([
            "Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "ContextMenu",
            "PageUp", "PageDown", "Home", "End"
        ]);
        document.addEventListener("keydown", (e) => {
            // Tab never moves focus out of the terminal. It means
            // "complete" at the prompt and "indent" in the editor, and
            // both of those handlers have already run by the time the
            // event reaches the document - this is the catch-all for
            // everywhere else Tab or Shift+Tab could be pressed (focus on
            // a link that was just clicked, on a touch button, on the
            // page itself after selecting text). Links are opened from
            // the keyboard with the `open` command instead.
            if (e.key === "Tab") {
                e.preventDefault();
                if (this.inputMode === INPUT_EDITOR && e.target !== this.editorEl) {
                    this.focusWithoutScrolling(this.editorEl);
                    return;
                }
            }
            if (e.target === this.hiddenInput || this.inputMode === INPUT_EDITOR) {
                return; // the hidden input's / the editor's own listener has it
            }
            if (SELECTION_KEYS.has(e.key) || e.metaKey) {
                return;
            }
            if (e.shiftKey && e.key.startsWith("Arrow")) {
                return;
            }
            if (e.ctrlKey && this.hasTextSelection() &&
                ["c", "a", "insert"].includes(e.key.toLowerCase())) {
                return;
            }
            this.focusWithoutScrolling(this.hiddenInput);
            this.handleKeyDown(e);
        });

        // Handles pasting text into the shell: strips newlines (collapsing
        // multi-line paste into a single line, like a real terminal would
        // otherwise try to "run" each line) and inserts it at the cursor.
        this.hiddenInput.addEventListener("paste", (e) => {
            if (this.busy) {
                // Nothing can be typed while a command is running
                e.preventDefault();
                return;
            }
            if (this.inputMode !== INPUT_NORMAL || this.pager.active) {
                return;
            }
            e.preventDefault();
            const text = (e.clipboardData || window.clipboardData).getData("text");
            if (!text) {
                return;
            }
            const clean = text.replace(/\r\n?/g, "\n").replace(/\n/g, " ");
            this.currentInput =
                this.currentInput.slice(0, this.cursorPos) +
                clean +
                this.currentInput.slice(this.cursorPos);
            this.cursorPos += clean.length;
            this.syncHiddenInput();
            this.renderInput();
        });

        // Fallback for content a mobile keyboard commits without a usable
        // keydown (autocorrect replacements, swipe-typing whole words, IME
        // composition results). The native input's value/caret is the
        // source of truth here since keydown's e.key can't be trusted for
        // these cases - by the time this fires, our preventDefault() calls
        // above mean it only runs for edits WE didn't already apply.
        // The cursor moving inside the hidden field WITHOUT the text
        // changing - the iPhone's space-bar trackpad (hold the space bar
        // and slide), or a hardware keyboard's own handling - only shows
        // up as a selection change. Follow it, so the terminal's drawn
        // cursor moves too.
        document.addEventListener("selectionchange", () => {
            const input = this.hiddenInput;
            if (document.activeElement !== input || this.busy || this.pager.active ||
                this.inputMode === INPUT_EDITOR || this.inputMode === INPUT_WAIT_FOR_PASSWORD) {
                return;
            }
            // Only a pure cursor move: if the text differs, it is being
            // edited, and the "input" handler below deals with that.
            if (input.value !== this.currentInput) {
                return;
            }
            const position = input.selectionEnd;
            if (typeof position !== "number" || position === this.cursorPos) {
                return;
            }
            // Just after the terminal set the field's cursor itself (an
            // arrow button, typing, history), a jump elsewhere is the
            // browser undoing that - iPhone does this when focus returns to
            // the field - not the user moving it. Put the cursor back.
            const written = this._cursorWritten;
            if (written && written.position === this.cursorPos && Date.now() - written.at < 400) {
                try {
                    input.setSelectionRange(this.cursorPos, this.cursorPos);
                } catch (err) {
                    // ignore - the drawn cursor is right either way
                }
                return;
            }
            this.cursorPos = Math.max(0, Math.min(this.currentInput.length, position));
            this.renderInput();
        });

        this.hiddenInput.addEventListener("input", () => {
            if (this.busy) {
                // Text that arrives this way while a command is running
                // (mobile keyboards, dictation) is thrown away, the same
                // as key presses are.
                this.hiddenInput.value = "";
                return;
            }
            if (this.inputMode === INPUT_WAIT_FOR_PASSWORD ||
                this.inputMode === INPUT_EDITOR ||
                this.pager.active) {
                return;
            }
            this.currentInput = this.hiddenInput.value;
            this.cursorPos = this.hiddenInput.selectionStart ?? this.currentInput.length;
            this.renderInput();
        });

        // On-screen Tab/Esc buttons (touch devices only - see terminal.css).
        // mousedown is prevented so tapping the button doesn't blur/steal
        // focus away from whichever input surface is currently active.
        // Arrow buttons: the arrow keys an iPhone keyboard doesn't have.
        // Left and right move the cursor along the line (one whole
        // character at a time - see characterBoundary()); up and down step
        // back and forward through earlier commands. Shown at the prompt
        // only (see terminal.css), and they do nothing at the login
        // prompts, where history would be the wrong thing to type into a
        // user name or password.
        const moveCursor = (direction) => {
            this.cursorPos = this.characterBoundary(this.cursorPos, direction);
            this.syncHiddenInput();
            this.renderInput();
        };
        const arrowButtons = {
            "mobile-left-btn": () => moveCursor(-1),
            "mobile-right-btn": () => moveCursor(1),
            "mobile-up-btn": () => this.historyUp(),
            "mobile-down-btn": () => this.historyDown()
        };
        for (const [id, step] of Object.entries(arrowButtons)) {
            const button = document.getElementById(id);
            if (!button) continue;
            // mousedown is cancelled so the tap doesn't take focus (and the
            // keyboard) away from the input
            button.addEventListener("mousedown", (e) => e.preventDefault());
            button.addEventListener("click", () => {
                if (this.inputMode !== INPUT_NORMAL || this.busy) return;
                // Focus FIRST, then move: on iPhone, focus returning to the
                // field can put its cursor back at the end, which would
                // undo a move made before it.
                this.focusWithoutScrolling(this.hiddenInput);
                step();
            });
        }

        const mobileTabBtn = document.getElementById("mobile-tab-btn");
        if (mobileTabBtn) {
            mobileTabBtn.addEventListener("mousedown", (e) => e.preventDefault());
            mobileTabBtn.addEventListener("click", () => {
                if (this.inputMode !== INPUT_NORMAL || this.busy) return;
                this.focusWithoutScrolling(this.hiddenInput); // first - see the arrow buttons above
                this.autocomplete();
                this.syncHiddenInput();
                this.renderInput();
            });
        }

        // Touch keyboards have no Ctrl key, so this button is the only way
        // to stop a running command on a phone. Only shown while a
        // command is running (see body.command-running in terminal.css).
        const mobileStopBtn = document.getElementById("mobile-stop-btn");
        if (mobileStopBtn) {
            mobileStopBtn.addEventListener("mousedown", (e) => e.preventDefault());
            mobileStopBtn.addEventListener("click", () => {
                this.requestInterrupt();
                this.focusWithoutScrolling(this.hiddenInput);
            });
        }

        // Editor buttons for touch devices, which have no Ctrl or Esc
        // key: Save (Ctrl+S), Save & Exit (Ctrl+X) and Esc. Only shown
        // while the editor is open (see body.editor-mode in terminal.css).
        // mousedown is cancelled on each so that tapping a button doesn't
        // take focus (and the on-screen keyboard) away from the editor.
        const mobileEditorButtons = {
            "mobile-save-btn": () => this.saveEditor(),
            "mobile-save-exit-btn": () => this.closeEditor(true),
            // Esc: with unsaved changes the first tap only asks (the
            // button then reads "Discard changes"); a second tap confirms.
            "mobile-esc-btn": () => this.closeEditor(false)
        };
        for (const [id, action] of Object.entries(mobileEditorButtons)) {
            const button = document.getElementById(id);
            if (!button) continue;
            button.addEventListener("mousedown", (e) => e.preventDefault());
            button.addEventListener("click", action);
        }
    },

    // Keeps the (invisible) native #hidden-input element's value and caret
    // position in sync with our own currentInput/cursorPos tracking.
    // Needed whenever we edit currentInput ourselves rather than letting the
    // browser apply its own native edit: setting .value alone resets the
    // native caret to the end of the string, so without this, the next
    // native edit a mobile keyboard makes (autocorrect, swipe-typing, IME)
    // would start from the wrong position - and the "input" event fallback
    // listener needs an accurate baseline to read from.
    syncHiddenInput() {
        const input = this.hiddenInput;
        // Only rewrite the text if it is different: assigning a field's
        // value, even the same value, can put its cursor back at the end
        // on iPhone.
        if (input.value !== this.currentInput) {
            input.value = this.currentInput;
        }
        // Remembered so that a cursor jump the browser makes right after
        // this - undoing what was just set - is recognised as such, not
        // mistaken for the user moving the cursor (see the
        // "selectionchange" handler in bindEvents()).
        this._cursorWritten = { position: this.cursorPos, at: Date.now() };
        try {
            input.setSelectionRange(this.cursorPos, this.cursorPos);
        } catch (err) {
            // A field that can't take a selection right now - the terminal's
            // own cursor is still right.
        }
    },

    /**
     * Handles the Enter key across all input modes: executing a shell
     * command in normal mode, or advancing the username/password login
     * prompt flow. Also persists settings and re-focuses input afterward.
     */
    /**
     * Expands "!!" (the previous command) and "!N" (history entry N,
     * 1-indexed to match how `history` displays it) anywhere they appear
     * in `input`, matching real bash's basic history expansion. Runs
     * BEFORE the expanded line is recorded into history or echoed to the
     * screen, so both reflect the actual command that's about to run
     * rather than the literal "!!"/"!N" text - and so a reference never
     * points at itself.
     *
     * Deliberately QUOTE-BLIND, matching real bash: history expansion
     * happens at the readline layer before the shell has any concept of
     * quoting, so `echo '!!'` and `echo "!!"` both still expand in a real
     * interactive bash - this is the well-known gotcha behind e.g.
     * `git commit -m "fix the bug!"` failing with `bash: !": event not
     * found`. The ONLY thing that suppresses expansion, in bash or here,
     * is a backslash immediately before the "!" - which this consumes
     * (removes) as part of expansion, same as bash does, regardless of
     * whether that backslash sits inside quotes or not (history expansion
     * can't see quotes to begin with, so it can't treat a backslash
     * inside them any differently).
     * @param {string} input - Raw input line, not yet recorded in history.
     * @returns {{text: string}|{error: string}} The expanded line, or the
     *   specific "!..." reference that couldn't be resolved.
     */
    expandHistoryReferences(input) {
        let error = null;
        let result = "";

        for (let i = 0; i < input.length; i++) {
            const ch = input[i];

            if (ch === "\\" && input[i + 1] === "!") {
                // Backslash-escaped "!" - not a history reference at all;
                // consume the backslash (bash does too) and keep the "!" literal.
                result += "!";
                i++;
                continue;
            }

            if (!error && ch === "!") {
                const rest = input.slice(i + 1);
                const numMatch = rest.match(/^\d+/);

                if (rest[0] === "!") {
                    if (this.history.length === 0) {
                        error = "!!";
                        result += ch;
                        continue;
                    }
                    result += this.history[this.history.length - 1];
                    i += 1; // also consumed the second "!"
                    continue;
                }

                if (numMatch) {
                    const n = parseInt(numMatch[0], 10);
                    if (n < 1 || n > this.history.length) {
                        error = `!${numMatch[0]}`;
                        result += ch;
                        continue;
                    }
                    result += this.history[n - 1];
                    i += numMatch[0].length;
                    continue;
                }
            }

            result += ch;
        }

        return error ? { error } : { text: result };
    },

    async handleEnter({ fromLink = false } = {}) {
        // `fromLink` is true only for the command taken from a `?run=`
        // page address (see parseRunLink() in core.js). Such a command is
        // run WITHOUT alias expansion, so it is always the real `cat` or
        // `more` that runs, whatever aliases this browser has saved.

        // One command at a time: Enter does nothing while the previous
        // command is still running.
        if (this.busy) {
            return;
        }
        let input = this.currentInput.trim();

        switch (this.inputMode) {
            case INPUT_NORMAL:
                if (!input){
                    // Empty line: just print a fresh prompt, nothing to run
                    this.write(`${DEFAULT_USER}@${HOSTNAME}:${this.cwd}$`, { announce: false });
                    document.getElementById("scroll-anchor").scrollIntoView({block: "end"});
                    return;
                }
                if (input === "reset"){
                    // Hard reset: wipe saved state and reload the page. Done
                    // here, before the line is recorded in history or run,
                    // so nothing about it is saved on the way out. (The
                    // `reset` command itself - js/commands/reset.js -
                    // covers the cases that don't come through here.)
                    this.resetSession();
                    return;
                } 

                // History expansion ("!!", "!N") - resolved before this
                // line is recorded into history or echoed, so both show
                // the actual command rather than the literal reference.
                let historyExpansionFailed = false;
                if (input.includes("!")) {
                    const expansion = this.expandHistoryReferences(input);
                    if (expansion.error) {
                        historyExpansionFailed = true;
                        this.write(`${DEFAULT_USER}@${HOSTNAME}:${this.cwd}$ ${input}`, { announce: false });
                        this.write(this.formatErrorLine(`${expansion.error}: event not found`));
                    } else {
                        input = expansion.text;
                    }
                }

                if (!historyExpansionFailed) {
                    // Record the command in history (capped to MAX_HISTORY
                    // entries - see constants.js). Very long lines (e.g. a
                    // huge paste) still run, but aren't remembered, so
                    // history can't fill up browser storage.
                    if (input.length <= MAX_HISTORY_ENTRY_CHARS) {
                        this.history.push(input);
                    }
                    if (this.history.length > MAX_HISTORY) {
                        this.history.shift();
                    }
                    this.historyIndex = this.history.length;
                    this.write(`${DEFAULT_USER}@${HOSTNAME}:${this.cwd}$ ${input}`, { announce: false });

                    // Hide the live input line while the command runs, then
                    // restore it. `busy` blocks typing and Enter for the
                    // same period (see the keydown handler above).
                    document.getElementById("input-line").classList.add("hidden");
                    document.body?.classList.add("command-running");
                    this.busy = true;
                    this.interruptRequested = false;
                    try {
                        await this.execute(input, { noAlias: fromLink });
                    } catch (err) {
                        if (err instanceof TerminalInterrupt) {
                            // Ctrl+C: the command has stopped
                            this.write("^C");
                            this.lastExitCode = EXIT_INTERRUPTED;
                        } else {
                            // A bug in a command or in the shell itself.
                            // Report it and carry on, rather than leaving
                            // the terminal stuck half-way through a command.
                            console.error("Torvos: command failed unexpectedly", err);
                            this.write(this.formatErrorLine(`shell: internal error: ${err?.message ?? err}`));
                            this.lastExitCode = EXIT_FAILURE;
                        }
                    } finally {
                        this.busy = false;
                        this.interruptRequested = false;
                        document.body?.classList.remove("command-running");
                        document.getElementById("input-line").classList.remove("hidden");
                        // Read out what the command printed (see
                        // queueAnnouncement() in render.js).
                        this.flushAnnouncements();
                    }
                }

                this.focusWithoutScrolling(this.hiddenInput);
                this.currentInput = "";
                this.renderInput();
                break;
            case INPUT_WAIT_FOR_USERNAME:
                // Username entered (value itself isn't checked); move on to password prompt
                this.currentInput = "";
                this.renderInput();
                this.inputMode = INPUT_WAIT_FOR_PASSWORD;
                this.promptEl.textContent = "password:";
                this.setInputLabel("Password (what you type is not shown)");
                break;
            case INPUT_WAIT_FOR_PASSWORD:
                // This demo login flow always fails after a password attempt
                this.write("Login incorrect")
                this.currentInput = "";
                this.renderInput();
                this.inputMode = INPUT_NORMAL;
                this.renderPrompt();
                break;
        }
        document.getElementById("hidden-input").value = "";
        this.cursorPos = 0;
        // Catch up with other tabs and repair a wiped home directory
        // (see finishCommand() in core.js), then save.
        this.finishCommand();
        this.saveSettings();
        this.scrollToBottom();
    },

    // Handles Ctrl+C: prints "^C" and discards the current input line.
    cancelCommand() {
        this.write("^C");
        this.currentInput = "";
        this.renderInput();
    },

    // Moves backward (older) through command history, like pressing Up in a real shell.
    historyUp() {
        if (this.history.length === 0) return;
        if (this.historyIndex > 0) {
            this.historyIndex--;
        }
        this.currentInput = this.history[this.historyIndex] || "";
        this.cursorPos = this.currentInput.length;
        this.syncHiddenInput();
        this.renderInput();
    },

    // Moves forward (newer) through command history; past the newest entry clears the line.
    historyDown() {
        if (this.history.length === 0) return;
        if (this.historyIndex < this.history.length - 1) {
            this.historyIndex++;
            this.currentInput = this.history[this.historyIndex];
        } else {
            // Past the newest command: back to an empty line, positioned
            // just after the end of history - so the next "up" gives the
            // newest command again, as in bash.
            this.historyIndex = this.history.length;
            this.currentInput = "";
        }
        this.cursorPos = this.currentInput.length;
        this.syncHiddenInput();
        this.renderInput();
    },

    /**
     * Handles Tab-key autocompletion for the word at the cursor - not
     * necessarily the last word on the line, so completing an earlier
     * argument doesn't disturb anything typed after it. That word spans
     * from the nearest whitespace before the cursor to the nearest
     * whitespace after it (so completing mid-word replaces the whole
     * word, not just the part before the cursor).
     *
     * If the word is the very first one on the line and doesn't already
     * look like a path (no "/"), it's completed against known command and
     * alias names; otherwise it's completed as a filesystem path relative
     * to cwd. Then, like bash:
     *   - no match: nothing changes
     *   - one match: the word is completed
     *   - several matches: the word is completed as far as they all
     *     agree (their longest common prefix); if that adds nothing, the
     *     candidates are listed under the prompt instead, and the typed
     *     line is left as it was
     */
    autocomplete() {
        if (this.inputMode !== INPUT_NORMAL) return;
        if (!this.currentInput.trim()) return;

        const input = this.currentInput;

        // The word being completed, read the way the shell will read it:
        // `my\ no` and `"my no` are both the word `my no`, not `no`. See
        // shellWordAt() below.
        const word = this.shellWordAt(input, this.cursorPos);
        const partial = word.literal;                    // what to match, as the shell sees it
        const linePrefix = input.slice(0, word.start);   // everything before this word
        const lineSuffix = input.slice(word.end);        // everything after this word

        // It is a command name if it is the first word of the line, or the
        // first word after a | ; & or ( - unless it already looks like a path.
        const textBefore = linePrefix.trimEnd();
        const isFirstWord = textBefore === "" || /[|;&(]$/.test(textBefore);

        let matches;
        if (isFirstWord && !partial.includes(ROOT)) {
            const names = new Set([
                ...Object.keys(window.Commands),
                ...Object.keys(this.aliases)
            ]);
            matches = [...names].filter(name => name.startsWith(partial)).sort();
        } else {
            matches = this.findPathMatches(partial).sort();
        }

        if (matches.length === 0) {
            return;
        }

        // The longest text every candidate starts with. With a single
        // candidate that is the candidate itself.
        let completion = matches[0];
        for (const match of matches) {
            let shared = 0;
            while (shared < completion.length && completion[shared] === match[shared]) {
                shared++;
            }
            completion = completion.slice(0, shared);
        }

        if (matches.length > 1 && completion.length <= partial.length) {
            // Several candidates and nothing more to fill in: show them.
            // For paths only the last segment is shown ("docs/" rather
            // than "/home/guest/docs/"), as in a real shell.
            const MAX_LISTED = 100;
            const labels = matches.slice(0, MAX_LISTED).map(match => {
                const trimmed = match.endsWith(ROOT) ? match.slice(0, -1) : match;
                return match.slice(trimmed.lastIndexOf(ROOT) + 1);
            });
            if (matches.length > MAX_LISTED) {
                labels.push(`... and ${matches.length - MAX_LISTED} more`);
            }
            this.write(`${DEFAULT_USER}@${HOSTNAME}:${this.cwd}$ ${input}`, { announce: false });
            // Laid out in equal-width columns that fit the screen, so a
            // name is never broken across two lines on a narrow screen.
            const columnWidth = Math.max(...labels.map(label => label.length)) + 2;
            const perRow = Math.max(1, Math.floor(this.getColumns() / columnWidth));
            for (let i = 0; i < labels.length; i += perRow) {
                const row = labels.slice(i, i + perRow)
                    .map(label => label.padEnd(columnWidth))
                    .join("")
                    .trimEnd();
                this.write(row, { color: COLOR_STDOUT });
            }
            return;
        }

        // Put the completed word back on the line, written so the shell
        // reads it as ONE word: spaces and other special characters are
        // escaped (or, if the word was started inside quotes, kept inside
        // them - and the quote is closed once a whole file name is there).
        const finished = matches.length === 1 && !completion.endsWith(ROOT);
        const written = this.quoteForShell(completion, word.quote, finished);
        this.currentInput = linePrefix + written + lineSuffix;
        this.cursorPos = (linePrefix + written).length;
        this.syncHiddenInput();
        this.renderInput();
    },

    /**
     * Finds the shell word that the cursor is in (or at the end of), the
     * way the shell's own tokenizer would split the line: whitespace and
     * the operators | ; & < > ( ) separate words, but not when escaped
     * with a backslash or inside quotes.
     *
     * @param {string} line - The whole input line.
     * @param {number} cursor - The cursor position in it.
     * @returns {{start: number, end: number, literal: string, quote: string}}
     *   start/end: where the word is in the line (end may lie past the
     *     cursor, if the cursor is in the middle of the word);
     *   literal: the word's text up to the cursor AS THE SHELL WILL SEE IT -
     *     quotes removed and backslash escapes resolved;
     *   quote: "'" or '"' if the cursor is inside a quote that was opened
     *     in this word and not yet closed, otherwise "".
     */
    shellWordAt(line, cursor) {
        const SEPARATORS = "|;&<>()";
        let start = 0;
        let literal = "";
        let quote = "";

        let i = 0;
        for (; i < cursor; i++) {
            const ch = line[i];
            if (quote === "'") {
                if (ch === "'") quote = "";
                else literal += ch;
                continue;
            }
            if (quote === '"') {
                if (ch === '"') { quote = ""; continue; }
                if (ch === "\\" && i + 1 < cursor && '"\\$`!'.includes(line[i + 1])) {
                    literal += line[++i];
                    continue;
                }
                literal += ch;
                continue;
            }
            if (ch === "\\") {
                if (i + 1 < cursor) literal += line[++i]; // the escaped character itself
                continue;
            }
            if (ch === "'" || ch === '"') {
                quote = ch;
                continue;
            }
            if (/\s/.test(ch) || SEPARATORS.includes(ch)) {
                start = i + 1;
                literal = "";
                continue;
            }
            literal += ch;
        }

        // Where the word ends, if the cursor is in the middle of it.
        let end = cursor;
        let q = quote;
        for (; end < line.length; end++) {
            const ch = line[end];
            if (q) {
                if (ch === q) q = "";
                else if (q === '"' && ch === "\\") end++;
                continue;
            }
            if (ch === "\\") { end++; continue; }
            if (ch === "'" || ch === '"') { q = ch; continue; }
            if (/\s/.test(ch) || SEPARATORS.includes(ch)) break;
        }
        end = Math.min(end, line.length);

        return { start, end, literal, quote };
    },

    /**
     * Writes `text` so the shell reads it back as exactly that text, in
     * one word - the reverse of what shellWordAt() reads.
     *
     * @param {string} text - The literal text (e.g. a file name).
     * @param {string} quote - "'" or '"' to write it inside that kind of
     *   quotes (because the user had started one), or "" to escape the
     *   special characters with backslashes instead.
     * @param {boolean} close - Whether to close the quote at the end.
     * @returns {string}
     */
    quoteForShell(text, quote, close) {
        if (quote === "'") {
            // Nothing can be escaped inside single quotes: a ' is written
            // by closing them, adding an escaped ', and reopening. "!" gets
            // the same treatment, since history expansion (!!, !N) ignores
            // quotes, as in bash.
            const body = text.replace(/'/g, "'\\''").replace(/!/g, "'\\!'");
            return `'${body}${close ? "'" : ""}`;
        }
        if (quote === '"') {
            const body = text.replace(/["\\$`!]/g, "\\$&");
            return `"${body}${close ? '"' : ""}`;
        }
        // No quotes: a backslash before every character the shell would
        // otherwise act on - spaces, quotes, $, wildcards, operators,
        // history's "!". A ~ at the very start is left alone when it means
        // "home" (followed by / or nothing), so ~/notes still completes.
        let result = "";
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            const homeTilde = ch === "~" && i === 0 && (text.length === 1 || text[1] === "/");
            if (!homeTilde && /[\s'"\\$`|&;<>()*?[\]{}!~#]/.test(ch)) {
                result += "\\" + ch;
            } else {
                result += ch;
            }
        }
        return result;
    },

    /**
     * Finds filesystem entries under the appropriate directory whose name
     * starts with the given partial path's final segment, used for path
     * autocompletion. Handles both absolute-ish partials containing "/"
     * and bare names relative to the current working directory.
     * @param {string} partial - The partial path typed by the user so far.
     * @returns {string[]} Matching completions, each with a trailing "/"
     *   if the match is itself a directory.
     */
    findPathMatches(partial) {

        let directory;
        let prefix;

        if (partial.includes(ROOT)) {
            // Split off everything after the last "/" as the prefix to match,
            // and resolve the directory portion before it.
            const split = partial.split(ROOT);
            prefix = split.pop();

            directory = split.join(ROOT);

            if (directory === "") {
                directory = ROOT;
            } else {
                directory = this.fs.getFullPath(directory, this.cwd);
            }

        } else {
            // No "/" in the partial - match against entries in the current directory
            directory = this.cwd;
            prefix = partial;
        }

        const node = this.fs.getNode(directory);

        if (!node || !this.fs.isDirectory(node)) {
            return [];
        }

        // Completion lists a directory, so it needs what `ls` needs:
        // the directory must be reachable and readable.
        if (!this.fs.access(directory, ROOT, "r")) {
            return [];
        }

        return Object.keys(node.children)
            .filter(name => name.startsWith(prefix))
            // Like a real shell, hidden (dot) files are only offered once
            // the user has typed the leading "."
            .filter(name => prefix.startsWith(".") || !name.startsWith("."))
            .map(name => {
                const child = node.children[name];

                // Preserve the directory portion of the original partial as a prefix
                // on each completion result.
                const base = partial.includes(ROOT)
                    ? partial.substring(0, partial.lastIndexOf(ROOT) + 1)
                    : "";

                return base + name + (this.fs.isDirectory(child) ? ROOT : "");
            });
    }

});
