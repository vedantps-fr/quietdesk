import type { AgentName, TicketStatus, TraceType } from "./engine/types";

export const AGENT_META: Record<AgentName, { label: string; role: string; short: string }> = {
  kernel: { label: "Kernel", role: "Orchestrates the run graph and keeps the trace.", short: "K" },
  triage: { label: "TriageAgent", role: "Reads the ticket: intent, priority, sentiment, IDs.", short: "T" },
  librarian: { label: "LibrarianAgent", role: "Hybrid policy retrieval; owns the evidence map.", short: "L" },
  resolver: { label: "ResolverAgent", role: "Gathers facts and drafts a grounded action plan.", short: "R" },
  critic: { label: "CriticAgent", role: "Reviews every plan against 10 checks before any write.", short: "C" },
  supervisor: { label: "SupervisorAgent", role: "The only agent that executes writes; owns approvals & escalations.", short: "S" },
  human: { label: "Human", role: "Manager or support lead.", short: "H" },
};

export const AGENT_ORDER: AgentName[] = ["triage", "librarian", "resolver", "critic", "supervisor"];

export const STATUS_META: Record<"open" | TicketStatus | "running", { label: string; tone: string }> = {
  open: { label: "Open", tone: "slate" },
  running: { label: "Working", tone: "blue" },
  resolved: { label: "Resolved", tone: "green" },
  needs_approval: { label: "Needs approval", tone: "amber" },
  escalated: { label: "Escalated", tone: "red" },
};

export const TYPE_META: Record<TraceType, { label: string; tone: string }> = {
  run_start: { label: "run started", tone: "slate" },
  thought: { label: "reasoning", tone: "slate" },
  tool_call: { label: "tool call", tone: "blue" },
  tool_result: { label: "tool result", tone: "blue" },
  tool_error: { label: "tool error", tone: "red" },
  handoff: { label: "handoff", tone: "violet" },
  verdict: { label: "verdict", tone: "amber" },
  revision: { label: "revision", tone: "amber" },
  approval_required: { label: "approval", tone: "amber" },
  write: { label: "write", tone: "green" },
  memory: { label: "memory", tone: "violet" },
  outcome: { label: "outcome", tone: "green" },
  run_end: { label: "run finished", tone: "slate" },
};

export const INTENT_SHORT: Record<string, string> = {
  refund: "Refund / return",
  shipping: "Where is my order",
  cancel: "Cancellation",
  address_change: "Address change",
  product_question: "Product question",
  complaint: "Complaint",
  other: "Unclear",
};

export const TOOL_LABEL: Record<string, string> = {
  find_customer: "find_customer",
  list_orders: "list_orders",
  get_order: "get_order",
  search_policy: "search_policy",
  quote_refund: "quote_refund",
  issue_refund: "issue_refund",
  apply_goodwill: "apply_goodwill",
  cancel_order: "cancel_order",
  update_address: "update_address",
  create_replacement: "create_replacement",
  send_reply: "send_reply",
};

export function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} \u00b7 ${fmtTime(iso)} UTC`;
}

export function relativeAge(iso: string, nowIso: string): string {
  const ms = new Date(nowIso).getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return fmtDateTime(iso);
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function classNames(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function downloadFile(filename: string, content: string, type = "application/json"): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
