# ConnectAI VC Pitch Deck

Audience: pre-seed VCs (founders who saw Tom Blomfield's "self-improving company" talk and want to build AI-native from day one)
Source of truth: the ConnectAI founding-strategy planning docs in this repo, especially `planning/SELF_IMPROVING_COMPANY_REFRAME.md` and `planning/SELF_IMPROVING_COMPANY_PIVOT.md`
Structure: Forum Ventures "Eureka Moment" template (Team, Aha Moment, Impact, Vision, Solution, Market, Traction), preceded by a title cover. Eight slides, under Forum's ~10-page limit, light on product detail, no unproven points left hanging.
Reference: https://www.forumvc.com/playbooks/pitch-decks-that-raise-guide

## 1. Cover

The self-hostable company brain. Out of the box.

ConnectAI is a governed-raw database that ingests the tools a business already uses, plus a read-only MCP server that serves that brain to any agent. Self-host first, managed cloud second. The self-improving loop is the reference proof-of-concept that runs on top.

Pre-revenue. This round funds MVP-0: a brain that is connected, queryable (in the product and over MCP), and proves a first approved action through the reference loop.

## 2. Team

Two technical founders who have already built ConnectAI's hardest parts, in production.

Joi Thorarensen, CEO / CTO:

Hi, I'm Joi. I build the unglamorous machinery that makes AI actually work in production. As a Principal Engineer at SS&C Intralinks I own the platform behind a $20M+ ARR SaaS, and years before RAG was a buzzword I shipped a real ingestion and RAG pipeline: 12+ integrations, ~1M docs a year. I later took it MCP-native (FastMCP), and I built the predecessor product's credential vault on Infisical, which ConnectAI lifts today. I care about this problem because I keep living it: every company I have worked in rebuilds the same plumbing by hand. ConnectAI is me deciding to sell the result instead. (Northeastern, BS Computer Science.)

Sebastian Tommasi, COO / CMO:
- Secure-systems engineer: firewall engine and networking for LionOS, a secure embedded OS (Trustworthy Systems).
- Ran regulated operations as a cGMP chemist, 100% audit record. The backbone of our privacy posture.
- Full-stack builder: Bike2Beans, Chem Tools, a MERN LMS.
- Chemistry to CS: master's at Northeastern, 3.9 GPA. BS Chemistry, High Distinction, WPI.

Every hard part of ConnectAI is something we have already shipped:
- Company Brain: an ingestion and RAG pipeline at ~1M docs a year, in production.
- Session vault: built on Infisical in the predecessor product.
- Agent and tools: MCP-native platform architecture.
- Trust and governance: a secure-OS and cGMP-audit track record.

## 3. Aha Moment

Every company that wants a self-improving loop builds it by hand. No one sells the result.

YC showed it: engineers wrote a monitoring agent, let it watch what failed, regenerate the system overnight, and open the PRs by hand. The same task worked the next morning. Every founder who saw the talk wants it. Nobody sells it.

Four of the five layers (sensor, policy, tools, quality gate) are shipped. The fifth, the learning brain, is missing from every product. No one occupies the full intersection: ingest your tools, derive a brain, approve in one tap, learn from your edits. That gap is the opening.

## 4. Impact

Commoditize the engineer who improves the system, and the company improves while you sleep.

A copilot bolted onto the org chart buys you 20 to 30%: a stronger engine on the old machine. A self-improving loop compounds. The same task runs better tomorrow, and better again the day after, with no platform team. The constraint becomes tokens, not headcount.

- A step-change, not an increment: the company gets better at your business overnight.
- The improvement state is the asset: voice, policies, and edge cases compound into a brain no competitor can copy. Leaving means starting from zero.
- Governed execution history: approvals, edits, and outcomes become signal a fork can't take with it.
- Tokens, not headcount: teams now hit demo day at a fraction of the headcount.

## 5. Vision

Plaid for Agent Knowledge.

ConnectAI becomes the layer every business runs an agent on: the brain a business owns, served over MCP. It reaches the companies that will never write a line of code: a salon, a three-person agency, a plumber.

- The layer, not the app: the durable product is the brain (a self-hostable database) plus the read-only MCP server over it. Self-host primary, managed cloud second. Any agent reads the brain over MCP.
- Two ways to run it: self-host on your own infrastructure, or use managed cloud (managed setup, a monthly platform, and upside as more of the business runs through the loop). The substrate is the same either way.
- Ephemeral software, durable brain: the UI is disposable and regenerates as models improve. The brain is what we keep.

## 6. Solution

A self-hostable company brain plus a read-only MCP server. The reference loop runs on top.

The product is the substrate: a governed-raw database derived from the tools a business already uses, served to any agent over a read-only MCP server. Self-host primary, managed cloud second.

The reference proof-of-concept is a self-improving loop. The owner opens a feed of actions, not a dashboard. "Three leads went cold while you were on a job. I drafted replies in your voice. Approve to send." One tap to act, edit, or reject. The edit teaches the brain. It runs as the live hosted demo, proving what the substrate makes possible.

Connect -> derive -> serve over MCP, then the reference loop: notice -> propose -> learn.

- Connections: native connectors for Granola, Slack, and Gmail. A secured browser agent covers the long tail. Onboarding a tool is a login, not an integration project.
- Trust, a marketed feature: the brain is workspace-isolated, encrypted at rest, and self-hostable, so the company's most sensitive intelligence can stay on its own infrastructure. In the reference loop, high-impact actions wait for one-tap approval, the vault stores sessions never passwords, and every action is logged.

## 7. Market and why now

The infrastructure is finally here, and the buyer already believes it.

- 36.2M U.S. small businesses. The reachable market ConnectAI serves: a salon, an agency, a plumber. SBA, 2025.
- 58% already use generative AI, up from 40% a year earlier. U.S. Chamber, 2025.
- 10% already use AI agents, the exact wedge ConnectAI sells. Intuit QuickBooks, 2025.
- 40% of enterprise apps will ship task-specific agents by 2026, up from under 5% in 2025. Gartner.
- $450B projected agentic-AI software revenue by 2035, ~30% of all enterprise software. Gartner.

Even on the Census Bureau's stricter count, adoption is 17 to 20%, and under 20% for the smallest firms. Big firms are in; small firms are not yet. That gap is the white space ConnectAI serves.

Sources:
- https://advocacy.sba.gov/2025/06/30/new-advocacy-report-shows-the-number-of-small-businesses-in-the-u-s-exceeds-36-million/
- https://www.uschamber.com/technology/artificial-intelligence/u-s-chambers-latest-empowering-small-business-report-shows-majority-of-businesses-in-all-50-states-are-embracing-ai
- https://quickbooks.intuit.com/r/small-business-data/april-2025-survey/
- https://www.gartner.com/en/newsroom/press-releases/2025-08-26-gartner-predicts-40-percent-of-enterprise-apps-will-feature-task-specific-ai-agents-by-2026
- https://www.census.gov/library/stories/2026/05/ai-use-businesses.html

## 8. Traction

Startups build this by hand. Enterprise is converting to it.

Traction for a category this new is demand, not revenue, and it already shows from both ends of the market. ConnectAI commoditizes the loop for the 36.2M businesses in between, who will never build it themselves.

- Bottom-up, startups: every AI-native team is wiring its own self-improving loop by hand right now, proving the demand by building it. A commodity wins them.
- Top-down, enterprise: organizational AI use jumped to 78% in 2024, from 55% a year earlier (Stanford AI Index). The buyer is converting fast.

What this round buys:
- MVP-0: connect Granola, Slack, Gmail. Derive the brain. Answer cross-source, temporal, and policy queries. Approve a Gmail send or Calendar event that executes and logs.
- MVP-1: the full learning loop. Your edit improves the next proposal.
- MVP-2: browser-use scale. One long-tail tool (Drive or SharePoint) onboarded by a single login.

The hard parts already run in production (see Team). Metrics this round: query coverage, grounding, time to first insight, action completion. The ask: fund MVP-0, where a founder gets a real insight from their own brain and approves an action that executes and logs.
