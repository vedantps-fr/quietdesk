import type {
  AgentName,
  CriticVerdict,
  Customer,
  Order,
  PlannedAction,
  ResolutionPlan,
  Ticket,
  ToolName,
} from "./types";
import type { RunContext } from "./runtime";
import type { TriageResult } from "./triage";
import { INTENT_LABELS, hasEscalationTrigger, ticketText } from "./triage";
import { ensureCited, searchPolicy } from "./librarian";
import { daysBetween, money, normalize, prettyDate, splitSentences, truncate, words } from "./text";
import { hasRejectedPrecedent, relevantPrecedents } from "./memory";
import type { ToolOutcome } from "./tools";

/**
 * ResolverAgent — turns understanding into a grounded, policy-backed plan.
 *
 * It gathers facts with read-only tools, applies the playbook for the ticket's
 * intent, and writes down exactly what it wants to do: the reply, the policy
 * clauses it relies on, and the write actions (which it does NOT execute —
 * the Supervisor owns side effects). Plans are reviewed by the CriticAgent and
 * revised if needed.
 */

export const PLAYBOOKS = {
  refund: "Returns & refunds",
  shipping: "Delivery & lost parcels",
  cancel: "Cancellation",
  address_change: "Address change",
  product_question: "Product guidance",
  complaint: "Service recovery",
  other: "Unclassified",
} as const;

const DAMAGE_PATTERN =
  /\b(damaged|damage|cracked|crack|snapped|snap|broken|broke|faulty|fault|defect|defective|torn|ripped|ripped|leaking|leak|dented|dead on arrival|doesn'?t work|does not work|stopped working|won'?t turn on|malfunction\w*)\b/i;

const TIMING_SENTENCE = "Refunds go back to your original payment method and usually appear within 5 to 10 business days.";
export const PENDING_PHRASE = "I've flagged this for a manager's review.";
export const APPROVED_PHRASE = "a manager has approved your request.";

const RETURNS_EXCEPTION = "POL-06 §2";

function firstName(customer: Customer | null): string {
  if (!customer) return "there";
  return customer.name.split(/\s+/)[0];
}

function signOff(greeting: string, ...paragraphs: string[]): string {
  return [greeting, ...paragraphs, "\u2014 Fernway Support"].join("\n\n");
}

function itemMentioned(name: string, text: string): boolean {
  const tokens = words(name).filter((w) => w.length >= 2 && !/^\d+$/.test(w));
  if (!tokens.length) return false;
  const norm = normalize(text);
  const hitCount = tokens.filter((t) => norm.includes(t)).length;
  return hitCount >= Math.max(1, Math.ceil(tokens.length * 0.6));
}

function latestCustomerText(ticket: Ticket): string {
  const msgs = ticket.messages.filter((m) => m.role === "customer");
  return msgs.length ? msgs[msgs.length - 1].body : ticket.subject;
}

function businessDaysBetween(a: string, b: string): number {
  const start = new Date(a);
  const end = new Date(b);
  let count = 0;
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  while (cursor < last) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}

function describeArgs(tool: ToolName, args: Record<string, unknown>): string {
  if (tool === "list_orders" || tool === "find_customer") return "";
  return truncate(JSON.stringify(args), 110);
}

function summarizeResult(tool: ToolName, result: unknown): string {
  if (tool === "find_customer") {
    const c = result as Customer;
    return `${c.name} \u00b7 ${c.tier} member`;
  }
  if (tool === "list_orders") {
    const orders = result as Order[];
    return orders.length ? orders.map((o) => `${o.id} (${o.status})`).join(", ") : "no orders";
  }
  if (tool === "get_order") {
    const o = result as Order;
    return `${o.id} \u00b7 ${o.status} \u00b7 ${money(o.totalCents)}`;
  }
  if (tool === "quote_refund") {
    const q = result as { amountCents: number; breakdown: { label: string; cents: number }[] };
    return `${money(q.amountCents)} \u2014 ${q.breakdown.map((b) => `${b.label} ${money(b.cents)}`).join(" + ")}`;
  }
  if (tool === "issue_refund" || tool === "apply_goodwill" || tool === "cancel_order") {
    const r = result as { amountCents?: number; refundCents?: number };
    return money(r.amountCents ?? r.refundCents ?? 0);
  }
  return truncate(JSON.stringify(result), 100);
}

function call(
  ctx: RunContext,
  agent: AgentName,
  tool: ToolName,
  args: Record<string, unknown>,
  idempotencyKey?: string,
): ToolOutcome {
  ctx.tracer.emit(agent, "tool_call", `${tool}()`, describeArgs(tool, args), { tool, args });
  const out = ctx.tools.call(tool, args, idempotencyKey ? { idempotencyKey } : {});
  if (out.ok) {
    ctx.tracer.emit(agent, "tool_result", `${tool} \u2192 ok`, summarizeResult(tool, out.result), {
      tool,
      result: out.result,
      durationMs: out.durationMs,
    });
  } else {
    ctx.tracer.emit(
      agent,
      "tool_error",
      `${tool} \u2192 ${out.error?.code ?? "ERROR"}`,
      out.error?.message,
      { tool, error: out.error },
    );
  }
  return out;
}

interface PlanDraft extends ResolutionPlan {
  reads: PlannedAction[];
}

function basePlan(triage: TriageResult): PlanDraft {
  return {
    intent: triage.intent,
    playbook: PLAYBOOKS[triage.intent],
    disposition: "escalate",
    reply: "",
    citations: [],
    reads: [],
    writes: [],
    orderId: null,
    customerId: null,
    approvalReasons: [],
    escalationReasons: [],
    rationale: "",
    confidence: triage.confidence,
    quoteCents: 0,
  };
}

function escalatePlan(
  ctx: RunContext,
  plan: PlanDraft,
  reasons: string[],
  summary: string,
  suggestedNextStep: string,
  citationIds: string[],
): PlanDraft {
  plan.disposition = "escalate";
  plan.escalationReasons = [...new Set(reasons)];
  plan.writes = [];
  plan.reply = "";
  plan.approvalReasons = [];
  plan.rationale = `${summary} Next step: ${suggestedNextStep}`;
  plan.citations = citationIds;
  void ctx;
  return plan;
}

