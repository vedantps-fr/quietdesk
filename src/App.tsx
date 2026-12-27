import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  BookOpen,
  Cpu,
  FlaskConical,
  Inbox,
  Loader2,
  Lock,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ApprovalRequest, GuardrailSettings, MemorySnapshot, RunResult, Workspace } from "./engine/types";
import { DEFAULT_SETTINGS } from "./engine/types";
import { decideApproval, runTicket } from "./engine/kernel";
import { createRuntime, type KernelRuntime } from "./engine/runtime";
import { localEmbedder, localModel, CachedEmbedder } from "./engine/embedder";
import { SAMPLE_WORKSPACE, cloneWorkspace, seedWorkspace } from "./data/workspace";
import { classNames, fmtDateTime } from "./ui";
import DeskView from "./views/DeskView";
import ApprovalsView from "./views/ApprovalsView";
import EvalsView from "./views/EvalsView";
import PolicyView from "./views/PolicyView";
import SettingsView from "./views/SettingsView";

type Tab = "desk" | "approvals" | "evals" | "handbook" | "settings";

interface Persisted {
  v: 1;
  workspace: Workspace;
  memory: MemorySnapshot;
  approvals: ApprovalRequest[];
  runs: Record<string, RunResult>;
  settings: GuardrailSettings;
}

const STORAGE_KEY = "quietdesk:v1";
/** Pinned "today" for the bundled sample inbox so the demo never rots. */
const DEMO_CLOCK = "2026-12-27T09:30:00Z";

function loadPersisted(): Persisted | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Persisted;
    if (p?.v !== 1 || !p.workspace || p.workspace.version !== 1 || !Array.isArray(p.approvals) || !p.runs || !p.memory?.precedents || !p.settings) return null;
    return p;
  } catch {
    return null;
  }
}

function clockFor(ws: Workspace): () => string {
  return ws.name === SAMPLE_WORKSPACE.name ? () => DEMO_CLOCK : () => new Date().toISOString();
}

function makeRuntime(ws: Workspace, memory: MemorySnapshot, settings: GuardrailSettings): KernelRuntime {
  return createRuntime({
    workspace: ws,
    memory,
    settings,
    embedder: new CachedEmbedder(localEmbedder),
    now: clockFor(ws),
  });
}

function pinnedNow(ws: Workspace): string {
  return ws.name === SAMPLE_WORKSPACE.name ? DEMO_CLOCK : new Date().toISOString();
}

const REVEAL_WEIGHT: Record<string, number> = {
  run_start: 0.7,
  tool_call: 0.6,
  tool_result: 0.4,
  tool_error: 0.9,
  thought: 1.2,
  handoff: 0.75,
  verdict: 1.5,
  revision: 1.4,
  approval_required: 1.4,
  write: 1.2,
  memory: 0.8,
  outcome: 1.7,
  run_end: 0.6,
};

