import { T, hasDevanagari } from './i18n.ts';
import { ruleIntent, type Intent } from './intents.ts';
import { cleanName } from './names.ts';
import type { Agent } from './agent/agent.ts';
import type { IntentModel } from './llm.ts';
import { freeSlots, isFree, openDays } from './slots.ts';
import type { Store } from './store.ts';
import { addDays, clock, dayLabel, localDate, when } from './time.ts';
import type { Booking, Business, Customer, Inbound, Lang, Out, Outgoing } from './types.ts';

export interface BotOptions {
  agent?: Agent; // tool-calling agent for typed messages; wins over model when both are set
  model?: IntentModel; // older mode: an LLM that only classifies messages the keyword rules don't understand
  now?: () => Date;
  reminderTemplate?: string;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/** Everything one incoming message needs while it is being handled. */
interface Ctx {
  biz: Business;
  c: Customer;
  m: Inbound;
  now: Date;
  out: Out[];
  alerts: Outgoing[];
}

const MAX_ROWS = 10; // WhatsApp list messages allow 10 rows
const NAME_BREAKOUTS = new Set(['greet', 'cancel', 'hours', 'prices', 'location', 'mine', 'lang_en', 'lang_hi']);
const YES = new Set(['yes', 'y', 'ok', 'okay', 'confirm', 'sure', 'done', 'haan', 'han', 'haa', 'ha', 'ji', 'theek', 'thik', 'हाँ', 'हां', 'जी', 'ठीक']);
const NO = new Set(['no', 'not', 'nahi', 'nahin', 'nai', 'mat', 'cancel', 'wait', 'नहीं', 'मत']);

/** "yes", "haan ji", "ok book it": a short reply that starts with a yes and has no no in it. */
function isYes(text: string): boolean {
  const w = text.toLowerCase().split(/[\s,.!]+/).filter(Boolean);
  return w.length > 0 && w.length <= 4 && YES.has(w[0]) && !w.some((x) => NO.has(x));
}

/** Simple messages the keyword rules answer well; everything else goes to the agent when one is set. */
function rulesAreEnough(intent: Intent, text: string): boolean {
  const n = text.trim().split(/\s+/).length;
  if (['lang_en', 'lang_hi', 'thanks'].includes(intent.name)) return true;
  if (intent.name === 'greet' && n <= 3) return true;
  if (['hours', 'prices', 'location'].includes(intent.name) && n <= 4) return true;
  if (intent.name === 'book' && n <= 2 && !intent.serviceId && !intent.day) return true;
  return false;
}

/** One line of memory for what the bot sent, including the options it offered. */
function summarize(out: Out[]): string {
  return out
    .map((o) => {
      if (o.kind === 'text') return o.text;
      if (o.kind === 'template') return o.bodyParams.join(' ');
      const opts = o.kind === 'buttons' ? o.buttons.map((b) => b.title) : o.rows.map((r) => r.title);
      return `${o.body} [options: ${opts.join(', ')}]`;
    })
    .join('\n');
}

/**
 * The conversation engine. It takes one parsed WhatsApp message and returns the messages to send
 * back. It never talks to WhatsApp itself, so the same engine runs behind n8n, behind the built-in
 * webhook, in the terminal simulator and in tests.
 */
export class Bot {
  readonly store: Store;
  private businesses = new Map<string, Business>();
  private byPhone = new Map<string, Business>();
  private defaultId: string;
  private opts: BotOptions;

  constructor(store: Store, businesses: Business[], defaultBusinessId: string, opts: BotOptions = {}) {
    this.store = store;
    this.opts = opts;
    for (const b of businesses) {
      this.businesses.set(b.id, b);
      if (b.phoneNumberId) this.byPhone.set(b.phoneNumberId, b);
    }
    if (!this.businesses.has(defaultBusinessId)) throw new Error(`Unknown default business "${defaultBusinessId}"`);
    this.defaultId = defaultBusinessId;
  }

  now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  business(phoneNumberId?: string): Business {
    return (phoneNumberId && this.byPhone.get(phoneNumberId)) || this.businesses.get(this.defaultId)!;
  }

  allBusinesses(): Business[] {
    return [...this.businesses.values()];
  }

