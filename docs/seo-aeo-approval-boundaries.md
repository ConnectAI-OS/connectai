# connectAI SEO/AEO Approval Boundaries

## Purpose

This document operationalizes which SEO/AEO actions the connectAI SEO factory may run under General Manager control and which actions must stop for Sebastian or user approval.

Scope: connectAI and cobrain SEO/AEO work for connectAI blogs and adjacent blog operations.

## Source-of-truth Inputs

- Team operating contract: `/home/thor/.paperclip/instances/default/companies/ca79c1b7-80d7-443d-af67-930d4238be96/agents/b73c8400-62ea-4614-94dc-4266fc760249/instructions/AGENTS.md`
- GM operating skill: `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-seo-manager/SKILL.md`
- Team roster and factory rules: `docs/seo-aeo-agent-team-members.md`
- Product positioning and approval language:
  - `PRODUCT.md`
  - `planning/SELF_IMPROVING_COMPANY_REFRAME.md`
  - `apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md`

## Core Rules

1. The SEO/AEO General Manager is the approval router for all specialist work.
2. Specialists may execute assigned work inside the approved risk boundary, but they do not self-upgrade risk or self-authorize gated actions.
3. Final public content, competitor/comparison/alternatives work, credential-sensitive actions, Google Search Console submissions, and irreversible live-site changes require the configured human approval path.
4. Search Console work must use the existing authenticated browser session only. No credential entry, reveal, export, or rotation is allowed.
5. If a task is ambiguous, resolve it through source docs first, then `withInterview` with the responsible specialist, then Sebastian if still unresolved.
6. When one action is blocked by approval, continue adjacent safe work instead of stalling the whole workstream.

## Approval Paths

| Path | Who can approve | Typical use |
| --- | --- | --- |
| `GM-only` | SEO/AEO General Manager | `R0`-`R2` internal work, reversible technical recommendations, briefs, drafts, assumptions |
| `GM -> Sebastian` | GM prepares packet, Sebastian approves | `R3`/`R4`, final public content, unresolved ambiguity, named-competitor work, irreversible changes |
| `GM -> Session owner` | GM prepares packet, human session owner acts in authenticated browser | Google Search Console submission, credential-bound UI actions |

## Risk Classes

| Risk | Meaning | Autonomous boundary |
| --- | --- | --- |
| `R0` | Internal research, notes, inventories, evidence capture | Allowed under GM control |
| `R1` | Low-risk recommendations and analysis | Allowed under GM control |
| `R2` | Reversible drafts and technical/indexing preparation | Allowed under GM control, but not final public execution |
| `R3` | Live public content or meaningful public-site changes | Stop for Sebastian approval |
| `R4` | Competitor, credential, reputation, legal-adjacent, irreversible, or unresolved-ambiguity work | Stop for Sebastian or explicit human owner approval |

## Decision Matrix

