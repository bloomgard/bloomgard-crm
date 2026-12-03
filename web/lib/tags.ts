/**
 * Colour tags on quotes. Every quote has one; a new quote starts orange. Stored on the quote as
 * custom_fields.color_tag (a JSON column the quote form never writes, so saving a revision keeps it).
 */
export const TAGS = ['orange', 'blue', 'red', 'yellow', 'green', 'purple', 'white', 'black'] as const;
export type Tag = (typeof TAGS)[number];
export const DEFAULT_TAG: Tag = 'orange';

export const TAG_STYLE: Record<Tag, { label: string; fill: string; ring: string }> = {
  orange: { label: 'Orange', fill: '#ea5420', ring: '#ea5420' },
  blue: { label: 'Blue', fill: '#2747d8', ring: '#2747d8' },
  red: { label: 'Red', fill: '#d6213b', ring: '#d6213b' },
  yellow: { label: 'Yellow', fill: '#f2c230', ring: '#c99a0c' },
  green: { label: 'Green', fill: '#1f9d55', ring: '#1f9d55' },
  purple: { label: 'Purple', fill: '#7c3aed', ring: '#7c3aed' },
  white: { label: 'White', fill: '#ffffff', ring: '#9aa1ad' },
  black: { label: 'Black', fill: '#16181d', ring: '#16181d' },
};

export const isTag = (v: any): v is Tag => TAGS.includes(String(v || '').toLowerCase() as Tag);
/** "Blue", " BLUE " or "blue" → blue; anything else → null. */
export const toTag = (v: any): Tag | null => (isTag(String(v || '').trim().toLowerCase()) ? (String(v).trim().toLowerCase() as Tag) : null);
/** A quote's tag: what was set, else the default. */
export const tagOf = (q: any): Tag => toTag(q?.custom_fields?.color_tag) || DEFAULT_TAG;
