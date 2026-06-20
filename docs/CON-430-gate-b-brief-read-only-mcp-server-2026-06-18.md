# CON-430 Gate B Content Brief

Date: 2026-06-18
Issue: CON-430
Packet type: brief
Owner: SEO/AEO Content Brief Strategist
Target property: connectAI blog
Target asset: net-new blog post
Gate: Gate B
Risk classification: R1
Approval status:
- required_from: seo_gm
- state: approved

## Handoff packet

```yaml
handoff_packet:
  packet_type: brief
  owner: SEO/AEO Content Brief Strategist
  target_asset: "Net-new connectAI blog post: What is a read-only MCP server, and why does it matter for company data?"
  objective: "Produce the first writer-ready Gate B brief from the initial SEO factory slate for the highest-priority non-competitor topic."
  gate: Gate B
  risk_classification: R1
  approval_status:
    required_from: seo_gm
    state: approved
  source_documents_checked:
    - docs/seo-aeo-intake-slate-2026-06-18.md
    - docs/CON-429-geo-extractability-review-2026-06-18.md
    - docs/seo-aeo-factory-operations.md
    - docs/seo-aeo-handoff-artifacts.md
    - docs/seo-aeo-approval-boundaries.md
    - README.md
    - SELF_HOSTING.md
    - PRODUCT.md
    - planning/specs/agent-demo-substrate/CONNECT_AGENTS.md
  evidence:
    - "The intake slate ranks 'What is a read-only MCP server, and why does it matter for company data?' as the number 1 Gate B priority because it combines strong product fit, low overlap, and technical-commercial intent."
    - "The GEO review for CON-429 explicitly passes this topic and requires a definition-first article with a direct answer block, a supported comparison table, and a glossary."
    - "README.md positions ConnectAI as a self-hostable company-brain database plus a remote, OAuth-authenticated, read-only MCP server."
    - "SELF_HOSTING.md states that self-hosted ConnectAI lets operators query on their own infrastructure and describes the read-only operational posture."
    - "CONNECT_AGENTS.md documents the current MCP tool surface as read-only query tools such as ask, search, get_entity, query_facts, structured_query, whats_changed, and list_sources."
  assumptions:
    - "The first brief should target the top-ranked topic from the approved Gate A slate unless the GM reroutes priority."
    - "Existing internal docs provide enough support for architecture, governance, and product framing claims without requiring new product interviews."
    - "The writer can reference prior external search snapshots already summarized in the intake and GEO packets without needing fresh competitor-style analysis."
  unresolved_risks:
    - "The exact search-demand ceiling for 'read-only MCP server' is still emerging, so title testing may matter after publishing."
    - "Writers may drift into unsupported security claims if the brief does not keep 'read-only' separate from 'zero storage' and 'autonomous action'."
    - "The article could become too protocol-heavy unless it foregrounds business-data trust and system-of-record boundaries."
  blocked_actions:
    - "Do not publish, stage live content, or submit to Google Search Console. GM brief approval is recorded, and Sebastian approval is required later for final public content."
  done_verdict: done
  next_owner: SEO/AEO Blog Writer
  next_action: "Draft under Gate C from this approved Gate B packet."
```

## Content brief