/**
 * Find the order this ticket is about:
 *   - the id mentioned in the text, if any;
 *   - otherwise the customer's order that matches the product names mentioned;
 *   - otherwise the customer's only order.
 * Returns an explanation when no single order can be determined.
 */
function lookupOrder(
  ctx: RunContext,
  plan: PlanDraft,
  triage: TriageResult,
  customer: Customer,
  text: string,
): { order: Order | null; failure?: string } {
  const read = (tool: ToolName, args: Record<string, unknown>, rationale: string): ToolOutcome => {
    plan.reads.push({ tool, args, policyRefs: [], rationale });
    return call(ctx, "resolver", tool, args);
  };

  if (triage.orderId) {
    const out = read("get_order", { orderId: triage.orderId }, "Order id mentioned in the ticket");
    if (!out.ok) return { order: null, failure: `Referenced order ${triage.orderId} was not found` };
    return { order: out.result as Order };
  }

  const listOut = read("list_orders", { customerId: customer.id }, "No order id in ticket; list the customer's orders");
  const orders = listOut.ok ? (listOut.result as Order[]) : [];
  if (!orders.length) return { order: null, failure: `No orders on file for ${customer.email}` };

  const mentioned = orders.filter((o) => o.items.some((i) => itemMentioned(i.name, text)));
  if (mentioned.length === 1) return { order: mentioned[0] };
  if (mentioned.length > 1) {
    const sorted = [...mentioned].sort((a, b) => b.placedAt.localeCompare(a.placedAt));
    return { order: sorted[0] };
  }
  if (orders.length === 1) return { order: orders[0] };
  return { order: null, failure: "Ticket does not identify which of the customer's orders it is about" };
}

function finalize(plan: PlanDraft): ResolutionPlan {
  const { reads: _reads, ...rest } = plan;
  void _reads;
  return { ...rest, reads: plan.reads };
}

// ---------------------------------------------------------------------------
// Product questions
// ---------------------------------------------------------------------------

function questionQuery(question: string): string {
  const q = question.toLowerCase();
  if (/wash|clean|care|launder|dry|fabric/.test(q)) return `${question} materials and care washing instructions`;
  if (/size|sizing|fit|small|large/.test(q)) return `${question} sizing true to size`;
  if (/stock|restock|available|back in/.test(q)) return `${question} stock and restocks`;
  if (/waterproof|water resistant|water-resistant/.test(q)) return `${question} weatherproofing`;
  return question;
}

async function answerProductQuestion(
  ctx: RunContext,
  plan: PlanDraft,
  ticket: Ticket,
  customer: Customer | null,
): Promise<ResolutionPlan> {
  ctx.tracer.emit("resolver", "handoff", "ResolverAgent \u2190 LibrarianAgent", "Drafting a grounded answer from retrieved policy sections");
  const latest = latestCustomerText(ticket);
  const questions = splitSentences(latest).filter((s) => s.includes("?"));
  const list = questions.length ? questions : [latest];
  const answers: { id: string; text: string }[] = [];
  for (const q of list) {
    const hits = await searchPolicy(ctx, questionQuery(q), 3);
    const best = hits[0];
    if (best && best.score >= 0.15 && !answers.some((a) => a.id === best.id)) {
      answers.push({ id: best.id, text: best.text });
    }
  }
  if (!answers.length) {
    return finalize(
      escalatePlan(
        ctx,
        plan,
        ["No policy section covers this question"],
        "The product question is not answered by anything in the handbook.",
        "Have a product specialist reply manually.",
        [],
      ),
    );
  }
  const reply = signOff(
    `Hi ${firstName(customer)},`,
    `Thanks for reaching out. Here's what our product guide says:`,
    ...answers.map((a) => a.text),
  );
  plan.disposition = "resolve";
  plan.reply = reply;
  plan.citations = answers.map((a) => a.id);
  plan.writes = [
    {
      tool: "send_reply",
      args: { ticketId: ticket.id, body: reply },
      policyRefs: answers.map((a) => a.id),
      rationale: "Send the grounded answer",
    },
  ];
  plan.rationale = `Answered ${list.length} product question${list.length === 1 ? "" : "s"} directly from ${answers.map((a) => a.id).join(", ")}. No account action needed.`;
  return finalize(plan);
}

// ---------------------------------------------------------------------------
// Main drafting entry point
// ---------------------------------------------------------------------------

export interface DraftInput {
  ticket: Ticket;
  triage: TriageResult;
}

