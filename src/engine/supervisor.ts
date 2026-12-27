import type {
  ApprovalRequest,
  CriticVerdict,
  Customer,
  EscalationBrief,
  ExecutedAction,
  Order,
  ResolutionPlan,
  Ticket,
  TicketStatus,
  ToolName,
} from "./types";
import type { RunContext } from "./runtime";
import { APPROVED_PHRASE, PENDING_PHRASE } from "./resolver";
import { truncate } from "./text";

/**
 * SupervisorAgent — the only agent allowed to execute write actions.
 *
 * It takes the Critic-approved plan and either:
 *   - executes the planned writes (with idempotency keys and a write budget),
 *   - parks the plan as an approval request for a human manager, or
 *   - escalates with a brief for a human.
 * If a write fails half-way, it stops and escalates instead of retrying blindly.
 */

export interface SupervisionResult {
  status: TicketStatus;
  executedActions: ExecutedAction[];
  approval: ApprovalRequest | null;
  escalation: EscalationBrief | null;
}

const PROTECTED = new Set<ToolName>(["issue_refund", "apply_goodwill", "cancel_order", "update_address", "create_replacement"]);

function targetOf(args: Record<string, unknown>): string {
  return String(args.orderId ?? args.customerId ?? args.ticketId ?? "none");
}

function makeBrief(plan: ResolutionPlan, extraReasons: string[], customer: Customer | null): EscalationBrief {
  let summary = plan.rationale || "The plan could not be completed automatically.";
  let next = "A human should review the ticket and reply.";
  const split = summary.indexOf(" Next step: ");
  if (split >= 0) {
    next = summary.slice(split + " Next step: ".length);
    summary = summary.slice(0, split);
  }
  if (!summary || summary.length < 12) {
    summary = `${customer ? `${customer.name} (${customer.tier})` : "Unknown sender"} — automated handling stopped before completion.`;
  }
  return {
    reasons: [...new Set([...extraReasons, ...plan.escalationReasons])].filter(Boolean),
    summary: truncate(summary, 320),
    suggestedNextStep: next,
  };
}

