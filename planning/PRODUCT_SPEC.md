# ConnectAI Product Specification

> Product details for ConnectAI: the self-improving company OS. The first-cohort buyer is the AI-native founder; the larger market it generalizes to is the SMB owner-operator.
> Date: 2026-05-29.
> This is the **product** doc: who it is for, the principles that govern it, the screens the owner actually touches, and what ships when. It deliberately does not restate architecture or strategy. For those, read the companions:
> - Architecture, connection model, the loop, MVP sequencing: `planning/SELF_IMPROVING_COMPANY_PIVOT.md`
> - Thesis, human-at-the-edge, edits-as-training-signal: `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
> - The white space ConnectAI occupies and the competitors to watch: `planning/COMPETITIVE_LANDSCAPE.md`

> **Positioning note (2026-06-12, board directive).** ConnectAI's current product direction is **self-hostable infrastructure**: the governed-raw company-brain **database** (`packages/database`) plus the **MCP server** (`apps/api/src/routes/mcp/`) that agents and apps build on. The "self-improving company OS" loop, the Signals feed, one-tap propose-act, and the learning-diff cycle described in this document are now a **proof-of-concept reference app** running on that substrate, not the near-term product. Proactive insight and signal generation and "next action" prompting are deferred. The live hosted loop stays as a working PoC demo; it is not being removed. This note reframes the positioning only; the spec below is preserved as written.

---

## 1. What ConnectAI is, in one sentence

ConnectAI ingests the tools a business already uses, derives a durable company brain, runs continuous agents that propose actions, and lets the owner approve each one with a single tap, learning from every edit the owner makes.

The loop, stated as the owner experiences it: connect your tools once, get a daily feed of "here is what I noticed, here is what I would do," tap to approve, and the system gets better at your business every time you correct it.

---

## 2. The target user

**The first-cohort buyer is the AI-native founder.** The YC-batch-type founder who saw Blomfield's talk, already believes the self-improving-company thesis, and wants to live it in their own company. They are technical or technical-adjacent, run a small fast-moving company, already work in Gmail and Google Calendar all day, and feel the pain of context scattered across tools. They are the early adopter who will connect their tools on day one, ask the brain hard questions, and tolerate a thin first slice because they buy the direction. This is who MVP-0 is built for.

The defining traits of the first-cohort buyer:

- They run a small, fast-moving company and wear most of the hats themselves.
- They already believe the thesis: a connected, queryable, self-improving company brain is the future, and they want it for their own business now.
- Their scarcest resource is their own hours and their own attention; context is scattered across tools and nothing remembers it for them.
- They will happily connect tools, query the brain, and approve a small action, and they will give sharp feedback because they care about the direction.

**The expansion market ConnectAI generalizes to is the non-technical SMB owner-operator.** A plumber, a salon owner, a three-person agency, a freelance consultant, a small e-commerce shop. This is the much larger, later market the product grows into once the brain and the loop are proven with the AI-native founder. The defining traits of the expansion buyer:

- They run the whole business themselves or with a tiny team. They *are* Sales, Finance, Marketing, and Operations.
- They will never write a skill file, configure a workflow, or read an API doc. They have no engineer and never will.
- Their scarcest resource is their own hours. The headcount ConnectAI replaces is the owner's own unpaid overtime (see "burn tokens, not headcount" in the reframe memo).
- For most of them, the relationship *is* the business. They cannot afford a bad autonomous message going out under their name.

### Core jobs they hire ConnectAI for

These jobs hold for both cohorts; the AI-native founder leans on the query and reflection jobs first, the owner-operator on the cracks and the drafts.

1. **"Make my company queryable."** Context is scattered across Gmail, Calendar, and the rest of the stack. ConnectAI ingests it into a durable brain the founder can ask across sources and across time ("what did we agree at the April review", "what changed this week").
2. **"Stop things from falling through the cracks."** Unanswered customer emails, overdue invoices, leads that went cold, a follow-up they meant to send three days ago. ConnectAI watches the tools they already work in and surfaces the thing that needs doing before it costs them money.
3. **"Draft the boring reply for me, in my voice."** The user does not want a blank box. They want a ready-to-send draft that already sounds like them, so the job is reduced to read, maybe tweak, tap send.
4. **"Tell me what I am missing."** Plain-English observations about the state of the business that the user would not have spotted on their own ("reply rate dropped, three leads cooled this week").
5. **"Get better at running *my* business specifically over time."** The longer they use it, the less they have to correct it. That improvement is the retention mechanism and the moat (see reframe memo § 4).

What they are explicitly **not** hiring it for: a new dashboard to log into, another system of record to maintain, or an autopilot that sends things without asking.

---

## 3. Product principles

These are load-bearing. Every screen and interaction in this spec derives from them.

| Principle | What it means for the product |
|-----------|-------------------------------|
| **Human at the edge** | Nothing that mutates the outside world (a sent email, a changed record, an issued refund) happens without an explicit owner tap. The owner is the governor of their own business. High-stakes, novel, or emotional situations are routed *to* the owner, never around them. |
| **One-tap approval** | The default, happy-path interaction is a single tap to approve a fully-formed proposed action. The draft is already written in the owner's voice. Approval is the common case, not editing. |
| **Max three interactions to approve** | From seeing a card to a completed action, a correct proposal must cost the owner at most three interactions (read, optional edit, approve). This is the SideBySide discipline carried forward. If approving a routine action ever takes more than three touches, the surface has failed. |
| **Derived knowledge, not raw customer content** | The durable company brain holds synthesized intelligence (voice, policies, entities, playbooks) plus breadcrumbs back to the source. It does not durably store raw inbound customer messages. Learning happens from the owner's edits to their own outbound drafts, which sidesteps the privacy wall entirely (see pivot doc § 5). |
| **Ingest where they already work** | ConnectAI meets the business in Gmail, the CRM, the scheduler, the accounting tool. It never asks the owner to adopt a new destination, re-enter data, or change how they work. "If it was not recorded, it did not happen to the AI" is satisfied by connecting their tools, not by data entry. |
| **Ephemeral software, durable brain** | The brain is the asset and is preserved preciously. Prompts, drafts, dashboards, and the agent code on top are regenerable. When a better model ships, the owner's workers get smarter by re-deriving from the brain, with no migration and no action from the owner. |

---

## 4. Key surfaces

Six surfaces define the product. Each is described by purpose, what is on it, and the key interactions. In MVP-0 the **query and reflection surface** (§ 4.2) is first-class, the take-action surface (§ 4.3) exists in a **thin form** for two action types (send a Gmail, create or update a Calendar event) plus read-only proffered insights, and the full propose-approve-send-learn loop lands in MVP-1.

### 4.1 Onboarding and connection flow

**Purpose.** Get the owner from signup to a populated take-action feed with the least possible effort, by connecting the tools they already use. Onboarding *is* connecting, and connecting *is* seeding the brain.

**What is on it.**

- A short welcome that frames ConnectAI in the owner's terms: "Connect the tools you already use. ConnectAI learns your business and starts surfacing what needs doing. You approve everything."
- A **connect-your-tools** step presenting two connection mechanisms behind one consistent surface (the owner does not need to understand the difference, but the flow differs):
  - **Gmail (API connector, OAuth).** A "Connect Gmail" button launches the standard Google OAuth consent screen. The owner authorizes, tokens land in the vault, the connection flips to connected. This connector already exists and is lifted (see pivot doc § 3).
  - **A long-tail tool (browser connector, one-time login).** For a tool with no usable API (a niche CRM, an industry scheduler), the owner picks it from a list, and ConnectAI streams an interactive remote browser to them. The owner logs in *once*, in that controlled session, clearing their own 2FA. ConnectAI snapshots the authenticated session (cookies and local storage) and encrypts it into the vault. No password is ever stored or typed by an agent. (See pivot doc § 4b.)
- A "first brain seed" moment: after the first connection, ConnectAI shows it is deriving the company brain ("Reading your last 90 days of email to learn your voice and customers"). The hire wizard's existing business-context collection seeds the rest.

**Key interactions.**

- One OAuth click for Gmail.
- One guided login for each browser-connected tool, in a streamed session the owner controls.
- Skippable connections: the owner can connect one tool, see value, and add more later (connection gaps are surfaced by the loop itself, see § 5.5).

**Textual screen sketch.**

```
+-----------------------------------------------------------+
|  Welcome to ConnectAI                                       |
|  Connect the tools you already use. You approve every     |
|  action. Nothing sends without your tap.                  |
|                                                           |
|  Your tools                                               |
|  +-----------------------------+  +--------------------+   |
|  | Gmail            [Connect]  |  | + Add another tool |   |
|  | one-click sign-in           |  | log in once, we    |   |
|  +-----------------------------+  | capture the session|   |
|                                   +--------------------+   |
|                                                           |
|  Once connected, ConnectAI reads recent history to learn    |
|  your voice and customers. This takes a minute.           |
+-----------------------------------------------------------+
```

### 4.2 The query and reflection surface (first-class in MVP-0)

**Purpose.** Let the user ask their own company anything and get a grounded answer. In MVP-0 this is the headline surface for the AI-native founder: connect Gmail and Google Calendar, then query the brain across sources and across time. It is the proof that the company is now queryable.

**What is on it.**

- An ask box where the user types a question in plain language. The brain answers from the derived zone, grounded with breadcrumbs back to the source.
- Coverage of four query shapes:
  - **Semantic** ("what do we know about Acme's contract concerns").
  - **Cross-source** (an answer that stitches Gmail threads and Calendar events together).
  - **Temporal / reflective** ("what changed this week", "what did we agree at the April review").
  - **Procedural / policy** ("what is my refund policy") answered from the authoritative-version store by exact lookup, not fuzzy similarity.
- Every answer shows its grounding (the source breadcrumbs) and, during cold start, a freshness and coverage indicator ("answered from your last 30 days; full history still loading").

**Key interactions.**

- Ask a question, read a grounded answer, tap a breadcrumb to verify against the source.
- See freshness/coverage while the full history backfills asynchronously after connection.

### 4.3 The take-action feed (the daily surface)

**Purpose.** The home screen and the entire daily product. The user opens ConnectAI to a stream of insight cards, each a thing ConnectAI noticed paired with a ready-to-approve action. This is where owner-hours get removed. In MVP-0 this surface ships in **thin form**: read-only proffered insights from a minimal scheduled pass, plus two approval-gated action types (send a Gmail, create or update a Calendar event). The full propose-approve-send-learn loop with drafted replies and edit-driven learning lands in MVP-1.

**What is on it.**

- A reverse-chronological / priority-ranked stream of **insight cards** (anatomy in § 4.4).
- Light grouping or filtering by pillar (Sales, Finance, Marketing, Operations) so the owner can triage, but the default is a single unified feed. ConnectAI decides priority; the owner does not manage a backlog.
- An empty state that is reassuring, not alarming: "All clear. ConnectAI is watching your tools and will surface anything that needs you."
- A subtle indicator of what ConnectAI is currently sensing or deriving, so the feed never feels dead.

**Key interactions.**

- Scroll the feed.
- Act on a card in place (approve / edit / reject) without leaving the feed.
- Dismiss or snooze a card.
- Tap into a card for the full rationale and the source breadcrumb if the owner wants to verify before approving.

### 4.4 Anatomy of an insight card

**Purpose.** The atomic unit of the product. A card has to make a proposed action trustworthy and approvable in a glance, and it has to be where the training signal is captured.

**What is on a card.**

1. **Plain-English observation.** What ConnectAI noticed, in the founder's terms, no jargon. "An investor at Sequoia emailed about the data room twice and hasn't gotten a reply in 4 days."
2. **Proposed action, drafted in the founder's voice.** Not a suggestion to write something. The actual draft, ready to send, derived from the brain's model of how the founder writes. The editable output pane.
3. **Rationale.** Why ConnectAI is proposing this, briefly. "Investor diligence threads left unanswered stall the round, and your standard turnaround is same-day during a raise."
4. **Confidence.** A simple, honest signal of how sure ConnectAI is. Low-confidence or novel situations are visibly flagged and bias toward "review carefully," not "tap fast."
5. **The controls: Approve / Edit / Reject.**
   - **Approve** executes the action via the connector (API or browser) through the approval gate. One tap, happy path.
   - **Edit** opens the draft for inline correction. The owner fixes the tone, a fact, a name. Then approves. The edit is the highest-value training signal in the product.
   - **Reject** declines the action, optionally with a one-tap reason ("not now," "wrong call," "I will handle this myself"). Rejection is also signal.

**Layout follows SideBySide.** Source / observation on the left, read-only. Proposed action on the right, editable. Three interactions max to approve a correct card.

**Textual screen sketch.**

```
+-----------------------------------------------------------+
|  SALES  -  high confidence                                |
|                                                           |
|  Noticed: a Sequoia partner asked about the data room     |
|  twice and hasn't heard back in 2 days.                   |
|                                                           |
|  +-- I'd send this (in your voice) --------------------+  |
|  | Hi Dana, sorry for the lag, end of quarter here.    |  |
|  | Data room link is below, refreshed metrics included.|  |
|  | Happy to walk through the numbers Thursday.         |  |
|  | [ editable ]                                        |  |
|  +-----------------------------------------------------+  |
|                                                           |
|  Why: stalled investor diligence threads slow the round.  |
|  View original email.                                     |
|                                                           |
|        [ Reject ]      [ Edit ]      [  Approve & send ]  |
+-----------------------------------------------------------+
```

### 4.5 The company brain view

**Purpose.** Make the durable asset legible and controllable. The owner can see, at any time, what ConnectAI has learned about their business, and can correct or revert any of it. This is the trust surface: the brain is not a black box.

**What is on it.** The derived knowledge, organized into the categories the owner can reason about:

- **Voice.** How the owner writes: tone, greetings, sign-offs, formality, phrases they use and avoid. Shown as a short readable summary plus example snippets, derived from approved and edited drafts.
- **Policies.** The rules the business runs by, stated plainly. "Never offer more than a 20% annual discount without my sign-off." "Standard customer turnaround we promise is two business days." "Investor updates go out the first Monday of the month." Each policy is editable and can be added by hand.
- **Entities.** The people, customers, accounts, and things the business deals with, and what ConnectAI knows about each (with breadcrumbs back to the source, never a durable copy of raw content).
- **Playbooks.** The repeatable plays ConnectAI has learned ("when an investor thread goes quiet for 5 days mid-raise, send a light nudge with a fresh metric").

**Every brain item is owner-approved and reversible.** Each fact, policy, or playbook shows when and why it was learned, and offers a one-tap revert to the previous version. Brain changes are versioned (append-and-supersede, never destructive), so the history is always diffable. (See pivot doc § 2.2.)

**Key interactions.**

- Browse what ConnectAI knows, by category.
- Edit or delete any learned item.
- Add a policy or fact by hand.
- Revert any item to a prior version.
- Review pending brain mutations the learning loop has proposed (see § 5), and approve or decline each.

### 4.6 Connection management

**Purpose.** Keep the owner's connected tools healthy with minimal attention, and make re-authentication a single obvious action when a connection drifts.

**What is on it.** A list of connected tools, each with a clear status:

- **Connected.** Working, ingesting on its cadence. Shows last-synced time.
- **Action required.** Something needs the owner. The two main causes, in plain English:
  - A **session expired** (a browser-connected tool logged the owner out). Resolution: "Log in again to reconnect," reopening the one-time login flow.
  - A **layout drifted** (a browser-connected tool changed its UI enough that ConnectAI's smoke check no longer recognizes the page). ConnectAI flips the connection to action-required rather than acting blindly, and tells the owner plainly. (See pivot doc § 2.5 and § 4b.)
- **Not connected.** Tools ConnectAI suggests connecting, often surfaced because the loop hit a gap (see § 5.5).

**Key interactions.**

- One-tap re-auth that reopens OAuth (Gmail) or the streamed one-time login (browser tools).
- Add a new tool (routes back to the connection flow in § 4.1).
- Disconnect a tool (revokes the session/credential in the vault).

**One CTA per problem.** Following the AlertBanner discipline: never surface a connection problem without the single action that resolves it.

---

## 5. The training-signal interaction (approve / edit / reject)

This is the mechanism that makes ConnectAI *self-improving* rather than just *helpful*, and it is the moat (see reframe memo § 3 and § 4). It is worth specifying as its own thing because the whole product bends around it.

### 5.1 What gets captured

Every owner decision on a card is supervision:

- **Approve as-is.** A positive signal: the proposal was right. The draft, the timing, and the policy applied were all correct.
- **Edit then approve.** The richest signal. The diff between what ConnectAI drafted and what the owner actually sent teaches the brain the owner's voice, a missing fact, or a policy nuance. This works at *any* volume, even for a single founder, because a single edit is high-signal.
- **Reject.** A negative signal. The proposal was wrong: wrong action, wrong moment, or something the owner wants to keep for themselves.

The action's downstream **outcome** (did the investor reply, did the customer thread close) is also captured in the action ledger and fed back.

### 5.2 How it feeds the brain

The flow, owner-facing:

1. The owner edits a draft and approves. The action sends via the connector.
2. ConnectAI's learning pass consumes the edit diff, the decision, and (later) the outcome.
3. The learning pass **proposes** a brain mutation: a refined voice trait, a new policy inferred from a repeated edit, an updated entity fact.
4. The proposed mutation is **not** applied silently. It surfaces for the owner to approve (in the company brain view, § 4.5) or is auto-applied only for low-stakes, high-confidence voice refinements, with the change visible and revertible.
5. On approval, the mutation is written to the brain, versioned and reversible.

The owner experiences this as "I corrected it once, and it stopped making that mistake." The privacy posture holds throughout: the owner is editing *their own outbound draft*, not stored inbound customer content.

### 5.3 Why edits beat statistics

A single founder does not generate enough volume for statistical learning. The edit channel is explicit-knowledge accretion, not statistics: one correction is enough to add a durable fact. This is why the product invests so heavily in making the edit interaction frictionless and in surfacing what was learned from it.

### 5.4 The governor and the training signal are the same surface

The take-action card does double duty. It is the human-at-the-edge governor (nothing sends without a tap) and the training signal (the edit teaches the brain). The owner does not do two jobs. They do the one job they were always going to do, approve their own outbound work, and ConnectAI learns from it for free.

### 5.5 The connection-gap signal

When the loop repeatedly cannot act because a needed tool is not connected ("replies about deal terms keep failing because no connected tool can see the deal docs"), ConnectAI surfaces a **connect-your-doc-tool** prompt in the feed and in connection management. Breadth growth is pulled by real need, not pushed by a setup checklist. Filling the gap is a one-time login, not an engineering project. (See pivot doc § 8.)

---

## 6. MVP feature list and roadmap

Tied to the MVP sequencing in pivot doc § 9 and § 10. The first release proves the company is connected and queryable with a small proof of action; the full action-and-learning loop is the release after; connection scaling is the release after that.

### MVP-0: connected and queryable, plus a small proof of action

The first release, built for the AI-native founder. What ships:

- **Onboarding with Gmail and Google Calendar connection** (§ 4.1, API paths). One-click connect, tokens to vault, brain seeded from recent history.
- **The query and reflection surface** (§ 4.2) as the headline: semantic, cross-source, temporal/reflective, and procedural/policy queries against the durable grounded brain, every answer grounded with breadcrumbs.
- **Procedural / policy queries in scope**: an authoritative-version store plus exact-lookup so "what is my refund policy" returns the current authoritative version.
- **Read-only proffered insights** via a minimal scheduled pass, surfaced as read-only cards in the take-action feed (§ 4.3). This is a light scheduled pass, not the full durable loop runtime.
- **A small proof of action (thin slice)**: two action types behind the approval gate, send a Gmail and create or update a Google Calendar event, each recorded in the action ledger (§ 4.4 controls in thin form).
- **Cold start**: the first grounded answer runs against a bounded recent window within minutes of connecting, full history backfills asynchronously, and freshness/coverage are surfaced.
- **A minimal company brain view** (§ 4.5): at least the voice summary and any learned policies, visible and revertible.

Success test (from pivot doc § 9): a founder connects Gmail and Google Calendar and, within minutes, gets a grounded answer against a bounded recent window (freshness/coverage shown) or a useful read-only proffered insight; semantic, cross-source, temporal/reflective, and procedural/policy queries all return grounded answers; and the founder can approve a small action (send a Gmail or create/update a Calendar event) that executes and lands in the ledger.

What is explicitly **not** in MVP-0: general actioning across tools, the edit-driven learning loop, browser connectors, multiple insight types, a heavy raw data store, the full brain view, cross-business meta-learning.

### MVP-1: the action and learning loop on Gmail (API connector)

What ships:

- **The full take-action feed** (§ 4.3) with **one insight type end to end**: "unanswered customer email older than N hours" produces a card with a drafted reply in the owner's voice, replacing MVP-0's read-only proffered insights with the propose-approve-send loop.
- **The insight card** (§ 4.4) with the full approve / edit / reject controls and the SideBySide layout.
- **Send on approval** via the lifted Gmail connector, through the approval gate, recorded in the action ledger.
- **Edit-driven learning capture** (§ 5): the owner's edit is captured, an inferred voice/preference mutation is proposed and written to the brain on owner approval, and the next draft measurably shifts.

Success test (from pivot doc § 9): an unanswered email produces a card, the owner edits the draft and approves, the reply sends, and the edit measurably shifts the next draft. If that feels good, the thesis is real.

### MVP-2: prove the connection-scaling thesis (browser connector)

What ships:

- **The browser connection flow** (§ 4.1, long-tail path): owner logs in once in a streamed session, session captured to the vault.
- **One long-tail, web-based, owner-operated tool** onboarded as a working source and action target, with zero hand-written API code. Chosen for a web UI (not native-only), owner-operates-their-own-account, and low anti-bot risk.
- **Connection management** (§ 4.6) with connected / action-required / re-auth, including session-expiry and layout-drift detection that flips to action-required.

Success test (from pivot doc § 9): a tool ConnectAI wrote zero API code for becomes a working source and action target, onboarded by a one-time login.

### Later: breadth and depth (Phase 5)

- More insight types across Sales, Finance, Marketing, Operations.
- More sources, pulled in by the connection-gap signal (§ 5.5).
- The full company brain view with entities and playbooks.
- A hardened learning loop and proposed-mutation review queue.
- Cross-business structural meta-learning that lifts the day-one baseline worker (privacy-first, structure only, never content; see reframe memo § 4).
- On-demand generated views (the owner asks for a report, a worker generates a disposable one).

---

## 7. Edge cases and guardrails

These are non-negotiable. ConnectAI runs on a founder's company, so the failure modes are designed around, not patched later.

### 7.1 High-stakes, novel, or emotional situations stay with the owner

ConnectAI detects when a situation is high-stakes (a term-sheet or pricing commitment above the auto-approve threshold, a legal-adjacent question), novel (a pattern it has not seen for this business), or emotional (an upset investor or a churning customer). In these cases it does **not** draft a confident one-tap action. It surfaces the situation, flags it clearly, and hands it to the owner with low or no proposed action. The product is opinionated that a human stays in the relationship-defining moments. (See reframe memo § 5.)

### 7.2 Nothing mutating happens without a tap

There is no autopilot mode in the MVP. Every action that touches the outside world (send, edit a record, issue a refund) passes the approval gate and requires an explicit owner approval. Read and derive are autonomous; act is never.

### 7.3 Brain mutations are reversible

Every change to the company brain is owner-approved, versioned (append-and-supersede), diffable, and one-tap revertible. A self-improving system that drifts on someone's business is frightening, so the governor is built in: the owner can always see what changed, why, and undo it. (See pivot doc § 8 and reframe memo § 6.)

### 7.4 Never impersonate, always augment

ConnectAI removes the busywork and keeps the founder in their relationships. It does not present itself as the founder to the founder's investors and customers in a way that replaces the human bond. Drafts are the founder's to approve and own. For a founder, the investor and customer relationships are the company, so the product augments those relationships rather than impersonating the founder's face. (In the expansion owner-operator cohort the same logic holds even harder, since the relationship is the entire business.) This is positioning as much as design. (See reframe memo § 5 and § 6.)

### 7.5 Connection drift fails safe

A browser connector that no longer recognizes the page does not guess and act. It flips the connection to action-required and tells the owner plainly, with a one-tap re-auth. Acting blindly on a drifted UI is the kind of error a founder cannot absorb mid-raise or mid-deal, so the system stops instead. (See pivot doc § 2.5.)

### 7.6 Privacy as a marketed feature

The brain stores derived intelligence and breadcrumbs, not raw customer content. The learning loop learns from the owner's edits to their own outbound drafts and from outcomes, never from stored inbound messages. This is a trust feature ConnectAI leads with, not a constraint it apologizes for. (See reframe memo § 6 and pivot doc § 5.)

---

## 8. How ConnectAI differs from the field (product framing)

For the full analysis see `COMPETITIVE_LANDSCAPE.md`. In product terms, the thing no competitor combines is this whole sentence: a **non-technical owner-operator** runs their **whole company**, ConnectAI **ingests the tools they already use** to **derive a durable brain**, runs continuous agents that **propose actions they approve with one tap**, and **learns from their edits**. Breadth players (Motion) have no learning brain. Learning claimants (Gooseworks, Ema) are GTM-only or enterprise. Open-source players (Paperclip) are developer substrate with no memory. The defensible product is the intersection, and specifically the edit-driven learning loop on top of an ingested company brain.
