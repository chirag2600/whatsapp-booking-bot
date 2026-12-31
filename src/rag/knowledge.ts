import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Business } from '../types.ts';

/** One searchable piece of a business's knowledge, with an id the agent cites. */
export interface Chunk {
  id: string; // "policies#cancellation" or "profile#prices"
  title: string; // "Policies › Cancellation"
  text: string;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'section';

/**
 * Splits a Markdown document into chunks at each "## " heading. A section is the natural unit in
 * an FAQ or policy page: small enough to be precise, big enough to carry its own context. The
 * document's "# " title is kept on every chunk, so "Cancellation" still reads as a clinic policy.
 */
export function chunkMarkdown(file: string, md: string): Chunk[] {
  const base = file.replace(/\.md$/, '');
  let docTitle = base;
  const chunks: Chunk[] = [];
  let head: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    const text = lines.join('\n').trim();
    if (text) {
      const id = `${base}#${slug(head ?? 'intro')}`;
      const unique = chunks.some((c) => c.id === id) ? `${id}-${chunks.length}` : id;
      chunks.push({ id: unique, title: head ? `${docTitle} › ${head}` : docTitle, text });
    }
    lines = [];
  };
  for (const line of md.split(/\r?\n/)) {
    const h1 = /^#\s+(.+)/.exec(line);
    const h2 = /^##\s+(.+)/.exec(line);
    if (h1) {
      docTitle = h1[1].trim();
      continue;
    }
    if (h2) {
      flush();
      head = h2[1].trim();
      continue;
    }
    lines.push(line);
  }
  flush();
  return chunks;
}

/** The business profile (JSON) as chunks, so hours, prices and FAQs are searchable like any document. */
export function profileChunks(biz: Business): Chunk[] {
  const out: Chunk[] = [
    { id: 'profile#hours', title: 'Opening hours', text: biz.hoursText.en },
    { id: 'profile#address', title: 'Address', text: biz.mapsUrl ? `${biz.address.en}\nMap: ${biz.mapsUrl}` : biz.address.en },
    {
      id: 'profile#prices',
      title: 'Price list',
      text: [...biz.prices.map((p) => `${p.name.en}: ${p.price}`), biz.words.en.pricesTail].join('\n'),
    },
    {
      id: 'profile#services',
      title: 'Services that can be booked',
      text: biz.services.map((s) => `${s.name.en} (${s.name.hi})${s.price ? `: ${s.price}` : ''}`).join('\n'),
    },
  ];
  biz.faqs.forEach((f, i) => out.push({ id: `profile#faq-${i + 1}`, title: f.q, text: `${f.q}\n${f.a.en}` }));
  return out;
}

/** Profile chunks plus every Markdown file in <docsDir>/<business id>/. */
export function loadKnowledge(biz: Business, docsDir: string): Chunk[] {
  const dir = join(docsDir, biz.id);
  const docs = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.md'))
        .sort()
        .flatMap((f) => chunkMarkdown(f, readFileSync(join(dir, f), 'utf8')))
    : [];
  return [...profileChunks(biz), ...docs];
}
