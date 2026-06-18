# Epic Brief: Company Brain Visualizer

Supersedes where needed: `planning/specs/company-brain-value-map/EPIC.md`

## What Changed From The Value Map Packet
- The surface is now framed as the Company Brain Visualizer internally, while the in-product label remains `Value Map` inside `Brain`.
- SaaS and self-host applicability is now explicit: the same UX contract must hold across both surfaces, even if shell chrome and connection mix differ.
- The first-frame goal is less conceptual and more product-bearing: show what the brain stores, derives, withholds, and enables.

## Problem
ConnectAI's core claim is that it builds a governed, queryable company brain. Today that claim is legible only indirectly through answers, connection settings, and internal architecture documents. Users need one inspectable surface that makes stored context, lineage, freshness, governance, and created value visible without collapsing into a theatrical graph demo.

## Target Users
- Executive buyer evaluating whether ConnectAI creates durable business value beyond chat.
- Workspace admin or security owner validating access boundaries, retention posture, and purge impact.
- Knowledge operations or AI program lead inspecting coverage, freshness, and reusable clusters.
- Department lead tracing high-stakes answers or actions back to evidence.
- Self-host operator validating the same product truths in a narrower deployment environment.

## Jobs To Be Done
- Help me see what my workspace brain contains and what it has produced.
- Help me trace an answer or approved action back to evidence, omissions, and access boundaries.
- Help me spot stale, sparse, restricted, disconnected, or high-value regions quickly.
- Help me explain ConnectAI's governed-raw posture without implying raw data absence.
- Help me understand what would change before retention or purge actions happen.

## Product Principles
- Inspectable over theatrical.
- Governed-raw honesty over simplification.
- Provenance, freshness, and policy state stay visible.
- Stable orientation across mode changes.
- Accessibility parity between canvas and semantic fallback.
- One product truth across SaaS and self-host, with environment-specific data breadth only.

## Non-Goals
- A marketing-only hero visualization.
- A graph that exists only as canvas art.
- Raw document browsing as the default mode.
- Policy execution controls embedded directly in the graph for MVP.
- A separate design language for self-host.

## MVP Scope
- `Brain` → `Value Map` overview route with graph field, metrics strip, filters, legend, and inspector.
- Modes for `Stored context`, `Relationships`, `Value created`, `Trust / Governance`, `Query trace`, and `Coverage gaps`.
- Selection, neighbor highlight, provenance inspection, and trace path reading.
- Governance overlay with visibility, retention, and purge-impact posture.
- Coverage slab and gap slab that translate the graph into named product information.
- Mobile bottom-sheet flow with explicit tab order and preserved background selection.

## Later Phases
- Time/history replay.
- Saved views and stakeholder snapshots.
- Before/after diff for purge, reconnect, or retention changes.
- Compare mode across teams, providers, or departments.
- Deeper policy or procedure editing flows outside the graph surface.

## Open Questions
- Which value signals should be computed server-side versus shown as separate primitives?
- How much purge-preview detail is safe to expose in both SaaS and self-host?
- Which minimum graph contract is shared across cloud and self-host before provider-specific overlays diverge?
- Which aggregation thresholds need to be deterministic for QA and performance?

## Design Risks
- If the first frame reads as abstract art, executive users will miss the product value.
- If governance state is softened or hidden, trust claims weaken immediately.
- If self-host gets a visually degraded variant, the product story fragments.
- If mode switches reset position or selection, the graph becomes cognitively expensive.
- If accessibility fallback is deferred, the visualizer fails as a production surface.
