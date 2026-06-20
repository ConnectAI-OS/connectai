# connectAI SEO/AEO Intake Slate

Date: 2026-06-18
Issue: CON-428
Packet type: intake
Owner: SEO/AEO Market and Keyword Researcher
Target property: connectAI blog
Gate: Gate A -> Gate B recommendation slate
Approval status:
- required_from: seo_gm
- state: pending

## Objective

Build the first ranked intake slate for connectAI blogs using current source-of-truth product positioning, existing blog inventory, and current SERP evidence, while avoiding competitor/comparison framing and minimizing duplicate topic risk.

## Sources checked

- `PRODUCT.md`
- `README.md`
- `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
- `docs/seo-aeo-agent-team-members.md`
- `docs/seo-aeo-factory-operations.md`
- `docs/seo-aeo-approval-boundaries.md`
- Existing blog inventory in `apps/web/src/content/blog/`
- Current web SERP snapshots captured on 2026-06-18 for:
  - `"company brain" business AI`
  - `"queryable company"`
  - `"AI approval workflow"`
  - `"read-only MCP server"`
  - `"self-hosted MCP server" business`
  - `"AI answers with citations"`
  - `"human in the loop" AI approvals small business`

## Intake ranking logic

- Prioritize implementation-shaped queries over more thesis-level "why" terms already covered in the current series.
- Prefer topics that map directly to connectAI's durable product claims: self-hosted company brain, governed raw database, read-only MCP access, approval-governed actions, citations/freshness/coverage, edit-driven learning, and source-connected ingestion.
- Penalize candidate topics with high overlap against the current eight-post "Why ConnectAI" sequence.
- Exclude competitor/comparison/alternatives framing and anything that would require Sebastian pre-approval.

Scoring guide:
- `Intent clarity`: whether the current SERP suggests a stable informational or solution-seeking query.
- `Product fit`: how directly the query matches current connectAI positioning.
- `Cannibalization risk`: overlap with the existing published series.
- `Priority`: overall queue recommendation for the first slate.

## Existing content baseline

The current series already covers:

- self-hostable company brain
- queryable company
- tool-connected ingestion
- approval workflows vs autopilot
- company brain as durable asset
- citations, freshness, and coverage
- edit-driven learning
- owner-hours returned

Implication:
- The first slate should mostly move down-funnel into "how," "what," "checklist," "setup," "security," and "operational proof" angles instead of repeating category essays.

## SERP evidence summary

- `company brain` and `queryable company` both show recent category-creation content and vendor explainers, which validates demand but also signals higher thought-leadership saturation.
- `AI approval workflow` and `human in the loop AI` show guide-style and implementation-style results, which is a good fit for practical connectAI content.
- `read-only MCP server` shows GitHub and docs-heavy results, which signals technical, high-intent search demand with room for a business-data angle.
- `AI answers with citations` shows trust/governance explainer content, which supports checklist and evaluation formats more than another pure manifesto.
- `owner-hours saved` remains sparse and mixed; it is better as support content than a first-wave priority query.

## Ranked intake slate

### 1. What Is a Read-Only MCP Server for Company Data?

- Working title: `What is a read-only MCP server, and why does it matter for company data?`
- Target asset: net-new blog post
- Primary query hypothesis: `read-only MCP server`
- Persona: AI-native founder, technical operator
- Intent: informational with strong product-evaluation intent
- Buyer stage: problem-aware / solution-aware
- Intent clarity: high
- Product fit: high
- Cannibalization risk: low
- Priority: highest
- Why now: current SERP is technical and fragmented; connectAI can own the business-data framing with a concrete security posture.
- Source basis:
  - `README.md` on OAuth-authenticated read-only MCP access
  - `PRODUCT.md` on owner trust and visible governance
  - existing blog series for internal linking
- SERP / AI-answer evidence:
  - Current results skew toward GitHub projects, docs, and infrastructure examples rather than business explainers.
  - This suggests room for a plain-language, product-led explainer with technical credibility.
- Risk class: `R1`
- Assumptions:
  - Searchers need both definition and risk framing, not only protocol details.
  - A read-only angle differentiates from generic MCP listicles.
- Unresolved risks:
  - Query may stay relatively technical and niche until MCP demand broadens further.

### 2. How to Self-Host a Company Brain in Postgres

- Working title: `How to self-host a company brain on your own infrastructure`
- Target asset: net-new blog post
- Primary query hypothesis: `self-hosted company brain`
- Persona: technical founder, infra-conscious buyer
- Intent: how-to / evaluation
- Buyer stage: solution-aware
- Intent clarity: medium-high
- Product fit: high
- Cannibalization risk: medium
- Priority: highest
- Why now: self-host is a core product claim, and the current published content establishes the thesis without yet owning the implementation query.
- Source basis:
  - `README.md`
  - `SELF_HOSTING.md`
  - `PRODUCT.md`
- SERP / AI-answer evidence:
  - Adjacent search results for self-hosted knowledge-base and MCP-server queries are active, but few results connect self-hosting to a governed company-brain architecture.
- Risk class: `R1`
- Assumptions:
  - Searchers care about architecture, trust posture, and what self-host actually changes operationally.
- Unresolved risks:
  - Must avoid drifting into unsupported step-by-step setup claims unless the brief grounds them in `SELF_HOSTING.md`.

### 3. AI Approval Workflow Checklist for Small Businesses

- Working title: `AI approval workflow checklist for small-business operations`
- Target asset: net-new blog post
- Primary query hypothesis: `AI approval workflow`
- Persona: founder, operations lead
- Intent: practical informational / evaluation
- Buyer stage: problem-aware
- Intent clarity: high
- Product fit: high
- Cannibalization risk: medium
- Priority: highest
- Why now: the current published post proves the thesis; a checklist-format article can target a more explicit operational query.
- Source basis:
  - `apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md`
  - `docs/seo-aeo-approval-boundaries.md`
  - `PRODUCT.md`
- SERP / AI-answer evidence:
  - Current results include governance guides, approval-design content, and HITL workflow explainers.
  - That is compatible with a structured checklist and safety/governance framing.
- Risk class: `R1`
- Assumptions:
  - Searchers want criteria and guardrails, not only conceptual argument.
- Unresolved risks:
  - Needs careful scope control so it remains useful outside a pure enterprise procurement context.

### 4. How to Connect Your Own Agent to a Company Brain Over MCP

- Working title: `How to connect your own agent to a company brain over MCP`
- Target asset: net-new blog post
- Primary query hypothesis: `connect agent to MCP server`
- Persona: technical founder, developer
- Intent: how-to / implementation
- Buyer stage: solution-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: low
- Priority: high
- Why now: connectAI's product promise includes pointing Claude, Cursor, or a custom app at the brain, but the current series does not yet target that practical task.
- Source basis:
  - `README.md`
  - `DEMO.md`
  - `planning/specs/agent-demo-substrate/CONNECT_AGENTS.md`
- SERP / AI-answer evidence:
  - MCP demand is expanding, but business-facing guidance remains sparse compared with tool-specific docs.
- Risk class: `R1`
- Assumptions:
  - Searchers want a concrete bridge from "I have a brain" to "my agent can query it safely."
- Unresolved risks:
  - Query variants may be fragmented across clients rather than centered on one canonical term.

### 5. What Should Go Into a Company Brain and What Should Stay in Source Systems?

- Working title: `What belongs in a company brain, and what should stay in source systems?`
- Target asset: net-new blog post
- Primary query hypothesis: `what is a company brain`
- Persona: founder, technical operator
- Intent: educational / architecture evaluation
- Buyer stage: problem-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: medium-high
- Priority: high
- Why now: this sharpens the "brain, not system of record" claim in `README.md`, which is central to differentiation.
- Source basis:
  - `README.md`
  - `PRODUCT.md`
  - `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
