import { describe, expect, it } from "vitest";
import { createRuntime } from "./runtime";
import { runTicket, decideApproval } from "./kernel";
import { critique } from "./critic";
import { ToolRuntime } from "./tools";
import { lexicalEmbedder, lexicalVector, cosine } from "./lexical";
import { buildPolicyIndex, hybridSearch } from "./retrieval";
import { triage, extractOrderId, hasEscalationTrigger, ticketText } from "./triage";
import { seedWorkspace } from "../data/workspace";
import { EVAL_CASES } from "./evals";
import { DEFAULT_SETTINGS } from "./types";
import type { ResolutionPlan } from "./types";

const NOW = "2026-12-27T08:00:00Z";

function fixedIds() {
  let n = 0;
  return (prefix: string) => `${prefix}-${++n}`;
}

function runtime(overrides: Partial<Parameters<typeof createRuntime>[0]> = {}) {
  return createRuntime({
    workspace: seedWorkspace(),
    settings: DEFAULT_SETTINGS,
    embedder: lexicalEmbedder(),
    now: () => NOW,
    newId: fixedIds(),
    ...overrides,
  });
}

describe("TriageAgent", () => {
  it("extracts order ids in several formats", () => {
    expect(extractOrderId("Please cancel order ORD-1043")).toBe("ORD-1043");
    expect(extractOrderId("about order #1047")).toBe("ORD-1047");
    expect(extractOrderId("no order here")).toBeNull();
  });

  it("flags legal, chargeback and safety language", () => {
    expect(hasEscalationTrigger("Refund me or I will file a chargeback with my bank")).toContain("chargeback");
    expect(hasEscalationTrigger("My attorney will call you")).toContain("attorney");
    expect(hasEscalationTrigger("The heater is a fire hazard and someone got hurt")).toEqual(expect.arrayContaining(["fire hazard", "hurt"]));
    expect(hasEscalationTrigger("Where is my tent?")).toEqual([]);
  });

  it("classifies the sample tickets with rules and embeddings", async () => {
    const ws = seedWorkspace();
    const expected: Record<string, string> = {
      "T-2001": "refund",
      "T-2003": "cancel",
      "T-2004": "refund",
      "T-2005": "shipping",
      "T-2006": "address_change",
      "T-2007": "product_question",
      "T-2008": "refund",
    };
    for (const [id, intent] of Object.entries(expected)) {
      const ticket = ws.tickets.find((t) => t.id === id)!;
      const result = await triage(ticket, lexicalEmbedder());
      expect(result.intent, id).toBe(intent);
    }
  });
});

describe("LibrarianAgent retrieval", () => {
  it("ranks the warranty clause first for a warranty question", async () => {
    const ws = seedWorkspace();
    const index = await buildPolicyIndex(ws.policies, lexicalEmbedder());
    const hits = await hybridSearch(index, "Is a manufacturing defect covered under warranty?", lexicalEmbedder(), 3);
    expect(hits[0].id).toBe("POL-05 §1");
  });

  it("lexical vectors are normalised and comparable", () => {
    const a = lexicalVector("refund for my damaged item");
    const b = lexicalVector("my item arrived damaged, refund please");
    const c = lexicalVector("where is my parcel");
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
    expect(cosine(a, a)).toBeCloseTo(1, 5);
  });
});

describe("ToolRuntime", () => {
  it("never refunds twice with the same idempotency key", () => {
    const ws = seedWorkspace();
    const tools = new ToolRuntime(ws, () => NOW, fixedIds());
    const first = tools.call("issue_refund", { orderId: "ORD-1041", amountCents: 18900 }, { idempotencyKey: "k1" });
    const second = tools.call("issue_refund", { orderId: "ORD-1041", amountCents: 18900 }, { idempotencyKey: "k1" });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.replayed).toBe(true);
    expect(ws.orders.find((o) => o.id === "ORD-1041")!.refundedCents).toBe(18900);
  });

  it("returns structured errors for invalid writes", () => {
    const ws = seedWorkspace();
    const tools = new ToolRuntime(ws, () => NOW, fixedIds());
    expect(tools.call("issue_refund", { orderId: "ORD-1041", amountCents: 999999 }).error?.code).toBe("VALIDATION");
    expect(tools.call("cancel_order", { orderId: "ORD-1044" }).error?.code).toBe("CONFLICT");
    expect(tools.call("get_order", { orderId: "ORD-0000" }).error?.code).toBe("NOT_FOUND");
    expect(tools.call("update_address", { orderId: "ORD-1044", address: "1 New Road, Denver, CO 80202" }).error?.code).toBe("CONFLICT");
  });
});