  async handle(m: Inbound): Promise<Outgoing[]> {
    const now = this.now();
    if (this.store.alreadyProcessed(m.messageId, now)) return [];
    const biz = this.business(m.phoneNumberId);
    const c = this.store.getCustomer(biz.id, m.from);
    if (m.text && hasDevanagari(m.text)) c.lang = 'hi';
    const ctx: Ctx = { biz, c, m, now, out: [], alerts: [] };

    if (m.kind === 'choice' && m.choiceId) this.onChoice(ctx, m.choiceId);
    else if (m.kind === 'text' && m.text?.trim()) await this.onText(ctx, m.text.trim());
    else ctx.out.push({ kind: 'text', text: this.t(ctx).nonText }, this.menuMsg(ctx));

    if (this.opts.agent) {
      const said = m.kind === 'choice' ? `[tapped ${m.choiceId}]` : m.text?.trim();
      if (said) this.store.remember(biz.id, c.waId, 'user', said, now);
      if (ctx.out.length) this.store.remember(biz.id, c.waId, 'assistant', summarize(ctx.out), now);
    }
    c.isNew = false;
    this.store.saveCustomer(c, now);
    return [...ctx.out.map((message) => ({ to: m.from, phoneNumberId: m.phoneNumberId ?? biz.phoneNumberId, message })), ...ctx.alerts];
  }

  /** Claims every reminder that is due now and returns the template messages to send. */
  dueReminders(): Outgoing[] {
    const now = this.now();
    const out: Outgoing[] = [];
    for (const biz of this.businesses.values()) {
      for (const b of this.store.claimDueReminders(biz.id, now, biz.reminderHoursBefore)) {
        out.push({
          to: b.waId,
          phoneNumberId: biz.phoneNumberId,
          message: {
            kind: 'template',
            name: this.opts.reminderTemplate ?? 'appointment_reminder',
            lang: b.lang,
            bodyParams: [b.name, biz.name, when(b.startUtc, biz, b.lang, now)],
            buttonPayloads: [`confirm:${b.id}`, `resched:${b.id}`],
          },
        });
      }
    }
    return out;
  }

  // ---------- message builders ----------

  private t(ctx: Ctx) {
    return T[ctx.c.lang];
  }
  private w(ctx: Ctx) {
    return ctx.biz.words[ctx.c.lang];
  }
  private svcName(ctx: Ctx, id: string): string {
    return ctx.biz.services.find((s) => s.id === id)?.name[ctx.c.lang] ?? id;
  }

  private menuMsg(ctx: Ctx, body?: string): Out {
    const t = this.t(ctx);
    const w = this.w(ctx);
    return {
      kind: 'list',
      body: body ?? t.hello(ctx.biz.name),
      button: t.menuButton,
      rows: [
        { id: 'm:book', title: w.book },
        { id: 'm:hours', title: t.menuRows.hours },
        { id: 'm:prices', title: w.prices },
        { id: 'm:location', title: t.menuRows.location },
        { id: 'm:mine', title: t.menuRows.mine },
        { id: 'm:staff', title: t.menuRows.staff },
        { id: ctx.c.lang === 'en' ? 'lang:hi' : 'lang:en', title: t.menuRows.lang },
      ],
    };
  }

  private answer(ctx: Ctx, text: string): void {
    const t = this.t(ctx);
    ctx.out.push({ kind: 'buttons', body: text, buttons: [{ id: 'm:book', title: t.book }, { id: 'menu', title: t.menu }] });
  }

  private askService(ctx: Ctx): void {
    const w = this.w(ctx);
    ctx.c.session = { step: 'service', rescheduleId: ctx.c.session.rescheduleId };
    ctx.out.push({
      kind: 'list',
      body: w.pickService,
      button: w.book.length <= 20 ? w.book : this.t(ctx).book,
      rows: ctx.biz.services.slice(0, MAX_ROWS).map((s) => ({ id: `svc:${s.id}`, title: s.name[ctx.c.lang], description: s.price })),
    });
  }

