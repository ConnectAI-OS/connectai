# Plan: CoBrain Company-Brain, Connected and Queryable MVP

**Generated:** 2026-05-29 by officeHours
**Feature dir:** plans/20260529-094502-company-brain-queryable-mvp/

## TL;DR
The MVP makes a company's core existing tools connected and queryable through a grounded company brain. A founder connects Gmail (plus one more API source), and within minutes can ask grounded, cited, cross-source and time-travel questions, or be proffered a read-only insight. Actioning and the learning loop come later.

## Problem
Every company wants to be AI-native: every part of the business queryable and actionable by an agent. Today founders assemble that foundation themselves with various tools and their own DBs, useful work, but ripe to be streamlined and enhanced, and the self-improving learning loop is the piece they cannot easily build. The buyer is a YC-batch-type founder who saw Blomfield's talk. The deeper requirement is trust: grounded, traceable answers and a cross-workspace guarantee.

## Approach
Build on the Stafr substrate (Approach A). Lift the credential vault and Gmail connector and the typed tool bus. Brain on one Postgres + pgvector: a lossless episode log, a bi-temporal fact store, a vector index, and edge tables. Refresh on a scheduled re-sync. Serve queries through typed, function-calling retrieval tools with workspace scope baked in (never free-form text-to-SQL), so a cross-workspace leak (the highest-severity failure) is structurally impossible. Hybrid retrieval plus rerank for grounding; bi-temporal columns for the flagship reflection queries.

## User experience
"It already gets my business" within minutes of connecting. Every answer is grounded, cited, and freshness-stamped, and the system declines rather than fabricates when it cannot ground. Reflection ("what did this look like 3 months ago", "what changed this week") is expressible in plain language. Insight arrives by pull (the founder asks) or push (CoBrain proffers a read-only insight). Stale or disconnected sources are visibly flagged, never presented as current.

## Open questions
- Privacy posture (derived-durable vs governed-raw) is blocking and gates the schema.
- The second MVP API source beyond Gmail, and the golden query/temporal eval set.
- Embedding model choice and the eval harness shape (RAGAS plus a deterministic intent/tenancy regression suite).

## Domain documents
- [Product](product.md), owner: product
- [Engineering](engineering.md), owner: engineering
- [Design brief](design-brief.md), owner: design
- [Tasks](TASKS.md), owner: tech lead

## Next steps
- `/autoplan`, fan out reviews across all lenses in parallel
- `/productReview --mvp`, standalone product lens
- `/archReview`, standalone engineering lens
