# Quietdesk

**The support desk that shows its work.** An on-device, multi-agent support desk that reads a ticket, retrieves the policy clauses that apply, drafts a grounded reply and a plan of action, has a second agent try to break that plan, and only then executes — or asks a manager, or escalates with a brief.

Built for the **Zyrelyx Global AI Hackathon** (Dec 2026). Everything runs in the browser: no server, no API keys, no ticket text leaving the machine.

![Quietdesk desk view — a VIP return resolved with citations and a live agent trace](docs/screenshots/desk-resolved.png)

- **Live app:** https://vedantps-fr.github.io/quietdesk/
- **Demo video:** https://youtu.be/dDZko5pLd-o (92 s walkthrough)
- **Devpost submission:** https://devpost.com/software/quietdesk-w5hve4 (Zyrelyx Global AI Hackathon)
- **Architecture & setup write-up:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

---

## What it does

A fictional outdoor-gear shop, **Fernway Outfitters**, has a shared inbox of nine messy, realistic customer emails: an over-the-budget return, a VIP asking to return a final-sale cap alongside an eligible tee, a damaged item, a lost parcel, a cancellation, an address change, a two-part product question, a chargeback threat and a refund request from someone who doesn't own the order.

Press **Run Quietdesk** on any ticket (or **Clear the queue**) and five specialist agents go to work:

| Agent | Job | Tools |
| --- | --- | --- |
| **TriageAgent** | Intent, priority, sentiment and order-id extraction. Rule signals first, then hybrid (embedding + exemplar) matching, with a confidence score. | `search_policy` (via Librarian) |
| **LibrarianAgent** | Hybrid retrieval over the policy handbook (BM25 + MiniLM embeddings) and owns the evidence map for the run. | `search_policy` |
| **ResolverAgent** | Runs the playbook for the intent: gathers customer, order and quote facts with **read-only** tools and drafts a plan — reply, citations, and the writes it *wants* to make. It cannot execute anything. | `find_customer`, `list_orders`, `get_order`, `quote_refund` |
| **CriticAgent** | Reviews the draft against ten checks (see below). If anything fails, it sends the plan back to the Resolver with the specific objection. | — |
| **SupervisorAgent** | The only agent allowed to write. It executes the Critic-approved plan once, or parks it for a manager, or escalates with a brief. | `issue_refund`, `apply_goodwill`, `cancel_order`, `update_address`, `create_replacement`, `send_reply` |

Every step is streamed into the **agent trace** on the right, so you can watch the desk think: each handoff, tool call, objection, revision and write is attributed to the agent that made it.

### Outcomes on the sample inbox

| Ticket | What happens | Why |
| --- | --- | --- |
| T-2001 · Return — Cascade Rain Shell | **Needs approval** | $189 is above the $150 auto-approval limit (POL-01 §5). The draft reply is held until a manager decides. |
| T-2002 · Returning a merino tee and a cap (VIP) | **Resolved** — $68 refunded | VIP extended window applies, but the final-sale cap is excluded (POL-01 §2, POL-06 §2). |
| T-2003 · Cancel ORD-1043 | **Resolved** — order cancelled, $128 refunded | Still processing, so it can be cancelled for a full refund (POL-03 §1). |
| T-2004 · Damaged trekking poles | **Resolved** — $128 refunded | Damaged on arrival: refund includes original shipping (POL-04 §2, POL-01 §4). |
| T-2005 · Where is my tent? | **Resolved** — free replacement created | Tracking silent 12 days past the 15 Dec estimate (POL-02 §3). |
| T-2006 · Change address on ORD-1051 | **Resolved** — address updated | Order still processing (POL-03 §2). |
| T-2007 · How do I wash my merino tee? + sizing | **Resolved** — grounded answer | Each question is retrieved and answered from the care and sizing clauses (POL-08 §1, §2). |
| T-2008 · Refund or I'm calling my bank | **Escalated** | Chargeback language is a mandatory human handoff (POL-07 §1). No reply, no write. |
| T-2009 · Refund for ORD-1042 | **Escalated** | Sender doesn't own the order; no details leak (POL-07 §2). |