  private askDay(ctx: Ctx, intro?: string): void {
    const t = this.t(ctx);
    const days = openDays(ctx.biz, this.store, ctx.now);
    ctx.c.session.step = 'day';
    if (!days.length) {
      ctx.c.session = { step: 'idle' };
      ctx.out.push(this.menuMsg(ctx, t.noDays));
      return;
    }
    ctx.out.push({
      kind: 'list',
      body: intro ? `${intro}\n\n${t.pickDay}` : t.pickDay,
      button: t.dayButton,
      rows: days.slice(0, MAX_ROWS).map((d) => ({ id: `day:${d}`, title: dayLabel(d, ctx.biz, ctx.c.lang, ctx.now) })),
    });
  }

  private askSlot(ctx: Ctx, day: string, offset = 0, intro?: string): void {
    const t = this.t(ctx);
    const slots = freeSlots(ctx.biz, this.store, day, ctx.now);
    if (!slots.length) return this.askDay(ctx, intro ? `${intro}\n\n${t.noSlots}` : t.noSlots);
    ctx.c.session.step = 'slot';
    ctx.c.session.day = day;
    const page = slots.slice(offset);
    const more = page.length > MAX_ROWS;
    const rows = page.slice(0, more ? MAX_ROWS - 1 : MAX_ROWS).map((s) => ({ id: `slot:${s.toISOString()}`, title: clock(s, ctx.biz) }));
    if (more) rows.push({ id: `more:${day}:${offset + MAX_ROWS - 1}`, title: t.moreTimes });
    const head = t.pickSlot(dayLabel(day, ctx.biz, ctx.c.lang, ctx.now));
    ctx.out.push({ kind: 'list', body: intro ? `${intro}\n\n${head}` : head, button: t.slotButton, rows });
  }

  private askName(ctx: Ctx): void {
    const t = this.t(ctx);
    ctx.c.session.step = 'name';
    const known = ctx.c.name ?? cleanName(ctx.m.profileName);
    if (known) {
      ctx.c.session.name = known;
      ctx.out.push({ kind: 'buttons', body: t.nameHint(known), buttons: [{ id: 'name:use', title: t.useName(known) }] });
    } else {
      ctx.out.push({ kind: 'text', text: this.w(ctx).askName });
    }
  }

  private askConfirm(ctx: Ctx): void {
    const t = this.t(ctx);
    const s = ctx.c.session;
    s.step = 'confirm';
    ctx.out.push({
      kind: 'buttons',
      body: t.confirm(s.name!, this.svcName(ctx, s.serviceId!), when(s.slot!, ctx.biz, ctx.c.lang, ctx.now)),
      buttons: [
        { id: 'ok:book', title: t.yes },
        { id: 'ok:change', title: t.change },
        { id: 'ok:no', title: t.cancelFlow },
      ],
    });
  }

  private showMine(ctx: Ctx, intro?: string): void {
    const t = this.t(ctx);
    const list = this.store.upcomingFor(ctx.biz.id, ctx.c.waId, ctx.now);
    ctx.c.session = { step: 'idle' };
    if (!list.length) return this.answer(ctx, intro ? `${intro}\n\n${t.noBookings}` : t.noBookings);
    ctx.out.push({
      kind: 'list',
      body: intro ? `${intro}\n\n${t.yourBookings}` : t.yourBookings,
      button: t.bookingsButton,
      rows: list.slice(0, MAX_ROWS).map((b) => ({
        id: `bk:${b.id}`,
        title: when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now),
        description: `${this.svcName(ctx, b.serviceId)} · ${b.name}`,
      })),
    });
  }

  private ownerAlert(ctx: Ctx, text: (t: (typeof T)['en']) => string): void {
    if (!ctx.biz.ownerPhone) return;
    const lang: Lang = ctx.biz.ownerLang ?? 'en';
    ctx.alerts.push({
      to: ctx.biz.ownerPhone,
      phoneNumberId: ctx.biz.phoneNumberId ?? ctx.m.phoneNumberId,
      message: { kind: 'text', text: text(T[lang] as (typeof T)['en']) },
    });
  }

  private ownBooking(ctx: Ctx, id: number): Booking | null {
    const b = this.store.getBooking(id);
    if (!b || b.businessId !== ctx.biz.id || b.waId !== ctx.c.waId || b.status !== 'booked') return null;
    if (new Date(b.startUtc) <= ctx.now) return null;
    return b;
  }

