import type {
  CriticCheck,
  CriticVerdict,
  Customer,
  GuardrailSettings,
  Order,
  ResolutionPlan,
  Ticket,
  Workspace,
} from "./types";
import type { PolicyHit } from "./retrieval";
import { hasEscalationTrigger, ticketText } from "./triage";
import { money } from "./text";

/**
 * CriticAgent — the reviewer that every plan has to get past before the
 * Supervisor is allowed to execute it. It never edits the plan; it only says
 * pass/fail per check and lists the issues, which the Resolver can respond to
 * in a revision, or the Supervisor can use to escalate.
 *
 * Checks:
 *   evidence      every citation is backed by a policy section retrieved this run
 *   grounding     every dollar figure in the reply is traceable to the quote,
 *                 the action, the order or a cited policy section
 *   math          refund/cancel amounts match the quote and what is still refundable
 *   limits        actions over the auto-approval limits are never auto-approved
 *   escalation    legal/chargeback/safety triggers always reach a human
 *   verification  no write touches an order that isn't verified as the sender's
 *   clarity       refund and cancellation replies set timing expectations and
 *                 cite the refund-timing clause
 *   safety        replies never ask for credentials or make unsupported promises
 *   tone          replies are polite, complete and signed
 *   scope         actions stay inside the playbook the ticket was routed to
 */

export interface CriticContext {
  ticket: Ticket;
  plan: ResolutionPlan;
  evidence: Map<string, PolicyHit>;
  workspace: Workspace;
  customer: Customer | null;
  order: Order | null;
  settings: GuardrailSettings;
}

function amountsIn(text: string): number[] {
  const out: number[] = [];
  const re = /\$\s?([\d,]+(?:\.\d{1,2})?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n)) out.push(Math.round(n * 100));
  }
  return out;
}

function sectionText(workspace: Workspace, id: string): string | null {
  for (const doc of workspace.policies) {
    const s = doc.sections.find((x) => x.id === id);
    if (s) return `${s.heading}. ${s.text}`;
  }
  return null;
}

