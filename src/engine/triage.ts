import type { Customer, Embedder, Intent, Priority, Ticket } from "./types";
import { cosine } from "./lexical";
import { hasAny, normalize, words } from "./text";

/**
 * TriageAgent — understands the ticket before anyone touches it.
 *
 * Two independent signals:
 *   1. Explicit language rules (fast, precise for phrases like "change my address").
 *   2. On-device embeddings: the ticket is compared with labelled exemplars per
 *      intent; the nearest intent wins when no explicit signal is present.
 * The result carries a calibrated confidence, priority, sentiment and the
 * order/customer identifiers extracted from the text.
 */

export const INTENT_LABELS: Record<Intent, string> = {
  refund: "Refund or return",
  shipping: "Where is my order",
  cancel: "Cancel an order",
  address_change: "Change delivery address",
  product_question: "Product question",
  complaint: "Complaint or service failure",
  other: "Unclear",
};

export const INTENT_SIGNALS: Record<Intent, string[]> = {
  cancel: [
    "cancel my order",
    "cancel the order",
    "cancel order",
    "cancel it",
    "cancel this order",
    "please cancel",
    "cancellation",
    "stop the shipment",
    "dont ship",
    "do not ship",
  ],
  address_change: [
    "change my address",
    "change the address",
    "change the shipping address",
    "change my shipping address",
    "change delivery address",
    "update my address",
    "update the address",
    "update the shipping address",
    "wrong address",
    "different address",
    "new address",
    "ship it to",
    "ship to",
    "deliver to",
  ],
  refund: [
    "refund",
    "refunded",
    "money back",
    "reimburse",
    "reimbursement",
    "return it",
    "return the",
    "return this",
    "return label",
    "send it back",
    "send them back",
    "credit back",
    "damaged",
    "cracked",
    "snapped",
    "broken",
    "torn",
    "faulty",
    "defective",
  ],
  shipping: [
    "where is my order",
    "where is my package",
    "where is my parcel",
    "tracking",
    "not arrived",
    "hasnt arrived",
    "has not arrived",
    "never arrived",
    "still waiting",
    "still not here",
    "delayed",
    "late delivery",
    "lost",
    "in transit",
    "shipped yet",
    "when will it arrive",
    "when will my order",
    "delivery status",
  ],
  product_question: [
    "how do i wash",
    "how should i",
    "does the",
    "does it",
    "is the",
    "is it",
    "what size",
    "which size",
    "sizing",
    "true to size",
    "runs small",
    "runs large",
    "material",
    "waterproof",
    "care instructions",
    "back in stock",
    "restock",
    "in stock",
    "available in",
    "weight of",
    "difference between",
    "compare",
    "recommend",
  ],
  complaint: [
    "complaint",
    "terrible service",
    "awful service",
    "worst service",
    "never shopping here again",
    "never buying again",
    "unacceptable",
    "disappointed with the service",
    "no one has replied",
    "ignored my emails",
    "poor service",
  ],
  other: [],
};

export const INTENT_EXEMPLARS: Record<Intent, string[]> = {
  refund: [
    "I want a refund for my order, the item is not what I expected",
    "Can I return this item and get my money back?",
    "Please refund the jacket I bought, I am sending it back",
    "How long does a refund take to show up on my card?",
    "I would like to return these boots for a full refund",
  ],
  shipping: [
    "Where is my order? The tracking has not updated in days",
    "My package was supposed to arrive last week and it is still not here",
    "Can you tell me when my parcel will be delivered?",
    "The tracking number shows my shipment is delayed in transit",
    "My delivery never arrived, I think the parcel is lost",
  ],
  cancel: [
    "Please cancel my order before it ships",
    "I changed my mind, I want to cancel the order I just placed",
    "Can you stop the order from being sent? I do not want it anymore",
    "I need to cancel a purchase I made this morning",
  ],
  address_change: [
    "I moved, please change the shipping address on my order",
    "I typed the wrong address, can you update where it is being delivered?",
    "Please ship my order to my office address instead",
    "Can you change the delivery address to my new apartment?",
  ],
  product_question: [
    "Does this jacket run true to size? I am between sizes",
    "How should I wash the merino shirt?",
    "Is the rain shell fully waterproof?",
    "When will the backpack be back in stock?",
    "What is the difference between the two tents you sell?",
  ],
  complaint: [
    "I am very disappointed with the service I received, this is unacceptable",
    "This is the worst customer experience I have ever had",
    "No one has replied to my emails and I am extremely frustrated",
    "I want to complain about how my order was handled",
  ],
  other: [
    "Hello, I have a general question about your company",
    "I would like to speak with someone about a partnership opportunity",
    "Thanks for your help, have a nice day",
  ],
};

