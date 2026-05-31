# CoBrain VC Pitch Deck

Audience: pre-seed VCs (founders who saw Tom Blomfield's "self-improving company" talk and want to build AI-native from day one)
Source of truth: the CoBrain founding-strategy planning docs in this repo, especially `planning/SELF_IMPROVING_COMPANY_REFRAME.md` and `planning/SELF_IMPROVING_COMPANY_PIVOT.md`

## 1. Title

The single setup-and-agent layer that makes every part of your business queryable and actionable by an agent.

CoBrain connects the tools a company already uses, derives a durable company brain from them, proposes the next action, and executes approved work through an agent loop. It is the AI-native building block: connections, records, transcripts, emails, sales actions, playbooks, and docs unified into one brain the agent acts on.

Pre-users, pre-revenue. The goal of this round is MVP-0: prove the company is connected and queryable, with a thin proof that an approved action executes.

## 2. The thesis

Blomfield's argument: most companies are organized like a Roman legion, nested hierarchies where humans are the conduit for information flowing up and down. Do not bolt AI onto the legion (copilots, +20-30%, a more powerful engine on the old machine). Reimagine the company as recursive, self-improving AI loops. The "holy shit" moment is the learning layer, the system that watches what worked and what failed and regenerates itself overnight, so the same task succeeds tomorrow.

YC built that loop by hand, with engineers writing the monitoring agent and merging the PRs. The AI-native founder who saw this talk wants it without a platform team. CoBrain commoditizes the engineer-who-improves-the-system, shipped out of the box for the founder who would otherwise build it by hand, and generalizing to any company (a salon, a three-person agency, a plumber) that will never write a skill file.

## 3. The five-layer loop, and the layer everyone is missing

A self-improving loop has five layers: the sensor layer (signal from the outside world: emails, support tickets, cancellations, code changes, telemetry), the policy layer (what it can do, what needs human permission, what must be logged), the tool layer (deterministic APIs: "query my database," "look at my calendar"), the quality gate (evals, safety filters, human review for high-risk), and the learning mechanism (interacts with the real world, sees where it fails, loops back to the top).

The market has shipped four of them. Suites can sense, decide, act, and prove what they did. None has the fifth layer. The canonical proof: a monitoring agent watches every query, sees one fail, asks what would have fixed it (a new tool, an updated skills file, a database view, an index), writes the code overnight, and opens a merge request an agent reviews and deploys, so the same query succeeds the next morning. The company improves while you sleep. Breadth without that learning brain is a faster sidekick (+20-30%), not a self-improving company.

## 4. Solution

CoBrain is a managed self-improving company OS. The customer manages nothing.

Connect -> derive -> notice -> propose -> approve -> learn.

It is three pieces: the connection layer (API connectors plus browser-use for the long tail), the data lake (the Company Brain), and the insight-and-approve surface where the owner taps to act and every edit teaches the system.

The principle behind the brain: if it was recorded, it happened to the AI; if it was not recorded, it did not happen to your intelligence. CoBrain's job is to make the whole company legible to AI automatically. Because you cannot pump 100,000 hours into a context window, it diarizes, aggregates, and synthesizes the business into breadcrumbs the agent can act on.

## 5. Product Surface

The daily surface is not a dashboard. It is a take-action feed.

The owner opens CoBrain and sees: what we noticed, what we recommend, why, and what happens if approved.

Example:

"Three leads went cold while you were on a job. I drafted re-engagement replies in your voice, using the Tuesday-slot rule from your brain. Approve to send."

Action: review and send 3 drafts.

Improvement captured: the edit the owner makes before approving teaches the worker their voice and updates the brain.

## 6. Connections: browser-use for the long tail

CoBrain works with the customer's existing stack before we build every integration.

- First-class connectors by go-to-market: Granola, Slack, and Gmail, the high-signal sources every owner already lives in. The build starts on Gmail first (the cheapest), with Calendar as the action-proof target.
- On deck via browser agents: document stores like Google Drive and SharePoint are covered by a secured browser-use agent, not a custom API integration each. This is the concrete proof of the browser-use-for-the-long-tail thesis.
- No integration treadmill: onboarding a new tool becomes configuration and a one-time login, not a multi-week engineering project.

The answer to "how do you integrate with everything?" is: we do not need to start there. One `Connector` interface, two mechanisms behind it.

## 7. Trust Model and privacy posture

Autonomy is earned, visible, and governed. Privacy is a marketed feature, not an apology.

- Human at the edge: the brain sits in the middle with all the data, emails, DMs, skills, and knowhow; humans sit at the edge where the intelligence makes contact with reality, novel situations, ethical calls, and high-stakes moments. The approval gate is that edge. High-impact actions require approval before any external effect.
- Session vault: the owner logs in once; CoBrain stores the session securely (the vault is lifted from Stafr), never raw passwords.
- Action ledger: every approved action records what happened, why, and the outcome.
- Reversible brain: Company Brain changes are versioned, diffable, and owner-approved.
- Derived-durable, raw-ephemeral: we durably store synthesized intelligence and breadcrumbs, not a permanent archive of every private message.

## 8. MVP Wedge

MVP-0: connected and queryable, plus a small proof of action. Then the full learning loop, then browser-use scale.

- MVP-0 (first release): connect the company's core tools, derive a grounded company brain, and answer semantic, cross-source, temporal/reflective, and policy ("how do we usually...") queries. Surface read-only proffered insights. Plus a thin approval-gated proof of action: send an email via Gmail or create a Google Calendar event, each approved and logged. The point is to prove connected-and-queryable with a thin proof that approved action executes. Build starts on Gmail first; Calendar is the action-proof target.
- MVP-1 (next release): the full take-action plus edit-driven learning loop. The owner edits before approving, the brain captures the edit, and the next proposal gets better.
- MVP-2 (after that): browser-use connection scaling. One long-tail tool onboarded by a single login, with no custom API integration.
- Success milestone: a founder gets a real insight (by querying or proffered) and can approve a small action that executes. Better-by-learning is deferred to MVP-1.

## 9. Why Now

The infrastructure for self-improving companies is finally possible, and the buyer already believes the thesis. Companies are reaching demo day with about 5x more revenue per employee than 18 months ago. The constraint is becoming token usage, not headcount. CoBrain is how a company spends tokens to get better, instead of how it adds people.

- SBA: 36.2M small businesses in the U.S. alone (the market CoBrain generalizes to).
- U.S. Chamber: 58% of small businesses already using generative AI.
- Gartner: 40% of enterprise apps expected to include task-specific AI agents by 2026.

Sources:
- https://advocacy.sba.gov/2025/06/30/new-advocacy-report-shows-the-number-of-small-businesses-in-the-u-s-exceeds-36-million/
- https://www.uschamber.com/technology/artificial-intelligence/u-s-chambers-latest-empowering-small-business-report-shows-majority-of-businesses-in-all-50-states-are-embracing-ai
- https://www.gartner.com/en/newsroom/press-releases/2025-08-26-gartner-predicts-40-percent-of-enterprise-apps-will-feature-task-specific-ai-agents-by-2026-up-from-less-than-5-percent-in-2025

## 10. Competitive white space

No verified player occupies the full intersection: non-technical owner-operator, whole-company, ingests the tools you already use, derives a durable brain, one-tap approve, learns from your edits.

- Motion: breadth on day one, but no learning brain. The seam to attack.
- Gooseworks: learns, but scoped to GTM only, and starts from agents you direct.
- Ema: learns, but enterprise and RAG-flavored, not a solo owner's one-tap edits.

The wedge is the combination, and specifically the learn-from-the-owner's-edits loop on top of an ingested brain.

## 11. Moat

The defensible asset is not prompts. It is the company's improvement state.

- Per-business compounding brain: voice, policies, customers, workflows, edge cases, accrued over time. Leaving means abandoning it.
- Cross-business structural learning, privacy-first: better baselines from the shape of what works, never from stored customer content.
- Governed execution history: approvals, edits, rejections, and outcomes are the proprietary signal a fork cannot take.
- Ephemeral software, durable brain: we store the brain and the data preciously; the dashboards on top are regenerable and disposable as models improve. The durable asset is the comprehension, not the UI.

## 12. Business Model

Sell the self-improving service, not seats.

- Managed setup: concierge onboarding for first loops, source connections, and Company Brain seeding.
- Monthly platform: the brain, the feed, the approval system, the connectors, the action ledger.
- Usage upside: rewarded as more of the business runs through the loop, aligned with owner-hours removed.

Specific pricing and packaging are deliberately deferred. The principle holds: price as a partner aligned with the value delivered, not a per-seat tax.

## 13. Fundraise Plan

This round proves whether owners will trust a brain derived from their tools, and whether an approved action executes cleanly.

- MVP-0: connect Granola, Slack, and Gmail -> derive the brain -> answer semantic, cross-source, temporal, and policy queries -> approve a small action (Gmail send or Calendar event) that executes and logs.
- MVP-1: the full take-action plus edit-driven learning loop, where the owner's edit improves the next proposal.
- MVP-2: browser-use proof, one long-tail tool (Drive or SharePoint) operated through a secured browser session.
- Metrics: query coverage and grounding, time to first insight, action completion. Acceptance rate and edit magnitude land with MVP-1.

## 14. Ask

Make the self-improving company a building block any owner can buy.

The first milestone is simple: a founder gets a real insight from a brain derived from their tools, by asking or by a proffered card, and approves a small action that executes and logs.

CoBrain starts connected and queryable, with a thin proof of action. The long-term company is the setup-and-agent layer that makes any business queryable and actionable by an agent.