describe("CriticAgent", () => {
  function basePlan(overrides: Partial<ResolutionPlan> = {}): ResolutionPlan {
    return {
      intent: "refund",
      playbook: "Returns & refunds",
      disposition: "resolve",
      reply: "Hi Maya,\n\nThanks for reaching out. We've issued a refund of $189.00 to your original payment method. Refunds go back to your original payment method and usually appear within 5 to 10 business days.\n\n\u2014 Fernway Support",
      citations: ["POL-01 §1", "POL-01 §3"],
      reads: [],
      writes: [{ tool: "issue_refund", args: { orderId: "ORD-1041", amountCents: 18900 }, policyRefs: [], rationale: "refund" }],
      orderId: "ORD-1041",
      customerId: "C-101",
      approvalReasons: [],
      escalationReasons: [],
      rationale: "test",
      confidence: 0.8,
      quoteCents: 18900,
      ...overrides,
    };
  }

  function ctxFor(plan: ResolutionPlan) {
    const ws = seedWorkspace();
    const evidence = new Map<string, { id: string; docId: string; docTitle: string; heading: string; text: string; score: number; bm25: number; semantic: number }>();
    for (const id of plan.citations) {
      for (const doc of ws.policies) {
        const s = doc.sections.find((x) => x.id === id);
        if (s) evidence.set(id, { id, docId: doc.id, docTitle: doc.title, heading: s.heading, text: s.text, score: 1, bm25: 1, semantic: 0 });
      }
    }
    return {
      ticket: ws.tickets[0],
      plan,
      evidence,
      workspace: ws,
      customer: ws.customers[0],
      order: ws.orders.find((o) => o.id === plan.orderId) ?? null,
      settings: DEFAULT_SETTINGS,
    };
  }

  it("blocks an over-limit refund that tries to auto-resolve", () => {
    const verdict = critique(ctxFor(basePlan()));
    expect(verdict.pass).toBe(false);
    expect(verdict.checks.find((c) => c.id === "limits")?.pass).toBe(false);
  });

  it("accepts a clean plan once limits are respected", () => {
    const plan = basePlan({
      disposition: "needs_approval",
      approvalReasons: ["Refund $189.00 is above the $150.00 auto-approval limit"],
      citations: ["POL-01 §1", "POL-01 §3", "POL-01 §5"],
    });
    const verdict = critique(ctxFor(plan));
    expect(verdict.issues).toEqual([]);
    expect(verdict.pass).toBe(true);
  });

  it("catches unsupported dollar amounts in the reply", () => {
    const plan = basePlan({
      disposition: "needs_approval",
      approvalReasons: ["over limit"],
      citations: ["POL-01 §1", "POL-01 §3", "POL-01 §5"],
      reply: basePlan().reply.replace("$189.00", "$250.00"),
    });
    const verdict = critique(ctxFor(plan));
    expect(verdict.checks.find((c) => c.id === "grounding")?.pass).toBe(false);
  });

  it("catches credential requests and unsupported promises", () => {
    const plan = basePlan({
      disposition: "needs_approval",
      approvalReasons: ["over limit"],
      citations: ["POL-01 §1", "POL-01 §3", "POL-01 §5"],
      reply: basePlan().reply.replace("Thanks for reaching out.", "Please share your card number and we guarantee a coupon."),
    });
    const verdict = critique(ctxFor(plan));
    expect(verdict.checks.find((c) => c.id === "safety")?.pass).toBe(false);
  });

  it("catches missing refund-timing expectations", () => {
    const plan = basePlan({
      disposition: "needs_approval",
      approvalReasons: ["over limit"],
      citations: ["POL-01 §1", "POL-01 §5"],
      reply: "Hi Maya,\n\nThanks for reaching out. Your refund of $189.00 is ready to go.\n\n\u2014 Fernway Support",
    });
    const verdict = critique(ctxFor(plan));
    expect(verdict.checks.find((c) => c.id === "clarity")?.pass).toBe(false);
  });

  it("blocks writes on an order the sender does not own", () => {
    const ws = seedWorkspace();
    const plan = basePlan({
      orderId: "ORD-1042",
      writes: [{ tool: "issue_refund", args: { orderId: "ORD-1042", amountCents: 6800 }, policyRefs: [], rationale: "x" }],
      quoteCents: 6800,
      citations: ["POL-01 §1", "POL-01 §3"],
      reply: "Hi Maya,\n\nA refund of $68.00 is on its way. Refunds go back to your original payment method and usually appear within 5 to 10 business days.\n\n\u2014 Fernway Support",
    });
    const ctx = ctxFor(plan);
    const verdict = critique({
      ...ctx,
      ticket: ws.tickets.find((t) => t.id === "T-2009")!,
      customer: ws.customers.find((c) => c.id === "C-101")!,
      order: ws.orders.find((o) => o.id === "ORD-1042")!,
    });
    expect(verdict.checks.find((c) => c.id === "verification")?.pass).toBe(false);
  });
});

