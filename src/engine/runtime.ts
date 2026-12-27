import type {
  AgentName,
  Embedder,
  EmbedMode,
  GuardrailSettings,
  MemorySnapshot,
  PolicyDoc,
  TraceEvent,
  TraceType,
  Workspace,
} from "./types";
import { ToolRuntime } from "./tools";
import { buildPolicyIndex, type PolicyIndex, type PolicyHit } from "./retrieval";

/**
 * The trace recorder. Every agent reports what it is doing through this, and
 * the UI replays the resulting events as a timeline. Event payloads are kept
 * JSON-serialisable so a finished run can be stored and inspected later.
 */
function monotonic(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

export class Tracer {
  readonly events: TraceEvent[] = [];
  private seq = 0;
  private readonly startMono: number;

  /**
   * `now` stamps events with the runtime clock (which can be pinned for
   * reproducible demos). Step durations are measured on a monotonic timer so
   * they stay honest either way.
   */
  constructor(private now: () => string) {
    this.startMono = monotonic();
  }

  /** Milliseconds elapsed since the run started. */
  elapsedMs(): number {
    return Math.max(0, Math.round(monotonic() - this.startMono));
  }

  emit(agent: AgentName, type: TraceType, title: string, detail?: string, data?: Record<string, unknown>): void {
    this.seq += 1;
    this.events.push({
      seq: this.seq,
      at: this.now(),
      t: this.elapsedMs(),
      agent,
      type,
      title,
      detail,
      data,
    });
  }
}

/**
 * Everything an agent is allowed to touch during one ticket run. Agents are
 * plain functions over this context so they can be unit-tested with fakes.
 */
export interface RunContext {
  runId: string;
  workspace: Workspace;
  tools: ToolRuntime;
  embedder: Embedder;
  settings: GuardrailSettings;
  memory: MemorySnapshot;
  tracer: Tracer;
  index: PolicyIndex;
  now: () => string;
  newId: (prefix: string) => string;
  /** Policy sections retrieved so far this run, keyed by section id. */
  evidence: Map<string, PolicyHit>;
}

/** Long-lived kernel state shared across ticket runs. */
export interface KernelRuntime {
  workspace: Workspace;
  memory: MemorySnapshot;
  settings: GuardrailSettings;
  embedder: Embedder;
  now: () => string;
  newId: (prefix: string) => string;
  ledger: ToolRuntime;
}

export function createRuntime(opts: {
  workspace: Workspace;
  memory?: MemorySnapshot;
  settings: GuardrailSettings;
  embedder: Embedder;
  now?: () => string;
  newId?: (prefix: string) => string;
}): KernelRuntime {
  const now = opts.now ?? (() => new Date().toISOString());
  const newId = opts.newId ?? ((prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`);
  return {
    workspace: opts.workspace,
    memory: opts.memory ?? { precedents: [] },
    settings: opts.settings,
    embedder: opts.embedder,
    now,
    newId,
    ledger: new ToolRuntime(opts.workspace, now, newId),
  };
}

const indexCache = new WeakMap<PolicyDoc[], { mode: EmbedMode | "none"; index: PolicyIndex }>();

/** Build (or reuse) the hybrid retrieval index for the workspace's policies. */
export async function ensureIndex(rt: KernelRuntime): Promise<PolicyIndex> {
  const policies = rt.workspace.policies;
  const cached = indexCache.get(policies);
  const mode = rt.embedder.mode();
  if (cached && cached.mode === mode) return cached.index;
  const index = await buildPolicyIndex(policies, rt.embedder);
  indexCache.set(policies, { mode, index });
  return index;
}
