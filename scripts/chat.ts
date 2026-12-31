// Chat with the bot in your terminal, as a customer, without any WhatsApp account.
//   npm run chat              (clinic)
//   npm run chat -- salon     (or gym, restaurant)
//   npm run chat -- clinic --trace   (prints each agent step: tool calls and their results)
// With LLM_API_KEY set, typed messages go to the tool-calling agent; without it, keyword rules answer.
// Type a message, or the number of a button or list row. "/quit" ends.
import { createInterface } from 'node:readline';
import { Bot } from '../src/bot.ts';
import { loadBusinesses, loadConfig } from '../src/config.ts';
import { buildAgent } from '../src/agent/setup.ts';
import { OpenAICompatibleModel } from '../src/llm.ts';
import { Store } from '../src/store.ts';
import type { Out } from '../src/types.ts';

const cfg = loadConfig();
const args = process.argv.slice(2);
const trace = args.includes('--trace');
const kind = args.find((a) => !a.startsWith('--')) ?? cfg.defaultBusiness;
const businesses = loadBusinesses({ ...cfg, defaultBusiness: kind });
const log = (m: string, x?: Record<string, unknown>) => console.error(`  [${m}]`, x ? JSON.stringify(x) : '');
const agent = buildAgent(cfg, businesses, log, undefined, {
  onResult: (r) => {
    if (!trace) return;
    for (const s of r.trace) {
      if (s.type === 'model') console.error(`  · model (${s.ms} ms)${s.tools.length ? ` → ${s.tools.join(', ')}` : ''}`);
      if (s.type === 'tool') console.error(`  · ${s.name}(${JSON.stringify(s.args)}) = ${JSON.stringify(s.result).slice(0, 300)}`);
      if (s.type === 'guard') console.error(`  · guard: ${s.problem}`);
    }
    console.error(r.ok ? `  · done in ${r.steps} steps${r.citations.length ? `, sources ${r.citations.join(', ')}` : ''}` : `  · fell back to rules: ${r.reason}`);
  },
});
const bot = new Bot(new Store(':memory:'), businesses, kind, {
  agent,
  model: cfg.llm && !agent ? new OpenAICompatibleModel(cfg.llm) : undefined,
  log: (m, x) => {
    if (m === 'agent_turn' && !trace) return;
    log(m, x);
  },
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

console.log(agent ? `Agent mode with ${agent.model.name}.` : 'Keyword rules only (set LLM_API_KEY for the agent).');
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
