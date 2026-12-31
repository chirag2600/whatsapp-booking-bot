import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { offsetMinutes } from './time.ts';
import type { Business } from './types.ts';

export interface Config {
  port: number;
  dbPath: string;
  businessDir: string;
  defaultBusiness: string;
  apiKey?: string; // shared secret between n8n and this service
  deskKey?: string;
  verifyToken?: string;
  appSecret?: string;
  whatsappToken?: string;
  phoneNumberId?: string;
  ownerPhone?: string;
  graphBaseUrl: string;
  graphVersion: string;
  reminderTemplate: string;
  reminderEveryMinutes: number; // built-in reminder loop; 0 when n8n schedules reminders
  llm?: { baseUrl: string; apiKey: string; model: string };
  llmMode: 'agent' | 'classify'; // agent: tool calling for typed messages; classify: the older intent-only mode
  docsDir: string; // businesses/docs/<business id>/*.md
  embeddingsModel?: string; // turns on hybrid (keyword + vector) search, same provider as the LLM
  agentMaxSteps: number;
}

const opt = (v?: string) => (v && v.trim() ? v.trim() : undefined);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const llmKey = opt(env.LLM_API_KEY);
  return {
    port: Number(env.PORT ?? 3000),
    dbPath: env.DB_PATH ?? './data/bot.db',
    businessDir: env.BUSINESS_DIR ?? './businesses',
    defaultBusiness: env.DEFAULT_BUSINESS ?? 'clinic',
    apiKey: opt(env.BOT_API_KEY),
    deskKey: opt(env.DESK_KEY),
    verifyToken: opt(env.WHATSAPP_VERIFY_TOKEN),
    appSecret: opt(env.WHATSAPP_APP_SECRET),
    whatsappToken: opt(env.WHATSAPP_TOKEN),
    phoneNumberId: opt(env.WHATSAPP_PHONE_NUMBER_ID),
    ownerPhone: opt(env.OWNER_PHONE),
    graphBaseUrl: env.GRAPH_API_BASE ?? 'https://graph.facebook.com',
    graphVersion: env.GRAPH_API_VERSION ?? 'v26.0',
    reminderTemplate: env.REMINDER_TEMPLATE ?? 'appointment_reminder',
    reminderEveryMinutes: Number(env.REMINDER_EVERY_MINUTES ?? 0),
    llm: llmKey
      ? { baseUrl: env.LLM_BASE_URL ?? 'https://api.openai.com/v1', apiKey: llmKey, model: env.LLM_MODEL ?? 'gpt-4o-mini' }
      : undefined,
    llmMode: env.LLM_MODE === 'classify' ? 'classify' : 'agent',
    docsDir: env.DOCS_DIR ?? join(env.BUSINESS_DIR ?? './businesses', 'docs'),
    embeddingsModel: opt(env.EMBEDDINGS_MODEL),
    agentMaxSteps: Number(env.AGENT_MAX_STEPS ?? 6),
  };
}

export function validateBusiness(b: Business, file = b.id): Business {
  const need = ['id', 'name', 'utcOffset', 'openingHours', 'slotMinutes', 'capacity', 'services', 'words'] as const;
  for (const k of need) if (b[k] === undefined) throw new Error(`${file}: missing "${k}"`);
  offsetMinutes(b.utcOffset);
  if (!b.services.length) throw new Error(`${file}: needs at least one service`);
  if (b.services.length > 10) throw new Error(`${file}: WhatsApp lists show 10 services at most`);
  for (const [day, windows] of Object.entries(b.openingHours))
    for (const w of windows ?? [])
      if (!/^\d{2}:\d{2}$/.test(w[0]) || !/^\d{2}:\d{2}$/.test(w[1]) || w[0] >= w[1]) throw new Error(`${file}: bad hours on ${day}`);
  if (b.slotMinutes < 5 || b.capacity < 1) throw new Error(`${file}: slotMinutes or capacity too small`);
  return b;
}

/** Loads every businesses/*.json. Env values fill the default business's WhatsApp ids. */
export function loadBusinesses(cfg: Config): Business[] {
  const list = readdirSync(cfg.businessDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => validateBusiness(JSON.parse(readFileSync(join(cfg.businessDir, f), 'utf8')) as Business, f));
  for (const b of list) {
    if (!b.phoneNumberId) delete b.phoneNumberId;
    if (!b.ownerPhone) delete b.ownerPhone;
    if (b.id === cfg.defaultBusiness) {
      if (cfg.phoneNumberId) b.phoneNumberId = cfg.phoneNumberId;
      if (cfg.ownerPhone) b.ownerPhone = cfg.ownerPhone;
    }
  }
  if (!list.some((b) => b.id === cfg.defaultBusiness)) throw new Error(`DEFAULT_BUSINESS "${cfg.defaultBusiness}" has no file in ${cfg.businessDir}`);
  return list;
}
