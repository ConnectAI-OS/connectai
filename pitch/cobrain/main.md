# CoBrain VC Pitch Deck

Audience: pre-seed VCs (founders who saw Tom Blomfield's "self-improving company" talk and want to build AI-native from day one)
Source of truth: the CoBrain founding-strategy planning docs in this repo, especially `planning/SELF_IMPROVING_COMPANY_REFRAME.md` and `planning/SELF_IMPROVING_COMPANY_PIVOT.md`
Structure: Forum Ventures "Eureka Moment" template (Team, Aha Moment, Impact, Vision, Solution, Market, Traction), preceded by a title cover. Eight slides, kept under Forum's ~10-page limit, light on product detail, no unproven points left hanging.
Reference: https://www.forumvc.com/playbooks/pitch-decks-that-raise-guide

## 1. Cover

The setup-and-agent layer that makes your whole business queryable and actionable by an agent.

Connect the tools a company already uses, derive a durable company brain, propose the next action, and execute approved work through an agent loop.

Pre-users, pre-revenue. This round funds MVP-0: prove the company is connected and queryable, with a thin proof that an approved action executes.

## 2. Team

We did not raise to build the hard parts. We already shipped them, in production, separately.

Joi Thorarensen, CEO / CTO:
- Principal Software Engineer at SS&C Intralinks: owns the platform behind a $20M+ ARR alternative-investments SaaS.
- Built a production data-ingestion and AI-transformation pipeline (12+ integrations, around 1M documents a year) and helped stand up its RAG pipeline before RAG was mainstream.
- MCP and agentic platform architecture (hexagonal services, FastMCP) built for AI-native workflows.
- Prior startup Stafr: built the credential vault on self-hosted Infisical, the session vault CoBrain lifts.
- Northeastern University, BS Computer Science.

Sebastian Tommasi, COO / CMO:
- Secure-systems engineering: built a firewall rule engine and a core networking module for LionOS, a secure embedded OS (Trustworthy Systems).
- Regulated-industry operations: cGMP production chemist with a 100% audit-success record, the discipline behind CoBrain's privacy-as-a-feature posture.
- Full-stack builder: Bike2Beans, Chem Tools, and a MERN learning platform.
- Switched from chemistry to a CS master's at Northeastern (3.9 GPA) after a BS in Chemistry, High Distinction, at WPI.

Founder-market fit, every hard part already shipped:
- Company Brain (ingestion + RAG): Joi shipped around 1M docs per year in production.
- Session vault: Joi already built it on self-hosted Infisical at Stafr.
- Agent and tool layer (MCP): Joi built MCP-native platform architecture.
- Trust and governance: Sebastian's secure-OS and cGMP-audit track record.

## 3. Aha Moment

Every company that wants a self-improving loop builds it by hand. No one sells the result.

YC showed it: engineers wrote a monitoring agent that watched what failed, regenerated the system overnight, and merged the PRs by hand, so the same task succeeded the next morning. Every founder who saw the talk wants it. There is no commodity that ships it.

A self-improving loop has five layers: sensor, policy, tools, the quality gate, and the learning mechanism. The market shipped four. The fifth, the learning brain, is missing from every product, and no verified player occupies the full intersection: ingest the tools you already use, derive a durable brain, one-tap approve, learn from your edits. That gap is the aha.

## 4. Impact

Commoditize the engineer who improves the system, and the company improves while you sleep.

A copilot bolted onto the org chart buys plus 20 to 30%, a stronger engine on the old machine. A self-improving loop compounds: the same task succeeds tomorrow, then better the day after, with no platform team. The constraint becomes tokens, not headcount.

- A step-change, not an increment: the company gets better at your specific business overnight.
- The improvement state is the asset: voice, policies, workflows, and edge cases compound into a brain a competitor cannot copy. Leaving means starting from zero.
- Governed execution history: approvals, edits, rejections, and outcomes become proprietary signal a fork cannot take.
- Spend tokens, not headcount: companies now reach demo day with far more revenue per employee.

## 5. Vision

Make the self-improving company a building block any owner can buy.

Long term, CoBrain is the setup-and-agent layer that makes any business queryable and actionable by an agent. It generalizes to the companies that will never write a skill file: a salon, a three-person agency, a plumber.

- Sell the service, not seats: price as a partner aligned with owner-hours removed, not a per-seat tax. Managed setup, a monthly platform, and usage upside as more of the business runs through the loop.
- Ephemeral software, durable brain: the dashboards on top are regenerable as models improve. The durable asset is the comprehension, not the UI.

## 6. Solution

A managed self-improving company OS. The customer manages nothing.

The owner opens a take-action feed, not a dashboard: "Three leads went cold while you were on a job. I drafted re-engagement replies in your voice. Approve to send." One tap to act, edit, or reject. The edit teaches the brain.

Connect -> derive -> notice -> propose -> learn.

- Connections: first-class connectors for Granola, Slack, and Gmail, plus a secured browser-use agent for the long tail. Onboarding a tool is a login, not an integration project.
- Trust, a marketed feature: high-impact actions need a one-tap approval at the human edge. The session vault stores logins, never raw passwords. Every approved action is logged.

## 7. Market and why now

The infrastructure is finally here, and the buyer already believes the thesis.

- 36.2M U.S. small businesses, the reachable market CoBrain generalizes to. SBA, 2025.
- 58% of small businesses already use generative AI, up from 40% a year earlier. U.S. Chamber of Commerce, 2025.
- 10% already use AI agents specifically, the exact wedge CoBrain sells. Intuit QuickBooks, 2025.
- 40% of enterprise apps will ship task-specific AI agents by 2026, up from less than 5% in 2025. Gartner.
- $450B projected agentic-AI software revenue by 2035, roughly 30% of all enterprise software. Gartner.

Even on the U.S. Census Bureau's stricter definition, AI use runs 17 to 20% of businesses, and under 20% for the smallest firms. That gap, big firms already in and small firms not yet, is the white space CoBrain serves.

Sources:
- https://advocacy.sba.gov/2025/06/30/new-advocacy-report-shows-the-number-of-small-businesses-in-the-u-s-exceeds-36-million/
- https://www.uschamber.com/technology/artificial-intelligence/u-s-chambers-latest-empowering-small-business-report-shows-majority-of-businesses-in-all-50-states-are-embracing-ai
- https://quickbooks.intuit.com/r/small-business-data/april-2025-survey/
- https://www.gartner.com/en/newsroom/press-releases/2025-08-26-gartner-predicts-40-percent-of-enterprise-apps-will-feature-task-specific-ai-agents-by-2026
- https://www.census.gov/library/stories/2026/05/ai-use-businesses.html

## 8. Traction

Pre-revenue, but the hard parts already run in production. This round ships the loop.

We are pre-users and pre-revenue. The risk in a deck like this is whether the hard parts work. They already do: the ingestion and RAG pipeline, the credential vault, and the MCP agent layer are shipped in production. This round assembles them into the loop.

What this round buys:
- MVP-0: connect Granola, Slack, Gmail. Derive the brain. Answer semantic, cross-source, temporal, and policy queries. Approve a Gmail send or Calendar event that executes and logs.
- MVP-1: the full take-action plus edit-driven learning loop, where the owner's edit improves the next proposal.
- MVP-2: browser-use scale, one long-tail tool (Drive or SharePoint) onboarded by a single login.

Metrics this round: query coverage and grounding, time to first insight, action completion. Acceptance rate and edit magnitude land with MVP-1. The first milestone, and the ask: a founder gets a real insight from a brain derived from their tools, and approves a small action that executes and logs.
