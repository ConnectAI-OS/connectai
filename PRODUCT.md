# Product

> **Positioning note (2026-06-12, board directive).** ConnectAI's current product is **self-hostable infrastructure**: a governed-raw company-brain **database** (`packages/database`, Postgres + pgvector with RLS, retention, and one-tap purge) plus an **MCP server** (`apps/api/src/routes/mcp/`) that any agent or app can build on. The continuous loop described in this document (Signals, one-tap propose-approve, learning diffs) is now a **proof-of-concept reference app** running on that substrate, not the near-term product direction. Proactive insight/signal generation and "next action" prompting are deferred. The sections below are the product spec for that reference PoC; read them as the demo experience on top of the substrate, not as the headline roadmap. The live hosted app keeps running as that PoC; it is not being removed.

## What ConnectAI is

ConnectAI is a self-hostable **company-brain database and MCP server**. It connects the tools a business already uses, derives a durable governed company brain in Postgres (chunked raw provider content plus a derived layer over it, workspace-isolated and one-tap purgeable), and serves that brain to agents and applications over the Model Context Protocol with auth, consent, retention, audit, and a governed-raw egress boundary. You stand up the substrate; larger agents and apps build on top of it. The substrate is the same whether you self-host it or run on our managed cloud.

The rest of this document specifies the **reference proof-of-concept** built on the substrate: the owner-facing continuous loop. It demonstrates what a system on top of the DB + MCP core can do; it is not the product direction.

## Register

product

## Users

ConnectAI is built first for AI-native founders who run small, fast-moving companies and already believe that the company itself should become queryable, actionable, and self-improving. They live in Gmail, Calendar, Slack, meeting notes, and deal/customer threads. They are technical or technical-adjacent enough to connect tools early, but they do not want to assemble their own company brain, approval system, action ledger, and learning loop.

The later expansion user is the non-technical SMB owner-operator: a plumber, salon owner, agency owner, consultant, or small ecommerce operator. They will never configure a workflow system or write a skill file. They need ConnectAI to watch the business tools they already use, propose the next thing that needs doing, and keep them in control.

In both cases, the user is attention-constrained. They should not manage a backlog, assemble a dashboard, or babysit an agent. They should review clear signals, approve or deny proposed external actions, and shape the brain only when ConnectAI has something meaningful to learn.

## Product Purpose

ConnectAI connects to the tools a business already uses, derives a durable company brain from them, and uses continuous agents to notice what matters, propose external actions, and learn from owner decisions. The owner stays at the edge: nothing mutates the outside world without an explicit approval.

The product exists to make a business:

- **Queryable:** the founder can ask what the company knows across tools and time.
- **Actionable:** ConnectAI can draft the next action, with rationale and evidence, then wait for approval.
- **Self-improving:** owner edits, approvals, rejections, and outcomes create proposed learning diffs that can be accepted or denied.
- **Auditable:** every proposed action, decision, execution, outcome, and brain mutation is recorded in a ledger.

The owner-facing loop is:

1. Connect the tools the business already uses.
2. ConnectAI derives the company brain.
3. ConnectAI surfaces Signals, one proposed external action at a time.
4. The owner approves, edits, rejects, snoozes, or batch-reviews same-action groups.
5. ConnectAI records the result in the Ledger.
6. ConnectAI proposes meaningful brain updates in Brain's Learning review.
7. The owner accepts or denies each learning diff.

## Brand Personality

ConnectAI should feel like a sharp, plain-spoken colleague with a precise instrument in hand. It is calm, trustworthy, and quietly premium. It does not posture as a chatbot personality or an autopilot. It earns trust by showing evidence, freshness, source coverage, and reversible decisions.

Personality words:

- **Precise:** clear information architecture, exact controls, explicit provenance.
- **Composed:** dark atelier by default, restrained motion, no frantic agent theatrics.
- **Human:** warm enough for a founder to trust it with their voice and relationships.

Voice guidelines:

- Use sentence case.
- Address the owner as "you."
- Prefer concrete verbs: notice, propose, approve, deny, edit, learn, revert, connect.
- Avoid hype words such as "AI-powered," "autopilot," "revolutionary," "supercharge," and "unleash."
- Do not imply autonomous external action. ConnectAI proposes; the owner governs.

## Anti-references

ConnectAI should not look or feel like:

- A generic AI dashboard with chat as the entire product.
- A feed that forces the owner to scroll through endless cards.
- A task manager or kanban backlog the owner has to maintain.
- A black-box agent that announces learning without showing what changed.
- A noisy automation tool that celebrates every event.
- A conventional SaaS landing page with gradient text, generic cards, decorative orbs, and stock AI visuals.
- A CRM admin panel that makes the owner assemble their own operating picture.
- The older dark-indigo dashboard language. ConnectAI is a separate product and brand.

## Design Principles

### Human at the edge

Every external action routes through the owner. Signals must make the proposed action, evidence, rationale, and consequences legible before approval.

### One signal in focus

Signals is a review console, not an infinite feed. The default state presents one signal at a time with enough context to decide without excessive scrolling. Batch review exists only for same-action groups.

### The brain is the durable asset

Brain is where the owner sees what ConnectAI knows: voice, policies, entities, playbooks, and approved learnings. Brain defaults to durable knowledge, with a prominent Learning review layer for proposed mutations.

### Learning is quiet until it needs judgment

Edits do not trigger loud "ConnectAI learned this" announcements. ConnectAI records the edit, then surfaces a learning diff in Brain only when there is a meaningful proposed mutation for the owner to accept or deny.

### Ask is an action, not a place

Ask ConnectAI is a persistent global input in the shell, available from every destination. It is not a sidebar item. The primary destinations are Signals, Brain, Connections, and Ledger.

### Trust is visible

Answers and proposals must show freshness, evidence, coverage, confidence, and what will happen if approved. Declining to answer is better than fabricating. Stale or disconnected sources must be visible.

### Familiar controls, ConnectAI-specific framing

The product should use standard controls for buttons, inputs, lists, dialogs, tabs, and review flows. Differentiation comes from the ConnectAI model, not invented affordances.

## Accessibility & Inclusion

Target WCAG 2.2 AA for contrast, keyboard access, focus visibility, and form/control semantics. Body text and muted text must pass contrast requirements in both dark atelier and quiet light modes.

Reduced motion is required. Motion should preserve meaning through opacity, color, and subtle state changes when movement is reduced. Keyboard-initiated actions should not wait on decorative animation.

The product should not rely on color alone for status. Confidence, freshness, connection state, and learning state need text labels and accessible names.

Primary workflows should remain usable in daylight light mode and low-light dark mode. Dark atelier is the default identity, but light mode is a fully supported work mode, not an afterthought.
