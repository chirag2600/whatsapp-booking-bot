import type { Chunk } from './knowledge.ts';

export interface Hit {
  chunk: Chunk;
  score: number; // fused score, higher is better
  via: ('keyword' | 'vector')[];
}

/** Any OpenAI-compatible /embeddings endpoint, or a fake in tests. */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

const STOP = new Set(
  `a an the is are was were be to of in on at for and or do does did can could i you we my your our me it this that
   there what which how when where who any have has with about please pls hai hain ka ki ke ko se me mein kya kaise
   kab kahan kya aap ap mujhe mera meri hum tha thi`.split(/\s+/),
);

/**
 * Customers write "fees kitni hai", "timing kya hai", "पार्किंग". Mapping these to one canonical word
 * before scoring lets a keyword index match Hinglish and Hindi questions against English documents.
 */
const SYNONYMS: Record<string, string> = {
  fee: 'price', fees: 'price', cost: 'price', costs: 'price', charge: 'price', charges: 'price', rate: 'price', rates: 'price',
  kitna: 'price', kitni: 'price', kitne: 'price', paise: 'price', rupees: 'price', फीस: 'price', रेट: 'price', दाम: 'price', खर्च: 'price', prices: 'price',
  timing: 'hours', timings: 'hours', time: 'hours', open: 'hours', opening: 'hours', close: 'hours', closed: 'hours', baje: 'hours', समय: 'hours',
  park: 'parking', पार्किंग: 'parking',
  pay: 'payment', paying: 'payment', upi: 'payment', gpay: 'payment', paytm: 'payment', card: 'payment', cards: 'payment', cash: 'payment', भुगतान: 'payment',
  kid: 'child', kids: 'child', children: 'child', bachche: 'child', bacche: 'child', baccha: 'child', बच्चे: 'child', बच्चा: 'child',
  cancel: 'cancellation', cancelling: 'cancellation', cancelled: 'cancellation', radd: 'cancellation', रद्द: 'cancellation',
  refund: 'refund', refunds: 'refund', paisa: 'refund',
  late: 'late', der: 'late', देर: 'late',
  wheelchair: 'accessibility', ramp: 'accessibility', lift: 'accessibility', elevator: 'accessibility', stairs: 'accessibility',
  insurance: 'insurance', cashless: 'insurance', mediclaim: 'insurance', बीमा: 'insurance',
  address: 'location', where: 'location', kahan: 'location', kaha: 'location', पता: 'location',
  doctor: 'doctor', dentist: 'doctor', डॉक्टर: 'doctor',
  xray: 'xray', xrays: 'xray', ray: 'xray', rays: 'xray', एक्सरे: 'xray',
};

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((w) => w && !STOP.has(w))
    .map((w) => SYNONYMS[w] ?? (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .map((w) => SYNONYMS[w] ?? w);
}

/** Okapi BM25 over chunk title + text. Small, exact and fast enough for a few hundred chunks per business. */
export class Bm25 {
  private docs: { chunk: Chunk; tf: Map<string, number>; len: number }[];
  private df = new Map<string, number>();
  private avgLen: number;
  private k1 = 1.2;
  private b = 0.75;

  constructor(chunks: Chunk[]) {
    this.docs = chunks.map((chunk) => {
      const toks = tokens(`${chunk.title} ${chunk.title} ${chunk.text}`); // titles count twice
      const tf = new Map<string, number>();
      for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      return { chunk, tf, len: toks.length };
    });
    this.avgLen = this.docs.reduce((s, d) => s + d.len, 0) / Math.max(1, this.docs.length);
  }

  search(query: string, k = 5): { chunk: Chunk; score: number }[] {
    const q = [...new Set(tokens(query))];
    const n = this.docs.length;
    return this.docs
      .map((d) => {
        let score = 0;
        for (const t of q) {
          const f = d.tf.get(t);
          if (!f) continue;
          const df = this.df.get(t) ?? 0;
          const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
          score += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * d.len) / this.avgLen));
        }
        return { chunk: d.chunk, score };
      })
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na * nb) || 1);
};

export interface SearchOptions {
  minKeywordScore?: number; // below this a keyword match is treated as noise
  minCosine?: number; // below this a vector match is treated as noise
}

/**
 * Hybrid retrieval. Keywords (BM25) are exact about names, prices and policy words; embeddings
 * catch paraphrases ("can I bring my 4 year old" vs "Do you see children?"). Results are merged
 * with Reciprocal Rank Fusion, which needs no score calibration between the two. Without an
 * embedder it is plain BM25, which is what runs offline and in tests.
 */
export class KnowledgeIndex {
  readonly chunks: Chunk[];
  private bm25: Bm25;
  private embedder?: Embedder;
  private vectors?: Promise<number[][]>;
  private opts: Required<SearchOptions>;

  constructor(chunks: Chunk[], embedder?: Embedder, opts: SearchOptions = {}) {
    this.chunks = chunks;
    this.bm25 = new Bm25(chunks);
    this.embedder = embedder;
    this.opts = { minKeywordScore: opts.minKeywordScore ?? 1.5, minCosine: opts.minCosine ?? 0.45 };
  }

  async search(query: string, k = 3): Promise<Hit[]> {
    const kw = this.bm25.search(query, 10).filter((h) => h.score >= this.opts.minKeywordScore);
    let vec: { chunk: Chunk; score: number }[] = [];
    if (this.embedder) {
      try {
        this.vectors ??= this.embedder.embed(this.chunks.map((c) => `${c.title}\n${c.text}`));
        const [all, [qv]] = await Promise.all([this.vectors, this.embedder.embed([query])]);
        vec = this.chunks
          .map((chunk, i) => ({ chunk, score: cosine(all[i], qv) }))
          .filter((h) => h.score >= this.opts.minCosine)
          .sort((a, b) => b.score - a.score)
          .slice(0, 10);
      } catch {
        this.vectors = undefined; // embeddings down: keyword search still answers
      }
    }
    const fused = new Map<string, Hit>();
    const add = (list: { chunk: Chunk }[], via: 'keyword' | 'vector') =>
      list.forEach((h, rank) => {
        const cur = fused.get(h.chunk.id) ?? { chunk: h.chunk, score: 0, via: [] };
        cur.score += 1 / (60 + rank + 1);
        cur.via.push(via);
        fused.set(h.chunk.id, cur);
      });
    add(kw, 'keyword');
    add(vec, 'vector');
    return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, k);
  }
}

export class OpenAICompatibleEmbedder implements Embedder {
  private cfg: { baseUrl: string; apiKey: string; model: string };
  constructor(cfg: { baseUrl: string; apiKey: string; model: string }) {
    this.cfg = cfg;
  }
  async embed(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ model: this.cfg.model, input: texts }),
    });
    if (!res.ok) throw new Error(`Embeddings HTTP ${res.status}`);
    const data = (await res.json()) as { data: { index: number; embedding: number[] }[] };
    return [...data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}
