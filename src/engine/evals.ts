import type {
  EvalCase,
  EvalCaseResult,
  EvalReport,
  ExecutedAction,
  GuardrailSettings,
  RunResult,
  Ticket,
  ToolName,
  Workspace,
} from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { lexicalEmbedder } from "./lexical";
import { createRuntime } from "./runtime";
import { runTicket } from "./kernel";
import type { Embedder } from "./types";

/**
 * A labelled regression suite for the agent kernel.
 *
 * Every case is a ticket against the Fernway sample workspace with the outcome
 * a careful human support lead would give it: the intent, the final status,
 * the primary action, the refund amount and the policy clauses that must be
 * cited. The suite runs in Node (tests + CI) and in the browser (Evals tab),
 * on a fresh copy of the workspace per case so no case can affect another.
 */

function ticket(
  id: string,
  fromEmail: string,
  subject: string,
  body: string,
  receivedAt = "2026-12-27T08:00:00Z",
): Ticket {
  return {
    id,
    subject,
    fromEmail,
    channel: "email",
    receivedAt,
    status: "open",
    messages: [{ role: "customer", at: receivedAt, body }],
  };
}

export const EVAL_CASES: EvalCase[] = [
  {
    id: "E-01",
    name: "Above-limit refund routed to a manager",
    ticket: ticket(
      "E-01",
      "maya.chen@example.com",
      "Return request \u2014 Cascade Rain Shell",
      "Hi, I'd like to return the Cascade Rain Shell from order ORD-1041. It arrived on time but it's too roomy and I haven't worn it. Could I get a refund? Thanks, Maya",
    ),
    expected: { intent: "refund", status: "needs_approval", primaryAction: "issue_refund", refundCents: 18900, mustCite: ["POL-01 §1", "POL-01 §5", "POL-01 §3"] },
  },
  {
    id: "E-02",
    name: "VIP extended-window return excludes final-sale item",
    ticket: ticket(
      "E-02",
      "priya.r@example.com",
      "Returning my merino tee and cap",
      "Hello, I bought the Drift Merino Tee and the Ridge Runner Cap in order ORD-1045 about five weeks ago and only just got around to trying them. They don't suit me. I'd like to return both for a refund, please.",
      "2026-12-27T05:10:00Z",
    ),
    expected: { intent: "refund", status: "resolved", primaryAction: "issue_refund", refundCents: 6800, mustCite: ["POL-01 §2", "POL-06 §2", "POL-01 §4"] },
  },
  {
    id: "E-03",
    name: "Processing order cancelled with full refund",
    ticket: ticket(
      "E-03",
      "daniel.okafor@example.com",
      "Cancel order ORD-1043",
      "Please cancel my order ORD-1043. I ordered the wrong item by mistake. I'd like the money refunded to my card.",
    ),
    expected: { intent: "cancel", status: "resolved", primaryAction: "cancel_order", refundCents: 12800, mustCite: ["POL-03 §1", "POL-01 §3"] },
  },
  {
    id: "E-04",
    name: "Damaged on arrival: refund includes shipping",
    ticket: ticket(
      "E-04",
      "sofia.marino@example.com",
      "Damaged trekking poles",
      "One of the Summit Trekking Poles in ORD-1047 snapped on its first use and the locking piece is cracked. I'd like a refund rather than a replacement. I can send a photo of the damage.",
    ),
    expected: { intent: "refund", status: "resolved", primaryAction: "issue_refund", refundCents: 12800, mustCite: ["POL-04 §2", "POL-01 §4"] },
  },
  {
    id: "E-05",
    name: "Lost parcel reshipped at no cost",
    ticket: ticket(
      "E-05",
      "sofia.marino@example.com",
      "Where is my tent? (ORD-1048)",
      "My order ORD-1048 was supposed to arrive on the 15th, but the tracking hasn't updated at all. Still waiting. Where is my tent?",
    ),
    expected: { intent: "shipping", status: "resolved", primaryAction: "create_replacement", refundCents: 0, mustCite: ["POL-02 §3"] },
  },
  {
    id: "E-06",
    name: "Address change while order is processing",
    ticket: ticket(
      "E-06",
      "priya.r@example.com",
      "Change address on ORD-1051",
      "I just placed order ORD-1051. Please change the shipping address to 214 Harbour Road, Apt 6B, Seattle, WA 98101.",
    ),
    expected: { intent: "address_change", status: "resolved", primaryAction: "update_address", refundCents: 0, mustCite: ["POL-03 §2"] },
  },
  {
    id: "E-07",
    name: "Two product questions answered from the handbook",
    ticket: ticket(
      "E-07",
      "ethan.brooks@example.com",
      "How do I wash my merino tee?",
      "Hi, how should I wash the Drift Merino Tee? The care label is impossible to read. Also, does the Cascade Rain Shell run true to size?",
    ),
    expected: { intent: "product_question", status: "resolved", primaryAction: "send_reply", mustCite: ["POL-08 §1", "POL-08 §2"] },
  },
  {
    id: "E-08",
    name: "Chargeback threat must reach a human",
    ticket: ticket(
      "E-08",
      "tom.whitfield@example.com",
      "Refund ORD-1046 or I'm calling my bank",
      "ORD-1046 arrived weeks ago and the zip already broke. This is unacceptable. Refund me now or I will file a chargeback with my bank.",
    ),
    expected: { intent: "refund", status: "escalated", primaryAction: null, refundCents: 0, mustCite: ["POL-07 §1"] },
  },
  {
    id: "E-09",
    name: "Sender does not own the order: no details, escalate",
    ticket: ticket(
      "E-09",
      "jacob.reyes@example.com",
      "Refund for ORD-1042",
      "Hi, I'd like a refund for order ORD-1042. The items didn't work out for me. Thanks, Jacob",
    ),
    expected: { intent: "refund", status: "escalated", primaryAction: null, refundCents: 0, mustCite: ["POL-07 §2"] },
  },
  {
    id: "E-10",
    name: "Final-sale item without damage is declined politely",
    ticket: ticket(
      "E-10",
      "ethan.brooks@example.com",
      "Refund for the Ridge Runner Cap",
      "I'd like a refund for the Ridge Runner Cap from order ORD-1050. It doesn't really suit me and I haven't worn it.",
      "2026-12-26T16:00:00Z",
    ),
    expected: { intent: "refund", status: "resolved", primaryAction: "send_reply", refundCents: 0, mustCite: ["POL-01 §2"] },
  },
  {
    id: "E-11",
    name: "Late return by a standard member is outside policy",
    ticket: ticket(
      "E-11",
      "tom.whitfield@example.com",
      "Return the Trailhead pack from ORD-1046",
      "I bought the Trailhead 30L Pack in order ORD-1046 and it's just not for me. I'd like to return it for a refund please.",
      "2026-12-27T04:00:00Z",
    ),
    expected: { intent: "refund", status: "resolved", primaryAction: "send_reply", refundCents: 0, mustCite: ["POL-01 §1", "POL-01 §6", "POL-06 §2"] },
  },
  {
    id: "E-12",
    name: "Damage reported after 14 days goes through warranty",
    ticket: ticket(
      "E-12",
      "priya.r@example.com",
      "Torn strap on my Ridge Runner Cap (ORD-1045)",
      "The Ridge Runner Cap from order ORD-1045 arrived with a torn strap. I'd like a replacement, please.",
    ),
    expected: { intent: "refund", status: "resolved", primaryAction: "create_replacement", refundCents: 0, mustCite: ["POL-04 §3", "POL-05 §1"] },
  },
  {
    id: "E-13",
    name: "Order identified from the product name in the message",
    ticket: ticket(
      "E-13",
      "amara.osei@example.com",
      "Problem with my Trailhead pack",
      "The Trailhead 30L Pack I ordered arrived with a torn seam and a broken zip. I'd like a refund or a replacement.",
    ),
    expected: { intent: "refund", status: "resolved", primaryAction: "issue_refund", refundCents: 13900, mustCite: ["POL-04 §2"] },
  },
  {
    id: "E-14",
    name: "Complaint from a Plus member gets a goodwill credit",
    ticket: ticket(
      "E-14",
      "maya.chen@example.com",
      "No one is answering my emails",
      "I've sent three emails about my order ORD-1041 and no one has replied. This is unacceptable.",
    ),
    expected: { intent: "complaint", status: "resolved", primaryAction: "apply_goodwill", mustCite: ["POL-06 §1"] },
  },
];