```yaml
content_brief:
  request_id: CON-430
  target_query_or_cluster: "read-only MCP server"
  query_map:
    primary:
      - read-only MCP server
    supporting:
      - what is a read-only MCP server
      - read-only vs write-capable MCP tools
      - company brain and system of record
      - read-only model context protocol
  audience: "AI-native founders, technical operators, and company owners evaluating how agents should access business data without write authority"
  search_intent: informational
  buyer_stage: evaluation
  page_action: create
  risk_classification: R1
  approvals:
    gm_brief_approval_required: true
    competitor_preapproved: false
  angle: "Define what a read-only MCP server is in plain language, then explain why read-only access matters when exposing a company brain to agents and apps."
  ai_answer_target: "A read-only MCP server gives agents standardized query access to company data without permission to change source systems, which improves trust, governance, and system-of-record safety."
  outline:
    h1: "What Is a Read-Only MCP Server, and Why Does It Matter for Company Data?"
    sections:
      - heading: "Direct answer"
        purpose: answer
        required_points:
          - "Answer the core question in under 100 words."
          - "State what a read-only MCP server is, what it allows, what it does not allow, and why that matters."
          - "Use 'company data' language, not only developer protocol language."
        required_sources:
          - README.md
          - SELF_HOSTING.md
      - heading: "What a read-only MCP server actually does"
        purpose: explain
        required_points:
          - "Define MCP server, read-only access, workspace scoping, and OAuth-authenticated access."
          - "Explain that the source systems remain the systems of record."
          - "Clarify that read-only enables ask/search/query patterns rather than external mutation."
        required_sources:
          - README.md
          - planning/specs/agent-demo-substrate/CONNECT_AGENTS.md
      - heading: "Why read-only matters for company data"
        purpose: explain
        required_points:
          - "Map read-only access to trust, governance, auditability, and reduced blast radius."
          - "Explain why founders may want their own agents to read across tools without granting write-capable tool access."
          - "Keep claims grounded in documented product posture."
        required_sources:
          - README.md
          - PRODUCT.md
      - heading: "Read-only MCP vs direct write-capable tool access"
        purpose: compare
        required_points:
          - "Use a narrow concept table only."
          - "Compare access model, typical use, governance posture, and risk profile."
          - "Avoid naming competitors or unsupported vendor comparisons."
        required_sources:
          - README.md
          - docs/CON-429-geo-extractability-review-2026-06-18.md
      - heading: "What read-only does not mean"
        purpose: explain
        required_points:
          - "It does not mean zero storage."
          - "It does not mean the system can take external action safely on its own."
          - "It does not replace an approval or governance layer for outbound actions."
        required_sources:
          - README.md
          - PRODUCT.md
      - heading: "How ConnectAI applies the model"
        purpose: prove
        required_points:
          - "Describe the governed-raw company-brain database plus the read-only MCP server as the product substrate."
          - "List the current read tools at a high level."
          - "Tie the explanation back to owner-governed agent usage."
        required_sources:
          - README.md
          - SELF_HOSTING.md
          - planning/specs/agent-demo-substrate/CONNECT_AGENTS.md
      - heading: "Glossary: MCP, workspace, system of record"
        purpose: explain
        required_points:
          - "Normalize the terms for non-protocol readers."
          - "Keep definitions short and source-backed."
        required_sources:
          - README.md
      - heading: "CTA"
        purpose: convert
        required_points:
          - "Invite the reader to evaluate ConnectAI's self-hostable company-brain database and read-only MCP server."
          - "Keep CTA secondary to the explanation."
        required_sources:
          - README.md
          - SELF_HOSTING.md
  fact_and_citation_pack:
    source_requirements:
      - claim_type: product
        required_source: README.md
        freshness_requirement: "Use repo state as of 2026-06-18."
        citation_placement: inline
      - claim_type: technical
        required_source: SELF_HOSTING.md
        freshness_requirement: "Use current self-host operator guide wording only where still accurate on 2026-06-18."
        citation_placement: inline
      - claim_type: technical
        required_source: planning/specs/agent-demo-substrate/CONNECT_AGENTS.md
        freshness_requirement: "Use current documented MCP tool surface only."
        citation_placement: inline
      - claim_type: governance
        required_source: PRODUCT.md
        freshness_requirement: "Use current positioning note and owner-governed action framing."
        citation_placement: inline
      - claim_type: market
        required_source: docs/seo-aeo-intake-slate-2026-06-18.md
        freshness_requirement: "Use only summarized search-evidence framing already captured on 2026-06-18."
        citation_placement: source_list
    required_facts:
      - fact: "ConnectAI is positioned as a self-hostable company-brain database plus a remote, OAuth-authenticated, read-only MCP server."
        source: README.md
        status: approved_internal
      - fact: "Source systems remain the systems of record."
        source: README.md
        status: approved_internal
      - fact: "The MCP surface is read-only and intended for querying the governed company brain."
        source: README.md
        status: approved_internal
      - fact: "Self-hosted ConnectAI keeps the data and inference path on infrastructure the operator controls."
        source: SELF_HOSTING.md
        status: approved_internal
      - fact: "The documented MCP tool surface includes read-only query tools such as ask, search, get_entity, query_facts, structured_query, whats_changed, and list_sources."
        source: planning/specs/agent-demo-substrate/CONNECT_AGENTS.md
        status: approved_internal
      - fact: "Owner approval governs external actions in the reference proof-of-concept."
        source: PRODUCT.md
        status: approved_internal
      - fact: "This topic was ranked first in the initial Gate A slate and passed GEO review."
        source: docs/seo-aeo-intake-slate-2026-06-18.md; docs/CON-429-geo-extractability-review-2026-06-18.md
        status: sourced
      - fact: "Read-only should not be framed as zero-storage or no-governed-raw retention."
        source: README.md
        status: approved_internal
      - fact: "The article should avoid unsupported guarantees about compliance, security certification, or automatic safe action."
        source: docs/CON-429-geo-extractability-review-2026-06-18.md
        status: sourced
    required_tables_or_stats:
      - "One comparison table: read-only MCP vs direct write-capable tool access."
      - "Optional one-row summary list of the read-only MCP tools if the writer needs a concrete support element."
    unsupported_claims_to_avoid:
      - "Do not say read-only means zero data storage."
      - "Do not say ConnectAI never stores raw data."
      - "Do not imply autonomous external action through the MCP server."
      - "Do not promise compliance certifications, security guarantees, or breach prevention not documented in source material."
      - "Do not imply all MCP servers are read-only by design."
      - "Do not claim market leadership, customer outcomes, or quantified ROI without a source."
  qa_exit_criteria:
    required:
      - "All core sections have inline citations or explicit source references from the approved source list."
      - "Direct answer block appears within the first screen and includes scope/limitation bullets."
      - "Comparison content remains conceptual and avoids named competitor framing."
      - "No unsupported compliance, security, or ownership claims are carried from this packet into draft."
      - "CTA remains secondary to explanation and points to approved internal pages."
    optional:
      - "Optional comparison table and glossary included if supported by draft structure."
  ambiguity_log:
    unresolved:
      - item: "Should the draft use 'company brain' in title tag?"
        status: open
        resolver: seo_gm
      - item: "Whether to include a lightweight architecture diagram."
        status: open
        resolver: seo_gm
      - item: "Exact product CTA landing page if no dedicated read-only MCP page exists."
        status: open
        resolver: seo_gm
    resolved:
      - "No named competitor framing included."
      - "Search demand uncertainty is handled as a draft-level optimization risk."
  seo:
    slug: "what-is-a-read-only-mcp-server"
    title: "What Is a Read-Only MCP Server? Why It Matters for Company Data"
    meta_description: "Learn what a read-only MCP server is, how it gives agents safe query access to company data, and why founders use it to protect systems of record."
    excerpt: "A read-only MCP server lets agents query a company brain without giving them permission to change source systems. Here is why that distinction matters."
    primary_terms:
      - read-only MCP server
      - MCP server for company data
      - company brain MCP
    secondary_terms:
      - Model Context Protocol
      - read-only agent access
      - system of record
      - company data governance
      - agent query access
  internal_links:
    - source_or_context: "When explaining the product substrate"
      destination: "README.md-backed product page or equivalent self-host product overview page"
      anchor_guidance: "Use anchor intent around self-hostable company brain or read-only MCP server, not generic 'click here'."
    - source_or_context: "When discussing self-host operation and trust boundaries"
      destination: "SELF_HOSTING.md-backed docs page or self-host guide"
      anchor_guidance: "Use anchor intent around self-hosting ConnectAI or running it on your own infrastructure."
    - source_or_context: "When discussing why approvals matter after read access"
      destination: "apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md"
      anchor_guidance: "Use anchor intent around approvals, governance, or owner review."
  cta:
    goal: "Move technical and semi-technical evaluation readers toward self-host/product exploration."
    primary_cta: "Evaluate ConnectAI's self-hostable company-brain database and read-only MCP server."
    fallback_cta: "Read the self-host guide to see how the read-only model works in practice."
  schema_recommendation:
    type: TechArticle
    visible_fields_needed:
      - headline
      - description
      - author
      - datePublished
      - dateModified
      - mainEntityOfPage
      - citation or visible source references in body
      - FAQ section only if the final draft includes visible FAQ content
  open_questions:
    - "Should the final draft use 'company brain' in the title tag, or reserve that term for subheads to keep the main title tighter around the query?"
    - "Which existing public connectAI page should receive the primary product CTA if no dedicated read-only MCP landing page exists yet?"
    - "Does the GM want the writer to include a lightweight architectural diagram, or keep the article entirely text and table based?"
  next_agent: seo_gm->seo_blog_writer
```