- SERP / AI-answer evidence:
  - Current category results define the term but do not clearly explain system-of-record boundaries.
- Risk class: `R1`
- Assumptions:
  - A boundary-setting post can convert category interest into trust.
- Unresolved risks:
  - Needs strong differentiation from the existing "company brain is the asset" article.

### 6. How to Make AI Answers Verifiable Before You Trust Them

- Working title: `How to verify AI answers with citations, freshness, and coverage`
- Target asset: net-new blog post
- Primary query hypothesis: `AI answers with citations`
- Persona: founder, operator, buyer doing diligence
- Intent: checklist / evaluation
- Buyer stage: solution-aware
- Intent clarity: medium-high
- Product fit: high
- Cannibalization risk: medium
- Priority: high
- Why now: the live blog covers the principle; a verification checklist can target a more operational query.
- Source basis:
  - `apps/web/src/content/blog/2026-06-30-why-citations-freshness-and-coverage-matter.md`
  - `README.md`
- SERP / AI-answer evidence:
  - Existing results emphasize trustworthy AI and enterprise search, which supports a checklist format.
- Risk class: `R1`
- Assumptions:
  - Searchers are looking for a framework they can apply across vendors.
- Unresolved risks:
  - Must avoid sounding generic; examples need to stay grounded in connectAI's product model.

