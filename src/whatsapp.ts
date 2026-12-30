import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Inbound, Out, Outgoing } from './types.ts';

/** Cuts a string to n characters (counting emoji and Devanagari properly). */
export const clip = (s: string, n: number) => {
  const a = Array.from(s);
  return a.length <= n ? s : a.slice(0, n - 1).join('') + '…';
};

type Obj = Record<string, any>;

/** Turns a Meta webhook body into the messages it carries. Delivery and read statuses are ignored. */
export function parseWebhook(body: unknown): Inbound[] {
  const out: Inbound[] = [];
  const entries: Obj[] = Array.isArray((body as Obj)?.entry) ? (body as Obj).entry : [];
  for (const entry of entries) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const v: Obj = change?.value ?? {};
      const names = new Map<string, string>();
      for (const c of Array.isArray(v.contacts) ? v.contacts : []) if (c?.wa_id) names.set(String(c.wa_id), c?.profile?.name);
      for (const msg of Array.isArray(v.messages) ? v.messages : []) {
        if (!msg?.id || !msg?.from) continue;
        const base = {
          messageId: String(msg.id),
          from: String(msg.from),
          profileName: names.get(String(msg.from)),
          phoneNumberId: v.metadata?.phone_number_id ? String(v.metadata.phone_number_id) : undefined,
        };
        if (msg.type === 'text' && typeof msg.text?.body === 'string') {
          out.push({ ...base, kind: 'text', text: msg.text.body });
        } else if (msg.type === 'interactive') {
          const id = msg.interactive?.button_reply?.id ?? msg.interactive?.list_reply?.id;
          out.push(id ? { ...base, kind: 'choice', choiceId: String(id) } : { ...base, kind: 'other' });
        } else if (msg.type === 'button') {
          // A quick-reply button on a template message (our reminder). The payload carries our id.
          const p = msg.button?.payload;
          out.push(p ? { ...base, kind: 'choice', choiceId: String(p) } : { ...base, kind: 'text', text: String(msg.button?.text ?? '') });
        } else {
          out.push({ ...base, kind: 'other' });
        }
      }
    }
  }
  return out;
}

/** The JSON body for POST /{phone-number-id}/messages, kept inside WhatsApp's length limits. */
export function toGraphPayload(o: Outgoing): Obj {
  const head = { messaging_product: 'whatsapp', recipient_type: 'individual', to: o.to };
  const m: Out = o.message;
  switch (m.kind) {
    case 'text':
      return { ...head, type: 'text', text: { body: clip(m.text, 4096), preview_url: false } };
    case 'buttons':
      return {
        ...head,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: clip(m.body, 1024) },
          action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: clip(b.id, 256), title: clip(b.title, 20) } })) },
        },
      };
    case 'list':
      return {
        ...head,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: clip(m.body, 4096) },
          action: {
            button: clip(m.button, 20),
            sections: [
              {
                rows: m.rows.slice(0, 10).map((r) => ({
                  id: clip(r.id, 200),
                  title: clip(r.title, 24),
                  ...(r.description ? { description: clip(r.description, 72) } : {}),
                })),
              },
            ],
          },
        },
      };
    case 'template':
      return {
        ...head,
        type: 'template',
        template: {
          name: m.name,
          language: { code: m.lang },
          components: [
            { type: 'body', parameters: m.bodyParams.map((text) => ({ type: 'text', text: clip(text, 1024) })) },
            ...m.buttonPayloads.map((payload, i) => ({
              type: 'button',
              sub_type: 'quick_reply',
              index: String(i),
              parameters: [{ type: 'payload', payload }],
            })),
          ],
        },
      };
  }
}

export interface GraphConfig {
  baseUrl: string; // https://graph.facebook.com
  version: string; // v26.0
  token: string;
  defaultPhoneNumberId?: string;
}

/** Sends one message through the WhatsApp Cloud API. Throws with Meta's error text on failure. */
export async function sendGraph(cfg: GraphConfig, o: Outgoing): Promise<void> {
  const id = o.phoneNumberId ?? cfg.defaultPhoneNumberId;
  if (!id) throw new Error('No phone number id to send from');
  const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/${cfg.version}/${id}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(toGraphPayload(o)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/** Checks Meta's X-Hub-Signature-256 header against the raw request body. */
export function validSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const want = Buffer.from(createHmac('sha256', appSecret).update(rawBody).digest('hex'));
  const got = Buffer.from(header.slice(7));
  return want.length === got.length && timingSafeEqual(want, got);
}
