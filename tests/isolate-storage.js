/**
 * Isolates localStorage before any app script can touch it. Must be the
 * very first script test.html loads.
 *
 * localStorage is shared per-origin, not per-page - without this, booting
 * a test terminal (and every test's filesystem resets/mutations) would
 * read and overwrite the exact same keys the real app at index.html
 * uses, potentially destroying a real saved session. Swapping in a
 * throwaway in-memory store here means test.html can never touch
 * anything outside its own tab, no matter what the app code does.
 */
(function () {
    "use strict";
    const inMemoryStorage = {};
    const fakeLocalStorage = {
        getItem(key) {
            return Object.prototype.hasOwnProperty.call(inMemoryStorage, key) ? inMemoryStorage[key] : null;
        },
        setItem(key, value) { inMemoryStorage[key] = String(value); },
        removeItem(key) { delete inMemoryStorage[key]; },
        clear() { for (const key of Object.keys(inMemoryStorage)) delete inMemoryStorage[key]; },
    };
    Object.defineProperty(window, "localStorage", {
        value: fakeLocalStorage,
        writable: true,
        configurable: true,
    });

    // The app also keeps a per-tab copy of its shell state in
    // sessionStorage. That is already separate for every tab, so the
    // real page is never at risk from it - but swapping it out too means
    // a reload of this test page starts clean rather than from whatever
    // the previous test run left behind.
    const inMemorySession = {};
    Object.defineProperty(window, "sessionStorage", {
        value: {
            getItem(key) {
                return Object.prototype.hasOwnProperty.call(inMemorySession, key) ? inMemorySession[key] : null;
            },
            setItem(key, value) { inMemorySession[key] = String(value); },
            removeItem(key) { delete inMemorySession[key]; },
            clear() { for (const key of Object.keys(inMemorySession)) delete inMemorySession[key]; },
        },
        writable: true,
        configurable: true,
    });
})();
