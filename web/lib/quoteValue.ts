/** Pure: no database or server imports, so tests and scripts can use it too. */
export const MONEY_KEYS = ['subtotal', 'total', 'grandtotal', 'amount'];
const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The headline amount of a quote: a subtotal/total field in its form data, else the sum of its line items. */
export function quoteValue(q: any): number {
  const dfs = (o: any): number => {
    if (!o || typeof o !== 'object') return 0;
    if (Array.isArray(o)) { for (const x of o) { const v = dfs(x); if (v) return v; } return 0; }
    for (const [k, v] of Object.entries(o)) {
      if (MONEY_KEYS.includes(norm(k))) {
        const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
        if (n > 0) return n;
      }
    }
    for (const v of Object.values(o)) { const r = dfs(v); if (r) return r; }
    return 0;
  };
  const fromMeta = dfs(q.custom_metadata);
  if (fromMeta) return fromMeta;
  return (q.quotation_items || []).reduce((s: number, i: any) => s + Number(i.quantity || 0) * Number(i.item_rate || 0), 0);
}
