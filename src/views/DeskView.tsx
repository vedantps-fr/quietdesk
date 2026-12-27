import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  Clock3,
  Inbox,
  Loader2,
  Mail,
  MessageSquareQuote,
  Play,
  Search,
  ShieldAlert,
  Sparkles,
  ThumbsUp,
  User,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import type { ApprovalRequest, PolicyDoc, RunResult, Ticket, TraceEvent, Workspace } from "../engine/types";
import {
  AGENT_META,
  AGENT_ORDER,
  INTENT_SHORT,
  STATUS_META,
  TYPE_META,
  classNames,
  fmtDateTime,
  fmtTime,
  relativeAge,
} from "../ui";

interface DeskProps {
  workspace: Workspace;
  runs: Record<string, RunResult>;
  approvals: ApprovalRequest[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRun: (id: string) => void;
  onRunAll: () => void;
  busy: boolean;
  modelReady: boolean;
  modelLoading: boolean;
  active: { ticketId: string; runId: string; total: number } | null;
  revealed: number;
  nowIso: string;
}

function customerFor(ws: Workspace, ticket: Ticket) {
  return ws.customers.find((c) => c.email.toLowerCase() === ticket.fromEmail.toLowerCase()) ?? null;
}

function sectionFor(policies: PolicyDoc[], id: string) {
  for (const doc of policies) {
    const s = doc.sections.find((x) => x.id === id);
    if (s) return { doc: doc.title, heading: s.heading, text: s.text };
  }
  return null;
}

function StatusChip({ status, live = false }: { status: keyof typeof STATUS_META; live?: boolean }) {
  const meta = STATUS_META[status];
  return (
    <span className={classNames("chip", `tone-${meta.tone}`, live && "chip-live")}>
      {live && <span className="pulse-dot" />}
      {meta.label}
    </span>
  );
}

export default function DeskView(props: DeskProps) {
  const { workspace, runs, approvals, selectedId, onSelect, onRun, onRunAll, busy, modelReady, modelLoading, active, revealed, nowIso } = props;
  const tickets = workspace.tickets;
  const selected = tickets.find((t) => t.id === selectedId) ?? tickets[0] ?? null;
  const openCount = tickets.filter((t) => t.status === "open").length;
  const pendingApprovals = approvals.filter((a) => a.status === "pending").length;
  const selectedRun = selected ? runs[selected.id] ?? null : null;
  const revealing = !!active && !!selected && active.ticketId === selected.id && revealed < active.total;
  const liveRun = revealing && selectedRun ? selectedRun : null;

  return (
    <div className="desk-grid">
      {/* ---------------------------------------------------------------- Inbox */}
      <aside className="panel inbox-panel" aria-label="Inbox">
        <div className="panel-head">
          <div>
            <p className="eyebrow">
              <Inbox size={13} /> Shared inbox
            </p>
            <h2 className="panel-title">Tickets</h2>
          </div>
          <span className="count-pill" title="Tickets still open">
            {openCount} open
          </span>
        </div>
        <button
          className="btn btn-amber btn-block"
          onClick={onRunAll}
          disabled={busy || !modelReady || openCount === 0}
          title={!modelReady ? (modelLoading ? "On-device model is still loading" : "Model unavailable") : openCount === 0 ? "Every ticket has been handled" : "Run Quietdesk on every open ticket"}
        >
          {busy && !active ? <Loader2 size={15} className="spin" /> : <Zap size={15} />}
          Clear the queue
        </button>
        {pendingApprovals > 0 && (
          <p className="inbox-note">
            <ShieldAlert size={13} /> {pendingApprovals} refund{pendingApprovals === 1 ? "" : "s"} waiting for a manager
          </p>
        )}
        <ul className="ticket-list">
          {tickets.map((t) => {
            const run = runs[t.id];
            const customer = customerFor(workspace, t);
            const isSelected = selected?.id === t.id;
            const isLive = active?.ticketId === t.id;
            const lastMsg = t.messages[t.messages.length - 1];
            const snippet = (lastMsg?.role === "customer" ? lastMsg.body : t.messages[0]?.body ?? "").replace(/\s+/g, " ");
            const statusKey = isLive ? "running" : t.status;
            return (
              <li key={t.id}>
                <button className={classNames("ticket-card", isSelected && "is-selected")} onClick={() => onSelect(t.id)} aria-current={isSelected ? "true" : undefined}>
                  <div className="ticket-top">
                    <span className="ticket-from">{customer?.name ?? t.fromEmail}</span>
                    <span className="ticket-age">{relativeAge(t.receivedAt, nowIso)}</span>
                  </div>
                  <div className="ticket-subject">{t.subject}</div>
                  <div className="ticket-snippet">{snippet}</div>
                  <div className="ticket-meta">
                    <StatusChip status={statusKey} live={isLive} />
                    {run && !isLive && <span className="tag tag-ghost">{INTENT_SHORT[run.intent] ?? run.intent}</span>}
                    {customer && <span className={`tier tier-${customer.tier}`}>{customer.tier}</span>}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* ------------------------------------------------------------- Workspace */}
      <section className="panel workspace-panel" aria-label="Ticket workspace">
        {selected ? (
          <TicketWorkspace
            ticket={selected}
            workspace={workspace}
            run={selectedRun}
            revealing={revealing}
            liveRun={liveRun}
            busy={busy}
            modelReady={modelReady}
            modelLoading={modelLoading}
            onRun={() => onRun(selected.id)}
          />
        ) : (
          <div className="empty-state">
            <h2>No tickets in the workspace</h2>
            <p>Import a workspace JSON from Settings or reset the demo data.</p>
          </div>
        )}
      </section>

      {/* ----------------------------------------------------------------- Trace */}
      <aside className="panel trace-panel" aria-label="Agent trace">
        {selectedRun ? (
          <TracePanel
            run={selectedRun}
            events={revealing ? selectedRun.trace.slice(0, revealed) : selectedRun.trace}
            revealing={revealing}
            hiddenCount={revealing ? selectedRun.trace.length - revealed : 0}
          />
        ) : (
          <AgentRoster />
        )}
      </aside>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Ticket workspace                                                           */
/* -------------------------------------------------------------------------- */

function TicketWorkspace({
  ticket,
  workspace,
  run,
  revealing,
  liveRun,
  busy,
  modelReady,
  modelLoading,
  onRun,
}: {
  ticket: Ticket;
  workspace: Workspace;
  run: RunResult | null;
  revealing: boolean;
  liveRun: RunResult | null;
  busy: boolean;
  modelReady: boolean;
  modelLoading: boolean;
  onRun: () => void;
}) {
  const customer = customerFor(workspace, ticket);
  const orderIds = useMemo(() => {
    const ids = new Set<string>();
    const text = `${ticket.subject} ${ticket.messages.map((m) => m.body).join(" ")}`;
    for (const o of workspace.orders) if (text.includes(o.id)) ids.add(o.id);
    return [...ids];
  }, [ticket, workspace.orders]);

  return (
    <div className="workspace-inner">
      <header className="ticket-header">
        <div className="ticket-header-main">
          <p className="eyebrow">
            {ticket.id} <span className="dot" /> {ticket.channel} <span className="dot" /> received {fmtDateTime(ticket.receivedAt)}
          </p>
          <h1 className="ticket-title">{ticket.subject}</h1>
          <div className="ticket-people">
            <span className="person">
              <User size={13} /> {customer ? `${customer.name} \u00b7 ${customer.tier} member` : "Unknown sender"}
            </span>
            <span className="person mono">
              <Mail size={13} /> {ticket.fromEmail}
            </span>
            {orderIds.map((id) => (
              <span key={id} className="person mono tag-ghost tag">
                {id}
              </span>
            ))}
          </div>
        </div>
        <div className="ticket-run">
          <StatusChip status={revealing ? "running" : ticket.status} live={revealing} />
          {ticket.status === "resolved" && !revealing ? (
            <span className="btn btn-done" title="This ticket is closed. Reset the demo workspace if you want to replay it from scratch.">
              <CheckCircle2 size={15} /> Handled
            </span>
          ) : (
            <button
              className="btn btn-primary"
              onClick={onRun}
              disabled={busy || !modelReady}
              title={
                !modelReady
                  ? modelLoading
                    ? "On-device model is still loading"
                    : "Model unavailable"
                  : run
                    ? "Run the five agents again on this ticket"
                    : "Run the five agents on this ticket"
              }
            >
              {revealing ? <Loader2 size={15} className="spin" /> : <Play size={15} />}
              {revealing ? "Working\u2026" : run ? "Run again" : "Run Quietdesk"}
            </button>
          )}
        </div>
      </header>

      <div className="thread" aria-label="Conversation">
        {ticket.messages.map((m, i) => (
          <article key={i} className={classNames("bubble", `bubble-${m.role}`)}>
            <header className="bubble-head">
              <span className="bubble-who">
                {m.role === "customer" ? (customer?.name ?? "Customer") : m.role === "agent" ? "Quietdesk" : "Manager"}
              </span>
              <span className="bubble-when">{fmtTime(m.at)} UTC</span>
            </header>
            <p className="bubble-body">{m.body}</p>
          </article>
        ))}
      </div>

      {!run && (
        <div className="run-cta">
          <div className="run-cta-icon">
            <Sparkles size={20} />
          </div>
          <div>
            <h3>Five agents, one ticket, zero copy-paste.</h3>
            <p>
              Triage classifies it, the Librarian pulls policy clauses, the Resolver drafts a plan, the Critic checks it against 10 rules (and sends it back if
              it&rsquo;s not right), and the Supervisor executes, asks a manager, or escalates. Everything you see is computed in your browser.
            </p>
          </div>
        </div>
      )}

      {run && revealing && <WorkingCard run={liveRun ?? run} />}
      {run && !revealing && <RunReport run={run} workspace={workspace} />}
    </div>
  );
}

function WorkingCard({ run }: { run: RunResult }) {
  const steps = ["TriageAgent reads the ticket", "LibrarianAgent gathers policy clauses", "ResolverAgent drafts a plan", "CriticAgent reviews it", "SupervisorAgent decides"];
  return (
    <div className="working-card">
      <div className="working-head">
        <Loader2 size={16} className="spin" />
        <span>Quietdesk is working the ticket&hellip;</span>
      </div>
      <ul className="working-steps">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      <p className="working-meta">
        Run {run.runId} &middot; watch the trace on the right
      </p>
    </div>
  );
}

function RunReport({ run, workspace }: { run: RunResult; workspace: Workspace }) {
  const [showChecks, setShowChecks] = useState(false);
  const meta = STATUS_META[run.status];
  const writes = run.executedActions.filter((a) => a.tool !== "send_reply");
  const replyLabel = run.status === "needs_approval" ? "Draft reply \u2014 held until a manager decides" : run.reply ? "Reply sent to the customer" : "No reply sent";
  const sections = run.citations.map((id) => ({ id, ...sectionFor(workspace.policies, id) })).filter((s) => s.heading);
  const checks = run.verdict?.checks ?? [];
  const checksPassed = checks.filter((c) => c.pass).length;

  return (
    <div className={classNames("report", `report-${meta.tone}`)}>
      <div className="outcome-banner">
        <div className="outcome-icon">
          {run.status === "resolved" && <CheckCircle2 size={20} />}
          {run.status === "needs_approval" && <ShieldAlert size={20} />}
          {run.status === "escalated" && <AlertTriangle size={20} />}
        </div>
        <div className="outcome-copy">
          <h3>{meta.label}</h3>
          <p>
            {run.status === "resolved" && (writes.length ? "Handled end-to-end. The actions below were executed and the reply was sent." : "Answered and closed. No account changes were needed.")}
            {run.status === "needs_approval" && "Parked before any side effect. Nothing has been sent or refunded yet \u2014 approve or decline it in the Approvals tab."}
            {run.status === "escalated" && "Handed to a human with a brief. Quietdesk did not write anything or contact the customer."}
          </p>
        </div>
        <div className="outcome-facts">
          <span className="fact">
            <b>{INTENT_SHORT[run.intent] ?? run.intent}</b> intent
          </span>
          <span className="fact">
            <b>{run.playbook}</b> playbook
          </span>
          <span className="fact">
            <b>{run.revisions}</b> revision{run.revisions === 1 ? "" : "s"}
          </span>
          <span className="fact mono" title="Embedding model used for semantic reasoning">
            {run.model === "semantic" ? "MiniLM-L6" : "vocab fallback"}
          </span>
        </div>
      </div>

      {run.escalation && (
        <div className="callout callout-red">
          <div className="callout-head">
            <AlertTriangle size={15} /> Escalation brief
          </div>
          <p className="callout-summary">{run.escalation.summary}</p>
          <ul className="tick-list">
            {run.escalation.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p className="callout-next">
            <ArrowRight size={13} /> <span><b>Suggested next step:</b> {run.escalation.suggestedNextStep}</span>
          </p>
        </div>
      )}

      {run.approval && (
        <div className="callout callout-amber">
          <div className="callout-head">
            <ShieldAlert size={15} /> Approval request {run.approval.id}
          </div>
          <p className="callout-summary">
            {run.approval.action.replace(/_/g, " ")} &middot; {formatMoney(run.approval.amountCents)} &middot; ticket {run.approval.ticketId}
          </p>
          <ul className="tick-list">
            {run.approval.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p className="callout-next">
            <ArrowRight size={13} /> <span>Open the Approvals tab to approve (the refund is executed and the reply sent) or decline it.</span>
          </p>
        </div>
      )}

      {run.reply && (
        <section className="report-section">
          <div className="section-head">
            <MessageSquareQuote size={15} />
            <h4>{replyLabel}</h4>
          </div>
          <blockquote className="reply-card">{run.reply}</blockquote>
        </section>
      )}

      {(run.executedActions.length > 0 || (run.plan?.writes.length ?? 0) > 0) && (
        <section className="report-section">
          <div className="section-head">
            <Wrench size={15} />
            <h4>{run.executedActions.length ? "Actions executed" : "Actions planned (not yet executed)"}</h4>
          </div>
          <ul className="action-list">
            {(run.executedActions.length
              ? run.executedActions.map((a) => ({ tool: a.tool, args: a.args, ok: a.ok, result: a.result as unknown, pending: false }))
              : (run.plan?.writes ?? []).map((w) => ({ tool: w.tool, args: w.args, ok: true, result: undefined as unknown, pending: true }))
            ).map((a, i) => (
              <li key={i} className="action-row">
                <span className={classNames("action-state", a.pending ? "is-pending" : a.ok ? "is-ok" : "is-bad")}>
                  {a.pending ? <Clock3 size={13} /> : a.ok ? <Check size={13} /> : <X size={13} />}
                </span>
                <div className="action-main">
                  <code className="action-tool">{a.tool}</code>
                  <span className="action-args">{summarizeAction(a.tool, a.args, a.result)}</span>
                </div>
                {a.pending && <span className="tag tag-amber">awaiting approval</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {sections.length > 0 && (
        <section className="report-section">
          <div className="section-head">
            <BookOpen size={15} />
            <h4>Policy citations &middot; {sections.length}</h4>
          </div>
          <div className="cite-list">
            {sections.map((s) => (
              <details key={s.id} className="cite-card">
                <summary>
                  <span className="cite-id">{s.id}</span>
                  <span className="cite-heading">{s.heading}</span>
                  <ChevronDown size={14} className="cite-chevron" />
                </summary>
                <p>{s.text}</p>
                <span className="cite-doc">{s.doc}</span>
              </details>
            ))}
          </div>
        </section>
      )}

      <section className="report-section">
        <div className="section-head">
          <BadgeCheck size={15} />
          <h4>
            Critic review &middot; {checksPassed}/{checks.length} checks passed
          </h4>
          <button className="btn-link" onClick={() => setShowChecks((v) => !v)} aria-expanded={showChecks}>
            {showChecks ? "Hide checks" : "Show all checks"}
          </button>
        </div>
        {showChecks && (
          <ul className="check-grid">
            {checks.map((c) => (
              <li key={c.id} className={classNames("check-row", c.pass ? "is-pass" : "is-fail")}>
                <span className="check-icon">{c.pass ? <Check size={12} /> : <X size={12} />}</span>
                <div>
                  <b>{c.label}</b>
                  <span>{c.detail}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="why">
          <span className="why-label">Why</span>
          <p>{run.plan?.rationale}</p>
        </div>
      </section>

      <footer className="report-foot mono">
        <span>{run.runId}</span>
        <span>{fmtDateTime(run.startedAt)}</span>
        <span>{run.trace.length} events</span>
        <span>confidence {Math.round(run.intentConfidence * 100)}%</span>
      </footer>
    </div>
  );
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function summarizeAction(tool: string, args: Record<string, any>, result: unknown): string {
  const r = (result ?? {}) as Record<string, unknown>;
  switch (tool) {
    case "issue_refund":
      return `${args.orderId} \u00b7 ${formatMoney(Number(args.amountCents ?? 0))}${r.refundId ? ` \u00b7 ${r.refundId}` : ""}`;
    case "cancel_order":
      return `${args.orderId}${r.refundCents !== undefined ? ` \u00b7 refunded ${formatMoney(Number(r.refundCents))}` : ""}`;
    case "apply_goodwill":
      return `${args.customerId} \u00b7 ${formatMoney(Number(args.amountCents ?? 0))}`;
    case "update_address":
      return `${args.orderId} \u2192 ${args.address}`;
    case "create_replacement":
      return `${args.orderId}${r.replacementOrderId ? ` \u2192 replacement ${String(r.replacementOrderId)}` : ""}`;
    case "send_reply":
      return "reply to the customer";
    default:
      return "";
  }
}

/* -------------------------------------------------------------------------- */
/* Trace timeline                                                             */
/* -------------------------------------------------------------------------- */

function TracePanel({ run, events, revealing, hiddenCount }: { run: RunResult; events: TraceEvent[]; revealing: boolean; hiddenCount: number }) {
  const scroller = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  return (
    <div className="trace-wrap">
      <div className="panel-head trace-head">
        <div>
          <p className="eyebrow">
            <Sparkles size={13} /> Agent trace
          </p>
          <h2 className="panel-title">How it decided</h2>
        </div>
        <div className="trace-meta">
          <span className="mono">{run.runId}</span>
          <span className={classNames("tag", `tone-${STATUS_META[run.status].tone}`)}>{STATUS_META[run.status].label}</span>
        </div>
      </div>
      <div className="trace-scroll" ref={scroller}>
        <ol className="trace-list">
          {events.map((e) => (
            <TraceRow key={e.seq} e={e} />
          ))}
        </ol>
        {revealing && hiddenCount > 0 && (
          <div className="trace-typing" aria-live="polite">
            <span />
            <span />
            <span />
            <em>{hiddenCount} more event{hiddenCount === 1 ? "" : "s"} on the way</em>
          </div>
        )}
      </div>
    </div>
  );
}

function TraceRow({ e }: { e: TraceEvent }) {
  const agent = AGENT_META[e.agent] ?? AGENT_META.kernel;
  const type = TYPE_META[e.type] ?? TYPE_META.thought;
  return (
    <li className={classNames("trace-row", `agent-${e.agent}`, `type-${e.type}`)}>
      <span className={classNames("agent-badge", `agent-${e.agent}`)} title={`${agent.label} \u2014 ${agent.role}`}>
        {agent.short}
      </span>
      <div className="trace-body">
        <div className="trace-line">
          <span className="trace-agent">{agent.label}</span>
          <span className={classNames("trace-type", `tone-${type.tone}`)}>{type.label}</span>
          <span className="trace-t mono">+{e.t}ms</span>
        </div>
        <div className="trace-title">{e.title}</div>
        {e.detail && <div className="trace-detail">{e.detail}</div>}
      </div>
    </li>
  );
}

function AgentRoster() {
  return (
    <div className="roster">
      <div className="panel-head">
        <div>
          <p className="eyebrow">
            <Sparkles size={13} /> The crew
          </p>
          <h2 className="panel-title">Five agents, one trace</h2>
        </div>
      </div>
      <p className="roster-intro">
        Pick a ticket and press <b>Run Quietdesk</b>. Every thought, tool call, objection and write shows up here, in order, with the agent that made it.
      </p>
      <ol className="roster-list">
        {AGENT_ORDER.map((name, i) => {
          const a = AGENT_META[name];
          return (
            <li key={name}>
              <span className={classNames("agent-badge agent-big", `agent-${name}`)}>{a.short}</span>
              <div>
                <div className="roster-name">
                  <span className="roster-step">{i + 1}</span> {a.label}
                </div>
                <p>{a.role}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="roster-foot">
        <p>
          <ShieldAlert size={14} /> <b>Humans hold the keys.</b> Refunds above $150, goodwill above $25, legal or chargeback language, and anything ambiguous stops
          for a person. The Resolver can only propose &mdash; the Supervisor is the one allowed to write.
        </p>
        <p>
          <Search size={14} /> <b>Grounded by construction.</b> Every citation must be a policy section the Librarian retrieved this run, and every dollar amount in a
          reply must trace back to a quote, an action or a cited clause.
        </p>
        <p>
          <CircleDollarSign size={14} /> <b>No double refunds.</b> Writes carry idempotency keys, so retries and replayed approvals never fire twice.
        </p>
        <p>
          <ThumbsUp size={14} /> <b>On-device.</b> Ticket text never leaves the browser: semantic matching runs on MiniLM-L6 in a Web Worker, with a vocabulary
          fallback if the model can&rsquo;t load.
        </p>
      </div>
      <div className="roster-memory">
        <p className="roster-foot-note">
          <Sparkles size={13} /> Runs on the sample inbox are saved in your browser only.
        </p>
      </div>
    </div>
  );
}
