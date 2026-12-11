import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * The one way the CMA calls an address someone else chose (a plugin, a webhook, an automation's
 * "call a web address" step). A name is looked up and every address it gives must be public; the
 * connection then goes to the address that was checked, so a name cannot point somewhere else between
 * the check and the call (DNS rebinding). No redirects. The answer is cut off at maxBytes while it
 * streams in, not after.
 */

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(a, p, 'ipv6');

/** An address on the public internet: not private, loopback, link-local, reserved, multicast or a v4 tunnel. */
export function isPublicIp(ip: string): boolean {
  const v = net.isIP(ip);
  if (!v) return false;
  if (v === 6) {
    // an IPv4 address carried in IPv6 (::ffff:a.b.c.d or ::ffff:7f00:1) is judged as that IPv4 address
    const m = ip.toLowerCase().match(/^(?:0{0,4}:){0,5}:?ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
    if (m) {
      const v4 = m[1] || [parseInt(m[2], 16) >> 8, parseInt(m[2], 16) & 255, parseInt(m[3], 16) >> 8, parseInt(m[3], 16) & 255].join('.');
      return isPublicIp(v4);
    }
  }
  return !blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

export class UnsafeAddress extends Error {}

/** Plain http to localhost: only in development and the local test run. */
export const localDevAllowed = () => process.env.NODE_ENV !== 'production' || process.env.E2E_LOCAL_URLS === '1';
const isLocalDev = (u: URL) => localDevAllowed() && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);

/** Checks the address as written; the call itself checks again where the name points. */
export function checkUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UnsafeAddress(`"${String(raw).slice(0, 200)}" is not a valid address.`); }
  if (isLocalDev(u)) return u;
  if (u.protocol !== 'https:') throw new UnsafeAddress('The address must start with https://.');
  if (u.username || u.password) throw new UnsafeAddress('The address must not carry a user name or password.');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || /\.(local|internal|localhost|home|lan|intranet|corp)$/.test(host)) throw new UnsafeAddress('The address must be on the public internet.');
  if (net.isIP(host) && !isPublicIp(host)) throw new UnsafeAddress('The address must be on the public internet.');
  if (u.port && !['443', ''].includes(u.port)) throw new UnsafeAddress('Use the standard https port (443).');
  return u;
}

/** dns lookup that refuses the whole name if any address it gives is not public. */
function guardedLookup(hostname: string, options: any, cb: (err: Error | null, address?: any, family?: number) => void) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as dns.LookupAddress[];
    if (!list.length) return cb(new UnsafeAddress(`${hostname} has no address.`));
    const bad = list.find((a) => !isPublicIp(a.address));
    if (bad) return cb(new UnsafeAddress(`${hostname} points to a private or reserved address, so it is not called.`));
    if (options?.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

export type SafeResponse = { ok: boolean; status: number; headers: http.IncomingHttpHeaders; text: () => Promise<string> };

export async function safeFetch(raw: string | URL, o: {
  method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number; signal?: AbortSignal;
} = {}): Promise<SafeResponse> {
  const u = checkUrl(String(raw));
  const local = isLocalDev(u);
  const maxBytes = o.maxBytes ?? 1_000_000;
  const timeoutMs = o.timeoutMs ?? 10_000;
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise<SafeResponse>((resolve, reject) => {
    const req = lib.request(u, {
      method: o.method || 'GET',
      headers: { ...(o.body != null ? { 'Content-Length': String(Buffer.byteLength(o.body)) } : {}), ...(o.headers || {}) },
      ...(local ? {} : { lookup: guardedLookup as any }),
      timeout: timeoutMs,
      // a fresh connection each time: a kept-alive one could have been opened to an address checked earlier
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new UnsafeAddress(`The answer was larger than ${Math.round(maxBytes / 1000)} KB.`)); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        const status = res.statusCode || 0;
        const text = Buffer.concat(chunks).toString('utf8');
        // a redirect is not followed: the new address would not have been checked
        resolve({ ok: status >= 200 && status < 300, status, headers: res.headers, text: async () => text });
      });
      res.on('error', reject);
    });
    const abort = () => req.destroy(Object.assign(new Error('The request was stopped.'), { name: 'AbortError' }));
    if (o.signal) { if (o.signal.aborted) abort(); else o.signal.addEventListener('abort', abort, { once: true }); }
    req.on('timeout', () => req.destroy(Object.assign(new Error(`No answer within ${timeoutMs / 1000} seconds.`), { name: 'AbortError' })));
    req.on('error', reject);
    if (o.body != null) req.write(o.body);
    req.end();
  });
}
