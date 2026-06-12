# ConnectAI Visionary Deck

Audience: pre-seed VCs (founders who saw Tom Blomfield's "self-improving company" talk and want to build AI-native from day one)
Narrative: companies are moving from human hierarchy to self-improving AI-native loops, and ConnectAI commoditizes that loop for everyone who will never build it themselves.

## 1. Title

ConnectAI builds the substrate for self-improving companies, for everyone who will never build one by hand.

The next company is not a hierarchy of people passing information around. It is a set of loops that sense, decide, act, and learn. Those loops need a foundation: a company brain the business owns. ConnectAI is that substrate, a self-hostable governed-raw database plus a read-only MCP server (self-host first, managed cloud second). YC built the loop by hand; ConnectAI ships the brain it runs on out of the box, with the self-improving loop as the reference proof-of-concept.

Honest status: no users or revenue yet. This deck sells the company we are building.

## 2. The Old Operating Model

Most companies today are organized like a Roman legion: nested hierarchies with spans of control, where human beings are the conduit for information flowing up and down.

AI breaks that assumption. The mistake is to bolt AI onto the legion: copilots, +20-30% productivity, a more powerful engine on the old machine. The opportunity is to reimagine the company as recursive, self-improving AI loops.

- Knowledge lives in heads, meetings, Slack, email, docs, and tools.
- Most work never becomes reusable operating intelligence.
- Adding headcount increases coordination load.

## 3. The New Operating Model

Reimagine the company as recursive, self-improving loops, built from five layers.

- Sensor layer: signal from the outside world. Emails from customers, support tickets, cancellations, code changes, product telemetry.
- Policy layer: the rules. What it can do, what needs human permission, what must be logged.
- Tool layer: deterministic APIs. "Query my database," "look at my calendar."
- Quality gate: evals, safety filters, and human review for high-risk actions.
- Learning mechanism: the loop interacts with the real world, sees where it fails, and loops back to the top.

When all five hold, the company improves while it operates.

## 4. The Layer Everyone Is Missing

The market shipped four layers. The fifth is the whole game.

Suites can sense, decide, act, and prove what they did. None has the learning layer: the mechanism that watches what worked and what failed and regenerates the company so the same task succeeds tomorrow. That is the part YC built with engineers and merge requests, and the part an owner-operator will never build.

The canonical proof: a monitoring agent watches every query, sees when one fails, and asks what would have made it succeed (a new tool, an updated skills file, a new database view, a new index). It writes the code overnight, opens a merge request, and another agent reviews, merges, and deploys it. The same query succeeds the next morning. The company improves while you sleep. That is the difference between a sidekick (+20-30%) and a self-improving company.

Legibility is the precondition: if it was recorded, it happened to the AI; if it was not recorded, it did not happen to your intelligence. ConnectAI records the business by ingesting the tools it already runs on.

## 5. Insight

The moat is not the first action. It is week ten.

ConnectAI turns every approval, edit, rejection, and outcome into the training signal for the next loop. The brain gets measurably better at *your* business every week, taught by nothing more than the edits the owner would make anyway.

## 6. Product

ConnectAI is a self-hostable company brain, with a take-action feed as the reference proof-of-concept.

- Connect the tools the business already uses (Granola, Slack, and Gmail first; Drive and SharePoint on deck via browser-use).
- Derive a durable, governed-raw Company Brain (a database). You cannot pump 100,000 hours into a context window, so ConnectAI diarizes, aggregates, and synthesizes the business into its important parts, then hands the agent breadcrumbs back to the source. Self-host primary, managed cloud second.
- Serve: a read-only MCP server exposes the brain to any agent (Claude, Cursor, a CLI, an app), scoped to the workspace.
- Propose (reference loop): each day, a feed of "here is what I noticed, here is what I would do, tap to approve."
- Govern: the company brain sits in the middle, humans sit at the edge where the intelligence makes contact with reality. The approval gate is that edge; the action ledger is the audit surface.

## 7. What This Enables

Every function becomes a recursive loop, governed by one tap.

- Communication: an unanswered email becomes a drafted reply in the owner's voice.
- Sales: a cold lead becomes a re-engagement draft using the brain's rules.
- Finance: an overdue invoice becomes a gentle nudge.
- Operations: recurring manual work becomes a proposed action.

## 8. Why Now

The market is moving from copilots to a company that runs and improves itself.

- McKinsey estimates generative AI could add $2.6T-$4.4T in annual global economic value.
- Gartner expects 40% of enterprise apps to include task-specific AI agents by 2026.
- Microsoft reports 82% of leaders expect to use digital labor in the next 12-18 months.

Sources:
- https://www.mckinsey.com/capabilities/tech-and-ai/our-insights/The-economic-potential-of-generative-AI-The-next-productivity-frontier
- https://www.gartner.com/en/newsroom/press-releases/2025-08-26-gartner-predicts-40-percent-of-enterprise-apps-will-feature-task-specific-ai-agents-by-2026-up-from-less-than-5-percent-in-2025
- https://blogs.microsoft.com/blog/2025/04/23/the-2025-annual-work-trend-index-the-frontier-firm-is-born/

## 9. Market

Start with the owner who is the whole company. Become the loop for any company.

Owner-operators feel the pain first: they need more output but cannot add departments, and they will never hire an engineer to build a learning loop.

- SBA: 36.2M small businesses in the U.S.
- U.S. Chamber: 58% of small businesses say they use generative AI.

Sources:
- https://advocacy.sba.gov/2025/06/30/new-advocacy-report-shows-the-number-of-small-businesses-in-the-u-s-exceeds-36-million/
- https://www.uschamber.com/technology/artificial-intelligence/u-s-chambers-latest-empowering-small-business-report-shows-majority-of-businesses-in-all-50-states-are-embracing-ai

## 10. Moat

ConnectAI compounds around the company brain.

Day 1: a brain seeded from the owner's connected tools, default approvals.
Month 6: voice, policies, customers, edge cases, the action ledger, and learned preferences, all accrued and reversible.

The moat is the per-business brain plus the edit-driven learning loop, defended by privacy-first cross-business structural learning that lifts everyone's day-one baseline.

Store the brain and the data preciously. The software and dashboards on top are ephemeral: regenerable and disposable as the models improve. The durable asset is the comprehension, not the UI.

## 11. Business Model

Self-host primary, managed cloud second. Sell the service, not seats.

- Self-host: run the brain and MCP server on your own infrastructure, owning the substrate and the data.
- Managed cloud: concierge onboarding, source connections, brain seeding, the feed, the approval system, the connectors, and the ledger, run for you.
- Usage upside on managed cloud: rewarded as more of the business runs through the loop, aligned with owner-hours removed.

Specific pricing is deliberately deferred. The principle is alignment with value, not a per-seat tax.

## 12. Status

Pre-seed, pre-revenue, strategy-first.

- Built: the founding strategy and architecture in the planning docs, the keep-vs-rebuild line (lift the vault and Gmail connector from the predecessor codebase, rebuild the loop), the connection model, and the derived-durable lake design.
- Not yet: no users, no revenue, no claimed traction.
- Next: MVP-0, connect Granola, Slack, and Gmail, derive a queryable brain, and prove a small approved action (a Gmail send or a Calendar event). Then MVP-1, the edit-driven learning loop. Then MVP-2, browser-use scale to Drive and SharePoint.

## 13. Ask

Fund the commoditized self-improving company.

Use of funds: ship MVP-0 (connect Granola, Slack, and Gmail, derive a queryable brain, prove a small approved action), then the MVP-1 edit-driven learning loop, then MVP-2 browser-use scale, onboarding a hand-picked design-partner cohort along the way.

ConnectAI starts connected and queryable, with a thin proof of action. The long-term company is the setup-and-agent layer that makes any business queryable and actionable by an agent.
