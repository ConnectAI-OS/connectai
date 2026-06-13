# GTM Research Pipeline (readable view)

> Readable rolled-up view of the market-research lead pipeline. **Paperclip tickets are the source of truth**; this file is the human-readable mirror that the GTM research team keeps current. Schema and rules: `CHARTER.md`. No em dashes.
>
> Status: **empty template** (no leads yet). Last updated: 2026-06-13 (created, CON-84).

## How to read this

- One row per **person** (never duplicated across Joi/Sebastian: see the shared sender model in `CHARTER.md` section 4).
- `Sender` = recommended founder to send (Joi / Sebastian / either / needs human choice).
- In **Ready for review**, `Type` is the visible label: **opener** or **reply draft**.
- Founders: review the Ready-for-review section, personalize the draft, send it yourself, then move the lead to Contacted. A reply returns the lead here as a `reply draft`.

`WEEKLY_MEETING_TARGET = 5` (configurable, see `CHARTER.md` section 8).

---

## 1. New lead

_Discovered, not yet researched._

| Person | Company | Role | Source lane | Public URLs | Confidence | Sender | Discovered |
|--------|---------|------|-------------|-------------|------------|--------|------------|
| _(none yet)_ | | | | | | | |

## 2. Researching

_Enrichment, dedupe, and competitor assessment in progress._

| Person | Company | Why fit (short) | Competitor check | ConnectAI context | Confidence | Sender | Owner |
|--------|---------|-----------------|------------------|-------------------|------------|--------|-------|
| _(none yet)_ | | | | | | | |

## 3. Ready for review  (founders act here)

_Dossier complete with a draft. `Type` = opener or reply draft._

| Person | Company | Type | Sender | Conversation angle | Draft (link/inline) | Evidence | Confidence |
|--------|---------|------|--------|--------------------|---------------------|----------|------------|
| _(none yet)_ | | | | | | | |

## 4. Contacted

_A founder personally sent the drafted message._

| Person | Company | Sender | Sent on | Type | Awaiting reply? | Notes |
|--------|---------|--------|---------|------|-----------------|-------|
| _(none yet)_ | | | | | | |

## 5. Call booked

_Market-research call scheduled._

| Person | Company | Sender | Call date | Angle | Notes |
|--------|---------|--------|-----------|-------|-------|
| _(none yet)_ | | | | | | |

---

## Lead dossier template (copy per lead)

```
person:                  
company:                 
role:                    
public_urls:             
source_lane:             # twitter | linkedin | github | podcast-newsletter | community
why_fit:                 
evidence:                # quote + link proving internal build or pain
competitor_exclusion:    # clear | possible-competitor | needs-human-choice + reasoning
connectai_context:       # prior contact / mutual / replies, if any
confidence:              # low | medium | high
sender_recommendation:   # Joi | Sebastian | either | needs human choice + rationale
conversation_angle:      
stage:                   # new lead | researching | ready for review | contacted | call booked
review_type:             # opener | reply draft   (only when stage = ready for review)
draft:                   # written FROM the selected founder, first person
next_action:             
```