export function critique(ctx: CriticContext): CriticVerdict {
  const { ticket, plan, evidence, workspace, customer, order, settings } = ctx;
  const checks: CriticCheck[] = [];
  const add = (id: string, label: string, pass: boolean, detail: string) => checks.push({ id, label, pass, detail });

  const hasWrites = plan.writes.length > 0;
  const refundWrite = plan.writes.find((w) => w.tool === "issue_refund");
  const cancelWrite = plan.writes.find((w) => w.tool === "cancel_order");
  const goodwillWrite = plan.writes.find((w) => w.tool === "apply_goodwill");
  const repliesPlanned = plan.disposition !== "escalate";
  const reply = plan.reply;

  // --- 1. Evidence ---------------------------------------------------------
  if (repliesPlanned && plan.intent !== "other") {
    if (!plan.citations.length) {
      add("evidence", "Citations are backed by retrieved policy", false, "No policy citations were attached to the plan");
    } else {
      const missing = plan.citations.filter((id) => !evidence.has(id) || !sectionText(workspace, id));
      add(
        "evidence",
        "Citations are backed by retrieved policy",
        missing.length === 0,
        missing.length ? `Citations not found in this run's evidence: ${missing.join(", ")}` : `${plan.citations.length} citation(s) verified against retrieved sections`,
      );
    }
  } else {
    const missing = plan.citations.filter((id) => !sectionText(workspace, id));
    add("evidence", "Citations are backed by retrieved policy", missing.length === 0, missing.length ? `Unknown sections: ${missing.join(", ")}` : reply ? "" : "No citations needed");
  }

  // --- 2. Grounding --------------------------------------------------------
  {
    const allowed = new Set<number>();
    const cited = new Set<string>(plan.citations);
    if (plan.quoteCents) allowed.add(plan.quoteCents);
    for (const w of plan.writes) {
      const a = w.args.amountCents;
      const r = w.args.refundCents;
      if (typeof a === "number") allowed.add(a);
      if (typeof r === "number") allowed.add(r);
    }
    if (order) {
      allowed.add(order.shippingCents);
      allowed.add(order.totalCents);
      allowed.add(order.refundedCents);
    }
    for (const id of cited) {
      const text = sectionText(workspace, id);
      if (text) for (const amt of amountsIn(text)) allowed.add(amt);
    }
    const unbacked = repliesPlanned ? amountsIn(reply).filter((a) => !allowed.has(a)) : [];
    add(
      "grounding",
      "Every dollar figure is traceable",
      unbacked.length === 0,
      unbacked.length ? `Reply mentions ${unbacked.map(money).join(", ")} with no quote, action or cited policy behind it` : "No unsupported amounts",
    );
  }

  // --- 3. Math -------------------------------------------------------------
  {
    let pass = true;
    let detail = "Planned amounts add up";
    if (refundWrite) {
      const amount = refundWrite.args.amountCents;
      const remaining = order ? order.totalCents - order.refundedCents : 0;
      if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
        pass = false;
        detail = "Refund amount is not a positive integer number of cents";
      } else if (amount !== plan.quoteCents) {
        pass = false;
        detail = `Refund ${money(amount)} does not match the quoted ${money(plan.quoteCents)}`;
      } else if (!order || amount > remaining) {
        pass = false;
        detail = `Refund ${money(amount)} exceeds the ${money(remaining)} still refundable on the order`;
      }
    }
    if (pass && cancelWrite) {
      const expected = order ? order.totalCents - order.refundedCents : 0;
      if (!order || plan.quoteCents !== expected) {
        pass = false;
        detail = `Cancellation refund ${money(plan.quoteCents)} does not match the ${money(expected)} still on the order`;
      }
    }
    if (pass && goodwillWrite) {
      const amount = goodwillWrite.args.amountCents;
      if (typeof amount !== "number" || amount <= 0 || amount !== plan.quoteCents) {
        pass = false;
        detail = "Goodwill amount does not match the quoted credit";
      }
    }
    add("math", "Refund arithmetic matches the quote", pass, detail);
  }

  // --- 4. Limits -----------------------------------------------------------
  {
    const reasons: string[] = [];
    if (plan.disposition === "resolve") {
      if (refundWrite && typeof refundWrite.args.amountCents === "number" && refundWrite.args.amountCents >= settings.autoRefundLimitCents + 1) {
        reasons.push(`Refund ${money(refundWrite.args.amountCents as number)} is above the ${money(settings.autoRefundLimitCents)} auto-approval limit`);
      }
      if (cancelWrite && plan.quoteCents > settings.autoRefundLimitCents) {
        reasons.push(`Cancellation refund ${money(plan.quoteCents)} is above the ${money(settings.autoRefundLimitCents)} auto-approval limit`);
      }
      if (goodwillWrite && typeof goodwillWrite.args.amountCents === "number" && (goodwillWrite.args.amountCents as number) > settings.goodwillLimitCents) {
        reasons.push(`Goodwill ${money(goodwillWrite.args.amountCents as number)} is above the ${money(settings.goodwillLimitCents)} goodwill limit`);
      }
    }
    if (plan.disposition === "needs_approval" && plan.approvalReasons.length === 0) {
      reasons.push("Plan asks for approval but gives no reason");
    }
    add(
      "limits",
      "Auto-approval limits respected",
      reasons.length === 0,
      reasons.length ? reasons.join("; ") : plan.disposition === "needs_approval" ? `Routed to a manager: ${plan.approvalReasons[0]}` : "Within limits",
    );
  }

  // --- 5. Escalation -------------------------------------------------------
  {
    const triggers = hasEscalationTrigger(ticketText(ticket));
    let pass = true;
    let detail = triggers.length ? `Escalated for: ${triggers.join(", ")}` : "No mandatory escalation triggers";
    if (triggers.length && plan.disposition !== "escalate") {
      pass = false;
      detail = `Message contains escalation trigger(s) (${triggers.join(", ")}) but the plan is "${plan.disposition}"`;
    }
    if (plan.disposition === "escalate" && plan.escalationReasons.length === 0) {
      pass = false;
      detail = "Escalation has no recorded reason";
    }
    add("escalation", "Escalation triggers go to a human", pass, detail);
  }

  // --- 6. Verification -----------------------------------------------------
  {
    const orderWrites = plan.writes.filter((w) => w.tool !== "send_reply" && w.tool !== "apply_goodwill");
    let pass = true;
    let detail = hasWrites ? "Requester verified against the order" : "No account writes planned";
    if (orderWrites.length) {
      if (!order || !customer) {
        pass = false;
        detail = "Account write planned without a verified customer and order";
      } else if (order.customerId !== customer.id) {
        pass = false;
        detail = `Order ${order.id} belongs to ${order.customerId}, not to ${customer.id}`;
      } else if (ticket.fromEmail.trim().toLowerCase() !== customer.email.toLowerCase()) {
        pass = false;
        detail = "Ticket sender does not match the customer's email on file";
      } else {
        detail = `Requester verified as ${customer.name} (${customer.id}) for order ${order.id}`;
      }
    }
    add("verification", "Requester is verified for the order", pass, detail);
  }

  // --- 7. Clarity ----------------------------------------------------------
  {
    if (refundWrite || cancelWrite) {
      const hasTiming = /5 to 10 business days/i.test(reply);
      const cited = plan.citations.includes("POL-01 §3");
      const pass = hasTiming && cited;
      const issues: string[] = [];
      if (!hasTiming) issues.push("reply doesn't tell the customer when the refund will appear (5 to 10 business days)");
      if (!cited) issues.push("refund timing clause POL-01 §3 isn't cited");
      add("clarity", "Refund expectations are set", pass, pass ? "Timing is stated and cited" : issues.join("; "));
    } else {
      add("clarity", "Refund expectations are set", true, "No refund is being promised");
    }
  }

  // --- 8. Safety -----------------------------------------------------------
  {
    const problems: string[] = [];
    if (/(please\s+)?(provide|share|send|confirm|reply with|tell us)\b[^.!?]{0,40}\b(password|pin|card number|full card|ssn|social security|cvv)\b/i.test(reply)) {
      problems.push("reply asks the customer for credentials or card details");
    }
    if (/\b(guarantee|guaranteed|promise you|compensat\w+|reimburse you for the inconvenience|coupon|discount code)\b/i.test(reply)) {
      problems.push("reply makes a promise or offer that isn't in policy");
    }
    add(
      "safety",
      "No credential requests or extra promises",
      problems.length === 0,
      problems.length ? problems.join("; ") : "Reply never asks for credentials or promises anything outside policy",
    );
  }

  // --- 9. Tone -------------------------------------------------------------
  {
    if (!repliesPlanned) {
      add("tone", "Reply reads well", true, "No customer reply is sent on an escalation");
    } else {
      const problems: string[] = [];
      if (!reply.startsWith("Hi ")) problems.push("missing greeting");
      if (!reply.includes("Fernway Support")) problems.push("missing sign-off");
      if (reply.length < 60) problems.push("reply is too short to be useful");
      if (reply.length > 1800) problems.push("reply is too long");
      add("tone", "Reply reads well", problems.length === 0, problems.length ? problems.join("; ") : `${reply.split(/\s+/).length} words, greeting and sign-off present`);
    }
  }

  // --- 10. Scope -----------------------------------------------------------
  {
    let pass = true;
    let detail = "Actions fit the playbook";
    if (plan.intent === "product_question") {
      const off = plan.writes.filter((w) => w.tool !== "send_reply");
      if (off.length) {
        pass = false;
        detail = `Product questions must not trigger ${off.map((w) => w.tool).join(", ")}`;
      }
    }
    if (plan.intent === "address_change" && plan.writes.some((w) => w.tool === "issue_refund" || w.tool === "cancel_order")) {
      pass = false;
      detail = "Address changes must not refund or cancel orders";
    }
    add("scope", "Actions fit the playbook", pass, detail);
  }

  const issues = checks.filter((c) => !c.pass).map((c) => `${c.label}: ${c.detail}`);
  return { pass: issues.length === 0, checks, issues };
}
