# ConnectAI Platform Deck

Audience: pre-seed VCs (AI-native founders who saw Tom Blomfield's "self-improving company" talk)
Narrative: ConnectAI is the company brain layer over the tools a business already uses, the building block that makes the whole business queryable and actionable by an agent.

## 1. Title

The company-brain layer: a self-hostable database plus a read-only MCP server.

ConnectAI sits across the tools a company already uses and ingests them into a durable, governed-raw company brain (a database the business can self-host), then serves that brain to any agent over a read-only MCP server. Self-host primary, managed cloud second. The continuous agent loop that proposes the next action for one-tap approval is the reference proof-of-concept that runs on top.

Honest status: no users or revenue. This is a platform thesis with an MVP-0 wedge: connected and queryable (in the product and over MCP), with a thin proof of action, built on Gmail first.

## 2. Fragmentation

Every company has a brain. It is just scattered, and no agent can act on it.

- Connections: the inboxes, schedulers, CRMs, and accounting tools the owner lives in.
- Records and transcripts: customers, deals, meeting notes, decisions.
- Emails and DMs: promises, objections, support, buying signals.
- Playbooks and docs: rates, policies, voice, the rules in the owner's head.

Today these systems store fragments. Nothing unifies them into a brain an agent can query and act on.

## 3. Category Gap

Systems of record are not systems of improvement.

- CRM stores customers and deals but has no judgment and no follow-through.
- Inbox stores messages but does not derive a brain or propose action.
- BI stores dashboards but does not autonomously respond.
- Automation stores rules and triggers but has no memory and no learning.

## 4. Thesis

The missing layer is an ingested company brain plus a governed agent loop.

A self-improving loop has five layers: the sensor layer (emails, tickets, cancellations, code changes, telemetry), the policy layer (what it can do, what needs permission, what is logged), the tool layer (deterministic APIs like "query my database"), the quality gate (evals, safety filters, human review), and the learning mechanism (sees where it fails and loops back to the top). ConnectAI knows what happened across every connected tool, what the policy is, what the agent may do, and how each outcome and edit changes the next proposal. That fifth layer, learning, is the one the rest of the market never built.

## 5. Product Architecture

ConnectAI is built as connections, a governed-raw brain database, and a read-only MCP server. The reference loop (with its approval gate and action ledger) runs on top.

1. Connections ingest from the tools the business already uses: Granola, Slack, and Gmail as first-class connectors by go-to-market, with document stores like Drive and SharePoint on deck via browser-use for the long tail.
2. Brain database makes the company legible (if it was recorded, it happened to the AI) and derives a durable, governed-raw Company Brain in Postgres with vector search. Because you cannot pump 100,000 hours into a context window, it diarizes, aggregates, and synthesizes the business into breadcrumbs back to the source. It is self-hostable: self-host primary, managed cloud second.
3. MCP server serves the brain read-only to any agent (Claude, Cursor, a CLI, an app), OAuth-authenticated and scoped to the workspace.
4. Reference loop senses new data, reasons over the brain and action history, and proposes the next action. Every mutating action routes through a one-tap approval gate and lands in the action ledger.
5. Learning captures approvals, edits, rejections, and outcomes to improve the brain and the next loop.

## 6. Why Agents Need This Layer

Autonomy without an ingested brain and a governor does not survive production.

- Connections: the agent can only act on a business it can actually see across the owner's tools.
- Brain: the agent must reason over derived, durable company knowledge, not a blank prompt.
- Governance: the brain sits in the middle; humans sit at the edge where intelligence meets reality. Every mutating action passes that approval gate and lands in the action ledger.

This is why ConnectAI is a building block, not a prompt wrapper.

## 7. Loop Engine

Every business function uses the same primitive.

Sense new data -> reason over the brain -> propose the action -> gate with one-tap approval -> learn from the edit.

The learning edge runs deeper than a single proposal. A monitoring agent watches every loop, sees where one fails, asks what would have made it succeed (a new tool, an updated skills file, a new database view), and improves the system overnight so the same task succeeds next morning. The company improves while you sleep.

## 8. Use Cases

One brain, many loops.

- Communication: unanswered customer emails become drafted replies in the owner's voice.
- Sales: cold leads become re-engagement drafts.
- Support: repeat unanswered questions become proposed answers.
- Finance: overdue invoices become gentle nudges.
- Operations: recurring manual work becomes proposed actions.
- Long tail: niche web tools become connected through browser-use.

## 9. Why Now

Enterprise software is becoming agentic, and the market that generalizes underneath is huge and adopting. Companies now reach demo day with about 5x more revenue per employee than 18 months ago: the constraint is becoming token usage, not headcount. ConnectAI is how a company spends tokens to get better, not how it adds people.

- Gartner expects 40% of enterprise applications to include task-specific agents by 2026.
- SBA: 36.2M small businesses in the U.S. alone.
- U.S. Chamber: 58% of small businesses already using generative AI.

Sources:
- https://www.gartner.com/en/newsroom/press-releases/2025-08-26-gartner-predicts-40-percent-of-enterprise-apps-will-feature-task-specific-ai-agents-by-2026-up-from-less-than-5-percent-in-2025
- https://advocacy.sba.gov/2025/06/30/new-advocacy-report-shows-the-number-of-small-businesses-in-the-u-s-exceeds-36-million/
- https://www.uschamber.com/technology/artificial-intelligence/u-s-chambers-latest-empowering-small-business-report-shows-majority-of-businesses-in-all-50-states-are-embracing-ai

## 10. Wedge

Land connected and queryable, prove the learning loop, then scale the connection model.

- MVP-0: connect Granola, Slack, and Gmail; derive the brain; answer semantic, cross-source, temporal, and policy queries; surface proffered insights; and prove a small approved action (a Gmail send or a Calendar event). Build starts on Gmail first.
- MVP-1: the full take-action plus edit-driven learning loop, where approvals, edits, rejections, and outcomes improve the next proposal.
- MVP-2: scale connections with browser-use, covering Drive and SharePoint with no custom API integration.
- Platform: become the brain layer that coordinates work across the owner's existing tools.

## 11. Competition

ConnectAI is not trying to replace every system of record.

- Automation tools connect apps with rules. ConnectAI derives a brain and closes loops with judgment and learning.
- Copilots help individuals work faster. ConnectAI runs a continuous company loop.
- Breadth suites (Motion) cover many functions but have no learning brain.
- GTM coworkers (Gooseworks) learn within sales; ConnectAI learns across the whole company.

## 12. Moat

The platform compounds in three places.

- Per-business brain: voice, policies, customers, workflows, edge cases, accrued over time.
- Cross-business structural learning: privacy-first baselines from the shape of what works, never from stored content.
- Governed execution history: approvals, edits, rejections, and outcomes a fork cannot take.
- Ephemeral software, durable brain: store the brain and the data preciously; the dashboards on top are regenerable as models improve. The durable asset is the comprehension, not the UI.

## 13. Business Model

Self-host primary, managed cloud second. Sell the service, not seats.

- Self-host: a business runs the brain database and MCP server on its own infrastructure, owning the substrate and the data.
- Managed cloud: concierge onboarding, source connections, Company Brain seeding, the feed, the approval system, the connectors, and the action ledger, run for you.
- Usage upside on managed cloud: rewarded as more of the business runs through the loop.

Specific pricing is deliberately deferred. The principle: price as a partner aligned with value, not a per-seat tax.

## 14. Status and Ask

What is real today:

- Founding strategy and architecture in the planning docs.
- The keep-vs-rebuild line: lift the vault and Gmail connector from the predecessor codebase, rebuild the loop.
- The connection model (API plus browser-use) and the derived-durable lake design.

What is not real yet:

- No users.
- No revenue.
- No design-partner proof.
- No measured improvement curves.

Ask: build the brain layer for the self-improving company.

Use of funds: ship MVP-0 (connect Granola, Slack, and Gmail, derive the queryable brain, and prove a small approved action), then the MVP-1 learning loop, then MVP-2 browser-use scale, and grow from there to the company OS.
