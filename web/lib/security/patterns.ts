/**
 * Attack patterns in a request's address (path and query string): script injection, SQL injection,
 * path traversal, template and prototype injection, and cloud metadata addresses. Kept apart from
 * the security log so the proxy can load it on every request without the database client.
 */
const PATTERNS: Array<[string, RegExp]> = [
  ['xss', /<\s*script|javascript:|on(error|load)\s*=|<\s*svg[^>]*on\w+\s*=/i],
  ['sqli', /('|%27)\s*(or|and)\s*('|%27)?\d*('|%27)?\s*=\s*('|%27)?\d|union(\s|%20|\+)+select|;\s*drop\s+table|--\s*$|\bsleep\s*\(\s*\d/i],
  ['traversal', /(\.\.|%2e%2e)(\/|%2f|\\|%5c)/i],
  ['injection', /\$\{jndi:|\{\{\s*constructor|__proto__|\$where|\$ne\b/i],
  ['ssrf', /169\.254\.169\.254|metadata\.google\.internal|\[::1\]|localhost:\d/i],
];
export function suspiciousIn(s: string): string[] {
  let decoded = s;
  try { decoded = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { /* keep the raw text */ }
  return PATTERNS.filter(([, re]) => re.test(s) || re.test(decoded)).map(([name]) => name);
}

