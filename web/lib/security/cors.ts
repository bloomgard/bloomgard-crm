/**
 * Which other origins may call the API from a browser. The website calls its own origin and needs
 * none of this; the Android app (Capacitor) runs on https://localhost or capacitor://localhost.
 * Anything else is refused by name: no wildcard, and never with credentials. More can be added with
 * CORS_ALLOWED_ORIGINS (comma-separated, exact origins).
 */
const APP_ORIGINS = ['https://localhost', 'capacitor://localhost', 'http://localhost'];

export function allowedOrigins(): string[] {
  const extra = String(process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return [...APP_ORIGINS, ...extra];
}

/** True when `origin` is this deployment itself (whatever its host name) or on the allow-list. */
export function originAllowed(origin: string | null, host: string | null): boolean {
  if (!origin) return true;                       // not a browser cross-origin call (server, curl, same-origin GET)
  try {
    const u = new URL(origin);
    if (host && u.host === host) return true;
  } catch { return false; }
  return allowedOrigins().includes(origin);
}

/** CORS headers for a response: the caller's origin echoed only when allowed. */
export function corsHeaders(request: Request, methods = 'GET, POST, OPTIONS'): Record<string, string> {
  const origin = request.headers.get('origin');
  const h: Record<string, string> = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
    Vary: 'Origin',
  };
  if (origin && allowedOrigins().includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
