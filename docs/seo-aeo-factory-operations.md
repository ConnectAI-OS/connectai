# connectAI SEO/AEO Factory Operations

## Purpose
- Turn the SEO/AEO roster into a repeatable operating loop that can move approved work from intake to publish/index monitoring without ad hoc routing.
- Keep the factory inside the existing approval boundaries: no public publishing, competitor/comparison work, credential-sensitive actions, or Search Console submission without the required gate.

## Scope
- Applies to connectAI blog SEO/AEO work packets destined for drafting, QA, publishing, and indexing.
- Uses the team definitions in `docs/seo-aeo-agent-team-members.md` as the source of truth for ownership and gate names.
- Assumes the GM owns queue ordering and exception routing; specialists own stage output quality.
- Uses `docs/seo-aeo-handoff-artifacts.md` as the required packet schema for owner-to-owner handoffs.

## Gate Workflow

| Gate | Stage | Primary owner | Exit packet | Gate-specific stop condition |
| --- | --- | --- | --- | --- |
| `Gate A` | Intake and routing | SEO/AEO General Manager | Intake packet | No target asset, no risk class, or no approval owner |
| `Gate B` | Opportunity and brief | Market/Keyword Researcher + GEO Specialist + Content Brief Strategist | Brief packet | No source plan, no intent, or competitor-sensitive work without pre-approval |
| `Gate C` | Draft and QA | Blog Writer, then QA owners coordinated by Editor/QA Lead | Draft packet, then QA packet | Unsourced claims, missing answer blocks, missing metadata/link/schema/technical checks |
| `Gate D` | Publishing and indexing prep | GM, Sebastian, CMS Specialist, Technical SEO Specialist, Search Console Specialist, Analytics Specialist | Publish approval packet, indexing packet, monitoring packet | No Sebastian approval, no canonical confirmation, or no submission-window capacity |

### Gate ownership rules

- `Gate A` is owned by the GM and ends only when the next specialist set and approval path are explicit.
- `Gate B` is jointly produced, but the Content Brief Strategist owns the final packet assembly.
- `Gate C` is split: the Blog Writer owns the draft packet, and the Editor/QA Lead owns the QA packet after collecting specialist checks.
- `Gate D` is split: the GM owns routing, Sebastian owns the final public-content decision, the CMS Specialist owns publish execution, the Search Console Specialist owns submission only after all prior gates are satisfied, and the Analytics Specialist owns post-submission monitoring.

## Queue Model

### Queue states
| State | Entry condition | Exit condition | Primary owner |
| --- | --- | --- | --- |
| `intake_ready` | Topic candidate or refresh candidate is proposed with target property and objective. | GM assigns risk class, target asset, and next specialists. | SEO/AEO General Manager |
| `brief_ready` | Query cluster, intent, source plan, and risk are defined. | Brief package passes Gate B or is returned for research. | Market/Keyword Researcher + GEO Specialist + Content Brief Strategist |
| `drafting` | Approved brief exists and no blocked gate prevents writing. | Draft package with sources, answer blocks, and unresolved-claim list is delivered. | SEO Blog Writer |
| `qa_ready` | Draft exists with metadata, internal link targets, CTA direction, and schema notes. | Gate C passes or the item is requeued with explicit fixes. | Editor/QA Lead with Technical SEO, E-E-A-T, CTA, Internal Linking, Schema |
| `approval_ready` | QA package is complete and all reversible fixes are applied. | GM approves R0-R2 work or escalates R3-R4/public publishing for Sebastian approval. | SEO/AEO General Manager |
| `publish_ready` | Human approval packet is attached for final public content. | CMS preview/live publish handoff is complete or the item is blocked for approval. | CMS Publishing Specialist |
| `indexing_ready` | Canonical URL, technical checks, and publish approval exist. | Search Console packet is submitted or deferred to the next safe window. | Search Console Specialist |
| `submitted_monitoring` | URL was submitted within the daily `2-4` submission band. | Analytics records index status, AI citation outcomes, and any requeue trigger. | Analytics Specialist |
| `blocked` | A gate, approval, quota, or ambiguity rule prevents forward motion. | Blocker is resolved and GM explicitly requeues the item into the right state. | Owner of the blocked stage, coordinated by GM |

### Priority and ordering rules
1. GM sorts the live queue first by gate readiness, then by business priority, then by age.
2. Items already at `approval_ready`, `publish_ready`, or `indexing_ready` outrank new intake because they are closest to the daily `2-4` submission band.
3. Refreshes for already-indexed strategic pages outrank net-new topics only when the analytics packet shows decay, citation loss, or conversion-critical regressions.
4. Any item missing evidence, source hygiene, or a named owner loses its slot until corrected; quota should not be filled with partial work.
5. No more than 14 items may enter `intake_ready` in a daily window, and the GM should plan for no fewer than 2 and no more than 4 items to enter `submitted_monitoring` in a given day.

## Daily Cadence

### 06:00 local intake cut (`America/Los_Angeles`)
- GM reviews candidate slate and caps intake at 14 items.
- GM assigns risk class, target asset, approval owner, and initial specialists.
- Any competitor/comparison/alternatives request is held out of queue until explicit pre-approval exists.

### 06:00-09:00 local briefing block (`America/Los_Angeles`)
- Market/Keyword Researcher, GEO Specialist, and Content Brief Strategist produce Gate B packets.
- GM clears assumptions or routes ambiguity through source-of-truth research and `withInterview` if needed.
- Items that fail evidence or intent clarity return to `intake_ready` with a named fix owner.
- The goal is to have the morning review packet ready for human review before 09:00 local time.

