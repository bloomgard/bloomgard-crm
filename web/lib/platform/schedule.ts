/**
 * When a scheduled automation is due. Pure date arithmetic (no database), shared by the scheduler
 * and its tests. Times are India time: a trigger's "HH:MM" and a one-off's "YYYY-MM-DDTHH:MM".
 */
import type { Trigger } from './types';
import { DEFAULT_TIME } from './workflowTemplates';

export const IST = 5.5 * 3600 * 1000;

/** "9:05", "09:05", "18:30" → "HH:MM", or null. */
export function normTime(v: any): string | null {
  const m = String(v ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
}
/** "YYYY-MM-DDTHH:MM" in India time → epoch ms, or null. */
export function onceAt(at: any): number | null {
  const m = String(at || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - IST;
  return Number.isFinite(ms) && +m[4] <= 23 && +m[5] <= 59 ? ms : null;
}
/** The start of the latest daily, weekly or monthly slot at or before `now` (epoch ms), or null. */
export function latestSlot(t: Trigger, now = Date.now()): number | null {
  const [hh, mm] = (normTime(t.time) || DEFAULT_TIME).split(':').map(Number);
  for (let back = 0; back <= 62; back++) {
    const d = new Date(now + IST - back * 864e5); // its UTC fields are the India date
    const slot = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm) - IST;
    if (slot > now) continue;
    if (t.type === 'schedule.weekly' && d.getUTCDay() !== (t.weekday ?? 1)) continue;
    if (t.type === 'schedule.monthly' && d.getUTCDate() !== (t.day || 1)) continue;
    return slot;
  }
  return null;
}
/** Is a time slot due that the scheduler has not handled since `since`? */
export function slotDue(t: Trigger, since: number, now = Date.now()): boolean {
  if (t.type === 'schedule.hourly') return now - since >= (t.hours || 1) * 3600e3 - 120e3;
  if (t.type === 'schedule.once') { const at = onceAt(t.at); return at != null && at > since && at <= now; }
  const slot = latestSlot(t, now);
  return slot != null && slot > since;
}