### 7. How to Turn Gmail, Calendar, Slack, and Meeting Notes Into One Company Brain

- Working title: `How to turn Gmail, Calendar, Slack, and meeting notes into one company brain`
- Target asset: net-new blog post
- Primary query hypothesis: `connect business tools to AI`
- Persona: founder, operations lead
- Intent: implementation / solution exploration
- Buyer stage: solution-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: medium
- Priority: high
- Why now: connector breadth is a strong product proof, and the current series sets up the "tools you already use" idea without an explicit integration-shaped article.
- Source basis:
  - `README.md` connector list
  - `apps/web/src/content/blog/2026-06-27-why-connectai-starts-with-tools-you-use.md`
- SERP / AI-answer evidence:
  - Adjacent search results around AI knowledge bases and enterprise search indicate demand for "without migration" messaging.
- Risk class: `R1`
- Assumptions:
  - Searchers need the source map and the value of combined context.
- Unresolved risks:
  - Needs a clear angle beyond a connector inventory page.

### 8. Why Read-Only Access Matters Before You Let an Agent Touch Company Systems

- Working title: `Why read-only access matters before you let an AI agent touch company systems`
- Target asset: net-new blog post
- Primary query hypothesis: `read only ai agent access`
- Persona: security-conscious founder, technical evaluator
- Intent: educational / risk evaluation
- Buyer stage: solution-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: low
- Priority: high
- Why now: trust posture is central to connectAI, and current MCP search results are still mostly technical rather than governance-led.
- Source basis:
  - `README.md`
  - `PRODUCT.md`
  - `docs/seo-aeo-approval-boundaries.md`
- SERP / AI-answer evidence:
  - Current read-only MCP examples focus on infrastructure and observability, leaving room for a business-governance framing.
- Risk class: `R1`
- Assumptions:
  - Risk-reduction language will resonate with security-aware evaluators.
- Unresolved risks:
  - Search term may need title testing because demand is concept-driven rather than canonical.

### 9. How Owner Edits Train an AI System Without Hand-Building Rules

