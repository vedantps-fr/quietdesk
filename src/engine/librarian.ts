import type { Intent, PolicySection, Ticket } from "./types";
import { hybridSearch, type PolicyHit } from "./retrieval";
import { ticketText } from "./triage";
import { truncate } from "./text";
import type { RunContext } from "./runtime";

/**
 * LibrarianAgent — the agent that knows where the answers live.
 *
 * It owns hybrid retrieval over the policy handbook (BM25 + embeddings) and
 * keeps an evidence map for the run. Anything a later agent cites must have
 * been retrieved here first, so the Critic can verify every citation against
 * real evidence.
 */

/** Extra query terms per intent, so the right policy family is always in reach. */
const INTENT_QUERIES: Record<Intent, string> = {
  refund: "returns refunds eligibility final sale refund timing shipping fees approval limit manager late returns",
  shipping: "shipping delivery delivery estimates delayed deliveries lost parcels tracking",
  cancel: "order changes cancellation cancel before shipment after shipment",
  address_change: "order changes address changes processing",
  product_question: "product care materials sizing stock weatherproofing",
  complaint: "goodwill credit service failure",
  other: "escalation support conduct",
};

function logSearch(ctx: RunContext, query: string, hits: PolicyHit[], k: number): void {
  ctx.tracer.emit("librarian", "tool_call", `search_policy(${JSON.stringify(truncate(query, 48))})`, `hybrid search \u00b7 top ${k}`, {
    tool: "search_policy",
    args: { query: truncate(query, 140), k },
  });
  for (const h of hits) if (!ctx.evidence.has(h.id)) ctx.evidence.set(h.id, h);
  ctx.tracer.emit(
    "librarian",
    "tool_result",
    `${hits.length} policy section${hits.length === 1 ? "" : "s"} retrieved`,
    hits.map((h) => `${h.id} ${h.heading} (${h.score.toFixed(2)})`).join(" \u00b7 "),
    {
      tool: "search_policy",
      result: hits.map((h) => ({ id: h.id, heading: h.heading, score: Number(h.score.toFixed(3)) })),
    },
  );
}

export async function searchPolicy(ctx: RunContext, query: string, k = 4): Promise<PolicyHit[]> {
  const hits = await hybridSearch(ctx.index, query, ctx.embedder, k);
  logSearch(ctx, query, hits, k);
  return hits;
}

/** First pass: pull the policy sections the ticket text and its intent point at. */
export async function research(ctx: RunContext, ticket: Ticket, intent: Intent): Promise<PolicyHit[]> {
  const text = ticketText(ticket);
  const byText = await searchPolicy(ctx, text, 5);
  const byIntent = await searchPolicy(ctx, `${INTENT_QUERIES[intent]} ${truncate(text, 120)}`, 5);
  return [...byText, ...byIntent];
}

/** Best evidence currently held for a query (searches again if nothing useful is cached). */
export async function evidenceFor(ctx: RunContext, query: string, k = 3): Promise<PolicyHit[]> {
  const cached = [...ctx.evidence.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
  if (cached.length && cached[0].score > 0.25) return cached;
  return searchPolicy(ctx, query, k);
}

function sectionLookup(ctx: RunContext, id: string): { section: PolicySection; docTitle: string } | null {
  for (const doc of ctx.workspace.policies) {
    const section = doc.sections.find((s) => s.id === id);
    if (section) return { section, docTitle: doc.title };
  }
  return null;
}

/**
 * Make sure the given policy section ids are in the run's evidence map.
 * Sections the Librarian did not already retrieve are looked up directly
 * (the equivalent of an agent opening the handbook at the relevant clause).
 * Returns the ids that are backed by evidence and actually exist.
 */
export async function ensureCited(ctx: RunContext, ids: string[]): Promise<string[]> {
  const cited: string[] = [];
  for (const id of ids) {
    if (ctx.evidence.has(id)) {
      cited.push(id);
      continue;
    }
    const found = sectionLookup(ctx, id);
    if (!found) continue;
    const query = `${found.docTitle} ${found.section.heading} ${found.section.text}`;
    const hits = await searchPolicy(ctx, query, 3);
    if (hits.some((h) => h.id === id)) cited.push(id);
  }
  return [...new Set(cited)];
}

export function evidenceHits(ctx: RunContext, ids: string[]): PolicyHit[] {
  return ids.map((id) => ctx.evidence.get(id)).filter((h): h is PolicyHit => !!h);
}