export default function App() {
  const boot = useMemo(loadPersisted, []);
  const [workspace, setWorkspace] = useState<Workspace>(() => boot?.workspace ?? seedWorkspace());
  const [memory, setMemory] = useState<MemorySnapshot>(() => boot?.memory ?? { precedents: [] });
  const [approvals, setApprovals] = useState<ApprovalRequest[]>(() => boot?.approvals ?? []);
  const [runs, setRuns] = useState<Record<string, RunResult>>(() => boot?.runs ?? {});
  const [settings, setSettings] = useState<GuardrailSettings>(() => ({ ...DEFAULT_SETTINGS, ...(boot?.settings ?? {}) }));
  const [tab, setTab] = useState<Tab>("desk");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const ws = boot?.workspace ?? SAMPLE_WORKSPACE;
    return ws.tickets.find((t) => t.status === "open")?.id ?? ws.tickets[0]?.id ?? null;
  });

  const rtRef = useRef<KernelRuntime | null>(null);
  if (!rtRef.current) {
    // If persisted memory was loaded, make sure the runtime shares the state object.
    rtRef.current = makeRuntime(workspace, memory, settings);
    rtRef.current.memory = memory;
  }

  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<{ ticketId: string; runId: string; total: number } | null>(null);
  const [revealed, setRevealed] = useState(0);

  const modelState = useSyncExternalStore(localModel.subscribe, localModel.getSnapshot, localModel.getSnapshot);
  const modelReady = modelState.status === "ready" || modelState.status === "fallback";
  const nowIso = pinnedNow(workspace);

  // Start downloading the on-device model once the shell has painted.
  useEffect(() => {
    const t = window.setTimeout(() => localModel.warmUp(), 350);
    return () => window.clearTimeout(t);
  }, []);

  // Persist everything in this browser only.
  useEffect(() => {
    const payload: Persisted = { v: 1, workspace, memory, approvals, runs, settings };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* storage full or unavailable; the app still works in memory */
    }
  }, [workspace, memory, approvals, runs, settings]);

  const commitRun = useCallback((run: RunResult) => {
    const rt = rtRef.current!;
    setRuns((prev) => ({ ...prev, [run.ticketId]: run }));
    setWorkspace({ ...rt.workspace });
    setMemory({ precedents: rt.memory.precedents });
    if (run.approval) {
      const ap = run.approval;
      setApprovals((prev) => [...prev.filter((a) => !(a.ticketId === run.ticketId && a.status === "pending") && a.id !== ap.id), ap]);
    }
  }, []);

  // Reveal the trace event by event so the run reads like a live timeline.
  useEffect(() => {
    if (!active) return;
    if (revealed >= active.total) {
      const done = window.setTimeout(() => setActive(null), 320);
      return () => window.clearTimeout(done);
    }
    const trace = runs[active.ticketId]?.trace ?? [];
    const nextType = trace[revealed]?.type ?? "thought";
    const base = Math.max(45, Math.min(190, 4200 / Math.max(1, active.total)));
    const delay = Math.round(base * (REVEAL_WEIGHT[nextType] ?? 1));
    const timer = window.setTimeout(() => setRevealed((n) => n + 1), delay);
    return () => window.clearTimeout(timer);
  }, [active, revealed, runs]);

  const runOne = useCallback(
    async (ticketId: string) => {
      if (busyRef.current || !rtRef.current) return;
      // Closed tickets are final: re-running one can never move money again.
      if (rtRef.current.workspace.tickets.find((t) => t.id === ticketId)?.status === "resolved") return;
      busyRef.current = true;
      setBusy(true);
      setActive(null);
      try {
        // Yield a frame so the button paints its busy state before inference starts.
        await new Promise((r) => window.setTimeout(r, 20));
        const run = await runTicket(rtRef.current, ticketId);
        commitRun(run);
        setRevealed(0);
        setActive({ ticketId, runId: run.runId, total: run.trace.length });
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [commitRun],
  );

  const runAll = useCallback(async () => {
    if (busyRef.current || !rtRef.current) return;
    const rt = rtRef.current;
    const openIds = rt.workspace.tickets.filter((t) => t.status === "open").map((t) => t.id);
    if (!openIds.length) return;
    busyRef.current = true;
    setBusy(true);
    setActive(null);
    try {
      await new Promise((r) => window.setTimeout(r, 20));
      for (const id of openIds) {
        const run = await runTicket(rt, id);
        commitRun(run);
        await new Promise((r) => window.setTimeout(r, 30));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [commitRun]);

  const handleSelect = useCallback((id: string) => {
    setSelectedId(id);
    if (active && active.ticketId !== id) {
      // Let the current trace finish in the background state; just stop animating.
      setRevealed(active.total);
    }
  }, [active]);

  const handleDecide = useCallback((approvalId: string, decision: "approve" | "reject") => {
    const rt = rtRef.current;
    if (!rt) return;
    const ap = approvals.find((a) => a.id === approvalId);
    if (!ap || ap.status !== "pending") return;
    const outcome = decideApproval(rt, ap, decision);
    const decided: ApprovalRequest = {
      ...ap,
      status: decision === "approve" ? "approved" : "rejected",
      decidedAt: rt.now(),
    };
    setApprovals((prev) => prev.map((a) => (a.id === approvalId ? decided : a)));
    setRuns((prev) => {
      const run = prev[ap.ticketId];
      if (!run) return prev;
      if (decision === "approve" && !outcome.error) {
        const updated: RunResult = {
          ...run,
          status: "resolved",
          approval: decided,
          executedActions: [...run.executedActions, ...outcome.executed],
          reply: ap.approvedReply,
        };
        return { ...prev, [ap.ticketId]: updated };
      }
      const updated: RunResult = {
        ...run,
        status: "escalated",
        approval: decided,
        escalation: {
          reasons: [
            decision === "reject" ? `Manager declined the requested ${ap.action.replace(/_/g, " ")}` : `Approved action failed: ${outcome.error ?? "unknown error"}`,
          ],
          summary: ap.brief,
          suggestedNextStep:
            decision === "reject"
              ? "Follow up with the customer personally; the automated request was declined."
              : "Check the order record and retry the action manually if appropriate.",
        },
      };
      return { ...prev, [ap.ticketId]: updated };
    });
    setWorkspace({ ...rt.workspace });
    setMemory({ precedents: rt.memory.precedents });
  }, [approvals]);

  const handleSaveSettings = useCallback((next: GuardrailSettings) => {
    if (rtRef.current) rtRef.current.settings = next;
    setSettings(next);
  }, []);

  const swapWorkspace = useCallback((ws: Workspace, nextSettings: GuardrailSettings) => {
    const fresh = cloneWorkspace(ws);
    const mem: MemorySnapshot = { precedents: [] };
    const rt = makeRuntime(fresh, mem, nextSettings);
    rtRef.current = rt;
    busyRef.current = false;
    setBusy(false);
    setActive(null);
    setWorkspace(fresh);
    setMemory(mem);
    setApprovals([]);
    setRuns({});
    setSettings(nextSettings);
    setSelectedId(fresh.tickets.find((t) => t.status === "open")?.id ?? fresh.tickets[0]?.id ?? null);
    setTab("desk");
  }, []);

  const handleReset = useCallback(() => {
    swapWorkspace(seedWorkspace(), { ...DEFAULT_SETTINGS });
  }, [swapWorkspace]);

  const handleImport = useCallback(
    (ws: Workspace) => {
      swapWorkspace(ws, settings);
    },
    [swapWorkspace, settings],
  );

  const openCount = workspace.tickets.filter((t) => t.status === "open").length;
  const pendingApprovals = approvals.filter((a) => a.status === "pending").length;

  const tabs: Array<{ id: Tab; label: string; icon: typeof Inbox; badge?: string; tone?: string }> = [
    { id: "desk", label: "Desk", icon: Inbox, badge: openCount > 0 ? String(openCount) : undefined },
    { id: "approvals", label: "Approvals", icon: ShieldCheck, badge: pendingApprovals > 0 ? String(pendingApprovals) : undefined, tone: "amber" },
    { id: "evals", label: "Evals", icon: FlaskConical },
    { id: "handbook", label: "Handbook", icon: BookOpen },
    { id: "settings", label: "Settings", icon: SettingsIcon },
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 64 64" width="30" height="30" role="img">
              <rect width="64" height="64" rx="14" fill="#0b1118" />
              <path d="M16 44h32M20 36h24M24 28h16" stroke="#f5b544" strokeWidth="6" strokeLinecap="round" />
              <circle cx="32" cy="16" r="5" fill="#f5b544" />
            </svg>
          </span>
          <div className="brand-copy">
            <h1>Quietdesk</h1>
            <p>The support desk that shows its work</p>
          </div>
        </div>

        <nav className="tabs" aria-label="Sections">
          {tabs.map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} className={classNames("tab", tab === t.id && "is-active")} onClick={() => setTab(t.id)} aria-current={tab === t.id ? "page" : undefined}>
                <Icon size={15} />
                <span>{t.label}</span>
                {t.badge && <em className={classNames("tab-badge", t.tone === "amber" && "is-amber")}>{t.badge}</em>}
              </button>
            );
          })}
        </nav>

        <div className="topbar-right">
          <div className={classNames("model-chip", modelState.status === "ready" && "is-ready", modelState.status === "fallback" && "is-fallback")} title="Semantic understanding runs in a Web Worker on this device">
            {modelState.status === "loading" || modelState.status === "idle" ? (
              <>
                <Loader2 size={14} className="spin" />
                <span>Loading on-device model{modelState.status === "loading" && modelState.pct > 0 ? ` \u00b7 ${modelState.pct}%` : "\u2026"}</span>
              </>
            ) : modelState.status === "ready" ? (
              <>
                <Cpu size={14} />
                <span>MiniLM-L6 &middot; on-device</span>
              </>
            ) : (
              <>
                <Cpu size={14} />
                <span>Vocabulary fallback</span>
              </>
            )}
            {(modelState.status === "loading" || modelState.status === "idle") && (
              <i className="model-progress" style={{ width: `${Math.max(4, modelState.pct)}%` }} />
            )}
          </div>
        </div>
      </header>

      <div className="subbar">
        <div className="subbar-left">
          <span className="workspace-name">{workspace.name}</span>
          <span className="dot" />
          <span className="mono">desk clock {fmtDateTime(nowIso)}</span>
          <span className="dot" />
          <span className="tag tag-ghost">fictional demo data</span>
        </div>
        <div className="subbar-right">
          <span>
            <Lock size={12} /> 100% in your browser &middot; no API keys, no server
          </span>
        </div>
      </div>

      <main className="main">
        {tab === "desk" && (
          <DeskView
            workspace={workspace}
            runs={runs}
            approvals={approvals}
            selectedId={selectedId}
            onSelect={handleSelect}
            onRun={runOne}
            onRunAll={runAll}
            busy={busy}
            modelReady={modelReady}
            modelLoading={modelState.status === "loading" || modelState.status === "idle"}
            active={active}
            revealed={revealed}
            nowIso={nowIso}
          />
        )}
        {tab === "approvals" && <ApprovalsView approvals={approvals} workspace={workspace} memory={memory} nowIso={nowIso} onDecide={handleDecide} />}
        {tab === "evals" && <EvalsView />}
        {tab === "handbook" && <PolicyView workspace={workspace} />}
        {tab === "settings" && <SettingsView settings={settings} workspace={workspace} onSave={handleSaveSettings} onImport={handleImport} onReset={handleReset} />}
      </main>

      <footer className="footer">
        <span>
          <Sparkles size={13} /> Quietdesk &middot; autonomous support desk demo &middot; five agents, eleven tools, ten critic checks
        </span>
        <span className="mono">state lives in this browser&rsquo;s localStorage</span>
      </footer>
    </div>
  );
}
