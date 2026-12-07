import { withCtx } from '@/lib/platform/route';
import { mailContacts } from '@/lib/mail/contacts';

/** GET — addresses this person has used or heard from (their own mail only), for New message suggestions. */
export const GET = withCtx(async (ctx) => ({ contacts: await mailContacts(ctx) }));
