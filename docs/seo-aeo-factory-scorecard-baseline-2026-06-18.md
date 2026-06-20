# connectAI SEO/AEO factory scorecard baseline

Date: 2026-06-18
Status: baseline established
Owner: SEO/AEO Analytics and Performance Specialist

## Purpose

Stand up the first operating scorecard and submission-cap ledger baseline for the
connectAI blog factory before any confirmed Search Console submissions or live
indexation data exist.

This artifact gives the GM a weekly-review starting point without inventing live
metrics.

Submission-band assumption updated from the reopened issue comment on
2026-06-18: the factory should submit `2-4 posts per day`, no fewer and no more.

## Source-of-truth evidence

- `docs/seo-aeo-factory-operations.md`
- `docs/seo-aeo-agent-team-members.md`
- `docs/seo-aeo-approval-boundaries.md`
- `docs/seo-aeo-handoff-artifacts.md`
- `planning/CON-417-seo-aeo-metrics-control-loop-2026-06-18.md`
- `apps/web/src/content/blogPosts.ts`
- `apps/web/public/sitemap.xml`
- `apps/web/src/content/blog/2026-06-25-connectai-self-improving-company-os.md`
- `apps/web/src/content/blog/2026-06-26-why-your-company-should-be-queryable.md`
- `apps/web/src/content/blog/2026-06-27-why-connectai-starts-with-tools-you-use.md`
- `apps/web/src/content/blog/2026-06-28-why-approvals-beat-autopilot.md`
- `apps/web/src/content/blog/2026-06-29-why-the-company-brain-is-the-durable-asset.md`
- `apps/web/src/content/blog/2026-06-30-why-citations-freshness-and-coverage-matter.md`
- `apps/web/src/content/blog/2026-07-01-why-edit-driven-learning-is-the-moat.md`
- `apps/web/src/content/blog/2026-07-02-why-owner-hours-are-the-real-metric.md`
- `docs/seo-aeo-content-inventory-baseline-2026-06-18.csv`
- `docs/seo-aeo-submission-cap-ledger-template.csv`

## Baseline state on 2026-06-18

### Inventory facts

- `apps/web/src/content/blogPosts.ts` imports 8 blog article files.
- `apps/web/public/sitemap.xml` lists 8 article URLs plus `/blog`.
- All 8 imported article files carry frontmatter dates after the baseline date:
  - 2026-06-25 through 2026-07-02
- No confirmed Search Console submission record exists in repo-local SEO/AEO
  operating artifacts.
- No stored AI-citation observation log exists yet for connectAI blog URLs.

### Scorecard baseline

| Metric | Baseline state | Baseline value on 2026-06-18 | Threshold mode | Next evidence needed |
| --- | --- | --- | --- | --- |
| Live-page inventory coverage | measurable now | `8/8` article source files are represented in the seeded inventory CSV | active immediately | GM cluster/owner completion for each row |
| Submission-cap ledger | measurable now | `0/4` used, `4/4` remaining because no approved submissions are recorded; active-day target band is `2-4` | active immediately | first human-executed Search Console submission packet |
| Approval throughput | not started | `N/A` | use CON-417 thresholds after first approval cycle | first approval packet |
| QA first-pass rate | not started | `N/A` | use CON-417 thresholds after first Gate C cycle | first QA packet with timing |
| Source compliance | not started | `N/A` | use CON-417 thresholds after first QA/publish packet set | first source-complete QA packet |
| Indexed URL rate | awaiting first submission | `N/A` | use CON-417 thresholds only after first submitted URL exists | first indexing packet and Search Console outcome |
| AI citation growth | awaiting first AEO baseline | `N/A` | use CON-417 thresholds only after two 28-day observation windows exist | first citation baseline log |
| Blocked-item age | awaiting first follow-up queue row | `N/A` | use CON-417 thresholds after queue opens | first follow-up queue row |

## Measurement notes

### Pre-submission placeholder states

Use these explicit states until live evidence exists:

- `not_started`: no qualifying packet exists yet
- `awaiting_first_submission`: packet work may exist, but no human-executed GSC submission exists
- `awaiting_first_aeo_baseline`: no first citation observation window exists
- `awaiting_first_queue_row`: no open follow-up item exists to age

Do not convert any of the states above into numeric zeros except for the
submission-cap ledger, where `0/4 used` is a real operational state.