export interface IntentCandidate {
  intent: Intent;
  score: number;
}

export interface TriageResult {
  intent: Intent;
  confidence: number;
  candidates: IntentCandidate[];
  method: "rules" | "embeddings" | "hybrid";
  priority: Priority;
  sentiment: "calm" | "frustrated" | "angry";
  orderId: string | null;
  email: string;
  signals: string[];
  summary: string;
}

const URGENT_SIGNALS = [
  "lawyer",
  "attorney",
  "sue you",
  "legal action",
  "legal team",
  "chargeback",
  "charge back",
  "contact my bank",
  "dispute with my bank",
  "consumer court",
  "consumer forum",
  "police",
  "unsafe",
  "safety",
  "injury",
  "injured",
  "hurt",
  "fire hazard",
  "law suit",
  "lawsuit",
];

const ANGRY_SIGNALS = [
  "unacceptable",
  "furious",
  "ridiculous",
  "scam",
  "fraud",
  "never again",
  "awful",
  "terrible",
  "worst",
  "livid",
  "disgusting",
  "report you",
  "social media",
];

const FRUSTRATED_SIGNALS = [
  "disappointed",
  "frustrated",
  "still waiting",
  "again",
  "waited",
  "broken",
  "damaged",
  "cracked",
  "leaking",
  "missing",
  "wrong",
  "late",
  "delayed",
  "third time",
  "no reply",
  "no response",
];

export function ticketText(ticket: Ticket): string {
  const customerMessages = ticket.messages.filter((m) => m.role === "customer").map((m) => m.body);
  return `${ticket.subject}\n${customerMessages.join("\n")}`;
}

