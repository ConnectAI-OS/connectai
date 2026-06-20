# connectAI SEO/AEO Agent Team Members

## Source-of-truth and scope
- Team-level operating contract: `/home/thor/.paperclip/instances/default/companies/ca79c1b7-80d7-443d-af67-930d4238be96/agents/b73c8400-62ea-4614-94dc-4266fc760249/instructions/AGENTS.md`
- Factory cadence and queue orchestration: `docs/seo-aeo-factory-operations.md`
- Manager workflow: `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-seo-manager/SKILL.md`
- Approval matrix: `docs/seo-aeo-approval-boundaries.md`
- Handoff packet schema: `docs/seo-aeo-handoff-artifacts.md`
- Technical support skill docs:
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-keyword-research/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-geo-audit/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-content-brief/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-technical-seo/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-internal-linking/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-schema/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-search-console/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-cta-review/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-cms-publisher/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-performance-monitor/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-digital-pr/SKILL.md`
  - `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-eeat-review/SKILL.md`

## Skill name normalization
- Current source-of-truth skill names are the installed `connectai-*` skills above.
- Legacy shorthand labels should be interpreted as:
  - `seo-audit` -> `connectai-technical-seo`
  - `ai-seo` -> `connectai-geo-audit`

## Reporting structure
- All specialist agents report to: `connectAI SEO/AEO General Manager`.
- General Manager escalation for approval: final R3/R4 decisions and publishing approvals route to Sebastian.
- All ambiguous or missing facts follow: **GM first, then `withInterview`, then Sebastian if unresolved**.

## Team roster (15 members)

| # | Role | Agent scope | Primary capability | Skill hook(s) | Done definition |
| - | ---- | ----------- | ----------------- | ------------- | -------------- |
| 1 | SEO/AEO General Manager | `/agents/b73c8400-62ea-4614-94dc-4266fc760249` | Coordinates routing, risk, approval state, and reporting for the SEO/AEO factory. | `connectai-seo-manager` | Work packet accepted, risks classified, gates B/C/D complete, blockers routed, final disposition logged for each task. |
| 2 | SEO/AEO Market and Keyword Researcher | `/agents/0199abb5-87de-458f-8060-78fb8b94714f` | Prioritizes keyword clusters, buyer intent, and query opportunities. | `connectai-keyword-research` | Cluster list approved with source-backed rationale, difficulty and intent labels, and handoff packet for brief authoring. |
| 3 | AI Search and GEO Specialist | `/agents/1d02bcf6-de9f-4322-a432-39908ab6ebd9` | Defines AI retrieval visibility, answer snippets, and GEO readiness requirements. | `connectai-geo-audit` | Content and briefs include AI-answer extractability checks, answer blocks, and citation expectations. |
| 4 | SEO/AEO Content Brief Strategist | `/agents/2e41aefd-f857-4723-a875-957ddf335dc3` | Converts approved opportunities into production briefs with intent, angle, source requirements, CTA, and CTA direction. | `connectai-content-brief` | Published brief packet contains query map, source plan, outline, schema notes, and QA exit criteria. |
| 5 | Google Search Console and Indexing Specialist | `/agents/3e21f7b9-f8ea-4fc5-ac9d-25eec61f00e1` | Runs indexability and post-publish console handoff checks for approved canonical URLs. | `connectai-search-console` | URL list accepted only with canonical+publish approvals and preflight indexability evidence attached. |
| 6 | Technical SEO Specialist | `/agents/55c2f2c0-9428-424e-9c29-290de0cb4ad2` | Audits crawlability, indexability, canonicals, robots, performance basics, and AI crawler access. | `connectai-technical-seo` | Target URL passes indexability and rendering checks or has explicit exception with written mitigation. |
| 7 | SEO Conversion and CTA Specialist | `/agents/5e030fef-69b2-4a6b-869a-541370a3d56c` | Aligns content to founder conversion path while preserving trust and signal quality. | `connectai-cta-review` | Content includes conversion-safe CTA, objection map, and post-click action path with no high-pressure promises. |
| 8 | SEO/AEO Analytics and Performance Specialist | `/agents/67e7543f-63cb-4a7c-b9f2-08d8d4a9895c` | Tracks decay, indexed rate, search visibility, AI citations, and refresh opportunities. | `connectai-performance-monitor` | Weekly scorecard with trend notes and refresh recommendations for each active cluster. |
| 9 | SEO Internal Linking Specialist | `/agents/8a4ea82f-52e1-484f-94da-ccffd35ddfc7` | Builds internal links, anchors, topical groupings, and crawl path recommendations. | `connectai-internal-linking` | Internal-link plan attached to draft with canonical path coverage and link-priority ordering. |
| 10 | SEO/AEO Editor and QA Lead | `/agents/b218c974-c57c-460a-bfd3-087bd35b16db` | Edits for factual accuracy, clarity, SEO completion, GEO requirements, and readiness criteria. | `connectai-content-brief`, `connectai-technical-seo` | Draft moves to publish-ready only when evidence, claims, and formatting checks pass with no unresolved risks. |
| 11 | E-E-A-T and Expert Review Specialist | `/agents/b46a1923-ca69-4112-bba2-a2b56695b722` | Strengthens authority signals, expert framing, source quality, and trust calibration. | `connectai-eeat-review` | Content includes authoritative source set, expert framing, and unresolved claim list reduced to zero. |
| 12 | connectAI CMS Publishing Specialist | `/agents/d5ed2a8d-5e20-4da1-a582-1fe0299e473d` | Performs CMS staging, metadata/schema, preview QA, and publish operations. | `connectai-cms-publisher` | Preview-ready URL exists, CMS metadata and links published, and publish action only executed with approver signoff. |
| 13 | connectAI SEO Blog Writer | `/agents/d99343e3-14ee-44de-8ef2-fc96b4b3e63a` | Produces long-form drafts from approved briefs with visible sources, evidence notes, and claim hygiene. | `connectai-content-brief` (input), `connectai-seo-manager` (routing) | Draft package includes unresolved-claim notes, source intent tags, answer blocks, and no unsupported superlatives. |
| 14 | Digital PR and Backlink Specialist | `/agents/e66bde17-d708-4230-8325-77b69ef1058d` | Finds third-party coverage, link, directory, and referral opportunities that support AI visibility. | `connectai-digital-pr` | Outreach candidates prioritized with rationale, success probability, and brand-safe messaging constraints. |
| 15 | Schema and Structured Data Specialist | `/agents/ee01fa47-11bb-457b-8d9c-e5926bcb3d5b` | Adds/validates JSON-LD and schema alignment to match visible content. | `connectai-schema` | Schema recommendations submitted for approved content variants and validated against rendered visible facts. |

## SEO/AEO Factory (Index-maximization program)
- Program target: maximize approved, canonical, indexable URL submissions inside a **2-4 per day** band with stable daily completion quality.
- Throughput target by role:
  - `1×` content brief pack and outline per topic bucket (Market/Keyword + GEO specialist).
  - `1×` draft per topic by SEO Blog Writer.
  - `1×` QA/AAI + technical pass per draft.
  - `1×` indexability/Submission pass per page with Search Console packet.
- Daily cadence:
  - **06:00 local (`America/Los_Angeles`)**: candidate topic slate (max 14) enters Factory Intake and the daily process kicks off.
  - **before 09:00 local**: the GM should have the morning review packet ready for human review.
  - **09:00 local**: Gate-A clear → draft and schema assignments begin.
  - **16:00 local**: QA package required for every draft; blocked items moved to next day.
  - **18:00 local**: Top 2-4 Gate-B/C/D-cleared URLs submitted (hard floor 2, hard cap 4).
  - **next 24h**: monitor coverage and capture index-response outcomes in scorecard.
- Factory gating logic (hard rules):
  - Never submit more than **4** URLs in a day.
  - Do not intentionally close an active submission day below **2** URLs unless the GM records the blocker or capacity reason.
  - Every submitted URL must have:
    - canonical + metadata + schema plan signed by the owning specialist,
    - evidence-backed source set,
    - ambiguity resolution logged to GM,
    - technical crawl/indexability check attached,
    - explicit approval packet for public publish path.
  - If blocked/ambiguous/non-compliant, defer to next window; never force under quota.
- Work distribution:
  - Queue owner: SEO/AEO General Manager maintains FIFO by priority and age.
  - Internal linking specialist and E-E-A-T specialist close gaps before final submission to reduce rework cycles.
  - Search Console specialist submits only cleared submissions, tracks success/fail reason codes, and returns requeue recommendations.
- KPI tracked by Analytics specialist:
  - `indexed_urls / submitted_urls` within the 24h window,
  - first-pass Gate compliance rate,
  - rerun count for blocked submissions,
  - AI citation gain per published URL batch,
  - SLA for blocked items older than 48h.

## Ambiguity handling and approval boundaries
- Ambiguity protocol is always `source-of-truth first`, then `withInterview`, then Sebastian if unresolved.
- GM authority:
  - Can approve: `R0`, `R1`, `R2`, assumptions, briefs, drafts, reversible technical/indexing actions.
  - Must escalate to user for: `R3`, `R4`, final public content, competitor/comparison/alternatives pre-approval, unresolved ambiguity.
- Competitor work, credential-sensitive actions, final public publishing, and live-site changes are blocked until explicit approval is recorded.
- Search Console work must use the authenticated session only; no credential entry/export changes are allowed.

## Team success metrics
- approval throughput (tasks approved per cycle)
- QA first-pass rate
- source compliance
- indexed URL rate
- AI citation growth
- zero unauthorized publishes

## Cross-specialist handoff convention
- Gate-A: objective and target property set
- Gate-B: query intent, source plan, schema expectations, and risk class assigned
- Gate-C: QA (fact checks, AI blocks, CTA, ambiguity, metadata)
- Gate-D: human/content approval packet and publishing/indexing routing prepared

## Current team operating status
- Roster authored from local agent source-of-truth instructions.
- 15 explicit roles enumerated and mapped to team-level ownership.
- No public content published as part of this creation.