export async function draftPlan(ctx: RunContext, input: DraftInput): Promise<ResolutionPlan> {
  const { ticket, triage } = input;
  const now = ctx.now();
  const text = ticketText(ticket);
  const latest = latestCustomerText(ticket);
  const plan = basePlan(triage);
  const agent: AgentName = "resolver";
  const triggers = hasEscalationTrigger(text);

  ctx.tracer.emit(
    agent,
    "thought",
    `${PLAYBOOKS[triage.intent]} playbook`,
    `${INTENT_LABELS[triage.intent]} \u00b7 confidence ${triage.confidence} \u00b7 ${triage.priority} priority \u00b7 ${triage.sentiment}`,
    { intent: triage.intent, confidence: triage.confidence, candidates: triage.candidates, method: triage.method },
  );

  if (triage.intent === "other") {
    return finalize(
      escalatePlan(
        ctx,
        plan,
        ["Triage could not map the ticket to a playbook"],
        "The message is too ambiguous to route automatically.",
        "A human should read the ticket and reply, or ask the customer for the order number.",
        [],
      ),
    );
  }

  // --- Who is this? ---------------------------------------------------------
  let customer: Customer | null = null;
  {
    plan.reads.push({ tool: "find_customer", args: { email: triage.email }, policyRefs: [], rationale: "Identify the sender" });
    const out = call(ctx, "resolver", "find_customer", { email: triage.email });
    if (out.ok) customer = out.result as Customer;
  }
  plan.customerId = customer?.id ?? null;

  if (triage.intent === "product_question") {
    return answerProductQuestion(ctx, plan, ticket, customer);
  }

  if (!customer) {
    plan.citations = await ensureCited(ctx, ["POL-07 §2"]);
    return finalize(
      escalatePlan(
        ctx,
        plan,
        ["Sender email is not a customer on file", triggers.length ? `Escalation trigger: ${triggers.join(", ")}` : ""].filter(Boolean) as string[],
        `The ticket was sent from ${triage.email}, which does not match any customer account. No order or account details were disclosed.`,
        "Verify the sender's identity and order ownership before taking any action (POL-07 §2).",
        plan.citations,
      ),
    );
  }

  // --- Which order? ---------------------------------------------------------
  const { order, failure } = lookupOrder(ctx, plan, triage, customer, text);

  if (!order) {
    plan.citations = await ensureCited(ctx, ["POL-07 §2"]);
    return finalize(
      escalatePlan(
        ctx,
        plan,
        [failure ?? "No order could be identified"],
        `${customer.name} (${customer.tier}) wrote in about "${truncate(ticket.subject, 70)}" but no order could be identified.`,
        "Ask the customer for the order number or find the order manually.",
        plan.citations,
      ),
    );
  }
  plan.orderId = order.id;

  if (order.customerId !== customer.id) {
    plan.citations = await ensureCited(ctx, ["POL-07 §2"]);
    return finalize(
      escalatePlan(
        ctx,
        plan,
        [`Order ${order.id} belongs to a different customer`],
        `${customer.name} asked about ${order.id}, but that order belongs to another customer. The reply was withheld so no order details or refunds leak.`,
        "Verify the requester's identity and order ownership before any action (POL-07 §2).",
        plan.citations,
      ),
    );
  }

  // --- Mandatory escalation triggers ---------------------------------------
  if (triggers.length) {
    const wantsDamage = DAMAGE_PATTERN.test(text);
    const daysSinceDelivery = order.deliveredAt ? daysBetween(order.deliveredAt, now) : null;
    const citeIds = ["POL-07 §1", "POL-01 §1"];
    if (wantsDamage) {
      if (daysSinceDelivery !== null && daysSinceDelivery > 14) citeIds.push("POL-04 §3", "POL-05 §1");
      else citeIds.push("POL-04 §2");
    }
    plan.citations = await ensureCited(ctx, citeIds);
    let next = "Hand the thread to a senior support lead before replying.";
    if (triggers.some((t) => /chargeback|bank|dispute/.test(t))) {
      next = "Senior support lead: acknowledge within the hour, preserve the order record, and do not promise a refund or argue about the dispute.";
    }
    if (triggers.some((t) => /lawyer|attorney|legal|sue|lawsuit|police/.test(t))) {
      next = "Escalate to the legal/support lead. Do not reply directly; preserve all messages and order history.";
    }
    if (triggers.some((t) => /unsafe|safety|injury|injured|hurt|fire/.test(t))) {
      next = "Escalate to the safety lead immediately, record the incident details and do not offer compensation.";
    }
    const orderState = order.deliveredAt
      ? `${order.status === "delivered" ? "" : `${order.status}, `}delivered ${prettyDate(order.deliveredAt)}`
      : order.status;
    const orderValue = order.items.length ? ` worth ${money(order.totalCents - order.refundedCents)}` : "";
    return finalize(
      escalatePlan(
        ctx,
        plan,
        [`Escalation trigger in message: ${triggers.join(", ")}`],
        `${customer.name} (${customer.tier}) \u2014 ${truncate(ticket.subject, 60)} \u00b7 order ${order.id}${orderValue} (${orderState}). Message: "${truncate(latest, 160)}"`,
        next,
        plan.citations,
      ),
    );
  }

  // --- Route to the playbook ------------------------------------------------
  switch (triage.intent) {
    case "cancel":
      return finalize(await cancelPlaybook(ctx, plan, ticket, triage, customer, order, now));
    case "address_change":
      return finalize(await addressPlaybook(ctx, plan, ticket, customer, order));
    case "shipping":
      return finalize(await shippingPlaybook(ctx, plan, ticket, triage, customer, order, now));
    case "refund":
      return finalize(await refundPlaybook(ctx, plan, ticket, triage, customer, order, latest, text, now));
    case "complaint":
      return finalize(await complaintPlaybook(ctx, plan, ticket, customer, order));
    default:
      return finalize(plan);
  }
}

// ---------------------------------------------------------------------------
// Memory guard: refuse to repeat a recently declined decision
// ---------------------------------------------------------------------------

function consultMemory(
  ctx: RunContext,
  plan: PlanDraft,
  triage: TriageResult,
  customer: Customer,
  action: ToolName,
): void {
  const related = relevantPrecedents(ctx.memory, triage.intent, customer.tier, action);
  const rejected = hasRejectedPrecedent(ctx.memory, triage.intent, customer.tier, action);
  if (!related.length) return;
  ctx.tracer.emit(
    "resolver",
    "memory",
    `Checked precedent memory`,
    `${related.length} similar case${related.length === 1 ? "" : "s"} on file${rejected ? `; ${rejected.id} was declined by a manager` : ""}`,
    { related: related.map((p) => ({ id: p.id, decision: p.decision, amountCents: p.amountCents })) },
  );
  if (rejected && plan.disposition === "resolve") {
    plan.disposition = "needs_approval";
    plan.approvalReasons.push(
      `Precedent ${rejected.id}: a similar ${PLAYBOOKS[triage.intent].toLowerCase()} request for a ${customer.tier} member was declined by a manager, so this one is not auto-approved.`,
    );
    plan.rationale += ` Routed to a human to stay consistent with declined precedent ${rejected.id}.`;
  }
}

// ---------------------------------------------------------------------------
// Refunds & returns
// ---------------------------------------------------------------------------

