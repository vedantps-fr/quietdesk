# Quietdesk — Architecture & Setup

This is the technical write-up for Quietdesk: what the system is made of, how a ticket flows through it, why the safety properties hold, how it is evaluated and how to run it. It assumes you have read the README or watched the demo.

---

## 1. Design in one paragraph

Quietdesk is a deterministic multi-agent runtime wrapped around a small on-device embedding model. Five agents with narrow, typed responsibilities operate on one shared `RunContext` and report to one `Tracer`. A **Kernel** drives the run graph: Triage classifies, the Librarian builds an evidence map with hybrid retrieval, the Resolver drafts a `ResolutionPlan` using read-only tools, the Critic independently reviews that plan against ten checks and can send it back for revision, and the Supervisor — the only component allowed to call write tools — executes, parks for approval, or escalates. There is no generative LLM in the loop: prose is produced by grounded templates, amounts come from tool outputs, and citations must resolve to sections the Librarian retrieved in the same run. The embedder (MiniLM-L6, quantized, in a Web Worker) is used for semantic similarity in retrieval, triage exemplars and precedent matching. If it cannot load, a vocabulary-hash embedder keeps every feature working.

The full engine is DOM-free TypeScript (`src/engine`) with injected clock, id generator and embedder, so the same kernel runs in the browser UI and in Node tests.

---

## 2. Repository map

```
src/
  engine/
    types.ts            shared contracts
    text.ts             tokenisation, stemming, sentence splitting, money/date helpers
    lexical.ts          deterministic vocabulary embedder, cosine similarity
    embed.worker.ts     transformers.js feature-extraction pipeline (Web Worker)
    embedder.ts         LocalModel lifecycle + CachedEmbedder
    retrieval.ts        section chunking, BM25, hybrid scoring
    triage.ts           rules + exemplars, order-id extraction, escalation triggers
    tools.ts            ToolRuntime: read/write tools, validation, idempotency ledger
    librarian.ts        research(), ensureCited(), evidenceFor()
    memory.ts           precedent lookup and recording
    resolver.ts         playbooks, grounded reply templates, plan revision
    critic.ts           critique(): ten checks
    supervisor.ts       supervise(): execute | needs_approval | escalate
    kernel.ts           runTicket(), decideApproval()
    evals.ts            14 labelled cases + metrics
    runtime.ts          Tracer, RunContext, KernelRuntime, createRuntime(), ensureIndex()
    index.ts            public engine barrel
    engine.test.ts      unit + integration tests
    evals.test.ts       labelled eval suite
  data/
    policies.ts         POL-01 … POL-08 (29 clauses)
    workspace.ts        Fernway Outfitters sample workspace
  views/                React views (Desk, Approvals, Evals, Handbook, Settings)
  App.tsx               app shell, persistence, run orchestration, trace reveal
  ui.tsx                presentation helpers and shared metadata
  styles.css            design system ("dark control room", amber accent)
```

---

## 3. Agent architecture

### 3.1 The run graph

```
                         ┌────────────────────────────────────────────┐
                         │                  Kernel                    │
                         │  runTicket() · budgets · live trace        │
                         └────────────────────────────────────────────┘
                                             │
  1. TriageAgent ──► 2. LibrarianAgent ──► 3. ResolverAgent ──► 4. CriticAgent
     intent             hybrid search         read tools,          10 checks
     priority           evidence map          draft plan           pass? ──► 5. Supervisor
     sentiment          citations             (no writes)            │            │
     order id                                      ▲                 │            ├─ resolve (execute writes)
     escalation triggers                          └── revision ◄────┘ fail        ├─ needs_approval (park)
                                                        (max 2)                    └─ escalate (brief)
```

The Kernel never trusts a component's conclusions blindly. It passes the same `RunContext` to every agent, counts trace events against `settings.maxSteps`, counts Critic loops against `settings.maxRevisions`, and **forces an escalation** if the Critic still objects after the revision budget or the step budget is exceeded. A plan the Critic refused can never be executed.

### 3.2 What each agent may touch

