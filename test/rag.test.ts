import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildKnowledge } from '../src/agent/setup.ts';
import { loadBusinesses, loadConfig } from '../src/config.ts';
import { chunkMarkdown } from '../src/rag/knowledge.ts';
import { KnowledgeIndex, tokens, type Embedder } from '../src/rag/search.ts';

const cfg = loadConfig({} as NodeJS.ProcessEnv);
const kb = buildKnowledge(loadBusinesses(cfg), cfg.docsDir);
const top = async (biz: string, q: string) => (await kb.get(biz)!.search(q)).map((h) => h.chunk.id);

test('Markdown is split at ## headings, keeping the document title', () => {
  const chunks = chunkMarkdown('policies.md', '# Clinic policies\n\nIntro line.\n\n## Late arrival\nCome early.\n\n## Late arrival\nDuplicate heading.');
  assert.deepEqual(chunks.map((c) => c.id), ['policies#intro', 'policies#late-arrival', 'policies#late-arrival-2']);
  assert.equal(chunks[1].title, 'Clinic policies › Late arrival');
  assert.equal(chunks[1].text, 'Come early.');
});

test('Hinglish and Hindi words map onto the English documents', () => {
  assert.deepEqual(tokens('fees kitni hai'), ['price', 'price']);
  assert.deepEqual(tokens('बच्चे'), ['child']);
});

test('search finds the right policy, from the documents and from the profile', async () => {
  assert.equal((await top('clinic', 'cancellation fee'))[0], 'policies#cancellation-and-rescheduling');
  assert.equal((await top('clinic', 'cashless insurance'))[0], 'policies#insurance');
  assert.equal((await top('clinic', 'x-ray cost'))[0], 'treatments#check-up');
  assert.equal((await top('clinic', 'parking'))[0], 'profile#faq-1');
  assert.equal((await top('gym', 'freeze membership'))[0], 'membership#freezing-a-membership');
  assert.equal((await top('restaurant', 'outside cake'))[0], 'policies#birthday-and-party-orders');
});

test('nothing comes back for questions the documents do not cover', async () => {
  assert.deepEqual(await top('clinic', 'pizza delivery'), []);
  assert.deepEqual(await top('clinic', 'EMI monthly installment'), []);
});

test('hybrid search fuses keyword and vector results, and survives an embeddings outage', async () => {
  const chunks = [
    { id: 'a#kids', title: 'Children', text: 'The doctor sees children from 3 years.' },
    { id: 'a#pay', title: 'Payment', text: 'Cash and UPI accepted.' },
  ];
  // A fake embedder: "toddler" means children, which no keyword rule knows.
  const fake: Embedder = { embed: async (texts) => texts.map((t) => (/children|toddler/i.test(t) ? [1, 0] : [0, 1])) };
  const hybrid = new KnowledgeIndex(chunks, fake, { minKeywordScore: 0.1 }); // a 2-chunk corpus has tiny BM25 scores
  const hits = await hybrid.search('can I bring my toddler');
  assert.equal(hits[0].chunk.id, 'a#kids');
  assert.deepEqual(hits[0].via, ['vector']);
  const both = await hybrid.search('children');
  assert.deepEqual(both[0].via, ['keyword', 'vector']);

  const down: Embedder = { embed: async () => Promise.reject(new Error('503')) };
  const fallback = new KnowledgeIndex(chunks, down, { minKeywordScore: 0.1 });
  assert.equal((await fallback.search('UPI payment'))[0].chunk.id, 'a#pay');
});
