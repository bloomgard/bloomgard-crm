/**
 * What may be written to a log or an audit record. Passwords, tokens, keys and session data never
 * are: their values are replaced, wherever they sit in the object, and anything that looks like a
 * credential is replaced even under an innocent key. Email addresses are shortened to their first
 * letter and domain, which still tells an admin whose account it was.
 */

const SECRET_KEY = /pass(word|wd)?|secret|token|api[_-]?key|authori[sz]ation|cookie|session|otp|totp|mfa[_-]?code|code[_-]?verifier|private[_-]?key|signature|credential|bearer|refresh/i;

/** Values that are credentials whatever their key: JWTs, bearer headers, Bloomgard and provider keys, sealed secrets. */
const SECRET_VALUE: Array<[RegExp, string]> = [
  [/eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/g, '[jwt]'],
  [/\bBearer\s+[\w.~+/-]{16,}=*/gi, 'Bearer [redacted]'],
  [/\b(bgp|bgk|sk|pk|rk|re|whsec|sk-or-v1|sk-ant)[_-][\w-]{12,}/g, '[key]'],
  [/enc:v1:[\w]+:[\w+/=]{16,}/g, '[sealed]'],
];

export function maskEmail(email: string): string {
  const s = String(email || '');
  const at = s.lastIndexOf('@');
  if (at < 1) return s ? '[email]' : '';
  return `${s[0]}***${s.slice(at)}`;
}

export function redactString(s: string): string {
  let out = String(s);
  for (const [re, rep] of SECRET_VALUE) out = out.replace(re, rep);
  return out;
}

/**
 * A redacted deep copy. `emails: 'mask'` also shortens addresses found in string values
 * (for console logs); audit records keep the actor's own address, which an admin needs.
 */
export function redact<T = any>(value: T, o: { emails?: 'keep' | 'mask'; depth?: number } = {}): T {
  const depth = o.depth ?? 0;
  if (depth > 8) return '[deep]' as any;
  if (value == null) return value;
  if (typeof value === 'string') {
    const r = redactString(value);
    return (o.emails === 'mask' ? r.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (m) => maskEmail(m)) : r).slice(0, 2000) as any;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, { ...o, depth: depth + 1 })) as any;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as any).slice(0, 60)) {
    out[k] = SECRET_KEY.test(k) && v != null && v !== '' && typeof v !== 'boolean' ? '[redacted]' : redact(v, { ...o, depth: depth + 1 });
  }
  return out as T;
}

/** console.* with redaction: for anything that may carry request data. */
export const safeLog = {
  info: (msg: string, data?: any) => console.log(msg, data === undefined ? '' : JSON.stringify(redact(data, { emails: 'mask' }))),
  warn: (msg: string, data?: any) => console.warn(msg, data === undefined ? '' : JSON.stringify(redact(data, { emails: 'mask' }))),
  error: (msg: string, data?: any) => console.error(msg, data === undefined ? '' : JSON.stringify(redact(data, { emails: 'mask' }))),
};
