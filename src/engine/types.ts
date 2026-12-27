/**
 * Quietdesk — shared types for the agent runtime.
 *
 * Everything in src/engine is DOM-free and deterministic when given a clock,
 * an id generator and an embedder. The browser UI and the Node test suite run
 * the exact same kernel.
 */

export type Intent =
  | "refund"
  | "shipping"
  | "cancel"
  | "address_change"
  | "product_question"
  | "complaint"
  | "other";

export type Priority = "urgent" | "high" | "normal" | "low";

export type AgentName = "triage" | "librarian" | "resolver" | "critic" | "supervisor" | "kernel" | "human";

export type EmbedMode = "semantic" | "lexical";

export interface Embedder {
  mode(): EmbedMode;
  embed(texts: string[]): Promise<Float32Array[]>;
}

export type TicketStatus = "open" | "resolved" | "needs_approval" | "escalated";
export type RunStatus = TicketStatus;

export interface Customer {
  id: string;
  name: string;
  email: string;
  tier: "standard" | "plus" | "vip";
  joinedAt: string;
  /** Goodwill credits issued by the agent, in cents. */
  creditsCents?: number;
}

export interface OrderItem {
  sku: string;
  name: string;
  qty: number;
  unitPriceCents: number;
  finalSale?: boolean;
}

export interface Order {
  id: string;
  customerId: string;
  placedAt: string;
  status: "processing" | "shipped" | "delivered" | "cancelled";
  items: OrderItem[];
  shippingCents: number;
  totalCents: number;
  refundedCents: number;
  address: string;
  carrier?: string;
  tracking?: string;
  estimatedDeliveryAt?: string;
  deliveredAt?: string;
  replacementFor?: string;
  notes?: string[];
}

export interface PolicySection {
  /** Stable citation id, e.g. "POL-01 §3". */
  id: string;
  heading: string;
  text: string;
}

export interface PolicyDoc {
  id: string;
  title: string;
  sections: PolicySection[];
}

export interface Message {
  role: "customer" | "agent" | "human";
  body: string;
  at: string;
}

export interface Ticket {
  id: string;
  subject: string;
  fromEmail: string;
  channel: "email" | "chat" | "web";
  receivedAt: string;
  messages: Message[];
  status: TicketStatus;
}

export interface Workspace {
  version: 1;
  name: string;
  customers: Customer[];
  orders: Order[];
  policies: PolicyDoc[];
  tickets: Ticket[];
}

// ---------------------------------------------------------------------------
// Trace / runtime
// ---------------------------------------------------------------------------

export type TraceType =
  | "run_start"
  | "thought"
  | "tool_call"
  | "tool_result"
  | "tool_error"
  | "handoff"
  | "verdict"
  | "revision"
  | "approval_required"
  | "write"
  | "memory"
  | "outcome"
  | "run_end";

export interface TraceEvent {
  seq: number;
  /** ISO timestamp from the injected clock. */
  at: string;
  /** Milliseconds since the run started. */
  t: number;
  agent: AgentName;
  type: TraceType;
  title: string;
  detail?: string;
  data?: Record<string, unknown>;
}

export type ToolName =
  | "find_customer"
  | "list_orders"
  | "get_order"
  | "search_policy"
  | "quote_refund"
  | "issue_refund"
  | "apply_goodwill"
  | "cancel_order"
  | "update_address"
  | "create_replacement"
  | "send_reply";

export type ToolSideEffect = "read" | "write";

export interface ToolCallRecord {
  seq: number;
  tool: ToolName;
  sideEffect: ToolSideEffect;
  args: Record<string, unknown>;
  ok: boolean;
  result?: unknown;
  error?: { code: ToolErrorCode; message: string };
  durationMs: number;
  attempts: number;
  idempotencyKey?: string;
  replayed?: boolean;
}

export type ToolErrorCode = "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "FORBIDDEN" | "INTERNAL";

export interface PlannedAction {
  tool: ToolName;
  args: Record<string, unknown>;
  policyRefs: string[];
  rationale: string;
}

