# CON-429 GEO Extractability Review

Date: 2026-06-18
Issue: CON-429
Packet type: brief
Owner: AI Search and GEO Specialist
Target property: connectAI blog
Target asset: first SEO factory intake slate, top 3 topics only
Gate: Gate B
Risk classification: R1
Approval status:
- required_from: seo_gm
- state: pending

## Objective

Evaluate the top 3 intake topics from `docs/seo-aeo-intake-slate-2026-06-18.md`
for answer extractability, citation potential, entity clarity, and likely AI
retrieval failure modes so the next brief packet can include explicit GEO
requirements.

## Source documents checked

- `docs/seo-aeo-intake-slate-2026-06-18.md`
- `docs/seo-aeo-factory-operations.md`
- `docs/seo-aeo-approval-boundaries.md`
- `docs/seo-aeo-handoff-artifacts.md`
- `docs/seo-aeo-agent-team-members.md`
- `README.md`
- `PRODUCT.md`
- `SELF_HOSTING.md`
- `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
- `planning/specs/agent-demo-substrate/CONNECT_AGENTS.md`
- `apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md`
- `apps/web/src/content/blog/2026-06-30-why-citations-freshness-and-coverage-matter.md`
- Current search snapshots checked on 2026-06-18:
  - https://github.com/patrickdappollonio/mcp-kubernetes-ro
  - https://www.contentgrip.com/ads-mcp-servers-media-buying/
  - https://www.truto.one/blog/what-is-an-mcp-server-the-2026-architecture-guide-for-saas-pms/
  - https://krambergai.com/en/2026/06/01/self-hosted-company-brain-gaining-control-or-buying-complexity/
  - https://www.metacto.com/blogs/ai-approval-workflows
  - https://www.kumohq.co/blog/ai-automation-approval-workflows-2026
  - https://www.pertamapartners.com/insights/ai-approval-workflow-designing-governance-processes

## Review method

- Checked the ranked intake slate and limited scope to topics 1-3.
- Matched each topic against current repo-verified product claims.
- Reviewed current search-result patterns to estimate what answer shapes are most
  likely to be cited or extracted.
- Preferred requirements that can be supported by existing connectAI source docs
  without inventing implementation claims.

## Topic 1

### What is a read-only MCP server, and why does it matter for company data?

- Intake rank: `1`
- Primary query hypothesis: `read-only MCP server`
- Gate B recommendation: `pass`

#### Why this topic is extractable

- Current results are still fragmented across GitHub repos, MCP directories, and
  niche explainers, which leaves room for a plain-language business-data framing.
- The repo already supports the core claim set needed for a citable answer:
  read-only MCP access, workspace scoping, governed raw storage, and agent access
  over a standard protocol.
- AI answer systems are likely to prefer a compact definition plus a short "why it
  matters" list because current sources skew technical and under-explain business
  risk boundaries.

#### Evidence

- `README.md` defines ConnectAI as a self-hostable company-brain database plus a
  remote, OAuth-authenticated, read-only MCP server.
- `SELF_HOSTING.md` explicitly says the MCP surface is read-only, can `search`
  and `ask`, and never mutates source systems.
- Current search snapshots on 2026-06-18 show the phrase `read-only MCP server`
  attached mostly to infrastructure examples rather than company-data explainers:
  GitHub Kubernetes example, directory pages for database read-only MCP servers,
  and adjacent posts about secure read-only data access.

#### Answer format recommendation

- Lead with a 2-3 sentence definition block.
- Follow with a 4-item answer block:
  - what it is
  - what it allows
  - what it does not allow
  - why read-only matters for trust
- Add a short "for company data" subsection that maps read-only access to
  governance, auditability, and system-of-record boundaries.

#### Citation expectations

- High citation potential for definition-style answers if the article states the
  distinction between query access and write access early and plainly.
- Citations should point to:
  - `README.md` for architecture and product framing
  - `SELF_HOSTING.md` for operational read-only guarantees
  - `planning/specs/agent-demo-substrate/CONNECT_AGENTS.md` for the tool surface
- The brief should require visible source links or references for every security
  or governance statement.

#### Entity coverage notes

- Must define and keep distinct:
  - `MCP server`
  - `read-only`
  - `company brain`
  - `source systems`
  - `workspace scoping`
  - `OAuth-authenticated`
- The article should explicitly say that the source systems remain the systems of
  record to avoid entity confusion with data warehouse or sync-product language.

#### Likely failure modes

- Over-indexing on protocol mechanics and missing the buyer-facing trust question.
- Claiming stronger security guarantees than the docs support.
- Blurring `read-only` with `zero data storage`; repo sources support governed raw
  storage, not a no-storage claim.
- Omitting concrete examples of what an agent can safely do with read-only access.

#### Required brief instructions

- Include a direct answer block under 100 words for AI extraction.
- Include one comparison table limited to supported concepts:
  `read-only MCP` vs `direct write-capable tool access`.
- Include one decline-condition paragraph:
  if a system can act externally, the approval/governance layer is separate from
  the read-only MCP surface.
- Include a glossary callout for `MCP`, `workspace`, and `system of record`.

#### Next owner

- `SEO/AEO Content Brief Strategist`

#### Next action

- Turn this into the highest-priority Gate B brief with a definition-first outline
  and an evidence plan anchored in `README.md`, `SELF_HOSTING.md`, and the MCP
  agent-connect docs.

## Topic 2

### How to self-host a company brain on your own infrastructure

- Intake rank: `2`
- Primary query hypothesis: `self-hosted company brain`
- Gate B recommendation: `pass with scope guard`

#### Why this topic is extractable

- The repo has strong self-host evidence and a full operator runbook, which is a
  good basis for concrete, citable answer blocks.
- Current search results are sparse and category-fragmented, which is a weakness
  for search demand precision but an advantage for answer ownership if the article
  stays implementation-shaped.
- AI answer systems will likely prefer checklist and architecture-summary blocks
  over a long category essay because the query implies an operational decision.

#### Evidence

- `README.md` says self-host is the primary path and points to `SELF_HOSTING.md`.
- `SELF_HOSTING.md` provides a one-command boot, environment requirements,
  deployment posture, and the explicit privacy framing needed for a trustworthy
  self-host article.
- `PRODUCT.md` and `planning/SELF_IMPROVING_COMPANY_REFRAME.md` support the
  "company brain is the durable asset" claim but also require careful separation
  between the substrate product and the reference loop.
- Current search snapshots on 2026-06-18 show category ambiguity around
  `self-hosted company brain`; exact-match demand is thin, but adjacent pages focus
  on control, complexity, and local-first knowledge architecture.

#### Answer format recommendation

- Open with a decision-oriented summary:
  who should self-host, who should not, and what changes operationally.
- Use a checklist answer block:
  - data control
  - infrastructure responsibility
  - auth and access setup
  - inference choice
  - connector setup
- Add a short "what self-host does not mean" section to avoid unsupported claims.

#### Citation expectations

- Medium-to-high citation potential for setup and evaluation answers if the article
  cites exact repo runbook sections instead of drifting into generic platform talk.
- Citations should point to:
  - `README.md` for product framing and self-host positioning
  - `SELF_HOSTING.md` for the operator workflow
  - `DEMO.md` only for proof/evaluation language, not for production guarantees
- The brief should require an explicit as-of framing for environment and setup
  details because self-host instructions are more likely to change over time.

#### Entity coverage notes

- Must define and separate:
  - `self-hosted`
  - `company brain`
  - `operator console`
  - `governed raw`
  - `managed cloud`
  - `reference proof-of-concept`
- The article should say clearly that the headline product is the substrate, not
  the whole propose-and-approve loop.

#### Likely failure modes

- Promising a turnkey setup beyond what `SELF_HOSTING.md` documents.
- Mixing evaluation/demo steps with production recommendations.
- Letting "self-hosted company brain" collapse into a vague second-brain essay.
- Overstating privacy claims beyond "your infrastructure, your vault, your
  inference path" as documented.

#### Required brief instructions

- Force a `decision checklist` section above the detailed setup section.
- Require one architecture diagram or bullet map showing:
  connectors -> governed raw database -> MCP server -> owner/agent access.
- Require a scope box that says source systems remain systems of record.
- Require an explicit note that production use requires a license.

#### Next owner

- `SEO/AEO Content Brief Strategist`

#### Next action

- Build the brief as an operational decision article, not a manifesto, and anchor
  every setup claim to `SELF_HOSTING.md`.

## Topic 3

### AI approval workflow checklist for small-business operations

- Intake rank: `3`
- Primary query hypothesis: `AI approval workflow`
- Gate B recommendation: `pass`

#### Why this topic is extractable

- The repo already has a thesis post on approvals, which means the checklist can
  shift into a more extractable operational format instead of repeating the same
  argument.
- Current search results include governance explainers, approval-design guides,
  and workflow-tutorial pages, which suggests AI answer systems will reward a
  concise checklist and clear gating criteria.
- ConnectAI has supportable claims around owner approval, visible evidence,
  citations/freshness/coverage, and ledgered actions.

#### Evidence

- `apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md` already
  defines the owner-at-the-edge posture and the evidence-first approval model.
- `PRODUCT.md` says external actions require approval and that trust is visible
  through evidence, freshness, and coverage.
- `docs/seo-aeo-approval-boundaries.md` provides a formal approval matrix that can
  be translated into checklist criteria without inventing new governance rules.
- Current search snapshots on 2026-06-18 show mixed result types: strategy posts,
  workflow-design explainers, and tool-specific tutorials. That favors a checklist
  article that stays tool-agnostic and risk-based.

#### Answer format recommendation

- Open with a direct checklist block:
  - define the action class
  - show the evidence
  - assign the approver
  - record the decision
  - define rollback or exception handling
- Add a small-business examples section with 3 low-risk scenarios such as customer
  reply, schedule change, and invoice follow-up.
- End with a "when not to autopilot" block for high-trust actions.

#### Citation expectations

- High citation potential for list-style AI answers if the article turns the
  approval argument into a compact checklist with observable criteria.
- Citations should point to:
  - the approvals article for narrative framing
  - `docs/seo-aeo-approval-boundaries.md` for matrix logic
  - the citations/freshness/coverage article for trust prerequisites
- The brief should require each checklist item to map to a supported repo or docs
  concept, not generic governance jargon.

#### Entity coverage notes

- Must define and keep distinct:
  - `approval workflow`
  - `owner approval`
  - `evidence`
  - `freshness`
  - `coverage`
  - `ledger`
  - `external action`
- The article should repeatedly frame approval as a decision point, not as a
  generic automation-builder feature.

#### Likely failure modes

- Repeating the existing essay without converting it into a skimmable checklist.
- Drifting into enterprise procurement or legal-policy language that does not fit
  the small-business founder audience.
- Naming competitor tools or workflow builders, which would trigger a higher-risk
  approval path.
- Treating approval as sufficient without showing evidence, freshness, and audit
  requirements.

#### Required brief instructions

- Include one checklist answer block under 120 words for AI extraction.
- Include a "minimum approval packet" subsection with:
  proposed action, evidence, freshness, approver, and logged outcome.
- Include an explicit "never auto-execute" examples list for high-trust actions.
- Include internal-link planning to the existing approvals article and the
  citations/freshness/coverage article.

#### Next owner

- `SEO/AEO Content Brief Strategist`

#### Next action

- Convert the existing approval thesis into a founder-usable checklist brief with
  examples and explicit trust gates.

## Cross-topic GEO requirements for the brief stage

- Every brief should require a direct answer block in the first screenful.
- Every brief should require one short glossary or term-normalization section.
- Every brief should require visible source-backed trust signals, not only prose.
- Every brief should avoid unsupported claims about autonomous action, zero
  storage, universal security, or competitor-relative superiority.
- Every brief should include at least one section that states when the system
  should decline, defer, or require approval instead of acting.

## Gate B disposition

- Topic 1: `pass`
- Topic 2: `pass with scope guard`
- Topic 3: `pass`

Overall result:

- `CON-429` is complete enough to hand off to `CON-430`.
- No competitor/comparison framing was introduced.
- No approval-gated public content or credential-sensitive action was taken.

## Assumptions

- The ranked intake slate in `docs/seo-aeo-intake-slate-2026-06-18.md` is the
  approved source for topic priority.
- Search snapshots from 2026-06-18 are sufficient for query-shape and result-type
  evidence, even though pre-publish AI citation growth cannot be measured yet.
- The next brief owner will preserve the current product framing:
  substrate first, reference loop second.

## Unresolved risks

- `self-hosted company brain` is still a category-forming query, so demand wording
  may fragment across adjacent terms before enough data exists to normalize it.
- `read-only MCP server` may stay highly technical unless the brief forces a
  business-data angle early.
- `AI approval workflow` content risks cannibalizing the existing approvals post if
  the checklist format is not materially different.
- No live AI citation baseline exists yet, so citation-growth measurement remains
  `not_applicable` until post-publish monitoring starts.

## Done verdict

- `done`

## Success metrics check

```yaml
geo_task_closeout:
  evidence:
    - docs/seo-aeo-intake-slate-2026-06-18.md
    - README.md
    - PRODUCT.md
    - SELF_HOSTING.md
    - apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md
    - apps/web/src/content/blog/2026-06-30-why-citations-freshness-and-coverage-matter.md
    - https://github.com/patrickdappollonio/mcp-kubernetes-ro
    - https://www.truto.one/blog/what-is-an-mcp-server-the-2026-architecture-guide-for-saas-pms/
    - https://krambergai.com/en/2026/06/01/self-hosted-company-brain-gaining-control-or-buying-complexity/
    - https://www.metacto.com/blogs/ai-approval-workflows
  assumptions:
    - Current repo docs accurately represent supportable product claims for these topics.
    - Search-result patterns are strong enough to define answerability requirements before writing starts.
    - AI citation growth cannot be measured before publication and observation windows exist.
  unresolved_risks:
    - Topic 2 query language may need later normalization if search demand clusters around adjacent terms instead.
    - Topic 3 can cannibalize the existing approvals article without checklist-first differentiation.
    - Topic 1 may attract a technical audience unless the brief emphasizes business-data governance from the start.
  verdict: done
  success_metrics_check:
    query_coverage: pass
    citation_evidence: pass
    ai_mention_citation_growth: not_applicable
    no_unsupported_ai_platform_claims: pass
```
