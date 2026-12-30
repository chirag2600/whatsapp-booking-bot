// Chat with the bot in your terminal, as a customer, without any WhatsApp account.
//   npm run chat              (clinic)
//   npm run chat -- salon     (or gym, restaurant)
// Type a message, or the number of a button or list row. "/quit" ends.
import { createInterface } from 'node:readline';
import { Bot } from '../src/bot.ts';
import { loadBusinesses, loadConfig } from '../src/config.ts';
import { OpenAICompatibleModel } from '../src/llm.ts';
import { Store } from '../src/store.ts';
import type { Out } from '../src/types.ts';

const cfg = loadConfig();
const kind = process.argv[2] ?? cfg.defaultBusiness;
const bot = new Bot(new Store(':memory:'), loadBusinesses({ ...cfg, defaultBusiness: kind }), kind, {
  model: cfg.llm ? new OpenAICompatibleModel(cfg.llm) : undefined,
  log: (m, x) => console.error(`  [${m}]`, x ?? ''),
});

let options: string[] = [];
const show = (o: Out) => {
  if (o.kind === 'text') return console.log(`\n🤖 ${o.text}`);
  if (o.kind === 'template') return console.log(`\n🤖 [template ${o.name}] ${o.bodyParams.join(' | ')}`);
  console.log(`\n🤖 ${o.body}`);
  const items = o.kind === 'buttons' ? o.buttons.map((b) => ({ id: b.id, label: b.title })) : o.rows.map((r) => ({ id: r.id, label: r.description ? `${r.title}  (${r.description})` : r.title }));
  options = items.map((i) => i.id);
  items.forEach((i, n) => console.log(`   ${n + 1}. ${i.label}`));
};

let seq = 0;
const send = async (text: string) => {
  const n = Number(text);
  const choice = Number.isInteger(n) && n >= 1 && n <= options.length ? options[n - 1] : undefined;
  const replies = await bot.handle({
    messageId: `local-${++seq}`,
    from: '919800000000',
    profileName: 'Demo Customer',
    ...(choice ? { kind: 'choice', choiceId: choice } : { kind: 'text', text }),
  });
  for (const r of replies) {
    if (r.to !== '919800000000') console.log(`\n   (alert to owner +${r.to}: ${r.message.kind === 'text' ? r.message.text : ''})`);
    else show(r.message);
  }
};

console.log(`Chatting with the ${kind} demo. Type "hi" to start, "/remind" to send due reminders, "/quit" to stop.`);
const rl = createInterface({ input: process.stdin, terminal: false });
process.stdout.write('\n🙂 ');
for await (const raw of rl) {
  const line = raw.trim();
  if (line === '/quit') break;
  if (!process.stdin.isTTY) console.log(line);
  if (line === '/remind') {
    const due = bot.dueReminders();
    if (!due.length) console.log('   (no reminders due yet)');
    due.forEach((d) => show(d.message));
  } else if (line) await send(line);
  process.stdout.write('\n🙂 ');
}
rl.close();