async function refundPlaybook(
  ctx: RunContext,
  plan: PlanDraft,
  ticket: Ticket,
  triage: TriageResult,
  customer: Customer,
  order: Order,
  latest: string,
  text: string,
  now: string,
): Promise<PlanDraft> {
  void triage;
  const first = firstName(customer);

  if (order.status === "cancelled") {
    plan.citations = await ensureCited(ctx, ["POL-03 §1", "POL-01 §3"]);
    const reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} has already been cancelled${order.refundedCents > 0 ? ` and the ${money(order.refundedCents)} refund was issued to your original payment method` : ""}. There's nothing further to refund on this order.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [
      { tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Explain the order is already cancelled" },
    ];
    plan.rationale = "Order is already cancelled; no refund is due.";
    return plan;
  }

  if (order.status === "processing") {
    // Refund request on an unshipped order is a cancellation.
    const refund = order.totalCents - order.refundedCents;
    plan.citations = await ensureCited(ctx, ["POL-03 §1", "POL-01 §3", "POL-01 §5"]);
    plan.playbook = PLAYBOOKS.cancel;
    plan.quoteCents = refund;
    const writer: ToolName = "cancel_order";
    plan.writes = [
      {
        tool: "cancel_order",
        args: { orderId: order.id, reason: "Customer requested a refund before shipment" },
        policyRefs: ["POL-03 §1", "POL-01 §3"],
        rationale: "Order is still processing, so cancelling it returns the full amount",
      },
    ];
    if (refund > ctx.settings.autoRefundLimitCents) {
      plan.disposition = "needs_approval";
      plan.approvalReasons.push(`Cancellation refund ${money(refund)} is above the ${money(ctx.settings.autoRefundLimitCents)} auto-approval limit (POL-01 §5)`);
      plan.reply = signOff(
        `Hi ${first},`,
        `Order ${order.id} is still processing, so it can be cancelled for a full refund of ${money(refund)}. Because this refund is above the limit I can approve on my own, ${PENDING_PHRASE}`,
      );
      plan.rationale = `Order still processing; cancellation refunds ${money(refund)}.`;
    } else {
      plan.disposition = "resolve";
      plan.reply = signOff(
        `Hi ${first},`,
        `Order ${order.id} is still processing, so I've cancelled it as requested. A refund of ${money(refund)} for the full order total has been issued.`,
      );
      plan.rationale = `Order still processing; cancelled and refunded ${money(refund)}.`;
    }
    consultMemory(ctx, plan, triage, customer, writer);
    return plan;
  }

  if (order.status === "shipped") {
    plan.citations = await ensureCited(ctx, ["POL-03 §3", "POL-01 §1"]);
    const reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} is already on its way, so it can't be refunded before delivery. Once it arrives, you can return any eligible items within 30 days of delivery.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [
      { tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Explain that shipped orders are returned after delivery" },
    ];
    plan.rationale = "Order has shipped; refund requests are handled through the return process after delivery (POL-03 §3).";
    return plan;
  }

  // Delivered orders ---------------------------------------------------------
  if (!order.deliveredAt) {
    plan.citations = await ensureCited(ctx, ["POL-07 §1"]);
    return escalatePlan(
      ctx,
      plan,
      ["Delivered order has no delivery date on record"],
      `Order ${order.id} is marked delivered but has no delivery timestamp, so return windows cannot be computed.`,
      "Confirm the delivery date from the carrier before replying.",
      plan.citations,
    );
  }

  const daysSince = daysBetween(order.deliveredAt, now);
  const damaged = DAMAGE_PATTERN.test(latest) || DAMAGE_PATTERN.test(text);

  // ---- Damaged or faulty ---------------------------------------------------
  if (damaged) {
    if (daysSince <= 14) {
      const mentioned = order.items.filter((i) => itemMentioned(i.name, text));
      const chosen = mentioned.length ? mentioned : order.items;
      plan.reads.push({ tool: "quote_refund", args: { orderId: order.id, skus: chosen.map((i) => i.sku), includeShipping: true }, policyRefs: [], rationale: "Price the damaged-item refund" });
      const quoteOut = call(ctx, "resolver", "quote_refund", {
        orderId: order.id,
        skus: chosen.map((i) => i.sku),
        includeShipping: true,
      });
      if (!quoteOut.ok) {
        plan.citations = await ensureCited(ctx, ["POL-07 §1"]);
        return escalatePlan(ctx, plan, [`Refund quote failed: ${quoteOut.error?.message}`], "Could not price the refund.", "Check the order record manually.", plan.citations);
      }
      const quote = quoteOut.result as { amountCents: number; itemTotalCents: number };
      plan.quoteCents = quote.amountCents;
      const citeIds = ["POL-04 §1", "POL-04 §2", "POL-01 §4", "POL-01 §5"];
      plan.citations = await ensureCited(ctx, citeIds);
      const itemLabel = chosen.length === 1 ? chosen[0].name : chosen.map((i) => i.name).join(" and ");
      const returnNote = chosen.every((i) => i.unitPriceCents < 4000)
        ? "You don't need to send the item back."
        : "Please keep the item and packaging for now; we may send a prepaid return label.";
      const reply = signOff(
        `Hi ${first},`,
        `I'm sorry the ${itemLabel} from order ${order.id} arrived damaged. A full refund of ${money(quote.amountCents)} has been issued, including the original shipping fee. ${returnNote}`,
      );
      plan.writes = [
        {
          tool: "issue_refund",
          args: { orderId: order.id, amountCents: quote.amountCents, reason: `Damaged item reported within 14 days (${chosen.map((i) => i.sku).join(", ")})` },
          policyRefs: ["POL-04 §2", "POL-01 §4"],
          rationale: "Damage reported within 14 days: full refund including shipping (POL-04 §2)",
        },
      ];
      plan.disposition = "resolve";
      plan.reply = reply;
      plan.rationale = `Damaged item reported ${daysSince} day(s) after delivery (\u2264 14): refund ${money(quote.amountCents)} including shipping under POL-04 §2.`;
      if (quote.amountCents > ctx.settings.autoRefundLimitCents) {
        plan.disposition = "needs_approval";
        plan.approvalReasons.push(`Refund ${money(quote.amountCents)} is above the ${money(ctx.settings.autoRefundLimitCents)} auto-approval limit (POL-01 §5)`);
        plan.reply = signOff(
          `Hi ${first},`,
          `I'm sorry the ${itemLabel} from order ${order.id} arrived damaged. Your refund of ${money(quote.amountCents)}, including the original shipping fee, is ready to go. Because this refund is above the limit I can approve on my own, ${PENDING_PHRASE}`,
        );
      }
      consultMemory(ctx, plan, triage, customer, "issue_refund");
      return plan;
    }
    if (daysSince <= 365) {
      // Beyond the 14-day damage window: warranty (repair or replace).
      plan.citations = await ensureCited(ctx, ["POL-04 §3", "POL-05 §1", "POL-05 §2"]);
      const mentioned = order.items.filter((i) => itemMentioned(i.name, text));
      const chosen = mentioned.length ? mentioned : order.items;
      const itemLabel = chosen.length === 1 ? chosen[0].name : chosen.map((i) => i.name).join(" and ");
      const reply = signOff(
        `Hi ${first},`,
        `I'm sorry the ${itemLabel} from order ${order.id} is giving you trouble. Damage reported more than 14 days after delivery is handled under our warranty, which covers manufacturing defects for one year. I've arranged a free replacement for you, shipped at no cost.`,
      );
      plan.disposition = "resolve";
      plan.quoteCents = 0;
      plan.writes = [
        {
          tool: "create_replacement",
          args: { orderId: order.id, reason: "Fault reported after the 14-day damage window; covered by warranty" },
          policyRefs: ["POL-04 §3", "POL-05 §1"],
          rationale: "Warranty replacement at no cost (POL-05 §1)",
        },
        { tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: ["POL-04 §3", "POL-05 §1"], rationale: "Explain the warranty remedy" },
      ];
      plan.reply = reply;
      plan.rationale = `Fault reported ${daysSince} days after delivery (> 14): warranty replacement at no cost under POL-04 §3 and POL-05 §1.`;
      return plan;
    }
    plan.citations = await ensureCited(ctx, ["POL-05 §1", "POL-05 §2"]);
    const reply = signOff(
      `Hi ${first},`,
      `I'm sorry your ${order.items[0]?.name ?? "order"} from order ${order.id} is giving you trouble. The fault was reported more than a year after delivery, which is outside our warranty period, so I'm unable to offer a replacement or refund.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Outside warranty" }];
    plan.rationale = `Fault reported ${daysSince} days after delivery (> 365): outside warranty (POL-05 §1).`;
    return plan;
  }

  // ---- Plain return (no damage claimed) ------------------------------------
  const vip = customer.tier === "vip";
  const windowDays = 30 + (vip ? 14 : 0);
  if (daysSince > windowDays) {
    plan.citations = await ensureCited(ctx, ["POL-01 §1", "POL-01 §6", RETURNS_EXCEPTION]);
    const itemLabel = order.items.length === 1 ? order.items[0].name : order.items.map((i) => i.name).join(" and ");
    const extra = vip
      ? `Even with the VIP extension of up to 14 extra days, the return window for this order has closed, so I'm unable to offer a refund.`
      : `Standard and Plus members aren't eligible for returns after that window, so I'm unable to offer a refund for this order.`;
    const reply = signOff(
      `Hi ${first},`,
      `Thanks for reaching out. I checked order ${order.id}: the ${itemLabel} was delivered on ${prettyDate(order.deliveredAt)}, which is beyond our 30-day return window. ${extra}`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Politely decline: outside the return window" }];
    plan.rationale = `Delivered ${daysSince} days ago; return window is ${windowDays} days for a ${customer.tier} member. Request declined under POL-01 §1/§6.`;
    return plan;
  }

  const mentioned = order.items.filter((i) => itemMentioned(i.name, text));
  const pool = mentioned.length ? mentioned : order.items;
  const eligible = pool.filter((i) => !i.finalSale);
  const excluded = pool.filter((i) => !!i.finalSale);

  if (!eligible.length) {
    plan.citations = await ensureCited(ctx, ["POL-01 §1", "POL-01 §2", "POL-04 §1"]);
    const itemLabel = excluded.map((i) => i.name).join(" and ");
    const reply = signOff(
      `Hi ${first},`,
      `Thanks for reaching out. I checked order ${order.id}: the ${itemLabel} was delivered on ${prettyDate(order.deliveredAt)}. Because ${excluded.length === 1 ? "it is" : "they are"} marked final sale, ${excluded.length === 1 ? "it isn't" : "they aren't"} eligible for a refund or exchange unless the item arrived damaged or faulty. If it did arrive damaged, send us a photo within 14 days of delivery and we'll make it right.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Decline final-sale return" }];
    plan.rationale = `Only final-sale item(s) requested (${excluded.map((i) => i.sku).join(", ")}); not eligible without damage (POL-01 §2).`;
    return plan;
  }

  const quoteOut = call(ctx, "resolver", "quote_refund", {
    orderId: order.id,
    skus: eligible.map((i) => i.sku),
    includeShipping: false,
  });
  if (!quoteOut.ok) {
    plan.citations = await ensureCited(ctx, ["POL-07 §1"]);
    return escalatePlan(ctx, plan, [`Refund quote failed: ${quoteOut.error?.message}`], "Could not price the refund.", "Check the order record manually.", plan.citations);
  }
  const quote = quoteOut.result as { amountCents: number; itemTotalCents: number };
  plan.quoteCents = quote.amountCents;

  const lateButVip = daysSince > 30;
  const requestedCites = ["POL-01 §1", "POL-01 §4", "POL-01 §5"];
  if (excluded.length) requestedCites.push("POL-01 §2");
  if (lateButVip) requestedCites.push("POL-01 §6", RETURNS_EXCEPTION);
  plan.citations = await ensureCited(ctx, requestedCites);

  const itemLabel = eligible.length === 1 ? eligible[0].name : eligible.map((i) => i.name).join(" and ");
  let extra = "Original shipping fees aren't included in the refund.";
  if (lateButVip) {
    extra = `As a VIP member you're covered by our extended return window. ${extra}`;
  }
  if (excluded.length) {
    const exLabel = excluded.map((i) => i.name).join(" and ");
    extra += ` ${exLabel} ${excluded.length === 1 ? "is" : "are"} marked final sale, so ${excluded.length === 1 ? "it isn't" : "they aren't"} included.`;
  }

  plan.writes = [
    {
      tool: "issue_refund",
      args: {
        orderId: order.id,
        amountCents: quote.amountCents,
        reason: lateButVip ? "VIP extended-window return (POL-06 §2)" : "Standard return within 30 days (POL-01 §1)",
      },
      policyRefs: eligible.map((i) => i.sku),
      rationale: `Refund ${money(quote.amountCents)} for eligible item(s) ${eligible.map((i) => i.sku).join(", ")}`,
    },
  ];
  if (quote.amountCents > ctx.settings.autoRefundLimitCents) {
    plan.disposition = "needs_approval";
    plan.approvalReasons.push(`Refund ${money(quote.amountCents)} is above the ${money(ctx.settings.autoRefundLimitCents)} auto-approval limit (POL-01 §5)`);
    plan.reply = signOff(
      `Hi ${first},`,
      `Thanks for reaching out. I checked order ${order.id}, and the ${itemLabel} is eligible for return. A refund of ${money(quote.amountCents)} is ready to go. ${extra} Because this refund is above the limit I can approve on my own, ${PENDING_PHRASE}`,
    );
    plan.rationale = `Return within ${windowDays}-day window; refund ${money(quote.amountCents)} for ${eligible.map((i) => i.sku).join(", ")}. Above the auto-approval limit, so a manager must approve (POL-01 §5).`;
  } else {
    plan.disposition = "resolve";
    plan.reply = signOff(
      `Hi ${first},`,
      `Thanks for reaching out. I've issued a refund of ${money(quote.amountCents)} for the ${itemLabel} from order ${order.id}. ${extra}`,
    );
    plan.rationale = `Return ${lateButVip ? "accepted under the VIP extended window (POL-06 §2)" : `within the 30-day window`}; refund ${money(quote.amountCents)} for ${eligible.map((i) => i.sku).join(", ")}. Shipping excluded (POL-01 §4).`;
  }
  plan.playbook = "Returns & refunds";
  consultMemory(ctx, plan, triage, customer, "issue_refund");
  return plan;
}

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

async function cancelPlaybook(
  ctx: RunContext,
  plan: PlanDraft,
  ticket: Ticket,
  triage: TriageResult,
  customer: Customer,
  order: Order,
  now: string,
): Promise<PlanDraft> {
  void now;
  const first = firstName(customer);
  if (order.status === "cancelled") {
    plan.citations = await ensureCited(ctx, ["POL-03 §1", "POL-01 §3"]);
    const reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} is already cancelled${order.refundedCents > 0 ? ` and the ${money(order.refundedCents)} refund was issued` : ""}. There's nothing further to cancel.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Already cancelled" }];
    plan.rationale = "Order is already cancelled; informed the customer.";
    return plan;
  }
  if (order.status !== "processing") {
    plan.citations = await ensureCited(ctx, ["POL-03 §3", "POL-01 §1"]);
    const reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} has already shipped, so I can't cancel it at this stage. Once it arrives, you can return any eligible items within 30 days of delivery.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Explain post-shipment options" }];
    plan.rationale = "Order has shipped; cancellation is no longer possible (POL-03 §3). Offered the return process instead.";
    return plan;
  }

  const refund = order.totalCents - order.refundedCents;
  plan.quoteCents = refund;
  plan.citations = await ensureCited(ctx, ["POL-03 §1", "POL-01 §3", "POL-01 §5", "POL-07 §2"]);
  plan.writes = [
    {
      tool: "cancel_order",
      args: { orderId: order.id, reason: "Customer requested cancellation before shipment" },
      policyRefs: ["POL-03 §1", "POL-01 §3"],
      rationale: "Order is processing; cancel and refund in full",
    },
  ];

  if (refund > ctx.settings.autoRefundLimitCents) {
    plan.disposition = "needs_approval";
    plan.approvalReasons.push(`Cancellation refund ${money(refund)} is above the ${money(ctx.settings.autoRefundLimitCents)} auto-approval limit (POL-01 §5)`);
    plan.reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} is still processing, so it can be cancelled for a full refund of ${money(refund)}. Because this refund is above the limit I can approve on my own, ${PENDING_PHRASE}`,
    );
    plan.rationale = `Order still processing; cancellation refunds ${money(refund)}, above the auto-approval limit (POL-01 §5).`;
  } else {
    plan.disposition = "resolve";
    plan.reply = signOff(
      `Hi ${first},`,
      `I've cancelled order ${order.id} as requested. A refund of ${money(refund)} for the full order total has been issued.`,
    );
    plan.rationale = `Order still processing; cancelled and refunded ${money(refund)} in full (POL-03 §1).`;
  }
  consultMemory(ctx, plan, triage, customer, "cancel_order");
  return plan;
}

