import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IntentModel } from '../src/llm.ts';
import { body, customer, ids, makeBot, mine, titles } from './helpers.ts';

test('a greeting gets the menu', async () => {
  const { bot } = makeBot();
  const [m] = mine(await customer(bot).say('hi'));
  assert.equal(m.kind, 'list');
  assert.match(body(m), /Smile Demo Dental Clinic/);
  assert.deepEqual(ids(m), ['m:book', 'm:hours', 'm:prices', 'm:location', 'm:mine', 'm:staff', 'lang:hi']);
});

test('booking end to end with buttons, plus an alert to the owner', async () => {
  const { bot } = makeBot();
  const c = customer(bot);
  assert.deepEqual(ids(mine(await c.tap('m:book'))[0]), ['svc:checkup', 'svc:cleaning', 'svc:pain', 'svc:rootcanal', 'svc:braces']);
  const days = mine(await c.tap('svc:cleaning'))[0];
  assert.equal(titles(days)[0], 'Today');
  assert.equal(ids(days)[0], 'day:2026-12-30');
  const slots = mine(await c.tap('day:2026-12-30'))[0];
  assert.equal(titles(slots)[0], '10:00 AM');
  assert.equal(titles(slots).length, 10);
  assert.equal(ids(slots)[9], 'more:2026-12-30:9');
  assert.equal(titles(mine(await c.tap('more:2026-12-30:9'))[0])[0], '5:30 PM');
  const name = mine(await c.tap('slot:2026-12-30T11:30:00.000Z'))[0];
  assert.deepEqual(ids(name), ['name:use']);
  const confirm = mine(await c.tap('name:use'))[0];
  assert.equal(body(confirm), 'Please confirm:\nPriya Deshmukh\nCleaning\nToday, 5:00 PM');
  const done = await c.tap('ok:book');
  assert.match(body(mine(done)[0]), /^Booked for Today, 5:00 PM/);
  const alert = done.find((o) => o.to === '919111111111');
  assert.equal(alert && body(alert.message), 'New booking: Priya Deshmukh, Cleaning, Today, 5:00 PM. WhatsApp +919800000001');
  const [b] = bot.store.upcomingFor('clinic', '919800000001', bot.now());
  assert.equal(b.serviceId, 'cleaning');
  assert.equal(b.startUtc, '2026-12-30T11:30:00.000Z');
});

test('two customers racing for the last seat: only one gets it', async () => {
  const { bot } = makeBot();
  const a = customer(bot, '919800000001', 'Asha');
  const b = customer(bot, '919800000002', 'Bhavesh');
  for (const c of [a, b]) {
    await c.tap('svc:checkup');
    await c.tap('day:2026-12-30');
    await c.tap('slot:2026-12-30T04:30:00.000Z');
    await c.tap('name:use');
  }
  assert.match(body(mine(await a.tap('ok:book'))[0]), /^Booked/);
  const lost = mine(await b.tap('ok:book'), '919800000002')[0];
  assert.match(body(lost), /someone just took that time/);
  assert.ok(!ids(lost).includes('slot:2026-12-30T04:30:00.000Z'));
});

test('typed free text: book cleaning tomorrow jumps to tomorrow\'s times', async () => {
  const { bot } = makeBot();
  const [m] = mine(await customer(bot).say('Can I book a cleaning tomorrow evening?'));
  assert.match(body(m), /^Free times on Tomorrow/);
  assert.ok(ids(m)[0].startsWith('slot:2026-12-31'));
});

test('Hindi script switches the conversation to Hindi and stays there', async () => {
  const { bot } = makeBot();
  const c = customer(bot);
  const [m] = mine(await c.say('नमस्ते, फीस कितनी है?'));
  assert.match(body(m), /परामर्श फीस/);
  assert.match(body(m), /सफ़ाई: ₹800/);
  const [m2] = mine(await c.say('timing?'));
  assert.match(body(m2), /सोम से शनि/);
});

test('Hinglish: "kal appointment chahiye" asks for the treatment, in English by default', async () => {
  const { bot } = makeBot();
  const [m] = mine(await customer(bot).say('kal appointment chahiye'));
  assert.equal(body(m), 'Which treatment is the visit for?');
});

