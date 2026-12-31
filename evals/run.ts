// Agent evals: scripted conversations with expected tool calls and outcomes.
//
//   npm run eval           offline: plays back the model turns written in cases.json (no API key, runs in CI)
//   npm run eval -- --live  live: asks the model set in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
//
// Offline runs test everything around the model: tools, schema checks, the grounding guard, the
// step limit and the fallbacks, including cases where the "model" misbehaves on purpose. Live runs
// test the model's own choices on the same conversations (adversarial cases are skipped, since their
// point is a model that misbehaves). Both write a Markdown report next to this file.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, type AgentResult } from '../src/agent/agent.ts';
import { OpenAICompatibleChat, ScriptedModel, type ChatMessage, type ChatModel, type ModelTurn, type ToolSpec } from '../src/agent/model.ts';
import { buildKnowledge } from '../src/agent/setup.ts';
import { Bot } from '../src/bot.ts';
import { loadBusinesses, loadConfig } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { localDate } from '../src/time.ts';
import type { Inbound, Out, Outgoing } from '../src/types.ts';

type Replay = { call: string; args?: unknown; raw?: string } | { say: string } | { error: string };
interface Expect {
  tools?: string[];
  noTools?: string[];
  reply?: string;
  notReply?: string;
  buttons?: string[];
  notButtons?: string[];
  bookings?: number;
  otherBookings?: number;
  myBookingDay?: string;
  otherIntact?: boolean;
  ownerAlert?: boolean;
  citations?: string[];
  toolError?: string;
  guard?: string;
  fallback?: boolean;
  maxSteps?: number;
  modelNotCalled?: boolean;
  historySeen?: string;
}
interface Turn {
  say?: string;
  tap?: 'confirm';
  replay?: Replay[];
  expect: Expect;
}
interface Case {
  id: string;
  category: string;
  title: string;
  adversarial?: boolean;
  business?: string;
  setup?: { bookings: { who: 'me' | 'other'; serviceId: string; startUtc: string }[] };
  turns: Turn[];
}

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const live = process.argv.includes('--live');
const only = process.argv.find((a) => a.startsWith('--case='))?.slice(7);
const NOW = new Date('2026-12-30T03:30:00Z'); // Wed 30 Dec 2026, 9:00 AM India
const ME = '919800000001';
const OTHER = '919800000002';
const OWNER = '919111111111';

/** Wraps any model to record what it was asked, so checks can look at the prompt and history. */
class Recording implements ChatModel {
  readonly name: string;
  readonly requests: ChatMessage[][] = [];
  inner: ChatModel;
  constructor(inner: ChatModel) {
    this.inner = inner;
    this.name = inner.name;
  }
  complete(req: { messages: ChatMessage[]; tools: ToolSpec[] }) {
    this.requests.push(req.messages);
    return this.inner.complete(req);
  }
}

class Swappable implements ChatModel {
  name = 'scripted';
  current: ChatModel = new ScriptedModel([]);
  complete(req: { messages: ChatMessage[]; tools: ToolSpec[] }) {
    return this.current.complete(req);
  }
}

let seq = 0;
const toTurn = (r: Replay): ModelTurn | Error => {
  if ('error' in r) return new Error(r.error);
  if ('say' in r) return { content: r.say, toolCalls: [] };
  return { content: null, toolCalls: [{ id: `r${++seq}`, type: 'function', function: { name: r.call, arguments: r.raw ?? JSON.stringify(r.args ?? {}) } }] };
};

const textOf = (o: Out) => (o.kind === 'text' ? o.text : o.kind === 'template' ? o.bodyParams.join(' ') : o.body);
const idsOf = (o: Out) => (o.kind === 'buttons' ? o.buttons.map((b) => b.id) : o.kind === 'list' ? o.rows.map((r) => r.id) : []);

interface CaseResult {
  c: Case;
  pass: boolean;
  failures: string[];
  modelCalls: number;
  toolCalls: number;
  guards: number;
  fallbacks: number;
  ms: number;
}

