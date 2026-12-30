import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Bot } from './bot.ts';
import type { Config } from './config.ts';
import { deskPage } from './desk.ts';
import { localDate, localToUtc } from './time.ts';
import type { Outgoing } from './types.ts';
import { parseWebhook, sendGraph, toGraphPayload, validSignature } from './whatsapp.ts';

const MAX_BODY = 1_000_000;

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown, type = 'application/json') {
  res.writeHead(status, { 'content-type': type === 'application/json' ? 'application/json' : `${type}; charset=utf-8` });
  res.end(type === 'application/json' ? JSON.stringify(body) : String(body));
}

export interface App {
  server: Server;
  /** Resolves when background webhook work (sending replies) has finished. Used by tests. */
  drain(): Promise<void>;
  /** Sends due reminders straight to WhatsApp (standalone mode). */
  sendReminders(): Promise<number>;
}

export function createApp(bot: Bot, cfg: Config, log: (m: string, x?: Record<string, unknown>) => void = () => {}): App {
  const pending = new Set<Promise<unknown>>();
  const graph = cfg.whatsappToken
    ? { baseUrl: cfg.graphBaseUrl, version: cfg.graphVersion, token: cfg.whatsappToken, defaultPhoneNumberId: cfg.phoneNumberId }
    : undefined;

  const forN8n = (list: Outgoing[]) => ({
    messages: list.map((o) => ({
      to: o.to,
      phoneNumberId: o.phoneNumberId ?? cfg.phoneNumberId ?? null,
      payload: toGraphPayload(o),
    })),
  });

  async function deliver(list: Outgoing[]) {
    if (!graph) return log('no_whatsapp_token', { dropped: list.length });
    for (const o of list) {
      try {
        await sendGraph(graph, o);
      } catch (e) {
        log('send_failed', { to: o.to, error: String(e) });
      }
    }
  }

  async function handleAll(body: unknown): Promise<Outgoing[]> {
    const out: Outgoing[] = [];
    for (const m of parseWebhook(body)) {
      try {
        out.push(...(await bot.handle(m)));
      } catch (e) {
        log('handle_failed', { messageId: m.messageId, error: String(e) });
      }
    }
    return out;
  }

  const authed = (req: IncomingMessage) => !!cfg.apiKey && req.headers['x-api-key'] === cfg.apiKey;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    try {
      if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });

      // Meta's webhook check: echo hub.challenge when the verify token matches.
      if (req.method === 'GET' && (path === '/webhook' || path === '/api/verify')) {
        if (path === '/api/verify' && !authed(req)) return send(res, 401, { error: 'unauthorized' });
        const ok = url.searchParams.get('hub.mode') === 'subscribe' && !!cfg.verifyToken && url.searchParams.get('hub.verify_token') === cfg.verifyToken;
        const challenge = url.searchParams.get('hub.challenge') ?? '';
        if (path === '/api/verify') return send(res, 200, { ok, challenge: ok ? challenge : null });
        return ok ? send(res, 200, challenge, 'text/plain') : send(res, 403, 'forbidden', 'text/plain');
      }

      // Standalone mode: Meta calls this service directly and it replies through the Cloud API.
      if (req.method === 'POST' && path === '/webhook') {
        const raw = await readBody(req);
        if (cfg.appSecret && !validSignature(raw, req.headers['x-hub-signature-256'] as string | undefined, cfg.appSecret))
          return send(res, 401, { error: 'bad signature' });
        let body: unknown;
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          return send(res, 400, { error: 'bad json' });
        }
        send(res, 200, { ok: true }); // answer Meta at once, then work
        const job = handleAll(body).then(deliver);
        pending.add(job);
        job.finally(() => pending.delete(job));
        return;
      }

      // n8n mode: n8n receives the webhook, posts it here, and sends what comes back.
      if (req.method === 'POST' && path === '/api/inbound') {
        if (!authed(req)) return send(res, 401, { error: 'unauthorized' });
        const raw = await readBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw.toString('utf8') || '{}');
        } catch {
          return send(res, 400, { error: 'bad json' });
        }
        return send(res, 200, forN8n(await handleAll(body)));
      }

      if (req.method === 'POST' && path === '/api/reminders/claim') {
        if (!authed(req)) return send(res, 401, { error: 'unauthorized' });
        return send(res, 200, forN8n(bot.dueReminders()));
      }

      const deskOk = authed(req) || (!!cfg.deskKey && url.searchParams.get('key') === cfg.deskKey);
      if (req.method === 'GET' && (path === '/desk' || path === '/api/bookings')) {
        if (!deskOk) return send(res, 401, path === '/desk' ? 'Add ?key=YOUR_DESK_KEY to the address.' : { error: 'unauthorized' }, path === '/desk' ? 'text/plain' : 'application/json');
        const biz = bot.allBusinesses().find((b) => b.id === url.searchParams.get('business')) ?? bot.business();
        const now = bot.now();
        const from = localToUtc(localDate(now, biz), '00:00', biz).toISOString();
        const list = bot.store.listBookings(biz.id, from);
        return path === '/desk' ? send(res, 200, deskPage(biz, list, now), 'text/html') : send(res, 200, { business: biz.id, bookings: list });
      }

      return send(res, 404, { error: 'not found' });
    } catch (e) {
      log('request_failed', { path, error: String(e) });
      if (!res.headersSent) send(res, 500, { error: 'internal error' });
    }
  });

  return {
    server,
    async drain() {
      while (pending.size) await Promise.all([...pending]);
    },
    async sendReminders() {
      const list = bot.dueReminders();
      await deliver(list);
      return list.length;
    },
  };
}
