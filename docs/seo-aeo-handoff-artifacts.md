# connectAI SEO/AEO Handoff Artifacts

## Purpose

This document standardizes the packets that move connectAI SEO/AEO work between
owners at each gate. It is the companion to
`docs/seo-aeo-factory-operations.md` and the approval rules in
`docs/seo-aeo-approval-boundaries.md`.

Every packet exists to make handoffs auditable and to stop downstream work from
running on missing evidence or implied approvals.

## Universal packet contract

Every packet must include these fields:

```yaml
handoff_packet:
  packet_type: intake | brief | draft | qa | publish | indexing | monitoring
  owner: string
  target_asset: string
  objective: string
  gate: Gate A | Gate B | Gate C | Gate D
  risk_classification: R0 | R1 | R2 | R3 | R4
  approval_status:
    required_from: none | seo_gm | sebastian | session_owner
    state: not_needed | pending | approved | rejected
  source_documents_checked: [string]
  evidence: [string]
  assumptions: [string]
  unresolved_risks: [string]
  blocked_actions: [string]
  done_verdict: done | not_done
  next_owner: string
  next_action: string
```

Required evidence standard:

- link the exact source doc, SERP note, draft, preview, or technical check used,
- separate evidence from assumptions,
- record unresolved risks even when the packet is otherwise done.

## Packet types

### Intake packet

Owner: SEO/AEO General Manager

Use when:

- a new topic enters the queue,
- a refresh candidate is proposed,
- a specialist needs routing or risk classification.

Must add:

- target audience,
- target property,
- work type,
- downstream specialists,
- gated actions identified up front.

### Brief packet

Owners:

- Market and Keyword Researcher,
- GEO Specialist,
- Content Brief Strategist.

Must add:

- primary query,
- supporting queries,
- search intent,
- buyer stage,
- source plan,
- answer-block requirements,
- schema notes,
- CTA direction,
- competitor pre-approval state when relevant.

Stop condition:

- do not hand off to writing if the source plan or competitor approval state is
  missing.

### Draft packet

Owner: SEO Blog Writer

Must add:

- draft location,
- claims needing verification,
- answer blocks included,
- open questions for QA,
- prohibited claims removed or flagged.

Stop condition:

- do not mark done if unsupported claims remain hidden in prose.

### QA packet

Owners:

- Editor and QA Lead,
- E-E-A-T Specialist,
- CTA Specialist,
- Internal Linking Specialist,
- Schema Specialist,
- Technical SEO Specialist.

Must add:

- fact-check status,
- E-E-A-T findings,
- CTA status,
- internal-link recommendations,
- schema recommendation status,
- technical SEO pass or exception,
- publish-ready verdict.

Recommended decision line:

```yaml
publish_ready: yes | no
```

If `publish_ready: no`, the packet must name the rework owner.

### Publish approval packet

Owners:

- SEO/AEO General Manager prepares it,
- Sebastian approves or rejects it,
- CMS Specialist executes only after approval.

Must add:

- final draft or preview URL,
- change summary,
- sources summary,
- claims summary,
- final risk classification,
- Sebastian approval state,
- publish blocker list.

Hard rule:

- no CMS publish action before Sebastian approval is recorded.

### Indexing packet

Owners:

- Technical SEO Specialist,
- Google Search Console Specialist.

Must add:

- canonical URL,
- robots/indexability status,
- sitemap status if relevant,
- submission-window capacity check,
- Search Console action requested,
- evidence that the authenticated browser session is already available.

Hard rule:

- no Search Console submission without publish approval and canonical
  confirmation.

### Monitoring packet

Owner: Analytics and Performance Specialist

Must add:

- publish date,
- indexing state,
- visibility baseline,
- AI citation baseline if available,
- follow-up review date,
- refresh or requeue recommendation.

## Child-issue shapes

Use these packet-shaped child issues for each handoff stage.

### Gate B child issue shape

Issue title pattern:

`CON-xxxx SEO/AEO Gate B: <topic-or-slug> - <owner-team>`

Checklist:

- define `packet_type: brief`
- assign owner to one of Market/Keyword Researcher, GEO Specialist, or Content Brief Strategist
- include source plan, query intent map, answerability requirements, and competitor pre-approval status

### Gate C child issue shape

Issue title pattern:

`CON-xxxx SEO/AEO Gate C: <topic-or-slug> - Draft`

Checklist:

- define `packet_type: draft` with draft location
- assign owner SEO Blog Writer
- track unresolved claims and required QA checks

Issue title pattern:

`CON-xxxx SEO/AEO Gate C: <topic-or-slug> - QA`

Checklist:
- define `packet_type: qa`
- assign owner to Editor/QA Lead
- include `publish_ready: yes|no`

### Gate D child issue shape

Issue title pattern:

`CON-xxxx SEO/AEO Gate D: <topic-or-slug> - Publish`

Checklist:

- define `packet_type: publish`
- assign owner: GM or Sebastian workflow node
- include Sebastian approval proof or escalation request
- include blockers and approval owner

Issue title pattern:

`CON-xxxx SEO/AEO Gate D: <topic-or-slug> - Indexing`

Checklist:

- define `packet_type: indexing`
- assign owner to Technical SEO or Search Console Specialist
- include canonical, submission-window capacity check, and session-owned submission plan

Issue title pattern:

`CON-xxxx SEO/AEO Gate D: <topic-or-slug> - Monitoring`

Checklist:

- define `packet_type: monitoring`
- assign owner to Analytics and Performance Specialist
- include indexed/status deltas and next refresh decision

## Owner handoff matrix

| From owner | To owner | Required packet |
| --- | --- | --- |
| GM | Keyword Researcher / GEO / Brief Strategist | Intake packet |
| Keyword Researcher / GEO / Brief Strategist | Writer | Brief packet |
| Writer | QA owners | Draft packet |
| QA owners | GM | QA packet |
| GM | Sebastian | Publish approval packet |
| Sebastian-approved GM route | CMS Specialist | Publish approval packet |
| CMS Specialist / Technical SEO | Search Console Specialist | Indexing packet |
| Search Console Specialist | Analytics Specialist | Monitoring packet |

## Rejection and revision handling

If a packet is rejected:

- keep the same packet type,
- add a revision note,
- preserve prior evidence,
- replace stale assumptions,
- state whether the next step is rework, escalation, or hold.

If ambiguity remains unresolved:

- mark the affected action in `blocked_actions`,
- route back to GM,
- run `withInterview` only if source-of-truth review did not resolve it.