## GM Gate B closeout

```yaml
gm_closeout:
  request_id: CON-430
  date: 2026-06-18
  reviewed_by: seo_gm
  queue_transition:
    from: brief_ready
    to: drafting
    status: approved_for_handoff
  gate_b_readiness:
    ready_for_drafting: true
    recommendation: "Proceed to Gate C drafting packet once the GM-approved brief is handed to SEO Blog Writer."
    mandatory_stop_flags:
      - "Do not state or imply read-only MCP means zero storage."
      - "Do not state or imply read-only MCP equals zero-risk or autonomous action capability."
      - "Do not claim compliance/security certifications, zero-trust guarantees, or quantified enterprise outcomes without explicit additional source evidence."
      - "Do not include named competitor/alternative comparison framing unless Sebastian pre-approval is captured."
  source_compliance:
    status: pass
    notes:
      - "Source-of-truth packet references are closed-loop with the required docs and source list."
      - "Product and technical claims are mapped to README.md, SELF_HOSTING.md, PRODUCT.md, and CONNECT_AGENTS.md."
  approval_state:
    current:
      required: gm_brief_approval
      state: approved
    route:
      - "GM approved the Gate B brief packet on 2026-06-18."
      - "Escalate to Sebastian only if later brief updates introduce R3/R4, competitor, credential, or unresolved ambiguity."
  success_metrics_check:
    approval_throughput: pass
    qa_first_pass_rate: not_applicable
    source_compliance: pass
    indexed_url_rate: not_applicable
    ai_citation_growth: not_applicable
    zero_unauthorized_publishes: pass
  evidence:
    - "Gate B packet already includes `source_documents_checked`, evidence bullets, assumptions, unresolved risks, and blocked actions."
    - "Source map and outline map each required point to a repo source and avoid unsupported claims."
    - "No final content/public action is included in this artifact (internal brief only)."
  assumptions:
    - "Topic remains the highest-priority item from the most recent intake slate."
    - "No new competitor/comparison request is introduced before drafting."
    - "Product surface docs used in this brief remain current as of 2026-06-18."
  unresolved_risks:
    - "Search demand for the exact phrasing may shift before publication; title and supporting-query tweaks may be required in draft."
    - "Writer may over-index on protocol depth and under-index on founder evaluation framing."
    - "Unverified security/compliance promises must not be introduced in draft even if common in external SEO references."
  verdict: done
```

