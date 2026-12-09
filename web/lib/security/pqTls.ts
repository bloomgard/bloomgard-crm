import tls from 'node:tls';

/**
 * Post-quantum key exchange for every TLS connection the server opens (Supabase, Resend, the AI
 * providers): hybrid X25519 + ML-KEM-768 (X25519MLKEM768) first, so a recording of today's traffic
 * cannot be decrypted later by a quantum computer, and classic X25519 / P-256 / P-384 after it for
 * any host that has not moved yet. Hybrid means the connection stays at least as strong as X25519
 * even if ML-KEM were ever broken. Browsers already do the same with our own domains (Vercel offers
 * X25519MLKEM768).
 *
 * Needs Node with OpenSSL 3.5+ (Node 24). On an older runtime nothing changes and pqTlsStatus() says so.
 */
export const PQ_GROUPS = 'X25519MLKEM768:X25519:P-256:P-384';
let state: { hybrid: boolean; groups: string; openssl: string; reason?: string } | null = null;

export function enablePqTls() {
  if (state) return state;
  const openssl = process.versions.openssl || 'unknown';
  try {
    tls.createSecureContext({ ecdhCurve: PQ_GROUPS });   // throws if this OpenSSL does not know the group
    tls.DEFAULT_ECDH_CURVE = PQ_GROUPS;
    state = { hybrid: true, groups: PQ_GROUPS, openssl };
  } catch (e: any) {
    state = { hybrid: false, groups: String(tls.DEFAULT_ECDH_CURVE), openssl, reason: e?.message || 'unsupported' };
    console.warn(`[security] hybrid ML-KEM TLS not available on OpenSSL ${openssl}: ${state.reason}`);
  }
  return state;
}

export const pqTlsStatus = () => state || enablePqTls();
