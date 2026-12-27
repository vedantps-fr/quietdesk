import { useState } from "react";
import { CheckCircle2, FlaskConical, Loader2, Play, XCircle } from "lucide-react";
import type { EvalReport } from "../engine/types";
import { EVAL_CASES, runEvals } from "../engine/evals";
import { lexicalEmbedder } from "../engine/lexical";
import { seedWorkspace } from "../data/workspace";
import { STATUS_META, classNames, pct } from "../ui";

const METRICS: Array<{ key: keyof Pick<EvalReport, "passRate" | "intentAccuracy" | "outcomeAccuracy" | "actionAccuracy" | "citationCoverage" | "autoResolutionRate" | "escalationPrecision" | "escalationRecall">; label: string; hint: string }> = [
  { key: "passRate", label: "Case pass rate", hint: "All expectations met" },
  { key: "intentAccuracy", label: "Intent accuracy", hint: "Correct playbook" },
  { key: "outcomeAccuracy", label: "Outcome accuracy", hint: "Resolved / approval / escalated" },
  { key: "actionAccuracy", label: "Action accuracy", hint: "Right primary tool" },
  { key: "citationCoverage", label: "Citation coverage", hint: "Required clauses cited" },
  { key: "autoResolutionRate", label: "Auto-resolution", hint: "Handled without a human" },
  { key: "escalationPrecision", label: "Escalation precision", hint: "Escalated only when needed" },
  { key: "escalationRecall", label: "Escalation recall", hint: "Needed escalations caught" },
];

export default function EvalsView() {
  const [report, setReport] = useState<EvalReport | null>(null);
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    setReport(null);
    // Let the button paint its loading state before the synchronous-ish suite runs.
    await new Promise((r) => setTimeout(r, 40));
    try {
      const rep = await runEvals(seedWorkspace(), { embedder: lexicalEmbedder() });
      setReport(rep);
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="panel page-panel evals-panel">
      <div className="panel-head">
        <div>
          <p className="eyebrow">
            <FlaskConical size={13} /> Regression suite
          </p>
          <h2 className="page-title">Evals</h2>
        </div>
        <button className="btn btn-amber" onClick={run} disabled={running}>
          {running ? <Loader2 size={15} className="spin" /> : <Play size={15} />}
          {running ? "Running 14 cases\u2026" : report ? "Run again" : `Run ${EVAL_CASES.length} cases`}
        </button>
      </div>
      <p className="lede">
        {EVAL_CASES.length} labelled tickets covering refunds, final-sale rules, the VIP window, damaged items, warranty, lost parcels, cancellations, address changes,
        product questions, goodwill, chargeback threats and identity mismatches. Each case runs on a fresh copy of the Fernway workspace, so no case can influence
        another. The suite uses the deterministic vocabulary embedder for reproducible results; the live desk upgrades to MiniLM-L6 when it&rsquo;s available.
      </p>

      {!report && !running && (
        <div className="empty-card">
          <FlaskConical size={18} />
          <div>
            <h4>The suite runs entirely in your browser</h4>
            <p>No network, no API keys, no fixtures outside this bundle. Press Run and every case executes through the same kernel the desk uses.</p>
          </div>
        </div>
      )}

      {report && (
        <>
          <div className="metric-grid">
            {METRICS.map((m) => {
              const value = report[m.key];
              const good = value >= 0.9;
              return (
                <div key={m.key} className={classNames("metric", good ? "is-good" : value >= 0.75 ? "is-ok" : "is-bad")}>
                  <span className="metric-label">{m.label}</span>
                  <b className="metric-value">{pct(value)}</b>
                  <span className="metric-hint">{m.hint}</span>
                </div>
              );
            })}
            <div className="metric is-neutral">
              <span className="metric-label">Average latency</span>
              <b className="metric-value">{Math.round(report.avgLatencyMs)} ms</b>
              <span className="metric-hint">Per ticket, in-browser</span>
            </div>
          </div>

          <div className="eval-summary">
            <CheckCircle2 size={16} /> <b>{report.passed}</b> of <b>{report.total}</b> cases pass. Resolution rate {pct(report.autoResolutionRate)}.
          </div>

          <div className="eval-table" role="table" aria-label="Eval cases">
            <div className="eval-row eval-head" role="row">
              <span>Case</span>
              <span>Expected</span>
              <span>Actual</span>
              <span>Intent</span>
              <span>Cites</span>
              <span>Rev</span>
              <span>Result</span>
            </div>
            {report.cases.map((r) => {
              const c = EVAL_CASES.find((x) => x.id === r.id)!;
              return (
                <div key={r.id} className={classNames("eval-row", r.pass ? "is-pass" : "is-fail")} role="row">
                  <div className="eval-case">
                    <span className="mono eval-id">{r.id}</span>
                    <div>
                      <b>{r.name}</b>
                      {r.failures.length > 0 && <p className="eval-fail">{r.failures.join(" \u00b7 ")}</p>}
                    </div>
                  </div>
                  <div>
                    <span className="tag tag-ghost">{STATUS_META[c.expected.status].label}</span>
                    {c.expected.primaryAction && <span className="eval-sub mono">{c.expected.primaryAction}</span>}
                  </div>
                  <div>
                    <span className={`tag tone-${STATUS_META[r.status].tone}`}>{STATUS_META[r.status].label}</span>
                  </div>
                  <div className="mono eval-cell">{r.intent}</div>
                  <div className="mono eval-cell">{r.citations.length} cited</div>
                  <div className="mono eval-cell">{r.revisionCount}</div>
                  <div>
                    {r.pass ? (
                      <span className="eval-result is-pass">
                        <CheckCircle2 size={15} /> Pass
                      </span>
                    ) : (
                      <span className="eval-result is-fail">
                        <XCircle size={15} /> Fail
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