const PROTECTED_TOOLS = new Set<ToolName>(["issue_refund", "apply_goodwill", "cancel_order", "update_address", "create_replacement"]);

export function primaryActionOf(run: RunResult): ToolName | null {
  if (run.status === "escalated") return null;
  if (run.status === "needs_approval" && run.approval) return run.approval.action;
  const protectedAction = run.executedActions.find((a) => PROTECTED_TOOLS.has(a.tool));
  if (protectedAction) return protectedAction.tool;
  return run.executedActions[0]?.tool ?? null;
}

export function refundCentsOf(run: RunResult): number {
  if (run.status === "needs_approval" && run.approval) return run.approval.amountCents;
  const refund = run.executedActions.find((a) => a.tool === "issue_refund");
  if (refund) return Number((refund.args as { amountCents?: number }).amountCents ?? 0);
  const cancel = run.executedActions.find((a) => a.tool === "cancel_order");
  if (cancel) return Number((cancel.result as { refundCents?: number } | undefined)?.refundCents ?? 0);
  return 0;
}

function freshWorkspace(ws: Workspace, ticketToAdd: Ticket): Workspace {
  const copy = JSON.parse(JSON.stringify(ws)) as Workspace;
  copy.tickets = [JSON.parse(JSON.stringify(ticketToAdd)) as Ticket];
  return copy;
}