test('tooth pain gets sympathy and today\'s earliest times', async () => {
  const { bot } = makeBot();
  const [m] = mine(await customer(bot).say('I have bad tooth pain'));
  assert.match(body(m), /Sorry you're in pain/);
  assert.ok(ids(m)[0].startsWith('slot:2026-12-30'));
});

test('typed numbers and a typed name work in place of taps', async () => {
  const { bot } = makeBot();
  const c = customer(bot, '919800000003', '🙂'); // profile name with no letters: we must ask
  await c.tap('m:book');
  await c.say('2'); // Cleaning
  await c.say('1'); // Today
  const ask = mine(await c.say('3'), '919800000003')[0]; // 11:00 AM
  assert.equal(body(ask), "Please type the patient's name.");
  assert.match(body(mine(await c.say('1234'), '919800000003')[0]), /Please type a name with letters/);
  const conf = mine(await c.say('Rahul Wankhede'), '919800000003')[0];
  assert.equal(body(conf), 'Please confirm:\nRahul Wankhede\nCleaning\nToday, 11:00 AM');
});

test('my bookings: reschedule, then cancel', async () => {
  const { bot } = makeBot();
  const c = customer(bot);
  for (const id of ['svc:checkup', 'day:2026-12-30', 'slot:2026-12-30T05:30:00.000Z', 'name:use', 'ok:book']) await c.tap(id);
  const list = mine(await c.say('I want to reschedule'))[0];
  const bk = ids(list)[0];
  assert.match(bk, /^bk:\d+$/);
  const id = bk.slice(3);
  assert.deepEqual(ids(mine(await c.tap(bk))[0]), [`resched:${id}`, `cancel:${id}`, 'menu']);
  await c.tap(`resched:${id}`);
  await c.tap('day:2026-12-31');
  const ask = mine(await c.tap('slot:2026-12-31T12:30:00.000Z'))[0];
  assert.equal(body(ask), 'Move Check-up\nfrom Today, 11:00 AM\nto Tomorrow, 6:00 PM?');
  const moved = await c.tap('rs:ok');
  assert.match(body(mine(moved)[0]), /now Tomorrow, 6:00 PM/);
  assert.match(body(moved.find((o) => o.to === '919111111111')!.message), /^Moved:/);
  const cancelled = await c.tap(`cancel:${id}`);
  assert.match(body(mine(cancelled)[0]), /is cancelled/);
  assert.equal(bot.store.upcomingFor('clinic', '919800000001', bot.now()).length, 0);
});

test("a customer can't touch someone else's booking", async () => {
  const { bot } = makeBot();
  const a = customer(bot, '919800000001');
  for (const id of ['svc:checkup', 'day:2026-12-30', 'slot:2026-12-30T05:30:00.000Z', 'name:use', 'ok:book']) await a.tap(id);
  const [b] = bot.store.upcomingFor('clinic', '919800000001', bot.now());
  const m = mine(await customer(bot, '919800000009').tap(`cancel:${b.id}`), '919800000009')[0];
  assert.match(body(m), /couldn't find that booking/);
  assert.equal(bot.store.getBooking(b.id)!.status, 'booked');
});

test('a webhook retry with the same message id is ignored', async () => {
  const { bot } = makeBot();
  const msg = { messageId: 'same', from: '919800000001', kind: 'text' as const, text: 'hi' };
  assert.equal((await bot.handle(msg)).length, 1);
  assert.equal((await bot.handle(msg)).length, 0);
});

test('reminders go out once, at the right time, and the Confirm button works', async () => {
  const { bot, clock } = makeBot();
  const c = customer(bot);
  for (const id of ['svc:cleaning', 'day:2026-12-30', 'slot:2026-12-30T11:30:00.000Z', 'name:use', 'ok:book']) await c.tap(id);
  assert.equal(bot.dueReminders().length, 0); // 9 AM: visit is at 5 PM, reminder is 3 hours before
  clock.now = new Date('2026-12-30T08:31:00Z'); // 2:01 PM
  const [r] = bot.dueReminders();
  assert.equal(r.to, '919800000001');
  assert.equal(r.phoneNumberId, 'PNID');
  assert.deepEqual(r.message, {
    kind: 'template',
    name: 'appointment_reminder',
    lang: 'en',
    bodyParams: ['Priya Deshmukh', 'Smile Demo Dental Clinic', 'Today, 5:00 PM'],
    buttonPayloads: [`confirm:${bot.store.upcomingFor('clinic', r.to, clock.now)[0].id}`, `resched:${bot.store.upcomingFor('clinic', r.to, clock.now)[0].id}`],
  });
  assert.equal(bot.dueReminders().length, 0);
  const payload = r.message.kind === 'template' ? r.message.buttonPayloads[0] : '';
  assert.equal(body(mine(await c.tap(payload))[0]), 'Thanks, your visit is confirmed. See you then!');
});

test('voice notes and images get a polite text-only reply', async () => {
  const { bot } = makeBot();
  const r = mine(await customer(bot).raw({ kind: 'other' }));
  assert.match(body(r[0]), /I can read text messages/);
});

test('restaurant: "menu" means the food menu', async () => {
  const { bot } = makeBot({ kind: 'restaurant' });
  const [m] = mine(await customer(bot).say('menu please'));
  assert.match(body(m), /Veg thali: ₹249/);
});

test('the LLM is asked only when the rules are unsure, and its FAQ answer is used', async () => {
  const calls: string[] = [];
  const model: IntentModel = {
    async classify(text) {
      calls.push(text);
      return { name: 'faq', answer: 'Yes, the clinic has a wheelchair ramp.' };
    },
  };
  const { bot } = makeBot({ model });
  const c = customer(bot);
  await c.say('what are your timings');
  assert.equal(calls.length, 0);
  const [m] = mine(await c.say('is the place wheelchair friendly?'));
  assert.deepEqual(calls, ['is the place wheelchair friendly?']);
  assert.equal(body(m), 'Yes, the clinic has a wheelchair ramp.');
});

test('if the LLM fails, the bot still answers', async () => {
  const model: IntentModel = { classify: async () => Promise.reject(new Error('timeout')) };
  const logs: string[] = [];
  const { bot } = makeBot({ model, log: (m) => logs.push(m) });
  const [m] = mine(await customer(bot).say('something unusual'));
  assert.match(body(m), /I can help with bookings/);
  assert.deepEqual(logs, ['llm_failed']);
});

test('talk to staff alerts the owner with the last message', async () => {
  const { bot } = makeBot();
  const r = await customer(bot).say('I want to talk to the doctor about my bill');
  assert.match(body(mine(r)[0]), /told the clinic team/);
  assert.match(body(r.find((o) => o.to === '919111111111')!.message), /talk to someone. Last message: "I want to talk to the doctor about my bill"/);
});
