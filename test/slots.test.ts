import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freeSlots, openDays, slotsOn } from '../src/slots.ts';
import { clock, localDate, localToUtc, when } from '../src/time.ts';
import { makeBot, WED_9AM } from './helpers.ts';

test('India local times convert to UTC and back', () => {
  const { bot } = makeBot();
  const biz = bot.business();
  assert.equal(localToUtc('2026-12-30', '10:00', biz).toISOString(), '2026-12-30T04:30:00.000Z');
  assert.equal(clock(new Date('2026-12-30T11:30:00Z'), biz), '5:00 PM');
  assert.equal(localDate(new Date('2026-12-30T19:00:00Z'), biz), '2026-12-31'); // 00:30 next day in India
  assert.equal(when('2026-12-31T11:30:00Z', biz, 'en', WED_9AM), 'Tomorrow, 5:00 PM');
  assert.equal(when('2027-01-02T11:30:00Z', biz, 'en', WED_9AM), 'Sat 2 Jan, 5:00 PM');
  assert.equal(when('2026-12-30T11:30:00Z', biz, 'hi', WED_9AM), 'आज, 5:00 PM');
});

test('slots follow opening hours, including the short Sunday', () => {
  const { bot } = makeBot();
  const biz = bot.business();
  assert.equal(slotsOn(biz, '2026-12-30').length, 16); // 10-2 and 5-9, every 30 minutes
  const sunday = slotsOn(biz, '2027-01-03');
  assert.equal(sunday.length, 6);
  assert.equal(clock(sunday.at(-1)!, biz), '12:30 PM');
});

test('free slots skip the past, the lead time and full slots', () => {
  const { bot } = makeBot();
  const biz = bot.business();
  const at1015 = new Date('2026-12-30T04:45:00Z'); // 10:15 AM
  const free = freeSlots(biz, bot.store, '2026-12-30', at1015);
  assert.equal(clock(free[0], biz), '11:00 AM'); // 10:30 is inside the 30 minute lead time
  bot.store.createBooking({ businessId: 'clinic', waId: '1', name: 'A', serviceId: 'checkup', startUtc: free[0].toISOString(), lang: 'en' }, 1, at1015);
  assert.equal(clock(freeSlots(biz, bot.store, '2026-12-30', at1015)[0], biz), '11:30 AM');
  assert.equal(openDays(biz, bot.store, WED_9AM).length, 7);
});

test('a slot with capacity 2 stays open after one booking', () => {
  const { bot } = makeBot({ kind: 'salon' });
  const biz = bot.business();
  const s = freeSlots(biz, bot.store, '2026-12-30', WED_9AM)[0].toISOString();
  for (const wa of ['1', '2']) assert.ok(bot.store.createBooking({ businessId: 'salon', waId: wa, name: 'A', serviceId: 'haircut', startUtc: s, lang: 'en' }, 2, WED_9AM));
  assert.equal(bot.store.createBooking({ businessId: 'salon', waId: '3', name: 'A', serviceId: 'haircut', startUtc: s, lang: 'en' }, 2, WED_9AM), null);
  assert.ok(!freeSlots(biz, bot.store, '2026-12-30', WED_9AM).some((x) => x.toISOString() === s));
});
