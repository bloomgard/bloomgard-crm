import { NextResponse, type NextRequest } from 'next/server';
import { hit, ipOf, ruleFor, sessionOf } from '@/lib/rateLimit';

/**
 * Before every API route: a per-caller request limit (lib/rateLimit.ts). Over the limit, the route
 * is not run and the caller gets 429 with Retry-After. Sign-in itself goes to Supabase, which has
 * its own limits.
 */
export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const rule = ruleFor(path);
  if (!rule || request.method === 'OPTIONS') return NextResponse.next();
  const session = rule.perSession ? sessionOf(request.headers) : null;
  const ok = hit(`${rule.name}:ip:${ipOf(request.headers)}`, rule.limit, rule.windowMs)
    && (!session || hit(`${rule.name}:s:${session}`, rule.perSession!, rule.windowMs));
  if (!ok) {
    return NextResponse.json(
      { error: 'Too many requests. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rule.windowMs / 1000)) } },
    );
  }
  return NextResponse.next();
}

export const config = { matcher: '/api/:path*' };
