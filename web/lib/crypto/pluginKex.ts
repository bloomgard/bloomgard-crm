import crypto from 'crypto';

/**
 * Post-quantum hybrid key agreement for a plugin's signing secret, so the secret itself never travels.
 *
 *   plugin → CMA   key_exchange: { kem: "ML-KEM-768+X25519", mlkem_public, x25519_public }   (base64 SPKI DER)
 *   CMA → plugin   key_exchange: { kem, ciphertext, x25519_public }                          (base64)
 *
 * Both sides compute
 *   ss_kem = ML-KEM-768 shared secret (FIPS 203), ss_dh = X25519(own private, other's public)
 *   salt   = SHA-256("bloomgard-kex-v1" | workspace | plugin | mlkem_public | x25519_public(plugin) | ciphertext | x25519_public(CMA))
 *   secret = "bga2_" + base64url(HKDF-SHA256(ikm = ss_kem ‖ ss_dh, salt, info = "bloomgard plugin secret v1", 32 bytes))
 *
 * Hybrid: an attacker has to break both ML-KEM-768 and X25519. The salt binds the secret to this workspace,
 * this plugin and the exact public values, so nothing can be swapped in between. Recorded traffic stays
 * useless even to a future quantum computer. The exchange travels inside a request authenticated by the
 * plugin's key over TLS.
 */

export const KEX_NAME = 'ML-KEM-768+X25519';

export class KexError extends Error {}

let available: boolean | null = null;
/** ML-KEM needs Node 24.7+ built with OpenSSL 3.5. */
export function kexAvailable(): boolean {
  if (available != null) return available;
  try {
    const { publicKey } = crypto.generateKeyPairSync('ml-kem-768' as any);
    (crypto as any).encapsulate(publicKey);
    available = true;
  } catch { available = false; }
  return available;
}

const b64 = (s: unknown, what: string, max: number) => {
  const v = String(s ?? '');
  if (!v || v.length > max || !/^[A-Za-z0-9+/=_-]+$/.test(v)) throw new KexError(`key_exchange.${what} must be base64.`);
  return Buffer.from(v, 'base64');
};
const spki = (der: Buffer, type: string, what: string) => {
  let k: crypto.KeyObject;
  try { k = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }); } catch { throw new KexError(`key_exchange.${what} is not a public key (SPKI DER).`); }
  if (k.asymmetricKeyType !== type) throw new KexError(`key_exchange.${what} must be an ${type} public key.`);
  return k;
};

export function deriveSecret(o: { workspace: string; plugin: string; mlkemPub: Buffer; xPub: Buffer; ciphertext: Buffer; cmaXPub: Buffer; ssKem: Buffer; ssDh: Buffer }) {
  const salt = crypto.createHash('sha256');
  for (const part of [Buffer.from('bloomgard-kex-v1'), Buffer.from(o.workspace), Buffer.from(o.plugin), o.mlkemPub, o.xPub, o.ciphertext, o.cmaXPub]) {
    const len = Buffer.alloc(4); len.writeUInt32BE(part.length);
    salt.update(len).update(part);   // length-prefixed: no two different inputs give the same salt
  }
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.concat([o.ssKem, o.ssDh]), salt.digest(), Buffer.from('bloomgard plugin secret v1'), 32));
  return `bga2_${key.toString('base64url')}`;
}

/** The CMA's half. Returns what to send back and the secret to keep. */
export function answerKeyExchange(input: any, bind: { workspace: string; plugin: string }) {
  if (!input || typeof input !== 'object') throw new KexError('key_exchange must be an object.');
  if (input.kem !== KEX_NAME) throw new KexError(`key_exchange.kem must be "${KEX_NAME}".`);
  if (!kexAvailable()) throw new KexError('This CMA cannot do the post-quantum key exchange yet. Register without key_exchange to get the secret directly.');
  const mlkemPub = b64(input.mlkem_public, 'mlkem_public', 4000);
  const xPub = b64(input.x25519_public, 'x25519_public', 200);
  const mlkemKey = spki(mlkemPub, 'ml-kem-768', 'mlkem_public');
  const xKey = spki(xPub, 'x25519', 'x25519_public');

  const { sharedKey: ssKem, ciphertext } = (crypto as any).encapsulate(mlkemKey) as { sharedKey: Buffer; ciphertext: Buffer };
  const eph = crypto.generateKeyPairSync('x25519');
  const ssDh = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: xKey });
  if (ssDh.every((b) => b === 0)) throw new KexError('key_exchange.x25519_public is a weak key.');
  const cmaXPub = eph.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;

  const secret = deriveSecret({ ...bind, mlkemPub, xPub, ciphertext, cmaXPub, ssKem, ssDh });
  return {
    secret,
    response: { kem: KEX_NAME, ciphertext: ciphertext.toString('base64'), x25519_public: cmaXPub.toString('base64') },
  };
}

/** The plugin's half, for tests and for plugins written in Node: make keys, then finish with the CMA's answer. */
export function pluginKeyExchange() {
  const kem = crypto.generateKeyPairSync('ml-kem-768' as any);
  const x = crypto.generateKeyPairSync('x25519');
  const mlkemPub = kem.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const xPub = x.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  return {
    request: { kem: KEX_NAME, mlkem_public: mlkemPub.toString('base64'), x25519_public: xPub.toString('base64') },
    finish(answer: { ciphertext: string; x25519_public: string }, bind: { workspace: string; plugin: string }) {
      const ciphertext = Buffer.from(answer.ciphertext, 'base64');
      const cmaXPub = Buffer.from(answer.x25519_public, 'base64');
      const ssKem = (crypto as any).decapsulate(kem.privateKey, ciphertext) as Buffer;
      const ssDh = crypto.diffieHellman({ privateKey: x.privateKey, publicKey: crypto.createPublicKey({ key: cmaXPub, format: 'der', type: 'spki' }) });
      return deriveSecret({ ...bind, mlkemPub, xPub, ciphertext, cmaXPub, ssKem, ssDh });
    },
  };
}
