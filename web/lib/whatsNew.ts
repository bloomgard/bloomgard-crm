/**
 * The "What's new" pop-up (components/WhatsNew.tsx) shows on every visit until the person ticks
 * "Don't show again", kept on this device per release. Bump RELEASE with the next release notes and
 * everyone sees them once more.
 */
export const WHATS_NEW_RELEASE = '2026-12';
export const WHATS_NEW_KEY = `bg_whats_new_hidden_${WHATS_NEW_RELEASE}`;

/**
 * Automated test browsers (navigator.webdriver) don't see it, so it never covers the screens other
 * tests drive; the pop-up's own test sets this key to see it.
 */
export const WHATS_NEW_FORCE_KEY = 'bg_whats_new_force';
