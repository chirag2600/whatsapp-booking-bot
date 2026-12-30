import { addDays, localDate, localToUtc, weekdayOf } from './time.ts';
import type { Business } from './types.ts';
import type { Store } from './store.ts';

/** All slot starts (UTC) the business offers on a local date, ignoring bookings. */
export function slotsOn(biz: Business, date: string): Date[] {
  const windows = biz.openingHours[weekdayOf(date)] ?? [];
  const out: Date[] = [];
  for (const [open, close] of windows) {
    const end = localToUtc(date, close, biz).getTime();
    for (let t = localToUtc(date, open, biz).getTime(); t + biz.slotMinutes * 60_000 <= end; t += biz.slotMinutes * 60_000) {
      out.push(new Date(t));
    }
  }
  return out;
}

/** Free slots on a local date: open, far enough ahead, and with room left. */
export function freeSlots(biz: Business, store: Store, date: string, now: Date): Date[] {
  const earliest = now.getTime() + biz.minLeadMinutes * 60_000;
  const all = slotsOn(biz, date).filter((s) => s.getTime() >= earliest);
  if (!all.length) return [];
  const counts = store.countsBetween(biz.id, all[0].toISOString(), new Date(all[all.length - 1].getTime() + 1).toISOString());
  return all.filter((s) => (counts.get(s.toISOString()) ?? 0) < biz.capacity);
}

export function isFree(biz: Business, store: Store, startUtc: string, now: Date): boolean {
  const at = new Date(startUtc);
  return freeSlots(biz, store, localDate(at, biz), now).some((s) => s.getTime() === at.getTime());
}

/** Local dates within the booking window that still have at least one free slot. */
export function openDays(biz: Business, store: Store, now: Date): string[] {
  const today = localDate(now, biz);
  const days: string[] = [];
  for (let i = 0; i < biz.daysAhead; i++) {
    const d = addDays(today, i);
    if (freeSlots(biz, store, d, now).length) days.push(d);
  }
  return days;
}