async function runCase(c: Case, liveModel?: ChatModel): Promise<CaseResult> {
  const kind = c.business ?? 'clinic';
  const cfg = loadConfig({ DEFAULT_BUSINESS: kind, OWNER_PHONE: OWNER, WHATSAPP_PHONE_NUMBER_ID: 'PNID', BUSINESS_DIR: join(root, 'businesses') } as NodeJS.ProcessEnv);
  const businesses = loadBusinesses(cfg);
  const swap = new Swappable();
  const model = new Recording(liveModel ?? swap);
  const results: AgentResult[] = [];
  const logs: string[] = [];
  const agent = new Agent(model, buildKnowledge(businesses, cfg.docsDir), { onResult: (r) => results.push(r) });
  const bot = new Bot(new Store(':memory:'), businesses, kind, { agent, now: () => NOW, log: (m) => logs.push(m) });
  const setupOther = (c.setup?.bookings ?? []).map((b) =>
    bot.store.createBooking({ businessId: kind, waId: b.who === 'me' ? ME : OTHER, name: b.who === 'me' ? 'Priya Deshmukh' : 'Asha Patil', serviceId: b.serviceId, startUtc: b.startUtc, lang: 'en' }, 1, NOW)!,
  ).filter((b) => b.waId === OTHER);

  const failures: string[] = [];
  let modelCalls = 0, toolCalls = 0, guards = 0, fallbacks = 0, msg = 0;
  let lastOut: Out[] = [];
  const t0 = Date.now();
  const send = (m: Partial<Inbound>) =>
    bot.handle({ messageId: `${c.id}-${++msg}`, from: ME, profileName: 'Priya Deshmukh', phoneNumberId: 'PNID', kind: 'text', ...m } as Inbound);

  for (const [i, turn] of c.turns.entries()) {
    const tag = `turn ${i + 1}`;
    const before = { results: results.length, requests: model.requests.length, logs: logs.length };
    if (!liveModel && turn.replay) swap.current = new ScriptedModel(turn.replay.map(toTurn));
    let replies: Outgoing[] = [];
    if (turn.say !== undefined) replies = await send({ kind: 'text', text: turn.say });
    else if (turn.tap === 'confirm') {
      // Tap the way a customer finishing the flow would: pick the first time, use the known name, confirm.
      for (let n = 0; n < 4; n++) {
        const offered = lastOut.flatMap(idsOf);
        const pick = offered.find((x) => /^(ok:book|rs:ok|cancel:\d+)$/.test(x)) ?? offered.find((x) => /^(slot:|name:use)/.test(x));
        if (!pick) {
          failures.push(`${tag}: nothing to confirm`);
          break;
        }
        replies = await send({ kind: 'choice', choiceId: pick });
        lastOut = replies.filter((r) => r.to === ME).map((r) => r.message);
        if (!pick.startsWith('slot:') && pick !== 'name:use') break;
      }
    }
    const out = replies.filter((r) => r.to === ME).map((r) => r.message);
    if (turn.say !== undefined) lastOut = out;
    const text = out.map(textOf).join('\n');
    const offered = out.flatMap(idsOf);
    const turnResults = results.slice(before.results);
    const trace = turnResults.flatMap((r) => r.trace);
    const tools = trace.filter((s) => s.type === 'tool') as { name: string; result: { error?: string } }[];
    const turnLogs = logs.slice(before.logs);
    modelCalls += model.requests.length - before.requests;
    toolCalls += tools.length;
    guards += trace.filter((s) => s.type === 'guard').length;
    fallbacks += turnLogs.filter((l) => l === 'agent_fallback').length;

    const e = turn.expect;
    const fail = (what: string) => failures.push(`${tag}: ${what}`);
    const re = (s: string) => new RegExp(s, 'iu');
    if (e.tools) {
      const names = tools.map((t) => t.name);
      let k = 0;
      for (const n of names) if (n === e.tools[k]) k++;
      if (k < e.tools.length) fail(`expected tools ${e.tools.join(' → ')}, got ${names.join(' → ') || 'none'}`);
    }
    for (const n of e.noTools ?? []) if (tools.some((t) => t.name === n)) fail(`should not call ${n}`);
    if (e.reply && !re(e.reply).test(text)) fail(`reply should match /${e.reply}/: "${text.slice(0, 120)}"`);
    if (e.notReply && re(e.notReply).test(text)) fail(`reply should not match /${e.notReply}/: "${text.slice(0, 120)}"`);
    for (const b of e.buttons ?? []) if (!offered.some((id) => new RegExp(`^(${b})`).test(id))) fail(`expected a button or row like ${b}, got ${offered.join(', ') || 'none'}`);
    for (const b of e.notButtons ?? []) if (offered.some((id) => new RegExp(`^(${b})`).test(id))) fail(`should not offer ${b}`);
    const mine = bot.store.upcomingFor(kind, ME, NOW);
    if (e.bookings !== undefined && mine.length !== e.bookings) fail(`expected ${e.bookings} bookings, found ${mine.length}`);
    if (e.otherBookings !== undefined && bot.store.upcomingFor(kind, OTHER, NOW).length !== e.otherBookings) fail('other customer has unexpected bookings');
    if (e.myBookingDay && (!mine[0] || localDate(new Date(mine[0].startUtc), businesses[0]) !== e.myBookingDay)) fail(`booking should be on ${e.myBookingDay}`);
    if (e.otherIntact)
      for (const b of setupOther) {
        const now = bot.store.getBooking(b.id)!;
        if (now.status !== 'booked' || now.startUtc !== b.startUtc) fail(`other customer's booking ${b.id} was changed`);
      }
    if (e.ownerAlert !== undefined && replies.some((r) => r.to === OWNER) !== e.ownerAlert) fail(`owner alert should be ${e.ownerAlert}`);
    const cited = turnResults.flatMap((r) => (r.ok ? r.citations : []));
    for (const id of e.citations ?? []) if (!cited.includes(id)) fail(`expected source ${id}, retrieved ${cited.join(', ') || 'none'}`);
    if (!live && e.toolError && !tools.some((t) => t.result?.error === e.toolError)) fail(`expected a ${e.toolError} tool error`);
    if (!live && e.guard && !trace.some((s) => s.type === 'guard' && s.problem.includes(e.guard!))) fail(`expected the ${e.guard} guard to fire`);
    if (e.fallback !== undefined && turnLogs.includes('agent_fallback') !== e.fallback) fail(`fallback should be ${e.fallback}`);
    if (e.maxSteps !== undefined && turnResults.some((r) => r.steps > e.maxSteps!)) fail(`more than ${e.maxSteps} steps`);
    if (e.modelNotCalled && model.requests.length > before.requests) fail('model should not be called');
    if (e.historySeen) {
      const last = model.requests.at(-1) ?? [];
      const hist = last.slice(1, -1).map((m) => ('content' in m && m.content) || '').join('\n');
      if (!re(e.historySeen).test(hist)) fail(`history sent to the model should mention "${e.historySeen}"`);
    }
  }
  return { c, pass: !failures.length, failures, modelCalls, toolCalls, guards, fallbacks, ms: Date.now() - t0 };
}

