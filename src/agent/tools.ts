import { cleanName } from '../names.ts';
import type { KnowledgeIndex } from '../rag/search.ts';
import { freeSlots, isFree, openDays } from '../slots.ts';
import type { Store } from '../store.ts';
import { addDays, clock, dayLabel, localDate, offsetMinutes, when } from '../time.ts';
import type { Booking, Business } from '../types.ts';
import type { Schema } from './schema.ts';
import type { ToolSpec } from './model.ts';

/**
 * A change the agent wants to make. Tools never write bookings themselves: they check everything,
 * then stage the change, and the customer commits it by tapping Confirm. The commit goes through
 * the same transactional store code as the button flow, so the capacity check runs again at that
 * moment.
 */
export type Pending =
  | { kind: 'book'; serviceId: string; startUtc: string; name: string }
  | { kind: 'reschedule'; bookingId: number; newStartUtc: string }
  | { kind: 'cancel'; bookingId: number };

/** Everything a tool may see. The customer's WhatsApp id comes from the webhook, never from the model. */
export interface ToolCtx {
  biz: Business;
  store: Store;
  waId: string;
  now: Date;
  knowledge: KnowledgeIndex;
  customerName?: string;
  profileName?: string;
}

/** What tools leave behind for the bot to act on after the loop ends. */
export interface Effects {
  pending?: Pending;
  handoff?: string;
  availability?: { serviceId: string; date: string; slots: string[] };
  citations: string[]; // chunk ids the agent retrieved
  evidence: string[]; // tool outputs, for the grounding check
}

export interface Tool {
  spec: ToolSpec;
  terminal?: boolean; // ends the loop once called (handoff)
  run(args: Record<string, unknown>, ctx: ToolCtx, fx: Effects): unknown | Promise<unknown>;
}

const DAY_PATTERN = '^(today|tomorrow|\\d{4}-\\d{2}-\\d{2})$';
const ISO_PATTERN = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{3})?Z$';

function resolveDay(ctx: ToolCtx, day: string): { date?: string; error?: string } {
  const today = localDate(ctx.now, ctx.biz);
  const last = addDays(today, ctx.biz.daysAhead - 1);
  const date = day === 'today' ? today : day === 'tomorrow' ? addDays(today, 1) : day;
  if (date < today) return { error: `${date} is in the past. Today is ${today}.` };
  if (date > last) return { error: `Bookings open only up to ${last} (${ctx.biz.daysAhead} days ahead).` };
  return { date };
}

const PARTS: Record<string, [number, number]> = { morning: [0, 12], afternoon: [12, 17], evening: [17, 24], any: [0, 24] };

function localHour(at: Date, biz: Business): number {
  const d = new Date(at.getTime() + offsetMinutes(biz.utcOffset) * 60_000);
  return d.getUTCHours() + d.getUTCMinutes() / 60;
}

function slotView(slots: Date[], ctx: ToolCtx) {
  return slots.map((s) => ({ start: s.toISOString(), time: clock(s, ctx.biz) }));
}

function serviceName(biz: Business, id: string): string {
  return biz.services.find((s) => s.id === id)?.name.en ?? id;
}

/** Same rule as the button flow: only this customer's own live, future bookings. */
function ownBooking(ctx: ToolCtx, id: number): Booking | null {
  const b = ctx.store.getBooking(id);
  if (!b || b.businessId !== ctx.biz.id || b.waId !== ctx.waId || b.status !== 'booked') return null;
  if (new Date(b.startUtc) <= ctx.now) return null;
  return b;
}

function alternatives(ctx: ToolCtx, startUtc: string) {
  const date = localDate(new Date(startUtc), ctx.biz);
  return slotView(freeSlots(ctx.biz, ctx.store, date, ctx.now).slice(0, 6), ctx);
}