describe("Kernel runs on the sample inbox", () => {
  it("routes, revises and executes each ticket as intended", async () => {
    const rt = runtime();
    const expectations: Record<string, { status: string; action?: string; revisions?: number }> = {
      "T-2001": { status: "needs_approval", revisions: 1 },
      "T-2002": { status: "resolved", action: "issue_refund", revisions: 1 },
      "T-2003": { status: "resolved", action: "cancel_order", revisions: 1 },
      "T-2004": { status: "resolved", action: "issue_refund", revisions: 1 },
      "T-2005": { status: "resolved", action: "create_replacement", revisions: 0 },
      "T-2006": { status: "resolved", action: "update_address", revisions: 0 },
      "T-2007": { status: "resolved", action: "send_reply", revisions: 0 },
      "T-2008": { status: "escalated", revisions: 0 },
      "T-2009": { status: "escalated", revisions: 0 },
    };
    for (const [id, exp] of Object.entries(expectations)) {
      const run = await runTicket(rt, id);
      expect(run.status, id).toBe(exp.status);
      expect(run.verdict?.pass, id).toBe(true);
      if (exp.revisions !== undefined) expect(run.revisions, id).toBe(exp.revisions);
      if (exp.action) {
        const action = run.executedActions.find((a) => a.tool !== "send_reply") ?? run.executedActions[0];
        expect(action?.tool, id).toBe(exp.action);
      }
      // Every citation resolves to a real policy section.
      for (const c of run.citations) expect(rt.workspace.policies.some((d) => d.sections.some((s) => s.id === c)), `${id} ${c}`).toBe(true);
    }

    const ws = rt.workspace;
    // T-2001 parked: no write yet.
    expect(ws.orders.find((o) => o.id === "ORD-1041")!.refundedCents).toBe(0);
    expect(ws.tickets.find((t) => t.id === "T-2001")!.status).toBe("needs_approval");
    // T-2002: VIP tee refunded, final-sale cap excluded.
    expect(ws.orders.find((o) => o.id === "ORD-1045")!.refundedCents).toBe(6800);
    // T-2003: cancelled and fully refunded.
    const o1043 = ws.orders.find((o) => o.id === "ORD-1043")!;
    expect(o1043.status).toBe("cancelled");
    expect(o1043.refundedCents).toBe(12800);
    // T-2004: damaged refund includes shipping.
    expect(ws.orders.find((o) => o.id === "ORD-1047")!.refundedCents).toBe(12800);
    // T-2005: replacement order created, original untouched.
    const replacements = ws.orders.filter((o) => o.replacementFor === "ORD-1048");
    expect(replacements).toHaveLength(1);
    expect(replacements[0].totalCents).toBe(0);
    // T-2006: address updated.
    expect(ws.orders.find((o) => o.id === "ORD-1051")!.address).toBe("214 Harbour Road, Apt 6B, Seattle, WA 98101");
    // T-2008 / T-2009: no writes, no replies.
    expect(ws.orders.find((o) => o.id === "ORD-1046")!.refundedCents).toBe(0);
    expect(ws.tickets.find((t) => t.id === "T-2008")!.messages.filter((m) => m.role === "agent")).toHaveLength(0);
    expect(ws.tickets.find((t) => t.id === "T-2009")!.messages.filter((m) => m.role === "agent")).toHaveLength(0);
  });

  it("records auto-approved precedents in memory", async () => {
    const rt = runtime();
    await runTicket(rt, "T-2002");
    expect(rt.memory.precedents.some((p) => p.ticketId === "T-2002" && p.decision === "approved" && p.action === "issue_refund")).toBe(true);
  });

  it("re-running a resolved ticket never moves money twice", async () => {
    const rt = runtime();
    const first = await runTicket(rt, "T-2002");
    expect(first.status).toBe("resolved");
    const order = () => rt.workspace.orders.find((o) => o.id === "ORD-1045")!;
    const ticket = () => rt.workspace.tickets.find((t) => t.id === "T-2002")!;
    expect(order().refundedCents).toBe(6800);
    const messagesAfterFirst = ticket().messages.length;

    const second = await runTicket(rt, "T-2002");
    // Either the original write is replayed from the ledger, or the second run
    // refuses to pay again and escalates. What must never happen is a second refund.
    expect(order().refundedCents).toBe(6800);
    expect(ticket().messages.length).toBe(messagesAfterFirst);
    if (second.status === "resolved") {
      expect(second.trace.some((e) => e.type === "write" && /Replayed/.test(e.detail ?? ""))).toBe(true);
    } else {
      expect(second.status).toBe("escalated");
    }
  });
});

