import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { clip, parseWebhook, toGraphPayload, validSignature } from '../src/whatsapp.ts';

const envelope = (messages: unknown[], contacts: unknown[] = []) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'PNID', display_phone_number: '15550000000' }, contacts, messages } }] }],
});

test('parses text, button replies, list replies and template buttons', () => {
  const got = parseWebhook(
    envelope(
      [
        { from: '919800000001', id: 'w1', timestamp: '1', type: 'text', text: { body: 'hi' } },
        { from: '919800000001', id: 'w2', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'ok:book', title: 'Confirm' } } },
        { from: '919800000001', id: 'w3', timestamp: '1', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'svc:cleaning', title: 'Cleaning' } } },
        { from: '919800000001', id: 'w4', timestamp: '1', type: 'button', button: { payload: 'confirm:7', text: 'Confirm visit' } },
        { from: '919800000001', id: 'w5', timestamp: '1', type: 'audio', audio: { id: 'a' } },
      ],
      [{ wa_id: '919800000001', profile: { name: 'Priya' } }],
    ),
  );
  assert.deepEqual(got.map((m) => [m.kind, m.text ?? m.choiceId]), [
    ['text', 'hi'], ['choice', 'ok:book'], ['choice', 'svc:cleaning'], ['choice', 'confirm:7'], ['other', undefined],
  ]);
  assert.equal(got[0].profileName, 'Priya');
  assert.equal(got[0].phoneNumberId, 'PNID');
});

test('delivery status webhooks and junk produce no messages', () => {
  assert.deepEqual(parseWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: 'x', status: 'read' }] } }] }] }), []);
  assert.deepEqual(parseWebhook(null), []);
  assert.deepEqual(parseWebhook({ entry: 'nope' }), []);
});

test('payloads respect WhatsApp limits', () => {
  const p = toGraphPayload({
    to: '91',
    message: { kind: 'buttons', body: 'x', buttons: [1, 2, 3, 4].map((i) => ({ id: `b${i}`, title: 'A very long button title here' })) },
  });
  assert.equal(p.interactive.action.buttons.length, 3);
  assert.equal(Array.from(p.interactive.action.buttons[0].reply.title as string).length, 20);
  const l = toGraphPayload({
    to: '91',
    message: { kind: 'list', body: 'x', button: 'Menu', rows: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, title: 'अपॉइंटमेंट बुक करें और कुछ और भी' })) },
  });
  assert.equal(l.interactive.action.sections[0].rows.length, 10);
  assert.equal(Array.from(l.interactive.action.sections[0].rows[0].title as string).length, 24);
  assert.equal(clip('short', 24), 'short');
});

test('template payload carries body params and quick reply payloads', () => {
  const p = toGraphPayload({
    to: '919800000001',
    message: { kind: 'template', name: 'appointment_reminder', lang: 'hi', bodyParams: ['Priya', 'Clinic', 'आज, 5:00 PM'], buttonPayloads: ['confirm:1', 'resched:1'] },
  });
  assert.deepEqual(p.template.language, { code: 'hi' });
  assert.deepEqual(p.template.components[2], { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'resched:1' }] });
});

test('signature check accepts Meta signatures and rejects others', () => {
  const raw = Buffer.from('{"a":1}');
  const sig = 'sha256=' + createHmac('sha256', 'secret').update(raw).digest('hex');
  assert.equal(validSignature(raw, sig, 'secret'), true);
  assert.equal(validSignature(raw, sig, 'other'), false);
  assert.equal(validSignature(raw, undefined, 'secret'), false);
  assert.equal(validSignature(raw, 'sha256=abc', 'secret'), false);
});
