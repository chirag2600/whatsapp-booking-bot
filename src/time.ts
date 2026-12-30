import type { Business, Lang, Weekday } from './types.ts';

export const WEEKDAYS: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES: Record<Lang, string[]> = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "+05:30" -> 330 */
export function offsetMinutes(utcOffset: string): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(utcOffset);
  if (!m) throw new Error(`Bad utcOffset "${utcOffset}", expected like +05:30`);
  const v = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -v : v;
}

/** Business-local calendar date (YYYY-MM-DD) of an instant. */
export function localDate(at: Date, biz: Business): string {
  const d = new Date(at.getTime() + offsetMinutes(biz.utcOffset) * 60_000);
  return d.toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): Weekday {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** Local date + "HH:MM" in the business's zone -> UTC instant. */
export function localToUtc(date: string, hhmm: string, biz: Business): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, m) - offsetMinutes(biz.utcOffset) * 60_000);
}

export function clock(at: Date, biz: Business): string {
  const d = new Date(at.getTime() + offsetMinutes(biz.utcOffset) * 60_000);
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

export function dayLabel(date: string, biz: Business, lang: Lang, now: Date): string {
  const today = localDate(now, biz);
  if (date === today) return lang === 'hi' ? 'आज' : 'Today';
  if (date === addDays(today, 1)) return lang === 'hi' ? 'कल' : 'Tomorrow';
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAY_NAMES[lang][d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "Tomorrow, 5:00 PM" in the business's zone. */
export function when(startUtc: string | Date, biz: Business, lang: Lang, now: Date): string {
  const at = typeof startUtc === 'string' ? new Date(startUtc) : startUtc;
  return `${dayLabel(localDate(at, biz), biz, lang, now)}, ${clock(at, biz)}`;
}
