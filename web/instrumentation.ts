/** Runs once when a server instance starts (Next.js instrumentation). */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { enablePqTls } = await import('./lib/security/pqTls');
    enablePqTls();   // hybrid X25519 + ML-KEM-768 for every outgoing TLS connection
    const { reportEnv } = await import('./lib/security/env');
    reportEnv();     // names of missing, weak or browser-exposed settings, never their values
  }
}
