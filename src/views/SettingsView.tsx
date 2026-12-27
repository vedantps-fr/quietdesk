import { useEffect, useRef, useState } from "react";
import { Download, RotateCcw, Save, SlidersHorizontal, Upload } from "lucide-react";
import type { GuardrailSettings, Workspace } from "../engine/types";
import { DEFAULT_SETTINGS } from "../engine/types";
import { downloadFile } from "../ui";

interface SettingsProps {
  settings: GuardrailSettings;
  workspace: Workspace;
  onSave: (next: GuardrailSettings) => void;
  onImport: (ws: Workspace) => void;
  onReset: () => void;
}

export default function SettingsView({ settings, workspace, onSave, onImport, onReset }: SettingsProps) {
  const [refundLimit, setRefundLimit] = useState((settings.autoRefundLimitCents / 100).toString());
  const [goodwillLimit, setGoodwillLimit] = useState((settings.goodwillLimitCents / 100).toString());
  const [maxRevisions, setMaxRevisions] = useState(String(settings.maxRevisions));
  const [maxSteps, setMaxSteps] = useState(String(settings.maxSteps));
  const [maxWrites, setMaxWrites] = useState(String(settings.maxWritesPerRun));
  const [minConfidence, setMinConfidence] = useState(settings.minConfidence);
  const [saved, setSaved] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRefundLimit((settings.autoRefundLimitCents / 100).toString());
    setGoodwillLimit((settings.goodwillLimitCents / 100).toString());
    setMaxRevisions(String(settings.maxRevisions));
    setMaxSteps(String(settings.maxSteps));
    setMaxWrites(String(settings.maxWritesPerRun));
    setMinConfidence(settings.minConfidence);
  }, [settings]);

  function save() {
    const next: GuardrailSettings = {
      autoRefundLimitCents: Math.max(0, Math.round(Number(refundLimit || 0) * 100)),
      goodwillLimitCents: Math.max(0, Math.round(Number(goodwillLimit || 0) * 100)),
      maxRevisions: Math.max(0, Math.min(5, Math.round(Number(maxRevisions || 0)))),
      maxSteps: Math.max(10, Math.min(120, Math.round(Number(maxSteps || 36)))),
      maxWritesPerRun: Math.max(1, Math.min(6, Math.round(Number(maxWrites || 3)))),
      minConfidence: Math.max(0, Math.min(1, Number(minConfidence))),
    };
    onSave(next);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1800);
  }

  function resetDefaults() {
    setRefundLimit((DEFAULT_SETTINGS.autoRefundLimitCents / 100).toString());
    setGoodwillLimit((DEFAULT_SETTINGS.goodwillLimitCents / 100).toString());
    setMaxRevisions(String(DEFAULT_SETTINGS.maxRevisions));
    setMaxSteps(String(DEFAULT_SETTINGS.maxSteps));
    setMaxWrites(String(DEFAULT_SETTINGS.maxWritesPerRun));
    setMinConfidence(DEFAULT_SETTINGS.minConfidence);
  }

  function handleFile(file: File | null) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as Workspace;
        const ok =
          parsed &&
          parsed.version === 1 &&
          typeof parsed.name === "string" &&
          Array.isArray(parsed.customers) &&
          Array.isArray(parsed.orders) &&
          Array.isArray(parsed.policies) &&
          Array.isArray(parsed.tickets) &&
          parsed.policies.every((p) => Array.isArray(p.sections));
        if (!ok) {
          setImportMsg({ ok: false, text: "That file doesn't look like a Quietdesk workspace (version 1 with customers, orders, policies and tickets)." });
          return;
        }
        onImport(parsed);
        setImportMsg({ ok: true, text: `Imported "${parsed.name}" \u2014 ${parsed.tickets.length} tickets, ${parsed.orders.length} orders.` });
      } catch {
        setImportMsg({ ok: false, text: "Could not parse that file as JSON." });
      }
    };
    reader.readAsText(file);
  }

  return (
    <div className="page-grid settings-grid">
      <section className="panel page-panel">
        <div className="panel-head">
          <div>
            <p className="eyebrow">
              <SlidersHorizontal size={13} /> Guardrails
            </p>
            <h2 className="page-title">Settings</h2>
          </div>
          <button className="btn btn-primary" onClick={save}>
            <Save size={15} /> {saved ? "Saved" : "Save guardrails"}
          </button>
        </div>
        <p className="lede">
          These limits are enforced twice: the Resolver plans around them, and the Critic independently rejects any plan that tries to auto-approve past them. Changes
          apply to the next run; existing runs keep the settings they ran with.
        </p>

        <div className="form-grid">
          <label className="field">
            <span>Auto-refund limit</span>
            <div className="input-wrap">
              <i>$</i>
              <input type="number" min={0} step={5} value={refundLimit} onChange={(e) => setRefundLimit(e.target.value)} />
            </div>
            <small>Refunds strictly above this need a manager. Default $150.</small>
          </label>
          <label className="field">
            <span>Goodwill limit</span>
            <div className="input-wrap">
              <i>$</i>
              <input type="number" min={0} step={1} value={goodwillLimit} onChange={(e) => setGoodwillLimit(e.target.value)} />
            </div>
            <small>Maximum goodwill credit an agent may issue on its own. Default $25.</small>
          </label>
          <label className="field">
            <span>Max Critic revisions</span>
            <input type="number" min={0} max={5} value={maxRevisions} onChange={(e) => setMaxRevisions(e.target.value)} />
            <small>How many times the Resolver may revise before an unresolved plan is escalated. Default 2.</small>
          </label>
          <label className="field">
            <span>Max steps per run</span>
            <input type="number" min={10} max={120} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
            <small>Hard budget on trace events per ticket. Default 36.</small>
          </label>
          <label className="field">
            <span>Max writes per run</span>
            <input type="number" min={1} max={6} value={maxWrites} onChange={(e) => setMaxWrites(e.target.value)} />
            <small>Supervisor refuses plans with more write actions than this. Default 3.</small>
          </label>
          <label className="field">
            <span>Minimum triage confidence</span>
            <div className="range-wrap">
              <input type="range" min={0} max={1} step={0.02} value={minConfidence} onChange={(e) => setMinConfidence(Number(e.target.value))} />
              <b className="mono">{Math.round(minConfidence * 100)}%</b>
            </div>
            <small>Recorded with each run for auditing; shown in the trace. Default 42%.</small>
          </label>
        </div>
        <button className="btn-link" onClick={resetDefaults}>
          <RotateCcw size={13} /> Restore default values
        </button>
      </section>

      <section className="panel page-panel">
        <div className="panel-head">
          <div>
            <p className="eyebrow">
              <Upload size={13} /> Data
            </p>
            <h2 className="page-title">Workspace</h2>
          </div>
          <span className="count-pill">{workspace.name}</span>
        </div>
        <p className="lede">
          Quietdesk ships with a fictional outdoor-gear shop, Fernway Outfitters. Everything is stored in this browser (localStorage): workspace, runs, approvals and
          memory. Export it, swap in your own JSON, or reset to the sample data at any time.
        </p>
        <dl className="stat-row">
          <div>
            <dt>Customers</dt>
            <dd>{workspace.customers.length}</dd>
          </div>
          <div>
            <dt>Orders</dt>
            <dd>{workspace.orders.length}</dd>
          </div>
          <div>
            <dt>Policy docs</dt>
            <dd>{workspace.policies.length}</dd>
          </div>
          <div>
            <dt>Tickets</dt>
            <dd>{workspace.tickets.length}</dd>
          </div>
        </dl>
        <div className="data-actions">
          <button className="btn btn-ghost" onClick={() => downloadFile("fernway-workspace.json", JSON.stringify(workspace, null, 2))}>
            <Download size={15} /> Export workspace JSON
          </button>
          <button className="btn btn-ghost" onClick={() => fileRef.current?.click()}>
            <Upload size={15} /> Import workspace JSON
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="visually-hidden"
            onChange={(e) => {
              handleFile(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
          <button className="btn btn-ghost btn-decline" onClick={onReset}>
            <RotateCcw size={15} /> Reset demo data
          </button>
        </div>
        {importMsg && <p className={importMsg.ok ? "form-msg is-ok" : "form-msg is-bad"}>{importMsg.text}</p>}
        <p className="fine-print">
          Resetting clears the workspace, every stored run, approvals, precedents and saved settings from this browser. Exported files never include anything from
          other sites.
        </p>
      </section>
    </div>
  );
}
