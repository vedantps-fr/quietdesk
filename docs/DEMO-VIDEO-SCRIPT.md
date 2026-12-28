# Quietdesk — Demo Video Script

**Target length:** 3:00–3:30 · **Format:** screen recording, 1080p or 1440p, browser at 100% zoom · **Voice:** your own voice-over (or captions)

**Before you hit record**

- [ ] Open the app: run `npm run build` once, then `npm run preview` and open http://127.0.0.1:4173/ (the production build; the live URL https://vedantps-fr.github.io/quietdesk/ serves the same thing once it is published)
- [ ] Use a clean browser window with no other tabs or bookmarks visible. Close notifications.
- [ ] Hard-refresh once (Ctrl+F5) and wait until the top-right badge says **MiniLM-L6 · on-device** (first load downloads ~23 MB, then it's cached).
- [ ] Go to **Settings → Reset demo data** so the inbox has 9 open tickets and no runs, approvals or precedents. Click **Desk**.
- [ ] Do one dry run of each step below so the screens are warm in the back/forward history (then reset again).
- [ ] Record with audio on. Speak a little slower than feels natural. Pause 1–2 s after each click so the viewer can read.

**Files to deliver:** `Quietdesk-Demo-Video-Script.pdf` (this script, for you) · `quietdesk-demo.mp4` (upload to YouTube as *Unlisted* or Vimeo, link it on Devpost).

---

## 0:00 – 0:20 · The hook

**Screen:** the Desk view, untouched. Inbox on the left, the first ticket open in the middle, the agent roster on the right.

**Say:**

> Support inboxes are full of tickets that are 90% routine and 10% landmines: a refund just over your limit, a final-sale item, a chargeback threat, someone asking about an order that isn't theirs. Quietdesk is an on-device, multi-agent support desk that clears the routine work end-to-end — and knows exactly when to stop and hand it to a person. Everything you're about to see runs in the browser. No server, no API keys.

**Do:** move the mouse over the nine tickets slowly. Let the viewer read a couple of subjects.

---

## 0:20 – 0:40 · What it is

**Screen:** hover the five agents in the right-hand roster.

**Say:**

> Five specialist agents work every ticket. Triage classifies it. The Librarian retrieves the policy clauses that apply. The Resolver drafts a reply and a plan using read-only tools. The Critic reviews that plan against ten checks and can send it back. Only the Supervisor can actually execute a write — refund, cancellation, replacement — or park it for a manager, or escalate with a brief.

**Do:** point at the top-right badge: **MiniLM-L6 · on-device**.

> Under the hood is a small sentence-embedding model, MiniLM, running in a Web Worker on this machine. It's used for understanding — retrieval, intent — not for writing replies.

---

## 0:40 – 1:35 · The flagship run: a refund just over the limit

**Screen:** ticket **T-2001 — “Return request — Cascade Rain Shell”** (already selected).

**Do:** click **Run Quietdesk**.

**Say (over the trace animating):**

> This is Maya, a Plus member, asking to return a rain shell from order ORD-1041. Watch the trace on the right.

- *Triage* — "Classified as refund, 82%, method hybrid."
  > Triage reads intent, priority, sentiment and pulls the order id out of the text.
- *Librarian* — two `search_policy` calls.
  > The Librarian runs hybrid search — BM25 plus embeddings — over the 29-clause policy handbook, and owns the evidence map for this run.
- *Resolver* — “Returns and refunds playbook”, `find_customer`, `get_order`, `quote_refund`.
  > The Resolver identifies Maya, checks the order, and calls quote_refund. That tool checks the amount against what's still refundable. The Resolver can only propose writes — it can't execute them.
- *Critic* — red verdict, issue: “Refund expectations are not set: refund timing…”
  > Here's the first Critic pass. It failed the draft because the reply didn't tell the customer how long a refund takes and didn't cite the timing clause. The Resolver didn't just get away with it — the plan goes back.
- *Resolver revision → Critic pass.*
  > One revision later: timing sentence added, clause cited, all ten checks green.
- *Supervisor* — “Waiting for a manager”, “Parked for approval”.
  > The refund is $189 — above the $150 auto-approval limit. So the Supervisor refuses to execute. It parks the request with a held draft. Nothing has been sent. Nothing has been refunded.

**Screen:** the outcome banner **Needs approval**, the approval callout, the draft reply, the fold-out citations (“Policy citations · 4” — click one to expand it briefly), then “Show all checks”.

> Every claim in that reply maps to a clause the Librarian retrieved in this same run, and the Critic checks that too.

---

## 1:35 – 2:00 · The manager approves

**Do:** click the **Approvals** tab (amber badge “1”).

**Say:**

> The Approvals tab is the manager queue. It shows the amount, why it needs a human, the policy clauses, and two versions of the reply: what would be sent, and the held draft.

**Do:** point at **Reply if approved** vs **Held draft** — “a manager has approved your request” vs “I've flagged this for a manager's review”.

> Approving executes the parked write exactly once and sends the approved reply. Declining touches nothing, escalates the ticket, and is remembered as a precedent — the next similar request will go to a human even if it's inside the limits.

**Do:** click **Approve & send refund**. Let the “Decision log” and “Precedent memory” update.

> And look on the right: the decision is now in precedent memory. Knowledge stays with the desk.

---

## 2:00 – 2:30 · Two tickets that show the judgment

**Do:** click **Desk**. Select **T-2002 — “Returning my merino tee and cap”** (Priya, VIP). Click **Run Quietdesk**. Wait for the report to appear.

**Say:**

> Priya is a VIP, so she has a 60-day return window. She wants to return a merino tee and a cap she bought five weeks ago. Quietdesk refunds the tee — $68 — and refuses the cap, because it's marked final sale. The reply explains both, and quotes both clauses. That partial decision comes from policy logic, not from a guess.

**Do:** scroll to the action list and reply, then select **T-2008 — “Refund ORD-1046 or I'm calling my bank”** (Tom). Click **Run Quietdesk**.

**Say:**

> Now Tom. His zip broke and he's threatening a chargeback. The phrasing is a mandatory escalation trigger. Quietdesk sends no reply and moves no money — it hands over a brief with the reason and a suggested next step for a senior support lead. Restraint is a feature.

**Do:** (optional, 5 s) select **T-2009 — “Refund for ORD-1042”**. Do **not** run it if you're tight on time; the card already shows the sender is `jacob.reyes@example.com`.

> And this one comes from someone who doesn't own the order. No order details leak; straight to a human.

---

## 2:30 – 2:55 · Evals and guardrails

**Do:** click **Evals** → **Run 14 cases**. Wait ~2 s for **14 of 14 cases pass**.

**Say:**

> This is how I know it still works after every change. Fourteen labelled tickets, each run on a fresh copy of the workspace through the same kernel: refunds, final-sale rules, the VIP window, warranty after 14 days, lost parcels, goodwill, chargebacks, identity mismatches. Hundred percent on intent, outcome, action and citation coverage, with escalation precision and recall both at a hundred percent, and 79% of tickets resolved without a human. The same suite runs in Node with the test suite.

**Do:** click **Settings**. Point at the **Auto-refund limit** field, change it to 50 (optional: don't save, or save it to show the guard moving), then mention **Reset demo data** but don't click it.

> The limits you saw are real settings: auto-refund limit, goodwill limit, Critic revision budget, step budget. Lower the refund limit and the same ticket parks for approval — because the limit is enforced by both the Resolver and the Critic, not just suggested in a prompt.

---

## 2:55 – 3:20 · Why this is not a prompt wrapper

**Screen:** back to **Desk**, any resolved ticket, scrolled to the Critic checks or the trace.

**Say:**

> Three design choices make this more than a wrapper around a model. First: no language model writes the replies. They're deterministic, grounded templates built from tool outputs and retrieved clauses — for money and policy, "sounds plausible" is a liability. The embedding model is there for understanding, running locally. Second: every write goes through a typed tool runtime with validation, structured errors and ticket-scoped idempotency keys, so a re-run or a double-click can't refund twice. Third: a second agent holds a veto, and a human holds the keys above the limits. The result is a desk that shows its work: every claim cites a clause, every action is on the record, and every refusal has a reason.

---

## 3:20 – 3:30 · Close

**Screen:** Desk view, tidy state.

**Say:**

> Quietdesk: the support desk that shows its work. Live at vedantps-fr.github.io/quietdesk, source and architecture write-up are in the repo. Thanks for watching.

---

## Editing notes

- **Captions:** burn in subtitles or use YouTube auto-captions; the judges may watch muted.
- **Cuts:** if a trace animation runs long, speed that segment up 1.5–2× rather than cutting the Critic objection and revision — it's the most important 10 seconds in the video.
- **Zoom-ins:** add a subtle zoom or highlight box on (1) the Critic objection line in the trace, (2) “Refund $189.00 is above the $150.00 auto-approval limit”, (3) the final “14 of 14 cases pass” line. Don't overdo it.
- **Title card (optional, first 3 s):** `Quietdesk — the support desk that shows its work`.
- **Resolution:** 1920×1080, 30 fps, H.264 MP4. Under 4 minutes. Upload as **Unlisted** on YouTube and put the link in the Devpost video field and README.
- **Do not show:** personal email, Devpost tabs, unrelated bookmarks, or your real browser profile's other tabs.
