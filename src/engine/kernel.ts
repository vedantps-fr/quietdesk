import type {
  ApprovalRequest,
  CriticVerdict,
  Customer,
  ExecutedAction,
  Order,
  Precedent,
  RunResult,
  TicketStatus,
} from "./types";
import { ensureIndex, Tracer, type KernelRuntime, type RunContext } from "./runtime";
import type { ToolRuntime } from "./tools";
import { research } from "./librarian";
import { triage } from "./triage";
import { draftPlan, revisePlan } from "./resolver";
import { critique } from "./critic";
import { supervise, type SupervisionResult } from "./supervisor";
import { recordPrecedent } from "./memory";

/**
 * Kernel — the orchestrator. It owns the run graph and nothing else:
 *
 *   TriageAgent -> LibrarianAgent -> ResolverAgent -> CriticAgent
 *                                        ^               |
 *                                        +-- revision ---+
 *                                                        v
 *                                                  SupervisorAgent
 *                                        (execute | approval | escalate)
 *
 * Each agent receives the same RunContext and reports to the same Tracer.
 * The kernel turns the finished run into a RunResult the UI can display.
 */

function sectionOf(ws: KernelRuntime["workspace"], id: string) {
  for (const doc of ws.policies) {
    const s = doc.sections.find((x) => x.id === id);
    if (s) return { docTitle: doc.title, heading: s.heading, text: s.text };
  }
  return null;
}

export async function runTicket(rt: KernelRuntime, ticketId: string): Promise<RunResult> {
  const ticket = rt.workspace.tickets.find((t) => t.id === ticketId);
  if (!ticket) throw new Error(`Ticket ${ticketId} not found`);
  const startedAt = rt.now();
  const runId = rt.newId("RUN");
  const tracer = new Tracer(rt.now);
  const index = await ensureIndex(rt);

  const ctx: RunContext = {
    runId,
    workspace: rt.workspace,
    tools: rt.ledger,
    embedder: rt.embedder,
    settings: rt.settings,
    memory: rt.memory,
    tracer,
    index,
    now: rt.now,
    newId: rt.newId,
    evidence: new Map(),
  };

  tracer.emit("kernel", "run_start", `Run ${runId} started`, `Ticket ${ticket.id}: ${ticket.subject}`, {
    ticketId: ticket.id,
    model: rt.embedder.mode(),
  });

  // 1) Triage ---------------------------------------------------------------
  const tri = await triage(ticket, rt.embedder, null);
  tracer.emit(
    "triage",
    "thought",
    `Classified as ${tri.intent} (${Math.round(tri.confidence * 100)}%)`,
    `${tri.summary} \u00b7 method: ${tri.method} \u00b7 top signals: ${tri.signals.slice(0, 3).join(", ") || "none"}`,
    { triage: tri },
  );

  // 2) Research -------------------------------------------------------------
  tracer.emit("triage", "handoff", "TriageAgent \u2192 LibrarianAgent", `Looking up policy for "${tri.intent}"`);
  await research(ctx, ticket, tri.intent);
  tracer.emit("librarian", "handoff", "LibrarianAgent \u2192 ResolverAgent", `${ctx.evidence.size} policy sections in evidence`);

  // 3) Draft + review loop --------------------------------------------------
  let plan = await draftPlan(ctx, { ticket, triage: tri });
  tracer.emit("resolver", "handoff", "ResolverAgent \u2192 CriticAgent", `Draft ready: ${plan.disposition} \u00b7 ${plan.writes.length} planned action(s)`);

  let verdict: CriticVerdict = critique({
    ticket,
    plan,
    evidence: ctx.evidence,
    workspace: rt.workspace,
    customer: rt.workspace.customers.find((c) => c.id === plan.customerId) ?? null,
    order: rt.workspace.orders.find((o) => o.id === plan.orderId) ?? null,
    settings: rt.settings,
  });

  let revisions = 0;
  const emitVerdict = (v: CriticVerdict) => {
    const passed = v.checks.filter((c) => c.pass).length;
    tracer.emit(
      "critic",
      "verdict",
      v.pass ? `Passed all ${v.checks.length} checks` : `${v.issues.length} issue(s) found`,
      v.pass ? "\u2713 " + v.checks.map((c) => c.id).join(" \u00b7 \u2713 ") : v.issues.join(" | "),
      { verdict: v },
    );
    if (!v.pass && v.issues.length <= 4) {
      for (const issue of v.issues) tracer.emit("critic", "thought", "Critic objection", issue);
    }
    void passed;
  };
  emitVerdict(verdict);

  while (!verdict.pass && revisions < rt.settings.maxRevisions && plan.disposition !== "escalate") {
    revisions += 1;
    tracer.emit("critic", "handoff", "CriticAgent \u2192 ResolverAgent", `Revision ${revisions}/${rt.settings.maxRevisions}: ${verdict.issues[0] ?? ""}`);
    plan = await revisePlan(ctx, ticket, tri, plan, verdict);
    verdict = critique({
      ticket,
      plan,
      evidence: ctx.evidence,
      workspace: rt.workspace,
      customer: rt.workspace.customers.find((c) => c.id === plan.customerId) ?? null,
      order: rt.workspace.orders.find((o) => o.id === plan.orderId) ?? null,
      settings: rt.settings,
    });
    emitVerdict(verdict);
  }

  // 4) Supervise ------------------------------------------------------------
  const force: string[] = [];
  if (!verdict.pass) force.push(...verdict.issues.map((i) => `Critic blocked the plan: ${i}`));
  if (tracer.events.length > rt.settings.maxSteps) {
    force.push(`Step budget exceeded (${tracer.events.length} events > ${rt.settings.maxSteps})`);
  }
  tracer.emit("resolver", "handoff", "ResolverAgent \u2192 SupervisorAgent", force.length ? "Plan blocked; escalating" : `Plan approved (${plan.disposition})`);

  const customer: Customer | null = rt.workspace.customers.find((c) => c.id === plan.customerId) ?? null;
  const order: Order | null = rt.workspace.orders.find((o) => o.id === plan.orderId) ?? null;
  const supervision: SupervisionResult = supervise(ctx, ticket, plan, verdict, customer, order, force);

  // 5) Remember auto-approved decisions so future runs stay consistent ------
  if (supervision.status === "resolved" && customer) {
    for (const action of supervision.executedActions) {
      if (action.tool === "issue_refund" || action.tool === "apply_goodwill" || action.tool === "cancel_order") {
        const precedent = recordPrecedent(rt.memory, {
          id: rt.newId("PR"),
          at: rt.now(),
          ticketId: ticket.id,
          intent: plan.intent,
          customerTier: customer.tier,
          action: action.tool,
          amountCents: plan.quoteCents,
          decision: "approved",
          note: "Auto-approved under policy",
        });
        tracer.emit("kernel", "memory", `Precedent ${precedent.id} recorded`, `${precedent.action} approved automatically for a ${customer.tier} member`, {
          precedent: { id: precedent.id, decision: precedent.decision, action: precedent.action, amountCents: precedent.amountCents },
        });
      }
    }
  }

  const finishedAt = rt.now();
  tracer.emit("kernel", "run_end", `Run ${runId} finished`, `Outcome: ${supervision.status}`, { status: supervision.status });
  const durationMs = tracer.elapsedMs();

  return {
    runId,
    ticketId: ticket.id,
    status: supervision.status,
    intent: tri.intent,
    intentConfidence: tri.confidence,
    priority: tri.priority,
    playbook: plan.playbook || null,
    plan,
    verdict,
    reply: plan.reply || null,
    citations: plan.citations,
    executedActions: supervision.executedActions,
    approval: supervision.approval,
    escalation: supervision.escalation,
    trace: [...tracer.events],
    startedAt,
    finishedAt,
    durationMs,
    revisions,
    model: rt.embedder.mode(),
  };
}

