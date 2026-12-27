import type { Embedder, EmbedMode, PolicyDoc } from "./types";
import { cosine, lexicalVector } from "./lexical";
import { contentWords, stem } from "./text";

/**
 * Hybrid policy retrieval: BM25 (lexical, exact terms like "final sale",
 * "$150", "14 days") + dense vectors (paraphrase, e.g. "arrived cracked" vs
 * "damaged or faulty"). Every hit carries its policy section id so agents can
 * cite the exact clause they relied on.
 */

export interface PolicyChunk {
  id: string;
  docId: string;
  docTitle: string;
  heading: string;
  text: string;
  tokens: string[];
  tf: Map<string, number>;
}

export interface PolicyIndex {
  chunks: PolicyChunk[];
  df: Map<string, number>;
  avgLen: number;
  vectors: Map<string, Float32Array>;
  mode: EmbedMode;
}

export interface PolicyHit {
  id: string;
  docId: string;
  docTitle: string;
  heading: string;
  text: string;
  score: number;
  bm25: number;
  semantic: number;
}

function tokenize(text: string): string[] {
  return contentWords(text).map(stem);
}

function embedText(c: Pick<PolicyChunk, "heading" | "text">): string {
  return `${c.heading}. ${c.text}`;
}

export function chunkPolicies(policies: PolicyDoc[]): PolicyChunk[] {
  const chunks: PolicyChunk[] = [];
  for (const doc of policies) {
    for (const section of doc.sections) {
      const tokens = tokenize(`${section.heading} ${section.text}`);
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      chunks.push({
        id: section.id,
        docId: doc.id,
        docTitle: doc.title,
        heading: section.heading,
        text: section.text,
        tokens,
        tf,
      });
    }
  }
  return chunks;
}

export async function buildPolicyIndex(policies: PolicyDoc[], embedder: Embedder): Promise<PolicyIndex> {
  const chunks = chunkPolicies(policies);
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const c of chunks) {
    totalLen += c.tokens.length;
    for (const term of new Set(c.tokens)) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const mode = embedder.mode();
  const vectors = new Map<string, Float32Array>();
  if (chunks.length) {
    const vecs = await embedder.embed(chunks.map(embedText));
    chunks.forEach((c, i) => vectors.set(c.id, vecs[i] ?? lexicalVector(embedText(c))));
  }
  return { chunks, df, avgLen: chunks.length ? totalLen / chunks.length : 0, vectors, mode };
}

const K1 = 1.5;
const B = 0.75;

export function bm25Scores(index: PolicyIndex, query: string): Map<string, number> {
  const qTokens = tokenize(query);
  const out = new Map<string, number>();
  const N = index.chunks.length || 1;
  for (const c of index.chunks) {
    let score = 0;
    for (const term of qTokens) {
      const tf = c.tf.get(term) ?? 0;
      if (!tf) continue;
      const df = index.df.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const denom = tf + K1 * (1 - B + (B * c.tokens.length) / (index.avgLen || 1));
      score += idf * ((tf * (K1 + 1)) / denom);
    }
    out.set(c.id, score);
  }
  return out;
}

/** Pure lexical search (no embedder needed), handy for tests and fallback. */
export function bm25Search(index: PolicyIndex, query: string, k = 4): PolicyHit[] {
  const scores = bm25Scores(index, query);
  const max = Math.max(0.0001, ...scores.values());
  return [...index.chunks]
    .map((c) => {
      const raw = scores.get(c.id) ?? 0;
      const norm = raw / max;
      return {
        id: c.id,
        docId: c.docId,
        docTitle: c.docTitle,
        heading: c.heading,
        text: c.text,
        score: norm,
        bm25: norm,
        semantic: 0,
      };
    })
    .filter((h) => h.bm25 > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, k);
}

export async function hybridSearch(index: PolicyIndex, query: string, embedder: Embedder, k = 4): Promise<PolicyHit[]> {
  const bm = bm25Scores(index, query);
  const maxBm = Math.max(0.0001, ...bm.values());
  const [qv] = await embedder.embed([query]);
  const queryVec = qv ?? lexicalVector(query);
  const semWeight = index.mode === "semantic" ? 0.55 : 0.45;
  const hits: PolicyHit[] = index.chunks.map((c) => {
    const bm25 = (bm.get(c.id) ?? 0) / maxBm;
    const vec = index.vectors.get(c.id) ?? lexicalVector(embedText(c));
    // Cosine can be slightly negative for MiniLM; clamp to [0, 1].
    const semantic = Math.max(0, Math.min(1, cosine(queryVec, vec)));
    return {
      id: c.id,
      docId: c.docId,
      docTitle: c.docTitle,
      heading: c.heading,
      text: c.text,
      bm25,
      semantic,
      score: semWeight * semantic + (1 - semWeight) * bm25,
    };
  });
  return hits.sort((a, b) => b.score - a.score || b.bm25 - a.bm25 || a.id.localeCompare(b.id)).slice(0, k);
}

/** Return the policy vector for a section id, building a lexical one on demand. */
export function chunkVector(index: PolicyIndex, id: string): Float32Array {
  const found = index.vectors.get(id);
  if (found) return found;
  const chunk = index.chunks.find((c) => c.id === id);
  return lexicalVector(chunk ? embedText(chunk) : id);
}
