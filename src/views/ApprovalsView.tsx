import { BrainCircuit, Check, Clock3, FileText, History, ShieldAlert, ThumbsDown, ThumbsUp, X } from "lucide-react";
import type { ApprovalRequest, MemorySnapshot, Workspace } from "../engine/types";
import { classNames, fmtDateTime, relativeAge } from "../ui";

interface ApprovalsProps {
  approvals: ApprovalRequest[];
  workspace: Workspace;
  memory: MemorySnapshot;
  nowIso: string;
  onDecide: (approvalId: string, decision: "approve" | "reject") => void;
}

function money(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function ticketSubject(ws: Workspace, ticketId: string): string {
  return ws.tickets.find((t) => t.id === ticketId)?.subject ?? ticketId;
}

const ACTION_COPY: Record<string, string> = {
  issue_refund: "Refund",
  cancel_order: "Cancel order & refund",
  apply_goodwill: "Goodwill credit",
};

export default function ApprovalsView({ approvals, workspace, memory, nowIso, onDecide }: ApprovalsProps) {
  const pending = approvals.filter((a) => a.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const decided = approvals.filter((a) => a.status !== "pending").sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""));
  const precedents = [...memory.precedents].reverse();

  return (
    <div className="page-grid approvals-grid">
      <section className="panel page-panel">
        <div className="panel-head">
          <div>
            <p className="eyebrow">
              <ShieldAlert size={13} /> Manager queue
            </p>
            <h2 className="page-title">Approvals</h2>
          </div>
          <span className="count-pill">{pending.length} waiting</span>
        </div>
        <p className="lede">
          Quietdesk parks anything above its limits here before touching money. Approving executes the planned write once (idempotent) and sends the approved reply.
          Declining leaves the order untouched, escalates the ticket, and is remembered as a precedent.
        </p>

        {pending.length === 0 && (
          <div className="empty-card">
            <Clock3 size={18} />
            <div>
              <h4>Nothing waiting on you</h4>
              <p>Run the inbox from the Desk tab. Refunds above $150 (or whatever limit you set in Settings) will land here instead of being auto-approved.</p>
            </div>
          </div>
        )}

        <div className="approval-list">
          {pending.map((a) => (
            <ApprovalCard key={a.id} a={a} workspace={workspace} nowIso={nowIso} onDecide={onDecide} />
          ))}
        </div>

        {decided.length > 0 && (
          <>
            <h3 className="sub-title">Decision log</h3>
            <ul className="decision-list">
              {decided.map((a) => (
                <li key={a.id} className="decision-row">
                  <span className={classNames("decision-icon", a.status === "approved" ? "is-ok" : "is-bad")}>
                    {a.status === "approved" ? <Check size={13} /> : <X size={13} />}
                  </span>
                  <div className="decision-main">
                    <b>
                      {a.status === "approved" ? "Approved" : "Declined"} &middot; {ACTION_COPY[a.action] ?? a.action} {money(a.amountCents)}
                    </b>
                    <span>
                      {a.id} &middot; {a.ticketId} {ticketSubject(workspace, a.ticketId)} &middot; {a.customerTier} member
                    </span>
                  </div>
                  <span className="mono decision-when">{a.decidedAt ? fmtDateTime(a.decidedAt) : ""}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="panel page-panel memory-panel">
        <div className="panel-head">
          <div>
            <p className="eyebrow">
              <BrainCircuit size={13} /> MemoryAgent
            </p>
            <h2 className="page-title">Precedent memory</h2>
          </div>
          <span className="count-pill">{memory.precedents.length} on file</span>
        </div>
        <p className="lede">
          Decisions are remembered so the desk stays consistent. Every automatic refund or credit is logged as an approved precedent; if a manager declines an action,
          the next similar request (same intent, customer tier and action) is routed to a human instead of being auto-approved.
        </p>
        {precedents.length === 0 ? (
          <div className="empty-card">
            <History size={18} />
            <div>
              <h4>No precedents yet</h4>
              <p>Run a ticket, or approve and decline something, and the decisions will show up here.</p>
            </div>
          </div>
        ) : (
          <ul className="precedent-list">
            {precedents.map((p) => (
              <li key={p.id} className="precedent-row">
                <span className={classNames("precedent-mark", p.decision === "approved" ? "tone-green" : "tone-red")}>
                  {p.decision === "approved" ? <ThumbsUp size={12} /> : <ThumbsDown size={12} />}
                </span>
                <div className="precedent-main">
                  <div className="precedent-top">
                    <b>{p.action.replace(/_/g, " ")}</b>
                    <span className="mono">{money(p.amountCents)}</span>
                    <span className={`tier tier-${p.customerTier}`}>{p.customerTier}</span>
                  </div>
                  <p>{p.note}</p>
                  <span className="precedent-meta mono">
                    {p.id} &middot; {p.ticketId} &middot; {p.intent} &middot; {relativeAge(p.at, nowIso)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ApprovalCard({
  a,
  workspace,
  nowIso,
  onDecide,
}: {
  a: ApprovalRequest;
  workspace: Workspace;
  nowIso: string;
  onDecide: (id: string, decision: "approve" | "reject") => void;
}) {
  const citations = a.citations
    .map((id) => {
      for (const doc of workspace.policies) {
        const s = doc.sections.find((x) => x.id === id);
        if (s) return { id, heading: s.heading, doc: doc.title };
      }
      return null;
    })
    .filter((x): x is { id: string; heading: string; doc: string } => !!x);

  return (
    <article className="approval-card">
      <header className="approval-head">
        <div>
          <p className="eyebrow">
            {a.id} <span className="dot" /> {a.ticketId} <span className="dot" /> {relativeAge(a.createdAt, nowIso)}
          </p>
          <h3>{ticketSubject(workspace, a.ticketId)}</h3>
        </div>
        <div className="approval-amount">
          <span>{ACTION_COPY[a.action] ?? a.action}</span>
          <b>{money(a.amountCents)}</b>
        </div>
      </header>

      <ul className="tick-list">
        {a.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>

      <p className="approval-brief">
        <FileText size={13} /> {a.brief}
      </p>

      {citations.length > 0 && (
        <div className="approval-cites">
          {citations.map((c) => (
            <span key={c.id} className="cite-pill" title={c.doc}>
              <b>{c.id}</b> {c.heading}
            </span>
          ))}
        </div>
      )}

      <div className="approval-replies">
        <div>
          <span className="reply-label">Reply if approved</span>
          <p className="reply-preview">{a.approvedReply}</p>
        </div>
        <div>
          <span className="reply-label">Held draft</span>
          <p className="reply-preview is-muted">{a.draftReply}</p>
        </div>
      </div>

      <footer className="approval-actions">
        <button className="btn btn-ghost btn-decline" onClick={() => onDecide(a.id, "reject")}>
          <X size={15} /> Decline
        </button>
        <button className="btn btn-amber" onClick={() => onDecide(a.id, "approve")}>
          <Check size={15} /> Approve &amp; {a.action === "cancel_order" ? "cancel order" : a.action === "apply_goodwill" ? "apply credit" : "send refund"}
        </button>
      </footer>
    </article>
  );
}
