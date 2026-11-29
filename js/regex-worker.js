/**
 * Regular-expression search-and-replace over a list of lines, in a form
 * that can run either on the page or in a background worker.
 *
 * Why a worker: a regular expression typed by the user (`sed 's/…/…/'`)
 * can be one that takes practically forever on certain input - e.g.
 * `(a+)+$` against a long run of "a" followed by something else.
 * JavaScript has no way to interrupt a regular expression once it has
 * started, so run on the page it would freeze the whole tab, with Ctrl+C
 * unable to help. Run in a worker, the page stays responsive, and the
 * worker can simply be shut down if the expression takes too long or the
 * user presses Ctrl+C. See regexReplaceLines() in js/terminal/core.js,
 * which is the only caller.
 *
 * This ONE file is loaded two ways:
 *   - by index.html as an ordinary script, which only defines
 *     applyRegexReplace() (used directly for simple patterns that can't
 *     be slow, and wherever workers aren't available);
 *   - by `new Worker("js/regex-worker.js")`, where it also listens for
 *     jobs and posts back the results.
 */
(function (scope) {
    "use strict";

    /**
     * @param {Object} job
     * @param {string[]} job.lines - The text, one entry per line.
     * @param {string} job.pattern - Regular expression source.
     * @param {string} job.flags - RegExp flags ("g" or "").
     * @param {string} job.replacement - Replacement text.
     * @param {number|null} job.address - If set, only this line number
     *   (1-based) is changed; otherwise every line is.
     * @returns {string[]} The lines after replacement.
     */
    function applyRegexReplace(job) {
        const regex = new RegExp(job.pattern, job.flags);
        return job.lines.map((line, index) => {
            if (job.address !== null && job.address !== index + 1) {
                return line;
            }
            return line.replace(regex, job.replacement);
        });
    }

    scope.applyRegexReplace = applyRegexReplace;

    // Only when running as a worker: do jobs as they arrive.
    const isWorker = typeof WorkerGlobalScope !== "undefined" && scope instanceof WorkerGlobalScope;
    if (isWorker) {
        scope.onmessage = (event) => {
            const { id, job } = event.data;
            try {
                scope.postMessage({ id, lines: applyRegexReplace(job) });
            } catch (err) {
                scope.postMessage({ id, error: String(err && err.message ? err.message : err) });
            }
        };
    }
})(typeof self !== "undefined" ? self : globalThis);