export interface ApprovalOutcome {
  decision: "approved" | "rejected";
  precedent: Precedent;
  executed: ExecutedAction[];
  status: TicketStatus;
  replySent: boolean;
  error?: string;
}

/**
 * Carry out a manager's decision on a pending approval. The original write is
 * executed with an idempotency key tied to the approval, so double-clicks or
 * replays can never refund twice. Both outcomes are written to memory.
 */
export function decideApproval(
  rt: KernelRuntime,
  approval: ApprovalRequest,
  decision: "approve" | "reject",
  opts: { decidedAt?: string } = {},
): ApprovalOutcome {
  const at = opts.decidedAt ?? rt.now();
  const ticket = rt.workspace.tickets.find((t) => t.id === approval.ticketId);
  const target = String(approval.args.orderId ?? approval.args.customerId ?? approval.args.ticketId ?? "none");
  const base = {
    at,
    ticketId: approval.ticketId,
    intent: approval.intent,
    customerTier: approval.customerTier,
    action: approval.action,
    amountCents: approval.amountCents,
  };

  if (decision === "reject") {
    const precedent = recordPrecedent(rt.memory, {
      ...base,
      id: rt.newId("PR"),
      decision: "rejected",
      note: `Manager declined ${approval.action} on ${approval.ticketId}`,
    });
    if (ticket) {
      ticket.status = "escalated";
      ticket.messages.push({
        role: "human",
        at,
        body: `Manager declined the requested ${approval.action.replace(/_/g, " ")}. A human will follow up with the customer.`,
      });
    }
    return { decision: "rejected", precedent, executed: [], status: "escalated", replySent: false };
  }

  // Ticket-scoped key: double-clicks, replays, or a re-run that produces a new
  // approval for the same ticket all map onto the same ledger entry.
  const ledger: ToolRuntime = rt.ledger;
  const out = ledger.call(approval.action, approval.args, {
    idempotencyKey: `${approval.ticketId}:${approval.action}:${target}:approved`,
  });
  const executed: ExecutedAction[] = [
    out.ok
      ? { tool: approval.action, args: approval.args, ok: true, result: out.result, idempotencyKey: out.idempotencyKey }
      : { tool: approval.action, args: approval.args, ok: false, error: out.error?.message, idempotencyKey: out.idempotencyKey },
  ];

  if (!out.ok) {
    const precedent = recordPrecedent(rt.memory, {
      ...base,
      id: rt.newId("PR"),
      decision: "rejected",
      note: `Manager approved, but ${approval.action} failed: ${out.error?.message}`,
    });
    if (ticket) ticket.status = "escalated";
    return {
      decision: "approved",
      precedent,
      executed,
      status: "escalated",
      replySent: false,
      error: out.error?.message,
    };
  }

  let replySent = false;
  if (ticket) {
    const reply = ledger.call(
      "send_reply",
      { ticketId: ticket.id, body: approval.approvedReply },
      { idempotencyKey: `${approval.ticketId}:send_reply:${approval.ticketId}:approved` },
    );
    replySent = reply.ok;
    ticket.status = "resolved";
  }
  const precedent = recordPrecedent(rt.memory, {
    ...base,
    id: rt.newId("PR"),
    decision: "approved",
    note: `Manager approved ${approval.action} on ${approval.ticketId}`,
  });
  return { decision: "approved", precedent, executed, status: ticket?.status ?? "resolved", replySent };
}

/** Exposed for tests and UI: build a citation card from the policy handbook. */
export function citationCard(ws: KernelRuntime["workspace"], id: string) {
  const found = sectionOf(ws, id);
  return found ? { id, ...found } : null;
}
