/**
 * Calculated fields on the quote form ("{{Qty}} * {{Rate}}") are worked out with this small
 * arithmetic reader instead of running the formula as JavaScript. A formula is written in Settings
 * (or by the AI builder), and running it as code would let it do anything in every teammate's
 * browser; this only knows numbers, + - * / %, brackets, and min, max, round, floor, ceil and abs.
 * Anything else makes the formula fail (null), never run.
 */

type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'id'; v: string };

const FUNCS: Record<string, (...a: number[]) => number> = {
  min: Math.min, max: Math.max, abs: Math.abs, floor: Math.floor, ceil: Math.ceil,
  round: (x: number, d = 0) => { const f = 10 ** Math.max(0, Math.min(10, Math.trunc(d))); return Math.round(x * f) / f; },
};

function tokens(src: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  const s = String(src);
  if (s.length > 2000) return null;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (num) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
    const id = /^(Math\.)?[a-z]+/i.exec(s.slice(i));
    if (id) { out.push({ t: 'id', v: id[0].replace(/^Math\./, '').toLowerCase() }); i += id[0].length; continue; }
    if ('+-*/%(),'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    return null;
  }
  return out;
}

/** The formula's value, or null when it is not plain arithmetic or does not give a finite number. */
export function evaluateFormula(src: string): number | null {
  const toks = tokens(src);
  if (!toks || !toks.length) return null;
  let p = 0;
  let depth = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
  const fail = () => { throw new Error('bad formula'); };

  const primary = (): number => {
    const tk = toks[p++];
    if (!tk) return fail();
    if (tk.t === 'num') return tk.v;
    if (tk.t === 'op' && tk.v === '(') {
      if (++depth > 50) fail();
      const v = expr();
      if (!isOp(')')) fail();
      p++; depth--;
      return v;
    }
    if (tk.t === 'op' && (tk.v === '-' || tk.v === '+')) { const v = unary(); return tk.v === '-' ? -v : v; }
    if (tk.t === 'id' && FUNCS[tk.v] && isOp('(')) {
      p++;
      const args: number[] = [];
      if (!isOp(')')) { args.push(expr()); while (isOp(',')) { p++; args.push(expr()); } }
      if (!isOp(')')) fail();
      p++;
      return FUNCS[tk.v](...args);
    }
    return fail();
  };
  const unary = (): number => primary();
  const term = (): number => {
    let v = unary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = toks[p++].v as string;
      const r = unary();
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const expr = (): number => {
    let v = term();
    while (isOp('+') || isOp('-')) {
      const op = toks[p++].v as string;
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };

  try {
    const v = expr();
    if (p !== toks.length) return null;
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}