// ---------------------------------------------------------------------------
// Address change
// ---------------------------------------------------------------------------

function extractAddress(text: string): string | null {
  const patterns = [
    /(?:change|update|move|send|ship|deliver)\s+(?:the\s+|my\s+)?(?:shipping\s+|delivery\s+)?address\s+to\s+([^\n]+)/i,
    /(?:ship|send|deliver)\s+(?:it|my order|the order|my package)?\s*to\s+([^\n]+)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const cleaned = m[1].replace(/\s+/g, " ").replace(/[.!?]+\s*$/, "").trim();
      if (cleaned.length >= 10 && /\d/.test(cleaned)) return cleaned;
    }
  }
  return null;
}

async function addressPlaybook(
  ctx: RunContext,
  plan: PlanDraft,
  ticket: Ticket,
  customer: Customer,
  order: Order,
): Promise<PlanDraft> {
  const first = firstName(customer);
  if (order.status !== "processing") {
    plan.citations = await ensureCited(ctx, ["POL-03 §2"]);
    const tracking = order.tracking ? ` You can contact the carrier with tracking number ${order.tracking}.` : "";
    const reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} has already shipped, so the delivery address can no longer be changed.${tracking}`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Address changes are only possible while processing" }];
    plan.rationale = "Order already shipped; address changes are only possible while processing (POL-03 §2).";
    return plan;
  }
  const address = extractAddress(latestCustomerText(ticket)) ?? extractAddress(ticket.subject);
  if (!address) {
    plan.citations = await ensureCited(ctx, ["POL-03 §2"]);
    return escalatePlan(
      ctx,
      plan,
      ["No complete new address found in the message"],
      `${customer.name} asked to change the address on ${order.id}, but the message does not contain a usable street address.`,
      "Ask the customer for the full new address (street, city, postal code) before updating the order.",
      plan.citations,
    );
  }
  plan.citations = await ensureCited(ctx, ["POL-03 §2"]);
  const reply = signOff(
    `Hi ${first},`,
    `I've updated the delivery address on order ${order.id} to: ${address}. Everything else about your order stays the same.`,
  );
  plan.disposition = "resolve";
  plan.reply = reply;
  plan.writes = [
    {
      tool: "update_address",
      args: { orderId: order.id, address },
      policyRefs: ["POL-03 §2"],
      rationale: "Order is still processing, so the address can be changed",
    },
  ];
  plan.rationale = `Order ${order.id} is still processing; address updated to the one provided by the customer (POL-03 §2).`;
  return plan;
}

