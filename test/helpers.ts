import { Bot, type BotOptions } from '../src/bot.ts';
import { loadBusinesses, loadConfig } from '../src/config.ts';
import { Store } from '../src/store.ts';
import type { Inbound, Out, Outgoing } from '../src/types.ts';

// Wednesday 30 Dec 2026, 9:00 AM in India.
export const WED_9AM = new Date('2026-12-30T03:30:00Z');

export function makeBot(opts: BotOptions & { kind?: string; clock?: { now: Date } } = {}) {
  const clock = opts.clock ?? { now: WED_9AM };
  const cfg = loadConfig({ DEFAULT_BUSINESS: opts.kind ?? 'clinic', OWNER_PHONE: '919111111111', WHATSAPP_PHONE_NUMBER_ID: 'PNID' } as NodeJS.ProcessEnv);
  const bot = new Bot(new Store(':memory:'), loadBusinesses(cfg), cfg.defaultBusiness, { now: () => clock.now, ...opts });
  return { bot, clock };
}

let seq = 0;
export function customer(bot: Bot, from = '919800000001', profileName = 'Priya Deshmukh') {
  const send = (m: Partial<Inbound>) =>
    bot.handle({ messageId: `m${++seq}`, from, profileName, phoneNumberId: 'PNID', kind: 'text', ...m } as Inbound);
  return {
    say: (text: string) => send({ kind: 'text', text }),
    tap: (choiceId: string) => send({ kind: 'choice', choiceId }),
    raw: send,
  };
}

/** The customer-facing messages of a reply (owner alerts left out). */
export const mine = (r: Outgoing[], to = '919800000001') => r.filter((o) => o.to === to).map((o) => o.message);
export const body = (o: Out) => (o.kind === 'text' ? o.text : o.kind === 'template' ? o.bodyParams.join(' ') : o.body);
export const ids = (o: Out) => (o.kind === 'buttons' ? o.buttons.map((b) => b.id) : o.kind === 'list' ? o.rows.map((r) => r.id) : []);
export const titles = (o: Out) => (o.kind === 'buttons' ? o.buttons.map((b) => b.title) : o.kind === 'list' ? o.rows.map((r) => r.title) : []);