- Working title: `How owner edits train an AI system without another settings page`
- Target asset: net-new blog post
- Primary query hypothesis: `AI learns from edits`
- Persona: founder, AI-native operator
- Intent: educational / product evaluation
- Buyer stage: problem-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: medium
- Priority: medium-high
- Why now: this is a strong differentiation claim, but the current post already occupies the category term.
- Source basis:
  - `apps/web/src/content/blog/2026-07-01-why-edit-driven-learning-is-the-moat.md`
  - `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
- SERP / AI-answer evidence:
  - Current search results suggest growing interest in company-brain and learning-loop concepts, but term ownership is still early.
- Risk class: `R1`
- Assumptions:
  - A more practical framing could outperform a pure moat narrative.
- Unresolved risks:
  - High internal overlap; likely better as a refresh/derivative piece than first-wave priority.

### 10. What Questions Should You Ask a Company Brain First?

- Working title: `10 questions to ask your company brain first`
- Target asset: net-new blog post
- Primary query hypothesis: `company brain examples`
- Persona: founder, new evaluator
- Intent: educational / activation
- Buyer stage: solution-aware
- Intent clarity: medium
- Product fit: medium-high
- Cannibalization risk: medium
- Priority: medium-high
- Why now: list-style activation content can convert abstract category interest into product imagination.
- Source basis:
  - `README.md` demo scenarios
  - `PRODUCT.md`
  - existing queryable-company article
- SERP / AI-answer evidence:
  - Current category results define the idea but do not provide many practical starter-question formats.
- Risk class: `R1`
- Assumptions:
  - Searchers want examples they can reuse in demos and evaluations.
- Unresolved risks:
  - Query itself may not be a high-volume head term.

### 11. Why AI Actions Need a Ledger, Not Just a Log

- Working title: `Why AI actions need a ledger, not just a log`
- Target asset: net-new blog post
- Primary query hypothesis: `AI audit trail`
- Persona: technical evaluator, operator
- Intent: educational / governance
- Buyer stage: solution-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: low
- Priority: medium-high
- Why now: the append-only ledger is a strong architecture point with relatively low overlap in the current series.
- Source basis:
  - `README.md`
  - `apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md`
- SERP / AI-answer evidence:
  - Current trust/governance search space is active, and ledger language can differentiate from generic logging articles.
- Risk class: `R1`
- Assumptions:
  - Buyers evaluating actions and approvals care about reversibility and accountability.
- Unresolved risks:
  - Query language may need testing because "ledger" is not always the dominant search term.

### 12. How to Evaluate Whether an AI Knowledge Layer Is Actually Current

- Working title: `How to tell whether your AI knowledge layer is actually current`
- Target asset: net-new blog post
- Primary query hypothesis: `AI data freshness`
- Persona: operator, buyer doing diligence
- Intent: checklist / evaluation
- Buyer stage: solution-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: medium
- Priority: medium
- Why now: freshness is important, but this could cannibalize the broader citations/freshness/coverage post if not differentiated.
- Source basis:
  - `apps/web/src/content/blog/2026-06-30-why-citations-freshness-and-coverage-matter.md`
  - `README.md`
- SERP / AI-answer evidence:
  - Freshness questions appear in trustworthy-AI content, but often as one subsection rather than a standalone piece.
- Risk class: `R1`
- Assumptions:
  - A single-focus operational article may perform on long-tail queries and support internal linking.
- Unresolved risks:
  - Could be better treated as a subsection of a broader trust checklist.

### 13. How to Measure AI by Owner-Hours Returned

- Working title: `How to measure AI by owner-hours returned`
- Target asset: net-new blog post
- Primary query hypothesis: `owner hours saved ai`
- Persona: founder, small-business operator
- Intent: educational / ROI framing
- Buyer stage: problem-aware
- Intent clarity: low-medium
- Product fit: medium-high
- Cannibalization risk: high
- Priority: medium-low
- Why now: the concept is differentiated, but search evidence is sparse and the current post already covers the thesis directly.
- Source basis:
  - `apps/web/src/content/blog/2026-07-02-why-owner-hours-are-the-real-metric.md`
  - `PRODUCT.md`
- SERP / AI-answer evidence:
  - Current results are mixed and weakly centered on the exact phrase.
- Risk class: `R1`
- Assumptions:
  - The phrase may still work as thought-leadership support even if pure search demand is limited.
- Unresolved risks:
  - Low direct demand and high overlap with existing content.

### 14. What Makes a Company Queryable Instead of Just Searchable?

- Working title: `What makes a company queryable instead of just searchable?`
- Target asset: net-new blog post
- Primary query hypothesis: `queryable company`
- Persona: AI-native founder
- Intent: category education
- Buyer stage: problem-aware
- Intent clarity: medium
- Product fit: high
- Cannibalization risk: high
- Priority: low
- Why now: the term is live in market conversations, but the existing series already covers it well.
- Source basis:
  - `apps/web/src/content/blog/2026-06-26-why-your-company-should-be-queryable.md`
  - `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