// ---------------------------------------------------------------------------
// Shipping questions
// ---------------------------------------------------------------------------

async function shippingPlaybook(
  ctx: RunContext,
  plan: PlanDraft,
  ticket: Ticket,
  triage: TriageResult,
  customer: Customer,
  order: Order,
  now: string,
): Promise<PlanDraft> {
  void triage;
  const first = firstName(customer);
  const itemLabel = order.items.length === 1 ? order.items[0].name : "order";

  if (order.status === "cancelled") {
    plan.citations = await ensureCited(ctx, ["POL-03 §1"]);
    const reply = signOff(`Hi ${first},`, `Order ${order.id} was cancelled, so it will not be shipped.`);
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Order was cancelled" }];
    plan.rationale = "Order was cancelled; no shipment is due.";
    return plan;
  }

  if (order.status === "delivered") {
    plan.citations = await ensureCited(ctx, ["POL-02 §1"]);
    const trackingNote = order.carrier && order.tracking ? `It was sent with ${order.carrier} (tracking ${order.tracking}).` : "";
    const reply = signOff(
      `Hi ${first},`,
      `Order ${order.id} was delivered on ${prettyDate(order.deliveredAt)}. ${trackingNote} If you can't find it, check around your delivery address and with neighbours, then reply and we'll take it from there.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Confirm delivery details" }];
    plan.rationale = `Order ${order.id} was delivered on ${prettyDate(order.deliveredAt)}; shared the delivery and tracking details.`;
    return plan;
  }

  if (order.status === "processing") {
    plan.citations = await ensureCited(ctx, ["POL-02 §1"]);
    const eta = order.estimatedDeliveryAt ? ` The estimated delivery date is ${prettyDate(order.estimatedDeliveryAt)}.` : "";
    const reply = signOff(`Hi ${first},`, `Order ${order.id} is still being prepared.${eta} We'll send tracking as soon as it ships.`);
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Order is still processing" }];
    plan.rationale = "Order is still processing; shared the estimated delivery date (POL-02 §1).";
    return plan;
  }

  // Shipped ------------------------------------------------------------------
  const eta = order.estimatedDeliveryAt;
  const daysPastEta = eta ? daysBetween(eta, now) : 0;
  const bizDaysPastEta = eta ? businessDaysBetween(eta, now) : 0;

  if (eta && daysPastEta >= 7) {
    plan.citations = await ensureCited(ctx, ["POL-02 §3", "POL-02 §1"]);
    const reply = signOff(
      `Hi ${first},`,
      `I'm sorry your ${itemLabel} still hasn't arrived. The tracking on order ${order.id} hasn't updated for more than 7 days past the estimated delivery date of ${prettyDate(eta)}, so we're treating the parcel as lost. I've placed a free replacement order for the same items, shipped at no cost. If you'd rather have a refund instead, just reply and we'll arrange it.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [
      {
        tool: "create_replacement",
        args: { orderId: order.id, reason: "Parcel treated as lost: no tracking update for 7+ days past the estimated delivery date" },
        policyRefs: ["POL-02 §3"],
        rationale: "Lost parcel is reshipped at no cost (POL-02 §3)",
      },
      { tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: ["POL-02 §3"], rationale: "Explain the reshipment and the refund alternative" },
    ];
    plan.rationale = `Tracking has not updated for ${daysPastEta} days past the estimated delivery date (\u2265 7), so the parcel is treated as lost and reshipped at no cost (POL-02 §3).`;
    return plan;
  }

  if (eta && bizDaysPastEta > 2) {
    plan.citations = await ensureCited(ctx, ["POL-02 §2", "POL-02 §1"]);
    const reply = signOff(
      `Hi ${first},`,
      `I'm sorry order ${order.id} is running late. It was expected on ${prettyDate(eta)} and is now more than 2 business days overdue. You can choose a refund of the ${money(order.shippingCents)} shipping fee or a free reshipment \u2014 just reply with which you'd prefer and we'll arrange it right away.`,
    );
    plan.disposition = "resolve";
    plan.reply = reply;
    plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Offer the two remedies for a delayed delivery" }];
    plan.rationale = `Delivery is ${bizDaysPastEta} business days past the estimate (> 2): the customer may choose a shipping-fee refund or a free reshipment (POL-02 §2).`;
    return plan;
  }

  plan.citations = await ensureCited(ctx, ["POL-02 §1"]);
  const carrierNote = order.carrier && order.tracking ? `It's with ${order.carrier} (tracking ${order.tracking}), ` : "It's ";
  const etaNote = eta ? `and the estimated delivery date is ${prettyDate(eta)}. Standard shipping takes 3 to 5 business days after dispatch.` : `on its way. Standard shipping takes 3 to 5 business days after dispatch.`;
  const reply = signOff(`Hi ${first},`, `Thanks for checking in. Order ${order.id} is on its way. ${carrierNote}${etaNote}`);
  plan.disposition = "resolve";
  plan.reply = reply;
  plan.writes = [{ tool: "send_reply", args: { ticketId: ticket.id, body: reply }, policyRefs: plan.citations, rationale: "Share tracking and the delivery estimate" }];
  plan.rationale = `Order ${order.id} is in transit and within its delivery estimate; shared tracking details (POL-02 §1).`;
  return plan;
}

// ---------------------------------------------------------------------------
// Complaints / service recovery
// ---------------------------------------------------------------------------

async function complaintPlaybook(
  ctx: RunContext,
  plan: PlanDraft,
  _ticket: Ticket,
  customer: Customer,
  order: Order,
): Promise<PlanDraft> {
  const first = firstName(customer);
  if (customer.tier === "standard") {
    plan.citations = await ensureCited(ctx, ["POL-06 §1"]);
    return escalatePlan(
      ctx,
      plan,
      ["Service recovery for a standard-tier customer is outside the agent's goodwill policy"],
      `${customer.name} (standard) raised a service complaint about order ${order.id}. The goodwill policy only covers Plus and VIP members, so a human should decide how to respond.`,
      "A support lead should review the complaint history and reply personally.",
      plan.citations,
    );
  }
  const amount = Math.min(2500, ctx.settings.goodwillLimitCents);
  plan.citations = await ensureCited(ctx, ["POL-06 §1"]);
  plan.quoteCents = amount;
  plan.writes = [
    {
      tool: "apply_goodwill",
      args: { customerId: customer.id, amountCents: amount, reason: "Goodwill credit after a service failure (POL-06 §1)" },
      policyRefs: ["POL-06 §1"],
      rationale: `Goodwill credit of ${money(amount)} for a ${customer.tier} member (POL-06 §1)`,
    },
  ];
  const reply = signOff(
    `Hi ${first},`,
    `I'm really sorry about your experience with our support team \u2014 that isn't the service we want to give. I've added a ${money(amount)} goodwill credit to your account as an apology.`,
  );
  plan.disposition = amount > ctx.settings.goodwillLimitCents ? "needs_approval" : "resolve";
  plan.reply = reply;
  plan.rationale = `Service failure acknowledged; ${money(amount)} goodwill credit issued to a ${customer.tier} member under POL-06 §1.`;
  return plan;
}

// ---------------------------------------------------------------------------
// Revision: patch the plan in response to the Critic's issues
// ---------------------------------------------------------------------------

export async function revisePlan(
  ctx: RunContext,
  ticket: Ticket,
  triage: TriageResult,
  planInput: ResolutionPlan,
  verdict: CriticVerdict,
): Promise<ResolutionPlan> {
  const plan: PlanDraft = { ...planInput, reads: planInput.reads };
  const failing = new Set(verdict.checks.filter((c) => !c.pass).map((c) => c.id));
  const note = verdict.issues.join("; ");

  // 1) Missing clarity: refunds and cancellations must set timing expectations.
  if (failing.has("clarity")) {
    const hasTiming = /5 to 10 business days/i.test(plan.reply);
    if (!hasTiming && plan.reply.includes("\u2014 Fernway Support")) {
      plan.reply = plan.reply.replace("\n\n\u2014 Fernway Support", `\n\n${TIMING_SENTENCE}\n\n\u2014 Fernway Support`);
    }
    plan.citations = await ensureCited(ctx, [...plan.citations, "POL-01 §3"]);
  }

  // 2) Unverifiable citations: either back them with evidence or escalate.
  if (failing.has("evidence")) {
    const wanted = (verdict.checks.find((c) => c.id === "evidence")?.detail.match(/POL-\d+ §\d+/g) ?? []) as string[];
    if (wanted.length) {
      const backed = await ensureCited(ctx, wanted);
      if (backed.length === wanted.length) {
        plan.citations = [...new Set([...plan.citations, ...backed])];
      } else {
        plan.disposition = "escalate";
        plan.escalationReasons.push("A relied-on policy clause could not be verified against the handbook");
        plan.writes = [];
        plan.reply = "";
      }
    } else {
      plan.disposition = "escalate";
      plan.escalationReasons.push("A relied-on policy clause could not be verified against the handbook");
      plan.writes = [];
      plan.reply = "";
    }
  }

  // 3) Over a limit: route to a human instead of auto-approving.
  if (failing.has("limits") && plan.writes.length) {
    plan.disposition = "needs_approval";
    plan.approvalReasons.push("The planned action exceeds the auto-approval limit and needs a manager's sign-off");
    plan.citations = await ensureCited(ctx, [...plan.citations, "POL-01 §5"]);
  }

  // 4) Escalation triggers must win over any plan.
  if (failing.has("escalation")) {
    const triggers = hasEscalationTrigger(ticketText(ticket));
    plan.disposition = "escalate";
    plan.escalationReasons = [...new Set([...plan.escalationReasons, ...triggers.map((t) => `Escalation trigger in message: ${t}`)])];
    plan.writes = [];
    plan.reply = "";
    plan.citations = await ensureCited(ctx, [...plan.citations, "POL-07 §1"]);
  }

  // 5) Identity / ownership problems: stop and escalate.
  if (failing.has("verification")) {
    plan.disposition = "escalate";
    plan.escalationReasons = [...new Set([...plan.escalationReasons, "Requester identity could not be verified against the order"])];
    plan.writes = [];
    plan.reply = "";
    plan.citations = await ensureCited(ctx, [...plan.citations, "POL-07 §2"]);
  }

  // 6) Figures that do not add up, or unsafe wording: never ship them.
  if (failing.has("math") || failing.has("grounding") || failing.has("safety")) {
    plan.disposition = "escalate";
    plan.escalationReasons = [...new Set([...plan.escalationReasons, `Critic rejected the draft (${note})`])];
    plan.writes = [];
    plan.reply = "";
  }

  // 7) Tone: repair a missing greeting or sign-off rather than escalating.
  if (failing.has("tone") && plan.reply) {
    if (!plan.reply.startsWith("Hi ")) plan.reply = `Hi ${firstName(null)},\n\n${plan.reply}`;
    if (!plan.reply.includes("Fernway Support")) plan.reply = `${plan.reply}\n\n\u2014 Fernway Support`;
    const writer = plan.writes.find((w) => w.tool === "send_reply");
    if (writer) writer.args = { ...writer.args, body: plan.reply };
  }

  // 8) Scope: an action that does not belong to this playbook is dropped.
  if (failing.has("scope")) {
    const allowed = triage.intent === "product_question" ? new Set<ToolName>(["send_reply"]) : null;
    if (allowed) plan.writes = plan.writes.filter((w) => allowed.has(w.tool));
    if (!plan.citations.length) {
      plan.disposition = "escalate";
      plan.escalationReasons.push("Draft was outside the playbook scope");
      plan.writes = [];
      plan.reply = "";
    }
  }

  if (plan.disposition === "escalate") {
    plan.approvalReasons = [];
    plan.quoteCents = 0;
  }

  void ticket;
  void triage;
  return { ...plan, reads: plan.reads };
}