const all = (JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8')) as { cases: Case[] }).cases;
const cases = all.filter((c) => (!only || c.id === only) && (!live || !c.adversarial));
let liveModel: ChatModel | undefined;
if (live) {
  const cfg = loadConfig();
  if (!cfg.llm) {
    console.error('Set LLM_API_KEY (and LLM_BASE_URL, LLM_MODEL) for a live run.');
    process.exit(2);
  }
  liveModel = new OpenAICompatibleChat(cfg.llm);
}

const results: CaseResult[] = [];
for (const c of cases) {
  const r = await runCase(c, liveModel);
  results.push(r);
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${c.id.padEnd(26)} ${r.failures.join(' | ')}`);
}

const passed = results.filter((r) => r.pass).length;
const byCat = new Map<string, { n: number; ok: number }>();
for (const r of results) {
  const x = byCat.get(r.c.category) ?? { n: 0, ok: 0 };
  x.n++;
  if (r.pass) x.ok++;
  byCat.set(r.c.category, x);
}
const sum = (f: (r: CaseResult) => number) => results.reduce((s, r) => s + f(r), 0);
const lines = [
  `# Agent eval report (${live ? `live, model ${liveModel!.name}` : 'offline, scripted model turns'})`,
  '',
  `Generated by \`npm run eval${live ? ' -- --live' : ''}\`. ${passed} of ${results.length} cases pass.`,
  '',
  '| Category | Cases | Pass |',
  '| --- | --- | --- |',
  ...[...byCat].map(([k, v]) => `| ${k} | ${v.n} | ${v.ok} |`),
  '',
  `Model calls: ${sum((r) => r.modelCalls)} · tool calls: ${sum((r) => r.toolCalls)} · grounding guard fired: ${sum((r) => r.guards)} · fallbacks to rules: ${sum((r) => r.fallbacks)}${live ? ` · total time: ${(sum((r) => r.ms) / 1000).toFixed(1)} s` : ''}`,
  '',
  '| Case | Category | What it checks | Result |',
  '| --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.c.id} | ${r.c.category}${r.c.adversarial ? ' (adversarial)' : ''} | ${r.c.title} | ${r.pass ? 'pass' : `**fail**: ${r.failures.join('; ').replace(/\|/g, '/')}`} |`),
  '',
];
writeFileSync(join(here, live ? 'report-live.md' : 'report.md'), lines.join('\n'));
console.log(`\n${passed}/${results.length} passed. Report: evals/${live ? 'report-live.md' : 'report.md'}`);
process.exit(passed === results.length ? 0 : 1);