export interface ResolutionPlan {
  intent: Intent;
  playbook: string;
  disposition: "resolve" | "needs_approval" | "escalate";
  reply: string;
  citations: string[];
  reads: PlannedAction[];
  writes: PlannedAction[];
  orderId: string | null;
  customerId: string | null;
  approvalReasons: string[];
  escalationReasons: string[];
  rationale: string;
  confidence: number;
  /** Amount quoted by the quote_refund tool for the planned write (cents). */
  quoteCents: number;
}

export interface CriticCheck {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
}

export interface CriticVerdict {
  pass: boolean;
  checks: CriticCheck[];
  issues: string[];
}

export interface ApprovalRequest {
  id: string;
  ticketId: string;
  runId: string;
  action: ToolName;
  args: Record<string, unknown>;
  amountCents: number;
  intent: Intent;
  customerTier: Customer["tier"];
  reasons: string[];
  brief: string;
  /** Reply to send while the request is still waiting for a manager. */
  draftReply: string;
  /** Reply sent once a manager approves the request. */
  approvedReply: string;
  citations: string[];
  createdAt: string;
  status: "pending" | "approved" | "rejected";
  decidedAt?: string;
}

export interface EscalationBrief {
  reasons: string[];
  summary: string;
  suggestedNextStep: string;
}

export interface ExecutedAction {
  tool: ToolName;
  args: Record<string, unknown>;
  ok: boolean;
  result?: unknown;
  error?: string;
  idempotencyKey?: string;
}

export interface RunResult {
  runId: string;
  ticketId: string;
  status: RunStatus;
  intent: Intent;
  intentConfidence: number;
  priority: Priority;
  playbook: string | null;
  plan: ResolutionPlan | null;
  verdict: CriticVerdict | null;
  reply: string | null;
  citations: string[];
  executedActions: ExecutedAction[];
  approval: ApprovalRequest | null;
  escalation: EscalationBrief | null;
  trace: TraceEvent[];
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  revisions: number;
  model: EmbedMode;
}

export interface GuardrailSettings {
  /** Refunds strictly above this need a human sign-off. */
  autoRefundLimitCents: number;
  /** Goodwill credits strictly above this need a human sign-off. */
  goodwillLimitCents: number;
  /** Triage confidence below this sends the ticket to a human. */
  minConfidence: number;
  /** Maximum Critic → Resolver revision loops. */
  maxRevisions: number;
  /** Hard cap on agent steps per run. */
  maxSteps: number;
  /** Max write actions the Supervisor will execute for one ticket. */
  maxWritesPerRun: number;
}

export const DEFAULT_SETTINGS: GuardrailSettings = {
  autoRefundLimitCents: 15000,
  goodwillLimitCents: 2500,
  minConfidence: 0.42,
  maxRevisions: 2,
  maxSteps: 36,
  maxWritesPerRun: 3,
};

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

export interface Precedent {
  id: string;
  at: string;
  ticketId: string;
  intent: Intent;
  customerTier: Customer["tier"];
  action: ToolName;
  amountCents: number;
  decision: "approved" | "rejected";
  note: string;
}

export interface MemorySnapshot {
  precedents: Precedent[];
}

// ---------------------------------------------------------------------------
// Evals
// ---------------------------------------------------------------------------

export interface EvalExpectation {
  intent: Intent;
  status: RunStatus;
  primaryAction?: ToolName | null;
  refundCents?: number;
  mustCite?: string[];
}

export interface EvalCase {
  id: string;
  name: string;
  ticket: Ticket;
  expected: EvalExpectation;
}

export interface EvalCaseResult {
  id: string;
  name: string;
  pass: boolean;
  failures: string[];
  status: RunStatus;
  intent: Intent;
  intentCorrect: boolean;
  citations: string[];
  actions: ToolName[];
  revisionCount: number;
  durationMs: number;
}

export interface EvalReport {
  total: number;
  passed: number;
  passRate: number;
  intentAccuracy: number;
  outcomeAccuracy: number;
  actionAccuracy: number;
  citationCoverage: number;
  autoResolutionRate: number;
  escalationPrecision: number;
  escalationRecall: number;
  avgLatencyMs: number;
  cases: EvalCaseResult[];
}
