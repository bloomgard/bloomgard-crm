/**
 * For a case-insensitive exact match with ilike: escape the pattern characters, so text from
 * outside (an email address, a quote number) matches only itself. Without it "%@acme.com" or "%"
 * would match every row.
 */
export const likeExact = (s: string) => String(s ?? '').replace(/[\\%_]/g, (c) => `\\${c}`);

/** A value safe to place inside a PostgREST .or() filter: letters, digits and . _ + - only. */
export const filterSafe = (s: string) => /^[a-z0-9._+-]{1,120}$/i.test(String(s || ''));