- SERP / AI-answer evidence:
  - Current results show active category education by adjacent players and commentary, validating the term but reducing urgency for another near-duplicate piece.
- Risk class: `R1`
- Assumptions:
  - The better move is to support the existing post with derivative long-tail pieces rather than reprioritize the head term immediately.
- Unresolved risks:
  - High cannibalization with existing content and limited incremental value for the first slate.

## Top 3 Gate B recommendation

Move these three items into Gate B first:

1. `What is a read-only MCP server, and why does it matter for company data?`
   - Best combination of product fit, low overlap, and technical-commercial intent.
   - Gives connectAI a chance to own a term cluster currently dominated by infra examples and docs.
2. `How to self-host a company brain on your own infrastructure`
   - Strong match to the repo's actual product claim and likely stronger down-funnel intent than another category essay.
   - Can pull directly from existing self-host documentation and product proof.
3. `AI approval workflow checklist for small-business operations`
   - The approval thesis is already articulated; a checklist article gives it a more search-shaped execution format with lower abstraction.

## Recommended sequencing after Gate B

- First wave: items 1-4
- Second wave: items 5-8
- Hold / refresh later: items 9-14

## Explicit duplicate / cannibalization cautions

- Do not send another head-term `queryable company` or `company brain` manifesto into Gate B yet.
- Do not use `X vs Y`, competitor, comparison, or alternatives framing without Sebastian pre-approval.
- Keep "owner-hours" and "edit-driven learning" as derivative/support content unless new evidence raises their direct search value.

## Evidence

- Repo evidence:
  - `README.md` confirms the durable product claims: self-hostable company-brain database, read-only OAuth MCP server, 17 connectors, governed raw storage, and append-only ledger.
  - `PRODUCT.md` confirms audience, owner-governed action model, and trust posture.
  - `planning/SELF_IMPROVING_COMPANY_REFRAME.md` confirms the thesis language around queryable companies, company brains, and learning loops.
  - Existing blog inventory shows eight published/revised thesis posts already cover the category head terms.
- External evidence:
  - Current 2026 SERPs show active result sets for `company brain`, `queryable company`, `AI approval workflow`, `read-only MCP server`, and trustworthy AI answer themes.
  - `read-only MCP server` results remain mostly technical and docs-heavy, which creates room for connectAI's business-data framing.
  - `AI approval workflow` and HITL queries show checklist/guide patterns, which match an operational content format.
  - `owner-hours saved` search remains weak and mixed relative to the rest of the slate.

## Assumptions

- The next best SEO move is to convert current product-positioning themes into operational long-tail content rather than extend the manifesto series first.
- connectAI wants near-term search demand with practical product fit more than broad category essays.
- No fresh GSC data was required for this intake pass because the issue scoped work to source docs and slate construction, not submission or live performance review.

## Unresolved risks

- This slate uses current SERP evidence and repo sources, but it does not include Search Console impression/click data for the existing eight posts.
- Some MCP-related queries are still emerging and may need title testing rather than one canonical keyword bet.
- Several attractive category terms already have internal overlap from the current series; brief authors will need strict differentiation controls.

## Verdict

- done_verdict: `done`
- Success metrics check:
  - complete clusters: `pass`
  - evidence-backed recommendations: `pass`
  - query expansion: `pass`
  - avoided duplicate / cannibalizing topics: `pass with cautions`

## Next owner

- `SEO/AEO General Manager`

## Next action

- Approve the top 3 Gate B picks and route them to:
  - Market/Keyword + GEO cross-check for final answer-block needs if desired
  - Content Brief Strategist for brief packet creation on the selected topic