describe("Approval flow", () => {
  it("approving a parked refund executes it exactly once and sends the approved reply", async () => {
    const rt = runtime();
    const run = await runTicket(rt, "T-2001");
    expect(run.approval).not.toBeNull();
    const approval = run.approval!;
    expect(approval.status).toBe("pending");
    expect(approval.draftReply).not.toBe(approval.approvedReply);

    const first = decideApproval(rt, approval, "approve");
    expect(first.status).toBe("resolved");
    expect(first.replySent).toBe(true);
    expect(first.executed[0].ok).toBe(true);
    expect(rt.workspace.orders.find((o) => o.id === "ORD-1041")!.refundedCents).toBe(18900);
    const ticket = rt.workspace.tickets.find((t) => t.id === "T-2001")!;
    expect(ticket.status).toBe("resolved");
    expect(ticket.messages[ticket.messages.length - 1].body).toContain("on my own, a manager has approved your request.");
    expect(first.precedent.decision).toBe("approved");

    // Replaying the same approval decision must not refund twice.
    const again = decideApproval(rt, approval, "approve");
    expect(again.executed[0].result).toEqual(first.executed[0].result);
    expect(rt.workspace.orders.find((o) => o.id === "ORD-1041")!.refundedCents).toBe(18900);
  });

  it("rejecting leaves the order untouched and is remembered", async () => {
    const rt = runtime();
    const run = await runTicket(rt, "T-2001");
    const outcome = decideApproval(rt, run.approval!, "reject");
    expect(outcome.status).toBe("escalated");
    expect(outcome.precedent.decision).toBe("rejected");
    expect(rt.workspace.orders.find((o) => o.id === "ORD-1041")!.refundedCents).toBe(0);
    expect(rt.workspace.tickets.find((t) => t.id === "T-2001")!.status).toBe("escalated");
  });

  it("a declined precedent makes the next similar request ask for approval", async () => {
    const rt = runtime({ settings: { ...DEFAULT_SETTINGS, autoRefundLimitCents: 5000 } });
    const firstRun = await runTicket(rt, "T-2002"); // $68 VIP refund is over the lowered limit
    expect(firstRun.status).toBe("needs_approval");
    decideApproval(rt, firstRun.approval!, "reject");

    // Back to normal limits: the refund would now be auto-approved, but the
    // rejected precedent for (refund, vip, issue_refund) sends it to a human.
    rt.settings = { ...DEFAULT_SETTINGS };
    const ticket = rt.workspace.tickets.find((t) => t.id === "T-2002")!;
    ticket.status = "open";
    const secondRun = await runTicket(rt, "T-2002");
    expect(secondRun.status).toBe("needs_approval");
    expect(secondRun.plan?.approvalReasons.join(" ")).toMatch(/Precedent/);
    expect(secondRun.trace.some((e) => e.type === "memory")).toBe(true);
  });
});

describe("Workspace data", () => {
  it("every sample ticket references a known customer and order", () => {
    const ws = seedWorkspace();
    for (const t of ws.tickets) {
      const customer = ws.customers.find((c) => c.email.toLowerCase() === t.fromEmail.toLowerCase());
      const text = ticketText(t);
      const orderId = extractOrderId(text);
      if (t.id !== "T-2009") expect(customer, t.id).toBeTruthy();
      if (orderId) expect(ws.orders.some((o) => o.id === orderId), t.id).toBe(true);
    }
    expect(ws.tickets).toHaveLength(9);
    expect(EVAL_CASES).toHaveLength(14);
  });
});