export function extractOrderId(text: string): string | null {
  const direct = text.match(/\bORD[-\s]?(\d{3,6})\b/i);
  if (direct) return `ORD-${direct[1]}`;
  const hash = text.match(/(?:order|#)\s*#?\s*(\d{3,6})\b/i);
  if (hash) return `ORD-${hash[1]}`;
  return null;
}

export function detectSentiment(text: string): "calm" | "frustrated" | "angry" {
  if (hasAny(text, ANGRY_SIGNALS)) return "angry";
  if (hasAny(text, FRUSTRATED_SIGNALS)) return "frustrated";
  return "calm";
}

export function hasEscalationTrigger(text: string): string[] {
  const norm = normalize(text);
  const hits: string[] = [];
  for (const kw of URGENT_SIGNALS) {
    if (norm.includes(kw) || norm.includes(kw.replace(/ /g, " "))) hits.push(kw);
  }
  // Extra regex-style checks that keywords miss.
  if (/\b(charge\s*back|dispute)\b/.test(norm) && !hits.includes("chargeback")) hits.push("chargeback/dispute");
  if (/\bmy (bank|card company|credit card company)\b/.test(norm) && !hits.includes("contact my bank")) {
    hits.push("bank dispute");
  }
  if (/\b(talk|speak) to (my|a) lawyer\b/.test(norm)) hits.push("lawyer");
  return [...new Set(hits)];
}

function ruleScores(text: string): { scores: Map<Intent, number>; hits: Map<Intent, string[]> } {
  const scores = new Map<Intent, number>();
  const hits = new Map<Intent, string[]>();
  const norm = normalize(text);
  for (const intent of Object.keys(INTENT_SIGNALS) as Intent[]) {
    const matched = INTENT_SIGNALS[intent].filter((kw) => norm.includes(normalize(kw)));
    if (matched.length) {
      // Longer, more specific phrases count for more than single keywords.
      const weight = matched.reduce((sum, kw) => sum + (kw.includes(" ") ? 2 : 1), 0);
      scores.set(intent, weight);
      hits.set(intent, matched);
    }
  }
  return { scores, hits };
}

const RULE_PRECEDENCE: Intent[] = ["cancel", "address_change", "refund", "shipping", "product_question", "complaint"];

let exemplarVectors: Map<Intent, Float32Array[]> | null = null;
let exemplarMode: string | null = null;

async function getExemplarVectors(embedder: Embedder): Promise<Map<Intent, Float32Array[]>> {
  const mode = embedder.mode();
  if (exemplarVectors && exemplarMode === mode) return exemplarVectors;
  const intents = Object.keys(INTENT_EXEMPLARS) as Intent[];
  const flat: string[] = [];
  const offsets: Array<{ intent: Intent; start: number; count: number }> = [];
  for (const intent of intents) {
    offsets.push({ intent, start: flat.length, count: INTENT_EXEMPLARS[intent].length });
    flat.push(...INTENT_EXEMPLARS[intent]);
  }
  const vecs = await embedder.embed(flat);
  const map = new Map<Intent, Float32Array[]>();
  for (const off of offsets) map.set(off.intent, vecs.slice(off.start, off.start + off.count));
  exemplarVectors = map;
  exemplarMode = mode;
  return map;
}

/** Reset cached exemplar embeddings (used when the embedder mode flips). */
export function resetTriageCache(): void {
  exemplarVectors = null;
  exemplarMode = null;
}

export async function triage(ticket: Ticket, embedder: Embedder, customer?: Customer | null): Promise<TriageResult> {
  const text = ticketText(ticket);
  const email = ticket.fromEmail.trim().toLowerCase();

  // 1) Explicit language rules.
  const { scores, hits } = ruleScores(text);
  let ruleIntent: Intent | null = null;
  let ruleWeight = 0;
  for (const intent of RULE_PRECEDENCE) {
    const w = scores.get(intent) ?? 0;
    if (w > ruleWeight) {
      ruleWeight = w;
      ruleIntent = intent;
    }
  }

  // 2) Embedding similarity against labelled exemplars.
  const [ticketVec] = await embedder.embed([text]);
  const exemplars = await getExemplarVectors(embedder);
  const candidates: IntentCandidate[] = [];
  for (const [intent, vecs] of exemplars) {
    let best = -1;
    for (const v of vecs) best = Math.max(best, cosine(ticketVec, v));
    candidates.push({ intent, score: Number(best.toFixed(4)) });
  }
  candidates.sort((a, b) => b.score - a.score || a.intent.localeCompare(b.intent));
  const top = candidates[0];
  const second = candidates[1];
  const margin = top.score - second.score;

  // Combined decision: explicit rules win when present; embeddings decide otherwise.
  let intent: Intent;
  let confidence: number;
  let method: TriageResult["method"];
  if (ruleIntent) {
    intent = ruleIntent;
    const matchCount = hits.get(ruleIntent)?.length ?? 0;
    confidence = Math.min(0.97, 0.64 + 0.09 * Math.min(3, matchCount) + (top.intent === ruleIntent ? 0.05 : 0));
    method = top.intent === ruleIntent ? "hybrid" : "rules";
  } else {
    intent = top.score >= 0.3 ? top.intent : "other";
    confidence = Math.max(0.12, Math.min(0.9, 0.34 + 1.7 * Math.max(0, margin) + 0.45 * Math.max(0, top.score - 0.25)));
    if (intent === "other") confidence = Math.min(confidence, 0.3);
    method = "embeddings";
  }

  // 3) Priority, sentiment, entities.
  const sentiment = detectSentiment(text);
  const escalationSignals = hasEscalationTrigger(text);
  const tier = customer?.tier ?? "standard";
  let priority: Priority = "normal";
  const urgentWord = /\b(urgent|asap|immediately|right now|emergency)\b/i.test(text);
  if (escalationSignals.length) priority = "urgent";
  else if (sentiment === "angry" || tier === "vip" || (urgentWord && sentiment !== "calm")) priority = "high";
  else if (intent === "product_question" || /\b(no rush|when you can|thanks|thank you)\b/i.test(text)) priority = "low";

  const orderId = extractOrderId(text);
  const signals = [...(hits.get(intent) ?? []), ...escalationSignals].slice(0, 6);
  const summary = `${INTENT_LABELS[intent]} \u00b7 ${sentiment} \u00b7 ${words(text).length} words`;

  return {
    intent,
    confidence: Number(confidence.toFixed(2)),
    candidates: candidates.slice(0, 3),
    method,
    priority,
    sentiment,
    orderId,
    email,
    signals,
    summary,
  };
}
