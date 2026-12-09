import crypto from 'crypto';
import { db, AgentCtx } from '@/lib/agent/core';
import { likeExact } from '@/lib/sql';

export const INBOUND_DOMAIN = 'inbound.bloomgard.co';

/** One part of an address: lower case letters and digits, words joined by "-", at most `max` long. */
const part = (s: any, max: number) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');

/** The parts before the random digits: email name, profile name, workspace name. */
export function addressStem(o: { email: string; fullName?: string | null; company?: string | null }) {
  return [part(String(o.email || '').split('@')[0], 16), part(o.fullName, 20), part(o.company, 16)].filter(Boolean).join('.');
}

/**
 * A personal forwarding address nobody else has, in any workspace:
 * <email name>.<profile name>.<workspace name>.<5 random digits>@inbound.bloomgard.co
 * (e.g. sanjeev.sanjeev-kumar.jeevan-ecotex.48213@…). At most 61 characters before the @.
 */
export async function uniqueForwardingAddress(o: { email: string; fullName?: string | null; company?: string | null }) {
  const stem = addressStem(o) || 'inbox';
  for (let i = 0; i < 10; i++) {
    const local = `${stem}.${crypto.randomInt(10000, 100000)}`;
    const address = `${local}@${INBOUND_DOMAIN}`;
    const [{ data: person }, { data: workspace }] = await Promise.all([
      db.from('profiles').select('id').ilike('inbound_email', likeExact(address)).limit(1),
      db.from('tenants').select('id').or(`inbound_routing_id.eq.${local},routing_slug.eq.${local}`).limit(1),
    ]);
    if (!person?.length && !workspace?.length) return address;
  }
  throw new Error('Could not find a free forwarding address. Try again.');
}

/** Give the signed-in person their own forwarding address. One they already have is kept as it is. */
export async function claimForwardingAddress(ctx: AgentCtx): Promise<{ address: string; created: boolean }> {
  const { data: me } = await db.from('profiles').select('inbound_email, full_name, email').eq('id', ctx.userId).maybeSingle();
  if (me?.inbound_email) return { address: me.inbound_email, created: false };
  const address = await uniqueForwardingAddress({ email: me?.email || ctx.email, fullName: me?.full_name || ctx.profile?.full_name, company: ctx.tenant?.company_name });
  const { error } = await db.from('profiles').update({ inbound_email: address }).eq('id', ctx.userId).is('inbound_email', null);
  if (error) throw new Error(error.message);
  const { data: after } = await db.from('profiles').select('inbound_email').eq('id', ctx.userId).maybeSingle();
  return { address: after?.inbound_email || address, created: after?.inbound_email === address };
}

/** Stop using a personal address: mail sent to it is refused from then on. */
export async function releaseForwardingAddress(ctx: AgentCtx) {
  const { error } = await db.from('profiles').update({ inbound_email: null }).eq('id', ctx.userId);
  if (error) throw new Error(error.message);
  return { ok: true };
}