### Metric-specific rules

- Submission-cap ledger:
  - source of truth is the indexing packet plus the session-owner Search Console action
  - record only URLs actually submitted in the authenticated browser session
  - do not infer submission from sitemap presence or repo content
  - enforce a daily operating band of `2-4` submissions
  - treat `4` as the hard daily ceiling and fewer than `2` as an underfilled active submission day
- Indexed URL rate:
  - denominator starts only after a submitted URL exists
  - pre-submission state remains `N/A`, not `0%`
- QA first-pass rate:
  - numerator begins only when a draft reaches Gate C and passes within 24 hours
  - drafts that never entered QA do not count yet
- AI citation growth:
  - start only after one explicit baseline observation is captured for an AEO-priority URL
  - growth requires a second comparable 28-day window
- Blocked-item age:
  - starts only when the follow-up queue contains an open row with `opened_at`
  - use both average age and max age once at least one row exists

## Initial risks

### 1. Future-dated article URLs are already in the sitemap

The baseline date is 2026-06-18, but all article frontmatter dates are between
2026-06-25 and 2026-07-02 while the same slugs already appear in
`apps/web/public/sitemap.xml`.

Impact:

- creates ambiguity between "planned" and "live/discoverable"
- can distort the first indexed-URL review if the sitemap ships before approval or publish

Recommendation:

- GM should confirm whether sitemap inclusion before 2026-06-25 is intentional
- if not intentional, route a pre-publish sitemap fix before the first submission window

Approval:

- if this becomes a live sitemap change, route through `GM -> Sebastian`

### 2. No durable submission ledger exists yet

Without a ledger, the `2-4 per day` submission band cannot be audited after the
first manual submission window.

Recommendation:

- start using `docs/seo-aeo-submission-cap-ledger-template.csv` on the first approved submission day

### 3. Inventory rows are missing owner and cluster assignments

The seeded inventory proves URL coverage, but the GM still needs to fill the
cluster and owner fields before the scorecard can route refresh work cleanly.

Recommendation:

- GM completes `cluster`, `owner_writer`, `owner_editor`, and `owner_cluster`
  before the first weekly review

### 4. No AI-citation observation store exists yet

AI citation growth is a required success metric, but no persistent observation
sheet or packet exists yet for AEO-priority URLs.

Recommendation:

- create the first citation-observation packet at the same time as the first
  post-publish report for an approved URL

## Startup recommendations

1. Treat `docs/seo-aeo-content-inventory-baseline-2026-06-18.csv` as the initial URL inventory seed, not the final operating database.
2. Open the first weekly scorecard only after the GM fills the missing owner and cluster fields.
3. Record every submission in `docs/seo-aeo-submission-cap-ledger-template.csv` on the same day the session owner performs the Search Console action, and verify the day closes inside the `2-4` submission band.
4. Keep pre-submission metrics as `N/A` until the first real packet exists; do not backfill fake zeros.

## Output contract closeout

```yaml
seo_task_closeout:
  evidence:
    - docs/seo-aeo-factory-operations.md
    - docs/seo-aeo-agent-team-members.md
    - docs/seo-aeo-approval-boundaries.md
    - docs/seo-aeo-handoff-artifacts.md
    - planning/CON-417-seo-aeo-metrics-control-loop-2026-06-18.md
    - apps/web/src/content/blogPosts.ts
    - apps/web/public/sitemap.xml
    - docs/seo-aeo-content-inventory-baseline-2026-06-18.csv
    - docs/seo-aeo-submission-cap-ledger-template.csv
  assumptions:
    - The repo state is the current source of truth for baseline setup, but not proof of live Search Console submission.
    - Sitemap presence alone does not prove a human-approved publish or a Search Console submission.
    - AI citation monitoring has not started until a first observation packet is recorded.
  unresolved_risks:
    - Future-dated article URLs may already be discoverable if the sitemap is deployed as-is.
    - The inventory still needs GM-owned cluster and owner assignments.
    - No live indexation or citation data exists yet, so several scorecard metrics remain intentionally unstarted.
  verdict: done
  success_metrics_check:
    approval_throughput: not_applicable
    qa_first_pass_rate: not_applicable
    source_compliance: not_applicable
    indexed_url_rate: not_applicable
    ai_citation_growth: not_applicable
    zero_unauthorized_publishes: pass
```
