/** Pure: no database or server imports, so tests and scripts can use it too. */
export const MONEY_KEYS = ['subtotal', 'total', 'grandtotal', 'amount'];
const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The headline amount of a quote: a subtotal/total field in its form data, else the sum of its line
 * items. The form's single sections are searched, never its tables: a row's own "amount" or "total"
 * is one line, not the quote, and a line item can still carry an older copy of itself in its
 * custom_metadata (saves before 2026-12-13), which is a past revision.
 */
export function quoteValue(q: any): number {
  const dfs = (o: any): number => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return 0;
    for (const [k, v] of Object.entries(o)) {
      if (MONEY_KEYS.includes(norm(k)) && (typeof v === 'number' || typeof v === 'string')) {
        const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
        if (n > 0) return n;
      }
    }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'custom_metadata' || Array.isArray(v)) continue;
      const r = dfs(v);
      if (r) return r;
    }
    return 0;
  };
  const fromMeta = dfs(q?.custom_metadata);
  if (fromMeta) return fromMeta;
  return (q?.quotation_items || []).reduce((s: number, i: any) =>
    s + (Number(i.item_br) || Number(i.quantity || 0) * Number(i.item_rate || 0)), 0);
}
