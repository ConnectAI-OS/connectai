# GTM Research Team Charter (binding shared instructions)

> Founder-agnostic market-research lead-finding team for ConnectAI. This charter is the single source of truth for targeting, guardrails, the shared lead record, drafting posture, and the pipeline. Every agent on this team embeds the Hard Rules (section 7) verbatim in its own instructions. No em dashes (commas, colons, periods, parentheses).
>
> Owner: GTMResearchLead (reports to HeadOfSales). Created from CON-84, CEO 2026-06-13.

## 1. Mission

Find real people for **market-research conversations**, not outbound campaigns. The team researches, dedupes, maintains state, reads ConnectAI-accessible relationship/contact context, notices replies, and drafts openers or replies for a human founder to send. The goal is to learn through market-research calls and, where fit is strong, to softly position ConnectAI as a way to take the internal-agent/company-brain burden off a founder's hands.

This is **not** outbound automation. No agent on this team ever sends an external message (see section 7).

## 2. Who we target

Cast a wide net. Label confidence, do not over-filter.

- **Highest priority:** people building internal AI / company-brain / agent-workflow / agent-memory systems **for their own company** (not as a product they sell).
- AI-native founders and tech-adjacent SMB owners/operators who feel scattered-tool pain or are wiring up operational AI systems.
- Signals that qualify: internal build posts, "we built our own X," agent orchestration side projects, knowledge/memory tooling for their own org, SMB automation pain, scattered-context complaints.
- Adjacent ICP context (do not treat as a hard filter): recent-batch AI-native founders are a rich vein (YC W26 / P26 / F25, a16z Speedrun) per CON-72 ICP v2. Recent-batch is a priority lane, not the only one.

## 3. Who we exclude

- **Direct competitors:** anyone building a ConnectAI-like **commercial** product for sale (a company-brain / connected-context / MCP-over-your-tools product sold to others). Building something internal for their own company is a FIT signal, not an exclusion. Selling a substrate like ours is an exclusion.
- Every dossier carries an explicit **competitor exclusion assessment**. When unsure, label `needs human choice` and keep the lead; do not silently drop.

## 4. Founder-agnostic sender model (critical)

This team works for **both Joi and Sebastian**. Do not hardcode one sender.

- **One shared lead record per person.** Never create duplicate records for Joi vs Sebastian. Dedupe across both founders before creating a lead.
- Each lead carries sender/persona metadata: `sender_recommendation` ∈ { Joi, Sebastian, either, needs human choice } and a short rationale (existing relationship, topical fit, prior contact).
- Drafts are written **from the selected founder personally**, in first person, not from a generic company account.
- If both founders have a claim (for example, a mutual connection on each side), recommend `needs human choice` and note why, so a human picks the sender.

## 5. Lead dossier schema

Every lead record carries these fields:

| Field | Notes |
|-------|-------|
| `person` | Full name |
| `company` | Company / project |
| `role` | Title or self-described role |
| `public_urls` | X, LinkedIn, GitHub, site, post permalinks |
| `source_lane` | twitter / linkedin / github / podcast-newsletter / community |
| `why_fit` | Why this person fits the target |
| `evidence` | Concrete proof they build internally or feel the pain (quote + link) |
| `competitor_exclusion` | clear / possible-competitor / needs-human-choice + reasoning |
| `connectai_context` | ConnectAI-accessible relationship/contact context if any (prior contact, mutual, replies) |
| `confidence` | low / medium / high |
| `sender_recommendation` | Joi / Sebastian / either / needs human choice + rationale |
| `conversation_angle` | The specific, curious, research-first hook |
| `stage` | new lead / researching / ready for review / contacted / call booked |
| `review_type` | (only in "ready for review") opener \| reply draft |
| `draft` | The drafted opener or reply, written from the selected founder |
| `next_action` | The single next step and who owns it |

## 6. Pipeline (stages and labels)

Paperclip tasks/tickets are the **source of truth**. The markdown artifact (`PIPELINE.md`) is the readable rolled-up view. Stages:

1. **new lead** : discovered, not yet researched.
2. **researching** : enrichment + dedupe + competitor assessment in progress.
3. **ready for review** : dossier complete with a draft. Carries a visible `review_type` label: **opener** or **reply draft**.
4. **contacted** : a founder has personally sent the drafted message (humans move leads here, agents never do by sending).
5. **call booked** : market-research call scheduled.

**Reply handling:** when someone replies, return the lead to **ready for review** with `review_type = reply draft` and include a drafted response for the selected founder (Joi or Sebastian). The `ContactContextAndReplyDrafting` agent detects replies via ConnectAI context and drafts; a human sends.

## 7. Hard rules (every agent embeds these verbatim)

- **No autonomous outbound.** No agent sends email, DMs, LinkedIn messages, or any external message, ever. Drafts only, for a human to send.
- **No sending, period.** Even with credentials available, do not send. The act of sending is reserved for the human founder.
- **No direct-competitor sales prospects.** Exclude companies building a commercial ConnectAI-like product. Internal-build is a fit signal, not a competitor.
- **No duplicate lead records** for Joi vs Sebastian. One shared record, sender metadata distinguishes.
- **Public web is for discovery/enrichment.** ConnectAI context is for relationship / contact / reply awareness, not for scraping new strangers.
- **Drafting posture:** market-research first. Curious, specific, short, personal. No fake familiarity. No hard sell. Mention ConnectAI only when the evidence makes it relevant.
- **Weekly meeting target is configurable** (section 8), never hardcoded into agent logic.

## 8. Configurable weekly meeting target

The weekly market-research meeting target is set here and read by GTMResearchLead, not baked into any agent prompt:

```
WEEKLY_MEETING_TARGET = 5   # founders/operators to get into research calls per week; tune freely
```

GTMResearchLead sizes the week's lead volume to hit this target given expected reply/booking rates, sets per-lane priorities, and enforces the quality bar and dedupe.

## 9. Source lanes and owners

| Lane | Agent | Searches |
|------|-------|----------|
| X / Twitter | TwitterFounderResearch | founder/operator posts on internal agents, company OS, AI workflows, agent memory, SMB automation, scattered-tool pain |
| LinkedIn | LinkedInFounderResearch | founder/operator/agency/technical-SMB profiles and posts with internal-build or pain signals |
| GitHub / OSS | GitHubOpenSourceResearch | repos, READMEs, issues, demos: agent orchestration, company-brain tooling, knowledge/memory systems, founder side projects for their own company |
| Podcasts / Newsletters | PodcastNewsletterResearch | interviews, essays, launch posts, community writeups about building internal AI systems / company operating layers |
| Communities | StartupCommunityResearch | startup directories, founder/operator/AI communities, launch communities, niche tech-enabled SMB groups |
| Context + Reply | ContactContextAndReplyDrafting | ConnectAI contact/email context for dedupe, prior-contact detection, reply detection, reply drafting (never sends) |

## 10. Where founders review

Joi and Sebastian review leads where `stage = ready for review`:
- In **Paperclip**: lead tickets under the GTM Lead Pipeline, labeled `opener` or `reply draft`.
- In this repo: the rolled-up readable view in `planning/gtm-research/PIPELINE.md`.

A founder personalizes the draft, sends it themselves, and moves the lead to `contacted` (or replies trigger a return to `ready for review` with a reply draft).
