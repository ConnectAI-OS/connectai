# Plan: ConnectAI MVP-0, Connected and Queryable (plus a small proof of action)

**Generated:** 2026-05-29 by officeHours
**Feature dir:** plans/20260529-094502-company-brain-queryable-mvp/

## TL;DR
MVP-0 makes a company's core existing tools connected and queryable through a grounded company brain, plus a small proof of action. A founder connects Gmail (plus Google Calendar as the second source), and within minutes can ask grounded, cited, cross-source, time-travel, and procedural/policy questions, or be proffered a read-only insight via a minimal scheduled pass. A thin action slice (send an email, create or update a calendar event) is approval-gated and logged. The general actioning surface and the edit-driven learning loop are the next slice (MVP-1); browser-use connectors come after that.

## Problem
Every company wants to be AI-native: every part of the business queryable and actionable by an agent. Today founders assemble that foundation themselves with various tools and their own DBs, useful work, but ripe to be streamlined and enhanced, and the self-improving learning loop is the piece they cannot easily build. The first-cohort buyer is the AI-native founder (YC-batch type) who saw Blomfield's talk; owner-operator / home-services is a later expansion market, not the first buyer. The deeper requirement is trust: grounded, traceable answers and a cross-workspace guarantee.

## Approach
Build on the predecessor substrate (Approach A). Lift the credential vault and Gmail connector and the typed tool bus, and add a Google Calendar connector. Brain on one Postgres + pgvector: a lossless episode log, a bi-temporal fact store (with an additive, defaulted status column so MVP-1 needs no migration), an authoritative-version procedural store, a vector index (embedding dimension pinned at 1536, revisable pre-launch), and edge tables. Refresh on a scheduled re-sync. Serve queries through typed, function-calling retrieval tools including `lookup_policy`, with workspace scope enforced inside the retrieval primitive itself (the hybrid search takes a non-optional workspaceId and filters at the index query, never free-form text-to-SQL), so a cross-workspace leak (the top-severity failure) is structurally impossible and the tenancy regression suite tests the primitive directly. RRF-fusion hybrid retrieval for grounding (cross-encoder rerank is a flagged follow-on); bi-temporal columns for the flagship reflection queries. Cold-start serves a first grounded answer against a bounded recent window within minutes, then backfills full history asynchronously, surfacing freshness and coverage. A small approval-gated action path (Gmail send, Calendar create/update) writes to a per-row hash-chained, integrity-checkable action ledger (prevHash plus integrityHash, shipping in MVP-0 per SR-9, ERD section 4.16, TASK-4) as the auditable proof of action and learning trail.

## User experience
"It already gets my business" within minutes of connecting, against a bounded recent window first while full history fills in behind it (freshness and coverage both visible). Every answer is grounded, cited, and freshness-stamped, and the system declines rather than fabricates when it cannot ground. Reflection ("what did this look like 3 months ago", "what changed this week") and procedural/policy lookups ("what is our refund policy", "how do we usually handle X") are expressible in plain language. Insight arrives by pull (the founder asks) or push (ConnectAI proffers a read-only insight via a minimal scheduled pass). The founder can review, edit, and approve a drafted email send or calendar event, which then executes and is logged; nothing leaves or changes without an explicit approval. Stale or disconnected sources are visibly flagged, never presented as current.

## Open questions
- Privacy posture is RESOLVED: derived-durable, raw-ephemeral (founder, 2026-05-29). Durably store only synthesized intelligence plus breadcrumbs; raw bodies are transient during ingest then dropped, and re-fetched live when needed. This unblocks the raw-retention zone.
- The golden query/temporal eval set (second source confirmed as Google Calendar; launch ingestion set is Gmail plus Slack plus Granola, built Gmail and Calendar first, then Slack, then Granola).
- Embedding model: default pinned at a strong general embedding, 1536 dimensions, pgvector `vector`, benchmarked before launch. Eval harness shape is settled in `retrieval-tools-and-eval.md` and `engineering.md` Q-2: RAGAS-style context-recall and faithfulness tracked, with intent-routing accuracy and zero-cross-workspace as the hard gates.

## Domain documents
- [Product](product.md), owner: product
- [Engineering](engineering.md), owner: engineering
- [Design brief](design-brief.md), owner: design
- [Tasks](TASKS.md), owner: tech lead

## Next steps
- `/autoplan`, fan out reviews across all lenses in parallel
- `/productReview --mvp`, standalone product lens
- `/archReview`, standalone engineering lens
