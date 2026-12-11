import crypto from 'crypto';

/**
 * Secrets at rest (plugin signing secrets, webhook secrets): AES-256-GCM under CMA_SECRETS_KEY, which lives
 * only in the server's environment, never in the database or the code. A stolen database copy then holds
 * no secret that can sign as the CMA.
 *
 *   enc:v1:<key id>:<base64 iv | tag | ciphertext>
 *
 * Each value is bound to where it belongs (the workspace and the field) as associated data, so a sealed
 * secret copied into another plugin or workspace does not open. CMA_SECRETS_KEY_OLD is still read after a
 * key change, until every secret has been written again. Without CMA_SECRETS_KEY, values are kept as they
 * are, so a deploy never breaks a workspace; old plain values keep working either way.
 *
 * The prototype and production share one database, so they must have the same CMA_SECRETS_KEY.
 */

type Key = { id: string; key: Buffer };
const derive = (raw: string): Key => ({
  id: crypto.createHash('sha256').update(`bloomgard key id\0${raw}`).digest('hex').slice(0, 8),
  key: Buffer.from(crypto.hkdfSync('sha256', Buffer.from(raw, 'utf8'), Buffer.from('bloomgard-cma'), Buffer.from('secrets at rest v1'), 32)),
});
let cache: { raw: string; old: string; cur: Key | null; all: Key[] } | null = null;
function keys() {
  const raw = process.env.CMA_SECRETS_KEY || '', old = process.env.CMA_SECRETS_KEY_OLD || '';
  if (cache?.raw === raw && cache.old === old) return cache;
  if (raw && raw.length < 32) throw new Error('CMA_SECRETS_KEY must be at least 32 characters.');
  const cur = raw ? derive(raw) : null;
  cache = { raw, old, cur, all: [cur, old ? derive(old) : null].filter(Boolean) as Key[] };
  return cache;
}

export const isSealed = (v: unknown): v is string => typeof v === 'string' && v.startsWith('enc:v1:');
export const sealingOn = () => !!keys().cur;

/** Encrypt for storage. `where` names its place, e.g. `${tenantId}:app:secret`. */
export function sealSecret(plain: string | null | undefined, where: string): string | null | undefined {
  if (!plain || isSealed(plain)) return plain;
  const k = keys().cur;
  if (!k) return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k.key, iv);
  c.setAAD(Buffer.from(where, 'utf8'));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `enc:v1:${k.id}:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

/** Decrypt a stored value; a plain (older) value is returned as it is. Throws if it was tampered with or moved. */
export function openSecret(stored: string | null | undefined, where: string): string {
  if (!stored) return '';
  if (!isSealed(stored)) return stored;
  const [, , id, b64] = stored.split(':');
  const k = keys().all.find((x) => x.id === id);
  if (!k) throw new Error('A stored secret was sealed with a key this server does not have (CMA_SECRETS_KEY).');
  const raw = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', k.key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(where, 'utf8'));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}