### 09:00-16:00 local draft and QA build (`America/Los_Angeles`)
- Approved briefs move to Blog Writer, then into QA assembly.
- Technical SEO, Internal Linking, CTA, Schema, and E-E-A-T specialists work in parallel on the same packet where possible.
- Editor/QA Lead owns the Gate C decision and returns a fix list if any required component is missing.

### 16:00-18:00 local approval and publish prep (`America/Los_Angeles`)
- GM reviews QA-passed packets, approves R0-R2 items, and escalates only the gated actions that require Sebastian.
- CMS Publishing Specialist prepares preview/live publishing artifacts only for items with complete approval packets.
- Search Console Specialist prepares indexing packets but does not submit until the publish and canonical gates are satisfied.

### 18:00 local submission window (`America/Los_Angeles`)
- GM freezes the ranking of eligible URLs and confirms the day is on track to close inside the `2-4` submission band.
- Search Console Specialist submits only the top cleared set up to the remaining cap, with `4` as the hard ceiling.
- Any overflow stays queued at `indexing_ready` for the next window rather than forcing submission under time pressure.

### Post-submission monitoring
- Analytics Specialist records submitted URLs, index status, AI citation observations, and any immediate failure modes within the next 24 hours.
- GM reviews blocked items older than 48 hours and either reassigns, escalates, or removes them from the active slate.

## Weekly Cadence
- Monday 06:00 local: GM and Analytics review prior-week throughput, blocked-age outliers, indexed URL rate, and AI citation changes.
- Monday 10:00 local: GM reorders the backlog using performance learnings and current campaign priorities.
- Wednesday 16:00 local: midpoint queue scrub for stalled drafts, approval bottlenecks, or quota underfill causes.
- Friday 18:00 local: publish/index retro summarizing first-pass QA rate, requeue volume, and any approval-gate misses.

## Requeue Rules
- Requeue to `intake_ready` when target property, objective, or intent definition changes materially.
- Requeue to `brief_ready` when source evidence is weak, ambiguity remains unresolved, or the brief no longer matches the target query.
- Requeue to `drafting` when QA fixes are narrative/content-level rather than technical metadata-only.
- Requeue to `qa_ready` when technical, schema, CTA, internal-linking, or E-E-A-T fixes are requested after draft completion.
- Hold at `approval_ready` when only final public-content approval is missing; safe adjacent work may continue.
- Hold at `indexing_ready` when the daily cap of `4` is exhausted, publish approval is incomplete, or canonical/technical evidence is stale.
- Return from `submitted_monitoring` to `brief_ready` or `qa_ready` only when analytics identifies a concrete refresh trigger.

## Required Handoff Evidence

Every owner-to-owner handoff must include:

- objective,
- target asset or canonical URL,
- gate name,
- risk class,
- approval status,
- source documents checked,
- evidence,
- assumptions,
- unresolved risks,
- blocked actions,
- done or not-done verdict,
- next owner,
- next action.

Missing packet fields are a valid reason to reject a handoff and requeue it to
the current owner.

## Required Routines and Monitors
| Trigger | Purpose | Owner | Expected output |
| --- | --- | --- | --- |
| Daily intake routine at 06:00 local (`America/Los_Angeles`) | Open the factory day, rank candidates, assign owners, and start the briefing lane early enough for human review before 09:00 local. | SEO/AEO General Manager | Ranked intake slate with risk class, owner per item, and a morning review packet path. |
| Daily gate audit at 16:00 local | Detect packets that will miss same-day QA/publish readiness. | SEO/AEO General Manager + Editor/QA Lead | Requeue list and same-day escalations. |
| Daily submission-cap check at 17:45 local | Verify the day will close inside the `2-4` submission band before submission. | SEO/AEO General Manager + Search Console Specialist | Approved submission list capped to remaining quota and checked against the daily floor. |
| Daily blocked-age monitor at 20:00 local | Flag items blocked for more than 48 hours. | SEO/AEO General Manager | Escalation/reassignment queue. |
| Weekly scorecard routine on Monday | Measure indexed rate, first-pass QA, requeues, and AI citation movement. | Analytics Specialist | Weekly scorecard and recommended backlog reshuffle. |
| Weekly backlog scrub on Wednesday | Remove stale candidates and rebalance specialists. | SEO/AEO General Manager | Updated queue ordering and capacity notes. |

## Human-Gated vs Agent-Driven

### Agent-driven under GM authority
- Intake classification, risk assignment up through `R2`, and specialist routing.
- Research, briefs, drafts, QA fixes, schema drafts, technical checks, internal-link plans, CTA reviews, and approval-packet preparation.
- Reversible indexing preparation and queue reordering.

### Human-gated
- Final public content approval and live publishing.
- Competitor/comparison/alternatives work before briefing or drafting.
- Credential-sensitive actions of any kind.
- Search Console submission without the existing authenticated session and the required publish/canonical approvals.
- Any `R3` or `R4` decision, unresolved ambiguity that GM cannot settle, or irreversible live-site change.

## Dependencies on Related Operating Work
- `CON-415` should define the reusable approval matrix referenced by `approval_ready` and `publish_ready`.
- `CON-416` should standardize the handoff packets used at each gate.
- `CON-417` should implement the scorecard thresholds that determine refresh and requeue triggers after submission.

## Evidence and Success Check
- Evidence source: `docs/seo-aeo-agent-team-members.md`, SEO GM instructions, and `CON-414` acceptance criteria.
- This document is complete when a reviewer can answer: what enters the queue, who owns each stage, when work is requeued, what runs daily/weekly, and which actions still require human approval.