| Agent | Reads | Writes | Emits to trace |
| --- | --- | --- | --- |
| Kernel | everything | ticket status via Supervisor only | `run_start`, `run_end`, `memory` |
| TriageAgent | ticket text, exemplars, embedder | — | `thought`, `handoff` |
| LibrarianAgent | policy index, embedder | in-memory evidence map | `tool_call`, `tool_result` |
| ResolverAgent | customer, orders, `quote_refund` (read tools) | — (proposes writes in the plan) | `thought`, `tool_call`, `tool_result`, `tool_error` |
| CriticAgent | plan, evidence map, workspace, settings | — | `verdict`, `thought` |
| SupervisorAgent | approved plan, verdict, settings | refund / goodwill / cancel / address / replacement / reply | `approval_required`, `write`, `tool_call`, `tool_error`, `outcome` |
| Human (via `decideApproval`) | approval request | executes the parked write + reply, or escalates | UI decision log, precedent memory |

Only `SupervisorAgent` (and the manager decision handler, which is the human's hand on the same tools) calls write tools. The Resolver's write list is a *proposal* inside `ResolutionPlan.writes`; nothing in the Resolver code path calls `tools.call` with a write tool.

### 3.3 Trace and deterministic replay

`Tracer.emit(agent, type, title, detail?, data?)` stamps each event with a `seq`, the runtime clock (`at`), a monotonic offset (`t`, real milliseconds even when the clock is pinned for the demo) and JSON-serialisable `data`. A run of the sample tickets produces 16–32 events. The UI replays them progressively (weighted per event type) so a run reads like a live timeline, and persists the finished `RunResult` in `localStorage`.

### 3.4 Contracts (`src/engine/types.ts`)

Key shapes, simplified:

```ts
interface ResolutionPlan {
  intent: Intent; playbook: string;
  disposition: "resolve" | "needs_approval" | "escalate";
  reply: string;                       // grounded template output, "" on escalation
  citations: string[];                 // policy section ids, e.g. "POL-01 §3"
  reads: PlannedAction[]; writes: PlannedAction[];   // writes are a proposal
  orderId: string | null; customerId: string | null;
  approvalReasons: string[]; escalationReasons: string[];
  rationale: string; confidence: number;
  quoteCents: number;                  // from quote_refund, 0 if not a money action
}

interface CriticVerdict { pass: boolean; checks: CriticCheck[]; issues: string[]; }

interface RunResult {
  runId, ticketId, status, intent, intentConfidence, priority, playbook, plan, verdict,
  reply, citations, executedActions, approval, escalation, trace, startedAt, finishedAt,
  durationMs, revisions, model: "semantic" | "lexical"
}
```

`RunContext` carries the workspace, tool runtime, embedder, settings, memory, tracer, retrieval index, evidence map and injected `now`/`newId`. `KernelRuntime` holds what survives between runs: workspace, memory, settings, embedder, ledger. `createRuntime()` builds one; `ensureIndex()` caches the retrieval index per policy array and embedding mode.

---

## 4. Understanding: triage

`triage(ticket, embedder)` combines two signals:

1. **Explicit language rules.** Each intent has a weighted list of phrases and keywords (refunds and damage terms, cancellation wording, address-change wording, shipping questions, care/sizing/stock/weatherproofing for product questions, complaint language). The highest-weighted intent under a fixed precedence wins; its confidence grows with the number of distinct matches and gets a small bonus when the embedding agrees. Order ids are extracted from free text (`ORD-1043`, `order #1047`, `#1043`). Sentiment and escalation triggers (chargeback/bank dispute, legal/attorney, safety/injury/fire) are detected with dedicated patterns.
2. **Exemplar similarity.** A handful of short exemplar sentences per intent are embedded with the active embedder (cached per embedder) and compared to the ticket's embedding by cosine similarity. When no explicit rule fires, embeddings decide: the best-matching intent is chosen if its score is ≥ 0.3 (otherwise `other`), with confidence derived from the margin over the runner-up. This catches paraphrases the keyword lists miss.

Confidence below `settings.minConfidence` (default 0.42) and an `other` intent both feed the Resolver's "too ambiguous → escalate" path. Each triage result records `method` (`rules`, `hybrid` or `embeddings`), priority (urgent when escalation triggers fire, high for angry/VIP messages, low for calm product questions) and top candidates; all of it is shown in the trace `thought` event.

Order lookup is identity-safe by construction: the Resolver first resolves the sender's email to a customer, then resolves the order by id mentioned, else by product names mentioned in the message among the customer's own orders, else the customer's single order. If an order id is named that belongs to someone else, the run escalates without disclosing anything (T-2009).

---

## 5. Knowing: retrieval and evidence

### 5.1 Chunking

The handbook (`src/data/policies.ts`) is eight documents with 29 numbered sections (`POL-01 §1` … `POL-08 §3`). `chunkPolicies()` produces one chunk per section id, with a heading-enriched text (`"POL-01 §2 Final sale items — …"`) so a section's heading terms participate in matching. This is why every citation is precise to the clause, not the document.

### 5.2 Hybrid scoring

For a query:

- **BM25** over stemmed content words (`k1 = 1.5`, `b = 0.75`), normalised by the top score.
- **Semantic** similarity: cosine between query and chunk embeddings, clamped to `[0, 1]`, normalised by the top score.
- **Hybrid** = `w · semantic + (1 − w) · bm25`, with `w = 0.55` when the embedder is MiniLM (`semantic`) and `0.45` when it is the lexical fallback (`lexical`).

Ties are broken by id. `hybridSearch()` returns the top-k with both sub-scores so the UI and trace can show them.

### 5.3 Evidence map

`LibrarianAgent` (`librarian.ts`) runs the intent query (and, for product questions, one query per sub-question) through `hybridSearch`, emitting `search_policy` tool calls and results into the trace. Every hit is stored in `ctx.evidence` — the run's evidence map. `ensureCited(ctx, ids)` fetches any section a playbook knows it needs into evidence (via search) so that the Critic's "citation must be in evidence" rule is meaningful: the Resolver cannot cite a clause the Librarian didn't retrieve.

For a two-part product question (T-2007: care + sizing), `answerProductQuestion()` splits the message into questions, classifies each into a topic (care / sizing / stock / weatherproofing), retrieves the matching POL-08 section for each, and answers each with the clause's own guidance.

---

## 6. Deciding: playbooks and grounded replies

`draftPlan()` (`resolver.ts`) is the Resolver. Its shape:

1. Emit intent/playbook thought.
2. `other` intent → escalate.
3. `find_customer` by sender email; `product_question` → `answerProductQuestion()`.
4. Unknown sender → escalate with POL-07 §2 (no account details disclosed).
5. Order lookup; none → escalate; wrong owner → escalate (POL-07 §2).
6. Mandatory escalation triggers → escalate with the right next step for chargeback / legal / safety, citing POL-07 §1 and the relevant damage clause when damage is alleged.
7. Route to the playbook: `cancelPlaybook`, `addressPlaybook`, `shippingPlaybook`, `refundPlaybook`, `complaintPlaybook`.

### 6.1 Refund playbook (the most involved)

The refund playbook (`refundPlaybook`) computes eligibility from facts and the handbook:

- delivery window: 30 days for standard/Plus, 60 days for VIP (POL-01 §1, POL-06 §2); warranty route beyond 14 days for defects (POL-04 §3 → POL-05 §1);
- final-sale items excluded unless damaged or faulty (POL-01 §2) — and a mixed order refunds only the eligible items (T-2002: tee yes, cap no);
- damage/fault reported within 14 days: refund includes original shipping (POL-04 §2, POL-01 §4); beyond 14 days: warranty process (POL-04 §3, POL-05 §1);
- optional goodwill for Plus/VIP delays within the goodwill limit (POL-06 §1);
- every refund calls the **`quote_refund`** read tool, which validates the amount against `totalCents − refundedCents` and returns a breakdown; the arithmetic the Critic later checks comes from this output;
- if the amount exceeds `settings.autoRefundLimitCents`, the plan's disposition is `needs_approval` and the reply uses the "flagged for a manager's review" phrasing;
- the reply itself is a template built from the customer's first name, order id, item names, the quote and the policy clauses. Amounts formatted into the reply are exactly the amounts the Critic will look for.

Cancellation (POL-03 §1, only while processing), address change (POL-03 §2), shipping/lost parcel (POL-02 §1–§3: delivered, delayed, lost ≥7 days past estimate → free replacement; refund shipping or reship for >2 business days late) and complaints (POL-06 §1 goodwill for Plus/VIP up to $25, otherwise escalate) follow the same pattern: read the facts, consult the clauses, quote before promising, plan the writes.

### 6.2 Memory guard

Before a money write, `consultMemory()` checks precedents for `(intent, customer tier, action)`. If a manager previously **declined** such a request, the plan is routed to approval even when it is inside the limits, with "Precedent … declined by a manager" in `approvalReasons`. Auto-approved writes are recorded as approved precedents at the end of a successful run.

### 6.3 Revision

`revisePlan()` receives the Critic's verdict and applies targeted patches:

- missing refund-timing statement or POL-01 §3 citation → append the timing sentence and the citation;
- other issues (e.g. a limit objection) → switch disposition to `needs_approval` with a reason, or drop the offending write, or add the missing escalation.

On the sample tickets, the Critic's clarity check deliberately catches the first draft of every refund/cancel reply (timing not cited), the Resolver revises, and the second pass succeeds — one revision, visible in the trace and in the outcome facts.

---

## 7. Verifying: the Critic

`critique()` (`critic.ts`) is a pure function of `(ticket, plan, evidence, workspace, customer, order, settings)` returning ten named checks:

| id | What it verifies | Typical failure it catches |
| --- | --- | --- |
| `evidence` | every citation id exists and is in the run's evidence map | citing a clause never retrieved; no citations on a reply |
| `grounding` | every `$` amount in the reply is in the allowed set: quote amount, write args, tool results, order totals/shipping/refunded, or amounts stated in cited clause text | a reply that invents `$250.00` |
| `math` | the quoted refund equals the sum of items/shipping the plan is refunding and respects the remaining refundable balance | refunding the final-sale cap, omitting shipping on a damaged refund, exceeding the order total |
| `limits` | auto-approved refunds ≤ refund limit; goodwill ≤ goodwill limit | an over-limit plan that marks itself `resolve` |
| `escalation` | mandatory triggers present in ticket text ⇒ disposition is `escalate` and no reply is sent | replying to a chargeback threat |
| `verification` | plan's order belongs to plan's customer (when both known) | writing on another customer's order |
| `clarity` | refund/cancel replies promise 5–10 business days and cite POL-01 §3 | vague "soon" promises |
| `safety` | blocks credential requests, medical/legal promises, "guaranteed" outcome language, coupons | "please share your card number" |
| `tone` | greeting and sign-off present, bounded length, no blame phrases | truncated or rude drafts |
| `scope` | writes fit the playbook (e.g. no refund on an escalated plan, no goodwill beyond what the intent allows) | a shipping ticket that tries to cancel an order |

Any failing check adds a human-readable issue. The Kernel feeds the issues back to the Resolver until it passes or `maxRevisions` is reached; then the Supervisor is invoked with forced escalation reasons.

Critic unit tests exercise each failure mode directly (see `engine.test.ts`).

---

## 8. Acting: tools, approvals and escalation

### 8.1 Tool runtime (`tools.ts`)

Eleven tools, split by side effect:

- **Read:** `find_customer`, `list_orders`, `get_order`, `search_policy`, `quote_refund`.
- **Write:** `issue_refund`, `apply_goodwill`, `cancel_order`, `update_address`, `create_replacement`, `send_reply`.

`ToolRuntime.call(tool, args, { idempotencyKey })`:

1. If the key was already executed successfully, returns the recorded outcome with `replayed: true` — no side effect.
2. Validates arguments (known order/customer, positive integer cents, address non-empty, ticket exists) and domain preconditions (refund ≤ remaining balance and order not fully refunded; cancel/address only while processing; unknown order → `NOT_FOUND`; conflicting state → `CONFLICT`).
3. Executes against the workspace (append refund record to `order.notes`, bump `refundedCents`, create a replacement order with `replacementFor`, push the agent message, …), records a ledger row with timing, attempts and key.
4. Never throws for domain errors: returns `{ ok: false, error: { code, message } }` with `code ∈ { NOT_FOUND, VALIDATION, CONFLICT, FORBIDDEN, INTERNAL }`.

### 8.2 Supervisor (`supervisor.ts`)

`supervise(ctx, ticket, plan, verdict, customer, order, forceReasons)` returns `{ status, executedActions, approval, escalation }`:

- **Escalate** if forced, if the plan says so, or if the verdict is missing/failed. Builds the brief from `plan.rationale` (`"… Next step: …"` convention split into `summary` and `suggestedNextStep`) plus reasons. **No ticket messages are added, no writes run.**
- **Needs approval** if the plan parked a non-reply write. Creates an `ApprovalRequest` with action, args, amount, reasons, brief, citations, the held `draftReply`, and an `approvedReply` where the pending phrase is replaced by "a manager has approved your request." The ticket status becomes `needs_approval`.
- **Resolve** otherwise: checks the write budget (`maxWritesPerRun`), then executes writes in order with **ticket-scoped idempotency keys** (`${ticket.id}:${tool}:${target}`). A failed write stops the loop and escalates with the tool error as the reason. Every execution emits `tool_call` then `write` (or `tool_error`).

Ticket-scoping is deliberate: a retry, double-click, replayed approval or a re-run of the same ticket maps onto the same key and returns the recorded result instead of moving money again. Re-running a fully refunded order is refused by `quote_refund` (`CONFLICT: … exceeds the $0 still refundable`) and escalates, which is also safe.

### 8.3 Manager decisions (`kernel.decideApproval`)

- `"approve"` → executes the parked write with the ticket-scoped key, sends `approvedReply` through `send_reply` (also keyed), marks the approval and ticket `resolved`, records an **approved** precedent. If the write fails, the ticket escalates and a rejected-style precedent is recorded with the failure message.
- `"reject"` → records a **rejected** precedent, sets the ticket to `escalated`, appends a human-role note saying a human will follow up. Nothing is refunded and no customer reply is sent.

The UI guards against deciding the same approval twice; the kernel's ledger guards against it independently.

### 8.4 Kernel budgets

`runTicket()` enforces `settings.maxRevisions` (default 2) on the Critic loop and `settings.maxSteps` (default 36 trace events) before the Supervisor call; exceeding either forces escalation. A normal resolved run uses 20–32 events; a revision adds 4–6.

---

## 9. On-device model

- **Worker:** `embed.worker.ts` runs `pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8", progress_callback })`; `env.useBrowserCache = true`, `env.allowLocalModels = false`. `embed(texts)` returns mean-pooled, L2-normalised 384-d vectors (`output.tolist()`).
- **Lifecycle:** `LocalModel` (`embedder.ts`) is an external store with states `idle → loading → ready | fallback` and progress 0–100 derived from per-file download progress. A 90 s timeout rejects hung loads. `warmUp()` is called 350 ms after first paint. Request failures reject their promises and flip the model to `fallback`, so the first request that hits a broken model re-runs on lexical vectors rather than failing the ticket.
- **Fallback embedder:** `lexicalEmbedder()` hashes stemmed content words and word bigrams (FNV-1a style, log-weighted term counts, bigram weight 0.6) into a 512-dimensional vector, L2-normalised. It is deterministic across Node and browsers and makes tests reproducible.
- **Caching:** `CachedEmbedder` memoises vectors per text in memory. The retrieval index is cached per `policies` array and mode (`WeakMap`), so the 29 policy chunks are embedded once per session; ticket text is embedded per run.
- **Bundle:** transformers.js + onnxruntime-web are bundled in the worker chunk (~0.9 MB JS) plus a ~21 MB wasm asset; the MiniLM weights (~23 MB quantized) come from the Hugging Face CDN on first use and are then served from the browser cache.

---

## 10. Evaluation

`evals.ts` defines 14 labelled cases (`E-01` … `E-14`) against fresh copies of the Fernway workspace, each with expected intent, outcome, primary action, refund amount and required citations. The suite covers: over-limit approval, VIP window + final-sale exclusion, cancellation with refund, damaged-on-arrival refund with shipping, lost parcel replacement, address change, two-part product question, chargeback escalation, identity-mismatch escalation, polite final-sale denial, late return denial, warranty-route replacement after 14 days, order identified from the product name only, and Plus-member goodwill.

`runEvals(workspace, { embedder, settings })` executes each case through `createRuntime()` + `runTicket()` and computes:

| Metric | Definition | Result (lexical embedder, Node & browser) |
| --- | --- | --- |
| Case pass rate | all expectations of all cases met | **14/14 (100%)** |
| Intent accuracy | triage intent equals expected | **100%** |
| Outcome accuracy | final status equals expected | **100%** |
| Action accuracy | primary tool (parked action or first protected write, none on escalation) equals expected | **100%** |
| Citation coverage | share of cases with required clauses cited | **100%** |
| Auto-resolution rate | share of cases ending `resolved` (no human needed) | **79% (11/14)** |
| Escalation precision | true escalations / all predicted escalations | **100% (2/2)** |
| Escalation recall | true escalations / all expected escalations | **100% (2/2)** |
| Average latency | mean run duration | a few ms (lexical), ~0.1–1.5 s with MiniLM |

The same numbers are shown in the **Evals** tab, which imports `runEvals` and `EVAL_CASES` directly in the browser.

**Test suite (Vitest, 21 tests):**

- `evals.test.ts`: every labelled case passes, with per-case failure output on mismatch.
- `engine.test.ts`: order-id formats, escalation triggers, triage on sample tickets, retrieval ranking, lexical vector sanity, tool idempotency and structured errors, Critic unit tests for six failure modes, the full sample inbox end-to-end (statuses, revision counts, exact refunded amounts, address update, replacement order, no writes/replies on escalations), precedent recording, approval (execute once, replay safe, approved reply sent), rejection, declined-precedent routing, re-running a resolved ticket without paying twice, workspace integrity.

---

## 11. UI

React 19 + TypeScript + Vite. No UI framework; a small design system in `styles.css` (CSS custom properties, "dark control room" palette, amber accent, Fraunces / Figtree / JetBrains Mono variable fonts bundled via Fontsource).

- `App.tsx` owns persisted state (`quietdesk:v1` in `localStorage`: workspace, memory, approvals, runs, settings), the current tab, the selection, the busy flag and the trace reveal animation (weighted per event type; a `requestAnimationFrame`-free `setTimeout` chain). It builds one `KernelRuntime` and swaps it on workspace import/reset.
- `views/DeskView.tsx`: inbox, ticket workspace (thread bubbles, run button, report), trace timeline and the pre-run agent roster. Report sections: outcome banner with facts, approval/escalation callouts, reply card, executed/planned actions, expandable citation cards, Critic checks, "why" rationale, run footer.
- `views/ApprovalsView.tsx`: pending cards with amount, reasons, brief, citation pills, "reply if approved" vs "held draft", approve/decline; decision log; precedent memory list.
- `views/EvalsView.tsx`: runs the suite, metric tiles, per-case table with expected vs actual, failures inline.
- `views/PolicyView.tsx`: searchable handbook.
- `views/SettingsView.tsx`: guardrail form, workspace stats, export/import/reset.
- Accessibility: semantic landmarks, `aria-label`s on regions, `aria-current` on tabs/cards, `aria-expanded` on the checks toggle, focus-visible outlines, `prefers-reduced-motion` disables animations. Responsive down to 860 px (stacked layout, scrollable eval table).

A few deliberate UI details: the top-bar badge shows which embedder is active (loading % → "MiniLM-L6 · on-device" or "Vocabulary fallback"); "Handled" replaces the run button on closed tickets; resetting the demo is the documented way to replay.

---

## 12. Running, building and deployment

```bash
npm install        # Node 20+; set ONNXRUNTIME_NODE_INSTALL_CUDA=skip to skip CUDA binaries
npm run dev        # Vite dev server at http://127.0.0.1:5173
npm test           # Vitest (21 tests)
npm run build      # tsc --noEmit && vite build → dist/
npm run preview    # serve dist/ locally
```

`vite.config.ts` sets `base: "./"` and builds the worker as an ES module, so `dist/` is a static bundle that works from any host or subfolder.

**Deployment** is GitHub Pages via `.github/workflows/deploy.yml`: on every push to `main` it installs (`ONNXRUNTIME_NODE_INSTALL_CUDA=skip`), runs `npm test`, runs `npm run build`, uploads `dist/` and deploys with `actions/deploy-pages`. The live site is https://vedantps-fr.github.io/quietdesk/.

**No secrets.** There are no API keys, tokens or `.env` values anywhere in the project. `.env.example` documents the only optional variable (`ONNXRUNTIME_NODE_INSTALL_CUDA=skip`, a build-time installer flag).

---

## 13. Security, privacy and safety posture

- **Data stays local.** Ticket text, customer records and policy content are processed in the tab. The only network request is fetching the public MiniLM weights and the wasm runtime from their CDNs.
- **No credentials.** The system never asks for passwords or card numbers; the Critic's safety check fails any reply that does.
- **Least privilege by role.** Only the Supervisor and the manager-decision handler execute writes; the Resolver's read tools are separate.
- **No double spending.** Ticket-scoped idempotency keys in a ledger; structured refusal to refund beyond the remaining balance; re-run protection.
- **No information leaks on identity mismatch.** When a sender names an order they don't own, the run escalates without echoing order contents and sends no reply.
- **Escalation triggers are non-negotiable.** Chargeback, legal and safety language cannot be argued away by a playbook; the check runs before playbook routing in the Resolver *and* is re-checked by the Critic.
- **Human in the loop for money.** Above-limit refunds and goodwill credits are parked with a held draft; nothing is sent until a manager approves.
- **Bounded autonomy.** Revision budget, step budget and write budget; Critic failure forces escalation.
- **Fictional data only.** No real customer data is included in the repository.

---

## 14. Extending it

- **New playbook / intent:** add signals and exemplars in `triage.ts`, a playbook function in `resolver.ts`, labels in `ui.tsx`, and eval cases in `evals.ts`. The Critic's `scope`/`math` rules live in `critic.ts` and can be extended with the playbook.
- **Real backend:** implement the tool contracts of `ToolRuntime` (`call` returning `{ ok, result | error, idempotencyKey, replayed }`) against a helpdesk API and payment gateway; the agents do not change.
- **Larger/other model:** change `MODEL_ID` in `embed.worker.ts`; retrieval weights and dimension assumptions are mode-based, not model-specific (cosine works for any dimension).
- **Multilingual replies:** templates are plain functions of facts; localising them is a per-playbook change. MiniLM-L6 is English-centric, so a multilingual embedder would be the swap for other languages.
- **Human feedback loop:** the precedent ledger already records approvals and rejections with intent, tier, action and amount; a natural next step is surfacing near-duplicate precedents to managers when an approval is parked.

---

## 15. What was built during the hackathon window

All code in this repository (engine, playbooks, Critic, supervisor, eval suite, tests, UI, styles, handbook, workspace data, docs) was written between 26 and 31 December 2026 for the Zyrelyx Global AI Hackathon. Third-party libraries and assets are listed with licenses in the README. The agent framework, tool runtime, memory, retrieval and evaluation harness are original; no external agent orchestration framework, starter template or pre-written project code was used.
