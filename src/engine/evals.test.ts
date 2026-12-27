import { describe, expect, it } from "vitest";
import { runEvals } from "./evals";
import { seedWorkspace } from "../data/workspace";
import { lexicalEmbedder } from "./lexical";

describe("eval suite", () => {
  it("passes every labelled case", async () => {
    const report = await runEvals(seedWorkspace(), { embedder: lexicalEmbedder() });
    for (const c of report.cases) {
      if (!c.pass) console.log(c.id, c.name, "=>", c.failures.join(" | "), "| cites:", c.citations.join(","), "| actions:", c.actions.join(","));
    }
    console.log(
      JSON.stringify({
        total: report.total,
        passed: report.passed,
        intentAccuracy: report.intentAccuracy,
        outcomeAccuracy: report.outcomeAccuracy,
        actionAccuracy: report.actionAccuracy,
        citationCoverage: report.citationCoverage,
        autoResolutionRate: report.autoResolutionRate,
        escalationPrecision: report.escalationPrecision,
        escalationRecall: report.escalationRecall,
      }),
    );
    expect(report.passed).toBe(report.total);
  }, 120000);
});