/** The tool set for one business. Service ids become an enum, so the model can't name a service that doesn't exist. */
export function buildTools(biz: Business): Tool[] {
  const serviceIds = biz.services.map((s) => s.id);
  const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  });

  return [
    {
      spec: {
        name: 'check_availability',
        description:
          'Free appointment times for one service on one day. The only source of availability: never state a time is free unless this tool returned it.',
        parameters: obj(
          {
            service_id: { type: 'string', enum: serviceIds, description: 'Service to book' },
            date: { type: 'string', pattern: DAY_PATTERN, description: '"today", "tomorrow" or YYYY-MM-DD in local time' },
            part_of_day: { type: 'string', enum: ['morning', 'afternoon', 'evening', 'any'] },
          },
          ['service_id', 'date'],
        ),
      },
      run(args, ctx, fx) {
        const { date, error } = resolveDay(ctx, String(args.date));
        if (!date) return { error };
        const [from, to] = PARTS[String(args.part_of_day ?? 'any')];
        const all = freeSlots(ctx.biz, ctx.store, date, ctx.now);
        const slots = all.filter((s) => {
          const h = localHour(s, ctx.biz);
          return h >= from && h < to;
        });
        const serviceId = String(args.service_id);
        if (!slots.length) {
          const next = openDays(ctx.biz, ctx.store, ctx.now)
            .filter((d) => d > date)
            .slice(0, 3)
            .map((d) => ({ date: d, label: dayLabel(d, ctx.biz, 'en', ctx.now) }));
          return {
            date,
            day: dayLabel(date, ctx.biz, 'en', ctx.now),
            slots: [],
            note: all.length ? `No free times in the ${args.part_of_day}; ${all.length} other times that day.` : 'No free times that day.',
            next_days_with_free_times: next,
          };
        }
        fx.availability = { serviceId, date, slots: slots.map((s) => s.toISOString()) };
        return {
          service: serviceName(ctx.biz, serviceId),
          date,
          day: dayLabel(date, ctx.biz, 'en', ctx.now),
          slots: slotView(slots.slice(0, 10), ctx),
          more_times: Math.max(0, slots.length - 10),
        };
      },
    },
    {
      spec: {
        name: 'list_my_bookings',
        description: "The customer's upcoming bookings, with the booking_id needed to reschedule or cancel.",
        parameters: obj({}),
      },
      run(_args, ctx) {
        const list = ctx.store.upcomingFor(ctx.biz.id, ctx.waId, ctx.now);
        return {
          bookings: list.map((b) => ({ booking_id: b.id, service: serviceName(ctx.biz, b.serviceId), when: when(b.startUtc, ctx.biz, 'en', ctx.now), name: b.name })),
        };
      },
    },
    {
      spec: {
        name: 'book_appointment',
        description:
          'Prepares a booking and shows the customer a Confirm button. Nothing is booked until they tap it. Use a start time returned by check_availability.',
        parameters: obj(
          {
            service_id: { type: 'string', enum: serviceIds },
            start: { type: 'string', pattern: ISO_PATTERN, description: 'Slot start exactly as check_availability returned it' },
            name: { type: 'string', maxLength: 40, description: "Name for the booking, if the customer gave one. Leave out to use the name we know." },
          },
          ['service_id', 'start'],
        ),
      },
      run(args, ctx, fx) {
        const start = new Date(String(args.start)).toISOString();
        if (!isFree(ctx.biz, ctx.store, start, ctx.now))
          return { error: 'slot_not_available', message: 'That time is not free. Offer one of these instead.', free_times_that_day: alternatives(ctx, start) };
        const name = cleanName(args.name as string | undefined) ?? ctx.customerName ?? cleanName(ctx.profileName);
        if (!name) return { error: 'name_needed', message: 'Ask the customer which name the booking should be under.' };
        const serviceId = String(args.service_id);
        fx.pending = { kind: 'book', serviceId, startUtc: start, name };
        return { status: 'waiting_for_customer_to_tap_confirm', service: serviceName(ctx.biz, serviceId), when: when(start, ctx.biz, 'en', ctx.now), name };
      },
    },
    {
      spec: {
        name: 'reschedule_booking',
        description: 'Prepares moving one of the customer\'s bookings to a new free time, and shows a Confirm button. Nothing changes until they tap it.',
        parameters: obj(
          {
            booking_id: { type: 'integer', minimum: 1 },
            new_start: { type: 'string', pattern: ISO_PATTERN, description: 'New slot start from check_availability' },
          },
          ['booking_id', 'new_start'],
        ),
      },
      run(args, ctx, fx) {
        const b = ownBooking(ctx, Number(args.booking_id));
        if (!b) return { error: 'booking_not_found', message: 'No upcoming booking with that id for this customer. Call list_my_bookings.' };
        const start = new Date(String(args.new_start)).toISOString();
        if (start === b.startUtc) return { error: 'same_time', message: 'The booking is already at that time.' };
        if (!isFree(ctx.biz, ctx.store, start, ctx.now))
          return { error: 'slot_not_available', free_times_that_day: alternatives(ctx, start) };
        fx.pending = { kind: 'reschedule', bookingId: b.id, newStartUtc: start };
        return { status: 'waiting_for_customer_to_tap_confirm', from: when(b.startUtc, ctx.biz, 'en', ctx.now), to: when(start, ctx.biz, 'en', ctx.now) };
      },
    },
    {
      spec: {
        name: 'cancel_booking',
        description: "Prepares cancelling one of the customer's bookings and shows a Cancel booking button. Nothing changes until they tap it.",
        parameters: obj({ booking_id: { type: 'integer', minimum: 1 } }, ['booking_id']),
      },
      run(args, ctx, fx) {
        const b = ownBooking(ctx, Number(args.booking_id));
        if (!b) return { error: 'booking_not_found', message: 'No upcoming booking with that id for this customer. Call list_my_bookings.' };
        fx.pending = { kind: 'cancel', bookingId: b.id };
        return { status: 'waiting_for_customer_to_tap_cancel', booking: `${serviceName(ctx.biz, b.serviceId)}, ${when(b.startUtc, ctx.biz, 'en', ctx.now)}` };
      },
    },
    {
      spec: {
        name: 'search_business_info',
        description:
          "Searches the business's own documents (policies, FAQs, services, prices, hours). Write the query in English keywords. Answer only from what it returns, and cite the source ids in square brackets.",
        parameters: obj({ query: { type: 'string', maxLength: 200 } }, ['query']),
      },
      async run(args, ctx, fx) {
        const hits = await ctx.knowledge.search(String(args.query), 3);
        if (!hits.length)
          return { found: false, message: "Nothing about this in the business's documents. Say you don't know and offer to connect staff." };
        for (const h of hits) fx.citations.push(h.chunk.id);
        return { found: true, results: hits.map((h) => ({ source: h.chunk.id, title: h.chunk.title, text: h.chunk.text })) };
      },
    },
    {
      spec: {
        name: 'handoff_to_staff',
        description:
          'Alerts the staff to reply personally. Use for medical questions, complaints, billing disputes, anything the documents do not answer, or when the customer asks for a person.',
        parameters: obj({ reason: { type: 'string', maxLength: 200 } }, ['reason']),
      },
      terminal: true,
      run(args, _ctx, fx) {
        fx.handoff = String(args.reason);
        return { status: 'staff_alerted' };
      },
    },
  ];
}
