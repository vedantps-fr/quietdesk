# Zyrelyx Global AI Hackathon — Devpost submission copy

Status: **SUBMITTED to Zyrelyx Global AI Hackathon on 29 Dec 2026, 07:28 IST** (Devpost shows SUBMITTED; project `quietdesk-w5hve4`, id 1615181, submission 1370858, public at https://devpost.com/software/quietdesk-w5hve4). Confirmation banner: "Project submitted! Continue to edit your project until the hackathon deadline: December 31, 2026 at 10:15am EST." Still editable until the deadline. Source ZIP (`Quietdesk-Source.zip`, 2.1 MB) uploaded on the Additional info step; video URL set on Project details (MCP create_project had not persisted it to the project — fixed on the web).
Hackathon: Zyrelyx Global AI Hackathon (Devpost ID 32231, subdomain `zyrelyx-global-ai-hackathon`). Deadline 31 Dec 2026, 20:45 IST.
Draft page: https://devpost.com/software/quietdesk-w5hve4
Required by the host: working build + live deployment · source repo + architecture docs · technical walkthrough video · architecture & setup summary.

- Live app: https://vedantps-fr.github.io/quietdesk/
- Repo: https://github.com/vedantps-fr/quietdesk (public, MIT)
- Architecture & setup write-up: https://github.com/vedantps-fr/quietdesk/blob/main/docs/ARCHITECTURE.md
- Demo video: https://youtu.be/dDZko5pLd-o

---

## Name

Quietdesk

## Tagline (max 200 chars)

An on-device, multi-agent support desk that resolves tickets end-to-end, cites the policy behind every decision, verifies its own work, and knows when to ask a human.

## Built with

react, typescript, vite, transformers.js, onnxruntime-web, all-MiniLM-L6-v2, web worker, vitest, lucide-react, github pages

## Links

- https://github.com/vedantps-fr/quietdesk
- https://vedantps-fr.github.io/quietdesk/

## Video

https://youtu.be/dDZko5pLd-o

---

## Description (Devpost markdown)

**The support desk that shows its work.**

Support inboxes are full of tickets that are 90% routine and 10% landmines: a refund just over your limit, a final-sale item, a chargeback threat, someone asking about an order that isn't theirs. Quietdesk is an on-device, multi-agent support desk that clears the routine work end-to-end — and knows exactly when to stop and hand it to a person.

Open it in a browser tab and you get a shared inbox for a fictional outdoor-gear shop, Fernway Outfitters, with nine messy, realistic emails. Press **Run Quietdesk** (or **Clear the queue**) and five specialist agents go to work on every ticket, streaming their reasoning into a live agent trace:

- **TriageAgent** reads intent, priority, sentiment and order IDs. Explicit language rules fire first; embeddings against labelled exemplars decide what the rules miss.
- **LibrarianAgent** retrieves the policy clauses that apply with hybrid search — BM25 + MiniLM embeddings — over an 8-document, 29-clause handbook, and owns the evidence map for the run.
- **ResolverAgent** runs the playbook for the intent: it gathers customer, order and refund-quote facts with **read-only** tools and drafts a plan — the reply, the clauses it relies on, and the writes it *wants* to make. It cannot execute anything.
- **CriticAgent** reviews that plan against ten checks: evidence, grounding, math, limits, escalation, verification, clarity, safety, tone and scope. When something fails, the plan goes back to the Resolver with the specific objection (up to two revisions).
- **SupervisorAgent** is the only agent allowed to write. It executes the approved plan with idempotent write tools, or parks it for a manager, or escalates with a brief. Nothing a Critic refused can ever be executed.

### Why this is not a prompt wrapper

- **No language model writes the replies.** Support replies are deterministic, grounded templates assembled from verified order facts, `quote_refund` output and retrieved policy clauses. A small embedder (MiniLM-L6, quantized) runs in a Web Worker on the visitor's machine for *understanding* — retrieval ranking, intent exemplars, precedent matching — not for free-text generation. For money and policy, "sounds plausible" is a liability.
- **A second agent holds a veto.** The Resolver proposes writes; the Supervisor only executes a plan that carries a passing Critic verdict. Guardrails (refund limits, identity checks, mandatory escalation triggers, required disclosures) are enforced by the Resolver *and* re-checked by the Critic.
- **Tools are typed and idempotent.** Eleven tools (five read, six write) validate arguments and state, return structured error codes, and carry ticket-scoped idempotency keys, so a double-clicked approval, a replay or a re-run can never refund twice. A failed write stops the run and escalates.
- **The desk remembers.** Auto-approved actions become precedents. If a manager declines an approval, the next similar request goes to a human even when it is inside the limits.
- **It knows when to stop.** Refunds above $150, goodwill above $25, chargeback/legal/safety language, identity mismatches, unclear orders, failed writes and exhausted budgets all end in a human handoff with a written brief — no reply, no side effect.
- **It is evaluated like software.** 14 labelled tickets run through the same kernel in Node (Vitest, 21 tests) and in the browser's **Evals** tab: 14/14 pass — 100% intent, outcome, action and citation coverage, 100% escalation precision and recall, 79% auto-resolution.

### How we built it

- React 19 + TypeScript + Vite; plain CSS "dark control room" design system; Lucide icons; Fraunces, Figtree and JetBrains Mono via Fontsource.
- A DOM-free engine (`src/engine/`) with injected clock, ID generator and embedder, so the same kernel runs in the browser UI and in Node tests.
- Hybrid retrieval: section-aware policy chunks, BM25 (k1 = 1.5, b = 0.75) blended with cosine similarity over MiniLM embeddings (0.55 semantic / 0.45 lexical), with a deterministic 512-dimensional vocabulary-hash embedder as an offline fallback.
- On-device MiniLM (`Xenova/all-MiniLM-L6-v2`, q8) via transformers.js + onnxruntime-web inside a dedicated Web Worker, with download progress, a timeout and graceful fallback to the vocabulary embedder.
- Persistence in `localStorage`; the bundled workspace pins its clock so date-dependent policy logic stays stable. No backend, no accounts, no API keys; ticket text never leaves the tab.

### Challenges we ran into

- Making the Critic genuinely independent: every check is computed from the plan, the evidence map, the workspace and the settings — for example, every dollar amount in a reply must trace back to a quote, an order or a cited clause, and every citation must be a clause the Librarian retrieved in the same run.
- Keeping the embedder on-device without breaking first visits: weights are fetched once from Hugging Face, cached by the browser, and a broken or blocked model degrades to lexical vectors instead of failing the ticket.
- Designing safe writes: ticket-scoped idempotency keys, a write budget, structured tool errors, and a re-run policy that refuses to pay a closed ticket again.

### What we learned

- The valuable part of an agentic system is its restraint: knowing what it must not do — refund twice, reply to a chargeback threat, leak another customer's order — matters more than fluent prose.
- Making every rejection explainable ("Refund $189.00 is above the $150.00 auto-approval limit (POL-01 §5)") turns the Critic loop into the product's best demo.

### What's next

- Swap the simulated tool runtime for real helpdesk, payment and email adapters — the agents don't change.
- Surface near-duplicate precedents to managers when an approval is parked, and support a larger or multilingual embedder.

### Links

- **Live app:** https://vedantps-fr.github.io/quietdesk/
- **Source, setup and architecture write-up:** https://github.com/vedantps-fr/quietdesk (see `docs/ARCHITECTURE.md`)
- **Demo video:** https://youtu.be/dDZko5pLd-o

### Third-party components

React, React DOM, Vite, TypeScript and Vitest (MIT); Hugging Face Transformers.js (Apache-2.0) and ONNX Runtime Web (MIT); Xenova/all-MiniLM-L6-v2 (Apache-2.0); Lucide icons (ISC); Fraunces, Figtree and JetBrains Mono via Fontsource (OFL-1.1 / MIT). The agent framework, tool runtime, memory, retrieval, evaluation harness, UI, handbook and sample workspace were written from scratch during the Dec 1–31, 2026 build window. All company, customer, order and policy data is fictional.

---

## Submission checklist

- [x] Repo public + secret scan clean (tree + full history)
- [x] Live deployment verified in Firefox (MiniLM on-device, T-2001 parks for approval with 1 revision)
- [x] Demo video link live (YouTube)
- [x] Devpost project created (`create_project`, 29 Dec 2026 ~07:18 IST) → `quietdesk-w5hve4`, draft submission 1370858
- [x] Thumbnail (queue-cleared.png) + 6 gallery images uploaded
- [x] User go-ahead "submit" (29 Dec 2026 ~07:27 IST) → MCP `submit_project` refused (ZIP upload is web-only) → real-profile Firefox: uploaded `Quietdesk-Source.zip` on the Additional info step, saved Project overview, filled the missing video URL on Project details, ticked the Official Rules + Devpost ToS checkbox on the user's instruction, clicked **Submit project**
- [x] Verified: banner "Project submitted!", manage page shows **SUBMITTED**, public page https://devpost.com/software/quietdesk-w5hve4 shows "SUBMITTED TO Zyrelyx Global AI Hackathon", embedded YouTube video, story, built-with, repo + live links, gallery. `get_project`: state `published`, submitted_at 2026-12-28T20:58:48-05:00 (= 29 Dec 2026 07:28:48 IST).
- Video stayed **Unlisted** and Devpost accepted it.