  // ---------- button and list replies ----------

  private onChoice(ctx: Ctx, id: string): void {
    const t = this.t(ctx);
    const s = ctx.c.session;
    const [kind, ...rest] = id.split(':');
    const arg = rest.join(':');
    const ownerLang: Lang = ctx.biz.ownerLang ?? 'en';

    switch (kind) {
      case 'menu':
        ctx.c.session = { step: 'idle' };
        return void ctx.out.push(this.menuMsg(ctx));
      case 'm':
        return this.onIntent(ctx, { name: ({ book: 'book', hours: 'hours', prices: 'prices', location: 'location', mine: 'mine', staff: 'staff' } as const)[arg as 'book'] ?? 'greet' }, '');
      case 'lang':
        ctx.c.lang = arg === 'hi' ? 'hi' : 'en';
        return void ctx.out.push(this.menuMsg(ctx, T[ctx.c.lang].langSet));
      case 'svc':
        if (!ctx.biz.services.some((x) => x.id === arg)) return this.askService(ctx);
        s.serviceId = arg;
        return this.askDay(ctx);
      case 'day':
        if (!s.serviceId) return this.askService(ctx);
        return this.askSlot(ctx, arg);
      case 'more': {
        const [day, off] = arg.split(':');
        if (!s.serviceId) return this.askService(ctx);
        return this.askSlot(ctx, day, Number(off) || 0);
      }
      case 'slot': {
        if (!s.serviceId) return this.askService(ctx);
        if (!isFree(ctx.biz, this.store, arg, ctx.now)) return this.askSlot(ctx, localDate(new Date(arg), ctx.biz), 0, t.taken);
        s.slot = arg;
        if (s.rescheduleId) {
          const b = this.ownBooking(ctx, s.rescheduleId);
          if (!b) return this.showMine(ctx, t.notFound);
          s.step = 'confirm';
          return void ctx.out.push({
            kind: 'buttons',
            body: t.rescheduleConfirm(this.svcName(ctx, b.serviceId), when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now), when(arg, ctx.biz, ctx.c.lang, ctx.now)),
            buttons: [{ id: 'rs:ok', title: t.yes }, { id: 'ok:no', title: t.keep }],
          });
        }
        return this.askName(ctx);
      }
      case 'name':
        if (!s.slot || !s.serviceId) return this.askService(ctx);
        s.name = s.name ?? ctx.c.name ?? cleanName(ctx.m.profileName);
        if (!s.name) return this.askName(ctx);
        return this.askConfirm(ctx);
      case 'ok':
        if (arg === 'change') return this.askService(ctx);
        if (arg === 'no') {
          ctx.c.session = { step: 'idle' };
          return void ctx.out.push(this.menuMsg(ctx, t.flowCancelled));
        }
        return this.book(ctx);
      case 'rs':
        return this.applyReschedule(ctx);
      case 'bk': {
        const b = this.ownBooking(ctx, Number(arg));
        if (!b) return this.showMine(ctx, t.notFound);
        return void ctx.out.push({
          kind: 'buttons',
          body: t.bookingActions(this.svcName(ctx, b.serviceId), when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now)),
          buttons: [
            { id: `resched:${b.id}`, title: t.reschedule },
            { id: `cancel:${b.id}`, title: t.cancelBooking },
            { id: 'menu', title: t.keep },
          ],
        });
      }
      case 'cancel': {
        const b = this.ownBooking(ctx, Number(arg));
        if (!b) return this.showMine(ctx, t.notFound);
        this.store.cancelBooking(b.id);
        ctx.c.session = { step: 'idle' };
        ctx.out.push(this.menuMsg(ctx, t.cancelled(when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now))));
        return this.ownerAlert(ctx, (o) => o.ownerCancel(b.name, ctx.biz.services.find((x) => x.id === b.serviceId)?.name[ownerLang] ?? b.serviceId, when(b.startUtc, ctx.biz, ownerLang, ctx.now), b.waId));
      }
      case 'resched': {
        const b = this.ownBooking(ctx, Number(arg));
        if (!b) return this.showMine(ctx, t.notFound);
        ctx.c.session = { step: 'day', serviceId: b.serviceId, rescheduleId: b.id };
        return this.askDay(ctx);
      }
      case 'confirm': {
        const b = this.ownBooking(ctx, Number(arg));
        if (!b) return this.showMine(ctx, t.notFound);
        this.store.setReminder(b.id, 'confirmed');
        return void ctx.out.push({ kind: 'text', text: t.visitConfirmed });
      }
      default:
        return void ctx.out.push(this.menuMsg(ctx, t.unknown));
    }
  }

  private book(ctx: Ctx): void {
    const t = this.t(ctx);
    const s = ctx.c.session;
    if (!s.serviceId || !s.slot || !s.name) return this.askService(ctx);
    const b = this.store.createBooking(
      { businessId: ctx.biz.id, waId: ctx.c.waId, name: s.name, serviceId: s.serviceId, startUtc: s.slot, lang: ctx.c.lang },
      ctx.biz.capacity,
      ctx.now,
    );
    if (!b) {
      s.slot = undefined;
      return this.askSlot(ctx, s.day ?? localDate(ctx.now, ctx.biz), 0, t.taken);
    }
    ctx.c.name = s.name;
    ctx.c.session = { step: 'idle' };
    ctx.out.push({ kind: 'buttons', body: t.booked(when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now), ctx.biz.reminderHoursBefore), buttons: [{ id: 'm:mine', title: t.menuRows.mine }, { id: 'menu', title: t.menu }] });
    const ol: Lang = ctx.biz.ownerLang ?? 'en';
    this.ownerAlert(ctx, (o) => o.ownerNew(b.name, ctx.biz.services.find((x) => x.id === b.serviceId)?.name[ol] ?? b.serviceId, when(b.startUtc, ctx.biz, ol, ctx.now), b.waId));
  }

  private applyReschedule(ctx: Ctx): void {
    const t = this.t(ctx);
    const s = ctx.c.session;
    const b = s.rescheduleId ? this.ownBooking(ctx, s.rescheduleId) : null;
    if (!b || !s.slot) return this.showMine(ctx, t.notFound);
    const moved = this.store.moveBooking(b.id, s.slot, ctx.biz.capacity);
    if (!moved) return this.askSlot(ctx, s.day ?? localDate(new Date(s.slot), ctx.biz), 0, t.taken);
    ctx.c.session = { step: 'idle' };
    ctx.out.push({ kind: 'buttons', body: t.moved(when(moved.startUtc, ctx.biz, ctx.c.lang, ctx.now)), buttons: [{ id: 'm:mine', title: t.menuRows.mine }, { id: 'menu', title: t.menu }] });
    const ol: Lang = ctx.biz.ownerLang ?? 'en';
    this.ownerAlert(ctx, (o) => o.ownerMoved(moved.name, ctx.biz.services.find((x) => x.id === moved.serviceId)?.name[ol] ?? moved.serviceId, when(moved.startUtc, ctx.biz, ol, ctx.now), moved.waId));
  }

  // ---------- typed text ----------

  private async onText(ctx: Ctx, text: string): Promise<void> {
    const s = ctx.c.session;
    const rules = ruleIntent(text, ctx.biz, ctx.c.lang);

    if (s.step === 'name') {
      if (NAME_BREAKOUTS.has(rules.name)) return this.onIntent(ctx, rules, text);
      const name = cleanName(text);
      if (!name) return void ctx.out.push({ kind: 'text', text: this.t(ctx).badName });
      s.name = name;
      return this.askConfirm(ctx);
    }

    // A typed number or name while a list is open picks from that list.
    const picked = this.pickFromOpenList(ctx, text);
    if (picked) return this.onChoice(ctx, picked);

    // "yes" / "haan" while a confirmation is showing counts as tapping Confirm.
    if (s.step === 'confirm' && isYes(text))
      return this.onChoice(ctx, s.rescheduleId ? 'rs:ok' : 'ok:book');

    if (this.opts.agent && !rulesAreEnough(rules, text)) {
      if (await this.runAgent(ctx, text)) return;
    }

    let intent = rules;
    const model = this.opts.agent ? undefined : this.opts.model;
    if (model && (rules.name === 'unknown' || (rules.name === 'greet' && text.split(/\s+/).length > 3))) {
      try {
        intent = await model.classify(text, ctx.biz, ctx.c.lang, localDate(ctx.now, ctx.biz));
      } catch (e) {
        this.opts.log?.('llm_failed', { error: String(e) });
      }
    }
    return this.onIntent(ctx, intent, text);
  }

  /**
   * Hands a typed message to the agent and turns what it decided into WhatsApp messages. Returns
   * false when the agent failed, so the caller answers with the keyword rules instead.
   */
  private async runAgent(ctx: Ctx, text: string): Promise<boolean> {
    const agent = this.opts.agent!;
    const t = this.t(ctx);
    const r = await agent.run({
      biz: ctx.biz,
      store: this.store,
      waId: ctx.c.waId,
      now: ctx.now,
      text,
      lang: ctx.c.lang,
      session: ctx.c.session,
      customerName: ctx.c.name,
      profileName: ctx.m.profileName,
      history: this.store.recall(ctx.biz.id, ctx.c.waId, ctx.now),
    });
    this.opts.log?.(r.ok ? 'agent_turn' : 'agent_fallback', {
      steps: r.steps,
      tools: r.trace.filter((x) => x.type === 'tool').map((x) => (x as { name: string }).name),
      ...(r.ok ? { citations: r.citations, pending: r.pending?.kind } : { reason: r.reason }),
    });
    if (!r.ok) return false;

    if (r.handoff) {
      ctx.c.session = { step: 'idle' };
      ctx.out.push({ kind: 'text', text: t.staff(this.w(ctx).place) });
      this.ownerAlert(ctx, (o) => o.ownerStaff(ctx.c.waId, Array.from(`${text} (${r.handoff})`).slice(0, 300).join('')));
      return true;
    }

    const p = r.pending;
    if (p?.kind === 'book') {
      ctx.c.session = { step: 'confirm', serviceId: p.serviceId, slot: p.startUtc, name: p.name, day: localDate(new Date(p.startUtc), ctx.biz) };
      if (r.reply) ctx.out.push({ kind: 'text', text: r.reply });
      this.askConfirm(ctx);
      return true;
    }
    if (p?.kind === 'reschedule') {
      const b = this.ownBooking(ctx, p.bookingId);
      if (!b) return false;
      ctx.c.session = { step: 'confirm', serviceId: b.serviceId, slot: p.newStartUtc, rescheduleId: b.id, day: localDate(new Date(p.newStartUtc), ctx.biz) };
      if (r.reply) ctx.out.push({ kind: 'text', text: r.reply });
      ctx.out.push({
        kind: 'buttons',
        body: t.rescheduleConfirm(this.svcName(ctx, b.serviceId), when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now), when(p.newStartUtc, ctx.biz, ctx.c.lang, ctx.now)),
        buttons: [{ id: 'rs:ok', title: t.yes }, { id: 'ok:no', title: t.keep }],
      });
      return true;
    }
    if (p?.kind === 'cancel') {
      const b = this.ownBooking(ctx, p.bookingId);
      if (!b) return false;
      ctx.c.session = { step: 'idle' };
      if (r.reply) ctx.out.push({ kind: 'text', text: r.reply });
      ctx.out.push({
        kind: 'buttons',
        body: t.bookingActions(this.svcName(ctx, b.serviceId), when(b.startUtc, ctx.biz, ctx.c.lang, ctx.now)),
        buttons: [{ id: `cancel:${b.id}`, title: t.cancelBooking }, { id: 'menu', title: t.keep }],
      });
      return true;
    }
    if (r.availability) {
      // Times the agent talked about become tappable rows, built from the tool result, not the model's text.
      const a = r.availability;
      ctx.c.session = { step: 'slot', serviceId: a.serviceId, day: a.date, rescheduleId: ctx.c.session.rescheduleId };
      ctx.out.push({
        kind: 'list',
        body: Array.from(r.reply || t.pickSlot(dayLabel(a.date, ctx.biz, ctx.c.lang, ctx.now))).slice(0, 1000).join(''),
        button: t.slotButton,
        rows: a.slots.slice(0, MAX_ROWS).map((iso) => ({ id: `slot:${iso}`, title: clock(new Date(iso), ctx.biz) })),
      });
      return true;
    }
    if (!r.reply) return false;
    ctx.out.push({ kind: 'text', text: r.reply });
    return true;
  }

  private pickFromOpenList(ctx: Ctx, text: string): string | null {
    const s = ctx.c.session;
    const n = /^\d{1,2}$/.test(text) ? Number(text) : 0;
    const lower = text.toLowerCase();
    if (s.step === 'service') {
      const list = ctx.biz.services;
      if (n >= 1 && n <= list.length) return `svc:${list[n - 1].id}`;
      const hit = list.find((x) => x.name.en.toLowerCase() === lower || x.name.hi === text);
      return hit ? `svc:${hit.id}` : null;
    }
    if (s.step === 'day' && n) {
      const days = openDays(ctx.biz, this.store, ctx.now);
      return n <= days.length ? `day:${days[n - 1]}` : null;
    }
    if (s.step === 'slot' && s.day) {
      const slots = freeSlots(ctx.biz, this.store, s.day, ctx.now);
      if (n >= 1 && n <= Math.min(slots.length, MAX_ROWS)) return `slot:${slots[n - 1].toISOString()}`;
      const hit = slots.find((x) => clock(x, ctx.biz).toLowerCase().replace(':00', '').replace(' ', '') === lower.replace(':00', '').replace(/\s/g, ''));
      return hit ? `slot:${hit.toISOString()}` : null;
    }
    return null;
  }

  private onIntent(ctx: Ctx, intent: Intent, text: string): void {
    const t = this.t(ctx);
    const w = this.w(ctx);
    const biz = ctx.biz;
    const lang = ctx.c.lang;
    switch (intent.name) {
      case 'book':
      case 'urgent': {
        ctx.c.session = { step: 'service' };
        const svc = intent.serviceId && biz.services.some((x) => x.id === intent.serviceId) ? intent.serviceId : undefined;
        if (!svc) return this.askService(ctx);
        ctx.c.session.serviceId = svc;
        const day = this.resolveDay(ctx, intent.day);
        const intro = intent.name === 'urgent' ? t.urgent : undefined;
        if (day) return this.askSlot(ctx, day, 0, intro);
        return this.askDay(ctx, intro);
      }
      case 'hours':
        return this.answer(ctx, biz.hoursText[lang]);
      case 'prices':
        return this.answer(ctx, [w.pricesHead, ...biz.prices.map((p) => `${p.name[lang]}: ${p.price}`), w.pricesTail].join('\n'));
      case 'location':
        return this.answer(ctx, biz.mapsUrl ? `${biz.address[lang]}\n${biz.mapsUrl}` : biz.address[lang]);
      case 'staff':
        ctx.c.session = { step: 'idle' };
        ctx.out.push({ kind: 'text', text: t.staff(w.place) });
        return this.ownerAlert(ctx, (o) => o.ownerStaff(ctx.c.waId, Array.from(text || '-').slice(0, 200).join('')));
      case 'mine':
      case 'cancel':
        return this.showMine(ctx);
      case 'thanks':
        return void ctx.out.push({ kind: 'text', text: t.thanks });
      case 'faq':
        return this.answer(ctx, intent.answer ?? t.unknown);
      case 'lang_en':
      case 'lang_hi':
        ctx.c.lang = intent.name === 'lang_hi' ? 'hi' : 'en';
        return void ctx.out.push(this.menuMsg(ctx, T[ctx.c.lang].langSet));
      case 'greet':
        ctx.c.session = { step: 'idle' };
        return void ctx.out.push(this.menuMsg(ctx));
      default:
        return void ctx.out.push(this.menuMsg(ctx, t.unknown));
    }
  }

  private resolveDay(ctx: Ctx, day?: string): string | undefined {
    if (!day) return undefined;
    const today = localDate(ctx.now, ctx.biz);
    const d = day === 'today' ? today : day === 'tomorrow' ? addDays(today, 1) : day;
    if (d < today || d > addDays(today, ctx.biz.daysAhead - 1)) return undefined;
    return d;
  }
}

export { cleanName } from './names.ts';