| Action | Risk | Default path | Autonomous now? | Guardrails / stop conditions |
| --- | --- | --- | --- | --- |
| Build topic backlog, keyword map, SERP notes, entity map, or source inventory | `R0` | `GM-only` | Yes | Use current sources; log assumptions |
| Run GEO/AEO extractability review on existing approved topics | `R1` | `GM-only` | Yes | No new unsupported claims |
| Produce or revise content brief for approved non-competitor topic | `R1` | `GM-only` | Yes | Must include evidence plan and risk class |
| Draft blog content from approved brief | `R2` | `GM-only` | Yes | Draft is internal only until Sebastian approves final content |
| Edit draft for accuracy, clarity, E-E-A-T, CTA, answer blocks, or internal links | `R2` | `GM-only` | Yes | Remove unsupported claims; no silent scope drift into competitor framing |
| Draft metadata, slug options, schema recommendations, excerpt, FAQ blocks, or internal link plan | `R2` | `GM-only` | Yes | Recommendations only until publish approval |
| Run technical SEO audit on target URL or template | `R1` | `GM-only` | Yes | Findings can be produced autonomously; live fixes follow separate risk gate |
| Make reversible CMS staging changes on non-public draft, preview, or metadata fields | `R2` | `GM-only` | Yes | No publish action; no irreversible URL changes |
| Submit final draft as publish-ready packet | `R3` | `GM -> Sebastian` | No | Packet must include evidence, assumptions, unresolved risks, and final diff summary |
| Publish or schedule blog post to live site | `R3` | `GM -> Sebastian` | No | Final content requires Sebastian approval |
| Update live canonicals, robots directives, sitemap entries, redirects, or other irreversible crawl controls | `R3` or `R4` | `GM -> Sebastian` | No | Treat as `R4` if sitewide, difficult to reverse, or likely to affect many URLs |
| Submit URL in Google Search Console | `R2` operationally, human-gated | `GM -> Session owner` | No | Must use existing authenticated browser session only |
| Work on named competitor, comparison, or alternatives topic | `R4` | `GM -> Sebastian` | No | Pre-approval required before briefing, drafting, schema, CMS, or indexing |
| Create or edit outreach copy for digital PR that names competitors or makes comparative claims | `R4` | `GM -> Sebastian` | No | Requires explicit approval and source-backed claims |
| Use, reveal, request, export, rotate, or modify credentials, tokens, or authenticated sessions | `R4` | Human owner only | No | Do not perform; escalate |
| Change product positioning, legal-adjacent language, customer outcome claims, or guarantee framing | `R4` | `GM -> Sebastian` | No | Stop when messaging changes core company claims |

## Safe Autonomous Work

The factory may continue these actions without waiting on Sebastian when they stay inside `R0`-`R2`:

- Source collection and evidence capture
- Keyword and intent research
- Brief creation
- Draft writing
- Draft QA and editing
- Schema and metadata recommendations
- Internal linking recommendations
- Technical audits and remediation recommendations
- Publish packet preparation
- Search Console preflight checks that do not require submission

## Mandatory Stop Triggers

Stop and escalate immediately when any of the following becomes true:

- The action will make content public or modify an already-public page.
- A named competitor, alternatives page, or comparison angle enters scope.
- Search Console submission is the next step.
- Credentials, tokens, browser sessions, or secret-bearing tools would need to be touched.
- The change affects canonicals, robots, sitemap, redirect logic, or other high-impact crawl controls.
- The work introduces new strategic claims, legal-adjacent language, guarantees, or unresolved factual ambiguity.

## Approval Packet Requirements

Every gated action sent upward must include:

- action requested
- risk class
- target URL or asset
- why this action is needed now
- evidence summary
- assumptions
- unresolved risks
- exact human approver needed
- done / not-done recommendation against success metrics

## Current CEO / Human Decision List

The GM should isolate these asks instead of mixing them into normal execution:

- Sebastian approval of any final public blog content
- Sebastian pre-approval of any competitor/comparison/alternatives work
- Sebastian approval of irreversible live-site SEO changes
- Human session-owner execution of Google Search Console submission

## Operating Output Contract

Each completed SEO/AEO task should end with:

```yaml
seo_task_closeout:
  evidence:
    - string
  assumptions:
    - string
  unresolved_risks:
    - string
  verdict: done | not_done
  success_metrics_check:
    approval_throughput: pass | fail | not_applicable
    qa_first_pass_rate: pass | fail | not_applicable
    source_compliance: pass | fail | not_applicable
    indexed_url_rate: pass | fail | not_applicable
    ai_citation_growth: pass | fail | not_applicable
    zero_unauthorized_publishes: pass | fail
```

## Notes

- This matrix does not grant specialists authority to bypass the GM.
- This matrix deliberately keeps Search Console submission and final publish human-gated even when the preparation work is low risk.
- When in doubt between two risk classes, use the higher one.
