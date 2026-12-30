import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { createApp, type App } from '../src/server.ts';
import { makeBot } from './helpers.ts';

let app: App;
let base = '';
let graph: Server;
const sent: any[] = [];

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

before(async () => {
  graph = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      sent.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      res.end('{"messages":[{"id":"wamid.1"}]}');
    });
  });
  const gport = await listen(graph);
  const cfg = loadConfig({
    BOT_API_KEY: 'n8n-key', DESK_KEY: 'desk', WHATSAPP_VERIFY_TOKEN: 'verify-me', WHATSAPP_APP_SECRET: 'app-secret',
    WHATSAPP_TOKEN: 'meta-token', WHATSAPP_PHONE_NUMBER_ID: 'PNID', GRAPH_API_BASE: `http://127.0.0.1:${gport}`,
  } as NodeJS.ProcessEnv);
  const { bot } = makeBot();
  app = createApp(bot, cfg);
  base = `http://127.0.0.1:${await listen(app.server)}`;
});
after(() => {
  app.server.close();
  graph.close();
});

const hook = (from: string, id: string, text: string) => ({
  entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PNID' }, contacts: [{ wa_id: from, profile: { name: 'Priya' } }], messages: [{ from, id, type: 'text', text: { body: text } }] } }] }],
});

test('Meta webhook verification', async () => {
  const ok = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '12345');
  assert.equal((await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`)).status, 403);
  const viaN8n = await fetch(`${base}/api/verify?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=777`, { headers: { 'x-api-key': 'n8n-key' } });
  assert.deepEqual(await viaN8n.json(), { ok: true, challenge: '777' });
});

test('n8n endpoint needs the key and returns ready-to-send Graph payloads', async () => {
  const noKey = await fetch(`${base}/api/inbound`, { method: 'POST', body: JSON.stringify(hook('919800000005', 'a1', 'hi')) });
  assert.equal(noKey.status, 401);
  const res = await fetch(`${base}/api/inbound`, { method: 'POST', headers: { 'x-api-key': 'n8n-key' }, body: JSON.stringify(hook('919800000005', 'a2', 'hi')) });
  const { messages } = (await res.json()) as any;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].phoneNumberId, 'PNID');
  assert.equal(messages[0].payload.to, '919800000005');
  assert.equal(messages[0].payload.interactive.type, 'list');
  const claim = await fetch(`${base}/api/reminders/claim`, { method: 'POST', headers: { 'x-api-key': 'n8n-key' } });
  assert.deepEqual(await claim.json(), { messages: [] });
});

test('standalone webhook checks the signature and replies through the Cloud API', async () => {
  const raw = JSON.stringify(hook('919800000006', 'b1', 'What are your timings?'));
  const bad = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'x-hub-signature-256': 'sha256=00' }, body: raw });
  assert.equal(bad.status, 401);
  const sig = 'sha256=' + createHmac('sha256', 'app-secret').update(raw).digest('hex');
  const ok = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'x-hub-signature-256': sig }, body: raw });
  assert.equal(ok.status, 200);
  await app.drain();
  const last = sent.at(-1);
  assert.equal(last.url, '/v26.0/PNID/messages');
  assert.equal(last.auth, 'Bearer meta-token');
  assert.match(last.body.interactive.body.text, /Mon to Sat/);
});

test('front desk page needs its key', async () => {
  assert.equal((await fetch(`${base}/desk`)).status, 401);
  const page = await fetch(`${base}/desk?key=desk`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Smile Demo Dental Clinic/);
});
