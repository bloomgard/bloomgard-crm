import { NextResponse, type NextRequest } from 'next/server';
import { hit, ipOf, ruleFor, sessionOf, maxBodyFor } from '@/lib/rateLimit';
import { allowedOrigins, corsHeaders, originAllowed } from '@/lib/security/cors';
import { suspiciousIn } from '@/lib/security/patterns';

/**
 * Before every API route, in this order:
 *  1. a body larger than the route allows is refused (413) before it is read;
 *  2. a state-changing call from another website's page is refused (403): the API takes a Bearer token,
 *     which other sites cannot send, so this is a second line against cross-site request forgery;
 *  3. a per-caller request limit (lib/rateLimit.ts): over it, 429 with Retry-After;
 *  4. attack patterns in the address are flagged to the security log (not blocked: search text can be odd).
 * Public routes (plugins, client links, email webhooks, the scheduler) are called by other servers and
 * check their own keys and signatures, so step 2 skips them.
 */
const CROSS_SITE_EXEMPT = /^\/api\/(public|inbound-email|cron)(\/|$)/;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  NextResponse.json({ error }, { status, headers });

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const origin = request.headers.get('origin');
  // CORS: only the named app origins (lib/security/cors.ts), answered here for every route
  const cors = origin && allowedOrigins().includes(origin) ? corsHeaders(request, 'GET, POST, PUT, PATCH, DELETE, OPTIONS') : null;
  if (request.method === 'OPTIONS') return cors ? new NextResponse(null, { status: 204, headers: cors }) : NextResponse.next();

  const length = Number(request.headers.get('content-length') || 0);
  const max = maxBodyFor(path);
  if (length > max) return refuse(413, `That request is too large (over ${Math.round(max / 1024)} KB).`);

  if (WRITE.has(request.method) && !CROSS_SITE_EXEMPT.test(path)) {
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    if (!originAllowed(origin, host)) {
      return refuse(403, 'Requests from other websites are not accepted.');
    }
  }

  const rule = ruleFor(path);
  if (rule) {
    const session = rule.perSession ? sessionOf(request.headers) : null;
    const ok = hit(`${rule.name}:ip:${ipOf(request.headers)}`, rule.limit, rule.windowMs)
      && (!session || hit(`${rule.name}:s:${session}`, rule.perSession!, rule.windowMs));
    if (!ok) {
      void import('@/lib/security/alerts').then((m) => m.noteRateLimited({ request, rule: rule.name })).catch(() => {});
      return refuse(429, 'Too many requests. Please wait a moment and try again.', { 'Retry-After': String(Math.ceil(rule.windowMs / 1000)) });
    }
  }

  const where = `${path}${request.nextUrl.search}`;
  const kinds = suspiciousIn(where);
  if (kinds.length) void import('@/lib/security/alerts').then((m) => m.noteSuspicious({ request, kinds, where })).catch(() => {});

  const res = NextResponse.next();
  if (cors) for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

export const config = { matcher: '/api/:path*' };