On T-2001, T-2002, T-2003 and T-2004 the Critic deliberately rejects the first draft — the refund-timing clause isn't cited — and the Resolver revises it. That loop is the point, not a glitch: every refund you see has been through at least one objection.

![Clear the queue: the whole sample inbox handled, with one refund parked for a manager](docs/screenshots/queue-cleared.png)

![Escalation with a brief instead of a reply](docs/screenshots/desk-escalated.png)

## Why this is not a prompt wrapper

- **No generative model writes the prose.** Replies are assembled by deterministic, grounded templates from verified order facts, the quote_refund tool output and retrieved policy clauses. A small embedder (MiniLM-L6 via transformers.js) is used for *understanding* — retrieval ranking, intent exemplars and precedent matching — not for free-text generation. That is a deliberate design choice: support replies are a domain where "sounds plausible" is a liability, so the system's intelligence is in orchestration, retrieval, verification and restraint, not in fluent guessing.
- **A second agent holds a veto.** The Resolver cannot execute writes. The Supervisor only executes a plan that carries a passing Critic verdict, and the Critic re-checks the plan independently of the Resolver's logic.
- **Guardrails are enforced twice.** The Resolver plans within limits; the Critic rejects any plan that tries to auto-approve past them (over-limit refunds, reads on someone else's order, missing escalation triggers).
- **Idempotency by construction.** Writes carry ticket-scoped idempotency keys, so double-clicked approvals, replayed requests or retries can never refund twice. Tools return structured error codes (`NOT_FOUND`, `CONFLICT`, `VALIDATION`, `FORBIDDEN`) and a failed write stops the run and escalates.
- **It remembers decisions.** Every automatic refund or credit is recorded as an approved precedent. If a manager declines an approval, the next similar request (same intent, tier and action) is routed to a human instead of being auto-approved — and the trace says so.
- **It knows when to stop.** Refunds above $150, goodwill above $25, legal/chargeback/safety language, identity mismatches, unclear orders, failed writes, the revision budget and the step budget all end in a human handoff with a written brief, not in a confident wrong answer.
- **It is evaluated like software.** A labelled suite of 14 tickets runs through the same kernel in Node (Vitest) and in the browser (Evals tab): 14/14 pass, 100% intent / outcome / action / citation coverage, 100% escalation precision and recall.

## The ten Critic checks

| Check | Question it asks |
| --- | --- |
| **evidence** | Is every cited clause a section the Librarian actually retrieved this run? |
| **grounding** | Does every dollar amount in the reply trace back to a quote, an order or a cited clause? |
| **math** | Does the refund arithmetic match the `quote_refund` output, the order items and the policy (e.g. shipping only when damaged)? |
| **limits** | Is any auto-approved refund or goodwill credit within the configured limits? |
| **escalation** | Did mandatory triggers (chargeback, legal, safety) go to a human instead of a reply? |
| **verification** | Is the requester the owner of the order the plan touches? |
| **clarity** | For refunds and cancellations: is the 5–10 business-day expectation stated and cited to POL-01 §3? |
| **safety** | No credential requests, no medical/legal promises, no unsupported guarantees or coupons. |
| **tone** | Greeting, sign-off, no blame, readable length. |
| **scope** | Do the planned writes fit the intent's playbook and the facts on file? |

When a check fails, the Critic's objection goes back to the Resolver as a revision. After the revision budget (default 2) the Supervisor escalates rather than shipping a plan the Critic refused.

## The other tabs

| Tab | What it is for |
| --- | --- |
| **Desk** | The inbox, the ticket thread, the outcome report (reply, executed actions, expandable policy citations, Critic checks, "why") and the live agent trace. |
| **Approvals** | The manager queue. Approving executes the parked write once and sends the approved reply (the customer-facing wording changes from "I've flagged this for a manager's review" to "a manager has approved your request"). Declining leaves the order untouched, escalates the ticket and is remembered. |
| **Evals** | Runs the 14-case regression suite in your browser and shows pass rate, intent/outcome/action accuracy, citation coverage, auto-resolution rate, escalation precision/recall and latency. |
| **Handbook** | The 8 policy documents and 29 clauses the desk is grounded in, searchable. |
| **Settings** | Auto-refund limit, goodwill limit, Critic revision budget, step budget, write budget, and workspace export / import / reset. |

![Approvals queue with a held draft and the reply that will be sent if approved](docs/screenshots/approvals.png)

![Evals tab: 14 of 14 labelled cases pass](docs/screenshots/evals.png)

## On-device by design

- **Embeddings:** [`Xenova/all-MiniLM-L6-v2`](https://huggingface.co/Xenova/all-MiniLM-L6-v2) (quantized, ~23 MB) running through `@huggingface/transformers` in a dedicated Web Worker. Weights are fetched once from Hugging Face and cached by the browser; vectors are cached in memory.
- **Retrieval:** hybrid BM25 + cosine similarity over section-aware policy chunks (0.55 semantic / 0.45 lexical with MiniLM; lexical-only vectors otherwise).
- **Graceful fallback:** if the model can't load (offline first visit, blocked CDN, no WebAssembly), the desk keeps working with a deterministic vocabulary-hash embedder. The badge in the top bar shows which mode is active, and each run records the mode in its footer.
- **Persistence:** workspace, runs, approvals and precedents live in `localStorage`. Nothing is sent anywhere. There is no backend to leak.

## Quickstart

Requirements: Node 20+ (22 recommended) and npm.

```bash
npm install          # ONNXRUNTIME_NODE_INSTALL_CUDA=skip avoids an unused CUDA download
npm run dev          # http://127.0.0.1:5173
npm test             # 21 Vitest tests: engine, critic, approvals, idempotency, 14-case eval suite
npm run build        # type-check + production bundle in dist/
npm run preview      # serve the production build locally
```

No environment variables, API keys or accounts are needed. `.env.example` is intentionally empty of secrets.

**A five-minute tour**

1. On **Desk**, press **Run Quietdesk** on *Return request — Cascade Rain Shell* (T-2001). Watch the trace: Triage → Librarian → Resolver → Critic (objection on refund timing) → Resolver revision → Critic pass → Supervisor parks it for approval. Nothing has been refunded yet.
2. Open **Approvals**, read the brief and the two reply variants, and press **Approve & send refund**. The refund is executed once, the approved reply is sent, and both appear back on the ticket.
3. Back on **Desk**, run *Returning my merino tee and cap* (T-2002). Note that only the tee is refunded and the final-sale cap is excluded with a reason.
4. Run *Refund ORD-1046 or I'm calling my bank* (T-2008) and see Quietdesk refuse to reply and hand over a brief instead.
5. Open **Evals** and press **Run 14 cases**. Then try **Settings**: lower the auto-refund limit to $50, reset the demo workspace, and run T-2002 again — it now stops for approval because the limit is enforced in both the Resolver and the Critic.

To replay the demo from scratch at any time, use **Settings → Reset demo data**.

## Project structure

```
src/
  engine/              DOM-free agent runtime (also runs in Node)
    types.ts           shared contracts: tickets, plans, verdicts, traces, evals
    triage.ts          intent, priority, sentiment, order-id extraction
    retrieval.ts       chunking, BM25, hybrid search
    lexical.ts         deterministic vocabulary embedder + cosine
    embedder.ts        local MiniLM lifecycle (idle/loading/ready/fallback)
    embed.worker.ts    transformers.js feature-extraction in a Web Worker
    librarian.ts       policy research + evidence map
    tools.ts           tool runtime: validation, idempotency ledger, errors
    resolver.ts        playbooks, reply templates, plan revision
    critic.ts          the ten checks
    supervisor.ts      execution, approvals, escalations, briefs
    memory.ts          precedent memory
    kernel.ts          orchestration: runTicket() and decideApproval()
    evals.ts           14 labelled cases + metrics
    *.test.ts          21 Vitest tests
  data/
    policies.ts        Fernway Outfitters handbook (8 docs, 29 clauses)
    workspace.ts       fictional customers, orders, tickets
  views/               Desk, Approvals, Evals, Handbook, Settings
  App.tsx, ui.tsx, styles.css
docs/
  ARCHITECTURE.md      how it fits together, contracts, evals, limitations
  DEMO-VIDEO-SCRIPT.md shot-by-shot recording script
  screenshots/         images used in this README
```

## Testing

```bash
npm test
```

21 tests in two files:

- `src/engine/evals.test.ts` — runs the 14 labelled eval cases and asserts every expectation (intent, status, primary action, refund amount, required citations).
- `src/engine/engine.test.ts` — unit and integration coverage for triage, retrieval, the tool runtime (idempotency, structured errors), the Critic (over-limit refunds, unsupported amounts, credential requests, missing timing, unverified orders), the full sample inbox, precedent memory, the approval flow (including replay and decline-then-remember) and re-running a resolved ticket without paying twice.

The browser **Evals** tab re-runs the same suite in the browser with the deterministic vocabulary embedder, so the demo is reproducible. The live desk upgrades to MiniLM-L6 when it's available.

## Fictional data

Fernway Outfitters, its customers, orders, tickets and handbook are invented for this demo. The "desk clock" is pinned to 27 Dec 2026, 09:30 UTC for the bundled workspace so date-dependent policy logic (the 30-day window, the VIP 60-day window, the 7-day lost-parcel rule, warranty) stays stable over time. Import your own workspace JSON from Settings to use a real clock.

## Third-party components

| Component | License | Used for |
| --- | --- | --- |
| [React](https://react.dev) 19 + React DOM | MIT | UI |
| [Vite](https://vite.dev) 6, TypeScript 5.7, [Vitest](https://vitest.dev) 4 | MIT | build and tests |
| [Hugging Face Transformers.js](https://github.com/huggingface/transformers.js) + [ONNX Runtime Web](https://onnxruntime.ai) | Apache-2.0 / MIT | on-device MiniLM inference in a Web Worker |
| [`Xenova/all-MiniLM-L6-v2`](https://huggingface.co/Xenova/all-MiniLM-L6-v2) | Apache-2.0 (model card) | sentence embeddings, downloaded once and cached by the browser |
| [Lucide](https://lucide.dev) icons (`lucide-react`) | ISC | icons |
| [Fontsource](https://fontsource.org) variable fonts: Fraunces, Figtree, JetBrains Mono | OFL-1.1 / MIT | bundled typefaces |

All application code, policy content, workspace data, templates, playbooks, Critic checks and tests were written from scratch during the hackathon submission window (December 2026). No starter template or third-party agent framework was used.

## Limitations, honestly

- The world is simulated: tools mutate an in-memory/localStorage workspace rather than calling a real helpdesk, payment processor or email provider. The tool contracts (validation, idempotency, structured errors, side-effect split) are the seam where a real backend would plug in.
- Replies are template-based on purpose. They are consistent and grounded, at the cost of sounding less fluid than a generative model would.
- Triage and retrieval are tuned on a small fictional handbook and a 14-case suite; that is enough to demonstrate the loop and its failure modes, not a claim of production accuracy.
- MiniLM weights are fetched from Hugging Face on first load. Offline first visits fall back to the vocabulary embedder until the weights can be cached.

## License

MIT — see [LICENSE](LICENSE).
