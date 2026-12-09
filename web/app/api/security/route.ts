import { withCtx } from '@/lib/platform/route';
import { pqTlsStatus } from '@/lib/security/pqTls';

/** For checking a deployment: is the server's outgoing TLS using hybrid ML-KEM? (any signed-in user) */
export const GET = withCtx(async () => ({ tls: pqTlsStatus(), node: process.version }));
