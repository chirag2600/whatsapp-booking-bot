import { Bot } from './bot.ts';
import { loadBusinesses, loadConfig } from './config.ts';
import { buildAgent } from './agent/setup.ts';
import { OpenAICompatibleModel } from './llm.ts';
import { createApp } from './server.ts';
import { Store } from './store.ts';

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), msg, ...extra }));

const cfg = loadConfig();
const businesses = loadBusinesses(cfg);
const agent = buildAgent(cfg, businesses, log);
const bot = new Bot(new Store(cfg.dbPath), businesses, cfg.defaultBusiness, {
  agent,
  model: cfg.llm && !agent ? new OpenAICompatibleModel(cfg.llm) : undefined,
  reminderTemplate: cfg.reminderTemplate,
  log,
});
const app = createApp(bot, cfg, log);

app.server.listen(cfg.port, () => {
  log('listening', {
    port: cfg.port,
    businesses: businesses.map((b) => b.id),
    default: cfg.defaultBusiness,
    llm: cfg.llm ? `${cfg.llm.model} (${agent ? 'agent with tools' : 'intent only'})` : 'off (keyword rules only)',
    sendsDirectly: !!cfg.whatsappToken,
    n8nApi: !!cfg.apiKey,
  });
  if (!cfg.apiKey) log('warning', { note: 'BOT_API_KEY is not set, so the n8n endpoints are closed' });
});

if (cfg.reminderEveryMinutes > 0) {
  setInterval(() => {
    app.sendReminders().then((n) => n && log('reminders_sent', { n }), (e) => log('reminders_failed', { error: String(e) }));
  }, cfg.reminderEveryMinutes * 60_000);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => app.server.close(() => process.exit(0)));