## Writer notes

- Lead with the answer before the explanation. The first screen should work for both search users and AI extractors.
- Keep the article grounded in trust boundaries, not in protocol fandom.
- Treat this as a definition-plus-governance article, not a tutorial, manifesto, or comparison page.
- If a claim cannot be tied to one of the named sources, cut it or flag it.

## Approval route

- Brief approval required from: `SEO/AEO General Manager`
- Final public content approval later required from: `Sebastian`
- No credential-sensitive action, Search Console work, or live-site change is authorized by this brief.

## Evidence

- `docs/seo-aeo-intake-slate-2026-06-18.md` ranks this topic first in the initial Gate B slate.
- `docs/CON-429-geo-extractability-review-2026-06-18.md` passes the topic and defines answer-block, comparison-table, glossary, and decline-condition requirements.
- `README.md` provides the core support for product framing, read-only MCP positioning, systems-of-record language, and governed-raw caveats.
- `SELF_HOSTING.md` supports self-host and operator-control language.
- `planning/specs/agent-demo-substrate/CONNECT_AGENTS.md` supports the documented read-only MCP tool surface.

## Assumptions

- GM intends the top-ranked Gate B topic to be briefed first.
- The writer can work from repo-backed claims and the already-captured SEO/GEO research without a new interview cycle.
- The eventual public article will target an evaluation-stage reader who needs a business-language explanation more than a protocol deep dive.

## Unresolved risks

- The query is promising but still emerging, so search demand may need post-publish title or angle testing.
- The writer could accidentally overclaim security or storage posture if they simplify the read-only model too aggressively.
- Without a strong opening, the piece could drift toward a developer-only audience and lose founder relevance.

## Verdict

- done_verdict: `done`
- Success metrics check:
  - brief_completeness: `pass`
  - low_writer_confusion: `pass`
  - low_revision_rate: `pass_with_cautions`
  - ai_extractable_sections_included: `pass`