export function supervise(
  ctx: RunContext,
  ticket: Ticket,
  plan: ResolutionPlan,
  verdict: CriticVerdict | null,
  customer: Customer | null,
  order: Order | null,
  forceEscalationReasons: string[] = [],
): SupervisionResult {
  const emit = ctx.tracer.emit.bind(ctx.tracer);

  const escalating =
    forceEscalationReasons.length > 0 || plan.disposition === "escalate" || !verdict || !verdict.pass;

  if (escalating) {
    const extra = [...forceEscalationReasons];
    if (verdict && !verdict.pass && !forceEscalationReasons.length) extra.push(...verdict.issues);
    const brief = makeBrief(plan, extra, customer);
    ticket.status = "escalated";
    emit("supervisor", "outcome", "Escalated to a human", brief.reasons.join("; "), {
      status: "escalated",
      reasons: brief.reasons,
      summary: brief.summary,
    });
    return { status: "escalated", executedActions: [], approval: null, escalation: brief };
  }

  if (plan.disposition === "needs_approval") {
    const write = plan.writes.find((w) => w.tool !== "send_reply");
    if (!write || !customer) {
      const brief = makeBrief(plan, ["No approvable action was planned"], customer);
      ticket.status = "escalated";
      emit("supervisor", "outcome", "Escalated to a human", brief.reasons.join("; "), { status: "escalated", reasons: brief.reasons });
      return { status: "escalated", executedActions: [], approval: null, escalation: brief };
    }
    const approval: ApprovalRequest = {
      id: ctx.newId("AP"),
      ticketId: ticket.id,
      runId: ctx.runId,
      action: write.tool,
      args: write.args,
      amountCents: plan.quoteCents,
      intent: plan.intent,
      customerTier: customer.tier,
      reasons: plan.approvalReasons,
      brief: plan.rationale,
      draftReply: plan.reply,
      approvedReply: plan.reply.includes(PENDING_PHRASE)
        ? plan.reply.replace(PENDING_PHRASE, APPROVED_PHRASE)
        : plan.reply,
      citations: plan.citations,
      createdAt: ctx.now(),
      status: "pending",
    };
    ticket.status = "needs_approval";
    emit(
      "supervisor",
      "approval_required",
      "Waiting for a manager",
      `${write.tool} \u00b7 ${plan.approvalReasons.join("; ")}`,
      { approvalId: approval.id, action: write.tool, amountCents: plan.quoteCents, reasons: plan.approvalReasons },
    );
    emit("supervisor", "outcome", "Parked for approval", plan.approvalReasons.join("; "), {
      status: "needs_approval",
      approvalId: approval.id,
    });
    return { status: "needs_approval", executedActions: [], approval, escalation: null };
  }

  // ---- Execute the plan ----------------------------------------------------
  const writes = plan.writes;
  const writeCount = writes.filter((w) => PROTECTED.has(w.tool) || w.tool === "send_reply").length;
  const riskyCount = writes.filter((w) => PROTECTED.has(w.tool)).length;
  if (writeCount > ctx.settings.maxWritesPerRun || riskyCount > ctx.settings.maxWritesPerRun) {
    const brief = makeBrief(plan, [`Plan needs ${writeCount} writes, above the per-run budget of ${ctx.settings.maxWritesPerRun}`], customer);
    ticket.status = "escalated";
    emit("supervisor", "outcome", "Escalated to a human", brief.reasons.join("; "), { status: "escalated", reasons: brief.reasons });
    return { status: "escalated", executedActions: [], approval: null, escalation: brief };
  }

  if (verdict && plan.writes.length) {
    // The verdict is the execution warrant; nothing else is checked here.
    void verdict;
  }

  const executedActions: ExecutedAction[] = [];
  for (const w of writes) {
    // Keyed by ticket + tool + target, not by run: re-running a ticket (or
    // replaying a request) maps onto the same logical action and replays the
    // recorded result instead of moving money twice.
    const key = `${ticket.id}:${w.tool}:${targetOf(w.args)}`;
    emit("supervisor", "tool_call", `${w.tool}()`, w.rationale, { tool: w.tool, args: w.args, idempotencyKey: key });
    const out = ctx.tools.call(w.tool, w.args, { idempotencyKey: key });
    if (!out.ok) {
      const reason = `Tool ${w.tool} failed (${out.error?.code}): ${out.error?.message}`;
      emit("supervisor", "tool_error", `${w.tool} \u2192 ${out.error?.code}`, out.error?.message, { tool: w.tool, error: out.error });
      executedActions.push({ tool: w.tool, args: w.args, ok: false, error: reason, idempotencyKey: key });
      const brief = makeBrief(plan, [reason], customer);
      ticket.status = "escalated";
      emit("supervisor", "outcome", "Stopped after a failed action", reason, { status: "escalated", reasons: brief.reasons });
      return { status: "escalated", executedActions, approval: null, escalation: brief };
    }
    emit("supervisor", "write", `${w.tool} executed`, out.replayed ? "Replayed from idempotency ledger" : undefined, {
      tool: w.tool,
      result: out.result,
      idempotencyKey: key,
      replayed: !!out.replayed,
    });
    executedActions.push({
      tool: w.tool,
      args: w.args,
      ok: true,
      result: out.result,
      idempotencyKey: key,
    });
  }

  ticket.status = "resolved";
  const summary = executedActions
    .filter((a) => a.tool !== "send_reply")
    .map((a) => `${a.tool} ok`)
    .join(", ");
  emit("supervisor", "outcome", "Resolved", summary ? `Executed: ${summary}; reply sent` : "Reply sent", {
    status: "resolved",
    actions: executedActions.map((a) => a.tool),
  });
  void order;
  return { status: "resolved", executedActions, approval: null, escalation: null };
}