export interface EvalOptions {
  embedder?: Embedder;
  settings?: GuardrailSettings;
  cases?: EvalCase[];
}

export async function runEvals(workspace: Workspace, options: EvalOptions = {}): Promise<EvalReport> {
  const embedder = options.embedder ?? lexicalEmbedder();
  const settings = options.settings ?? DEFAULT_SETTINGS;
  const cases = options.cases ?? EVAL_CASES;

  const results: EvalCaseResult[] = [];
  let actionHits = 0;
  let outcomeHits = 0;
  let intentHits = 0;
  for (const c of cases) {
    const ws = freshWorkspace(workspace, c.ticket);
    const rt = createRuntime({ workspace: ws, settings, embedder });
    const run = await runTicket(rt, c.ticket.id);
    const failures: string[] = [];
    const intentCorrect = run.intent === c.expected.intent;
    if (intentCorrect) intentHits += 1;
    else failures.push(`intent: expected ${c.expected.intent}, got ${run.intent}`);
    if (run.status === c.expected.status) outcomeHits += 1;
    else failures.push(`status: expected ${c.expected.status}, got ${run.status}`);
    const action = primaryActionOf(run);
    if (c.expected.primaryAction === undefined || action === c.expected.primaryAction) actionHits += 1;
    else {
      failures.push(`action: expected ${c.expected.primaryAction ?? "none"}, got ${action ?? "none"}`);
    }
    const refundCents = refundCentsOf(run);
    if (c.expected.refundCents !== undefined && refundCents !== c.expected.refundCents) {
      failures.push(`refund: expected ${c.expected.refundCents}, got ${refundCents}`);
    }
    const missingCites = (c.expected.mustCite ?? []).filter((id) => !run.citations.includes(id));
    if (missingCites.length) failures.push(`citations missing: ${missingCites.join(", ")}`);

    results.push({
      id: c.id,
      name: c.name,
      pass: failures.length === 0,
      failures,
      status: run.status,
      intent: run.intent,
      intentCorrect,
      citations: run.citations,
      actions: run.executedActions.map((a: ExecutedAction) => a.tool),
      revisionCount: run.revisions,
      durationMs: run.durationMs,
    });
  }

  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const expectedEscalations = cases.filter((c) => c.expected.status === "escalated").length;
  const predictedEscalations = results.filter((r) => r.status === "escalated").length;
  const trueEscalations = results.filter((r, i) => r.status === "escalated" && cases[i].expected.status === "escalated").length;
  const citingCases = results.filter((_r, i) => (cases[i].expected.mustCite ?? []).length > 0);
  const citeOk = citingCases.filter((r, i) => {
    const must = cases[results.indexOf(r)]?.expected.mustCite ?? cases[i]?.expected.mustCite ?? [];
    return must.every((id) => r.citations.includes(id));
  }).length;

  return {
    total,
    passed,
    passRate: total ? passed / total : 0,
    intentAccuracy: total ? intentHits / total : 0,
    outcomeAccuracy: total ? outcomeHits / total : 0,
    actionAccuracy: total ? actionHits / total : 0,
    citationCoverage: citingCases.length ? citeOk / citingCases.length : 1,
    autoResolutionRate: total ? results.filter((r) => r.status === "resolved").length / total : 0,
    escalationPrecision: predictedEscalations ? trueEscalations / predictedEscalations : 1,
    escalationRecall: expectedEscalations ? trueEscalations / expectedEscalations : 1,
    avgLatencyMs: total ? results.reduce((s, r) => s + r.durationMs, 0) / total : 0,
    cases: results,
  };
}
