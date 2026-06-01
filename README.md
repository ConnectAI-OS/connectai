# CoBrain

> The self-improving company OS for small business.

CoBrain connects the tools a business already uses (Gmail, Slack, Granola, the CRM, the accounting tool), derives a durable **company brain** from them, and runs continuous agents that proactively propose actions. The owner approves each one with a single tap, and every edit they make teaches the system their voice. The company gets measurably better at running itself every week, with the owner always at the edge.

This is the commoditized version of the "recursive self-improving company" thesis: not a co-pilot bolted onto an existing tool, but a company that senses, decides, acts, and learns on its own, governed by one-tap approvals an owner already trusts.

## Status

Founding strategy and architecture. No product code yet. See `planning/` for the thinking:

- **`planning/SELF_IMPROVING_COMPANY_REFRAME.md`**: the why. Maps the five-layer self-improving-company loop and where the opportunity sits.
- **`planning/SELF_IMPROVING_COMPANY_PIVOT.md`**: the what and how. Greenfield build plan, system architecture, the hybrid API + browser-use connection model, and a two-slice MVP.
- **`planning/COMPETITIVE_LANDSCAPE.md`**: the field. Where CoBrain sits against Stafr, Gooseworks, Motion, Ema, Paperclip, Goose, and the rest.
- **`planning/PRODUCT_ROADMAP.md`**: versioned releases (v0.1 foundation, v0.5 prove the loop on Gmail, v0.7 browser-use, v1.0 breadth), success criteria, and the north-star metrics.
- **`planning/PRODUCT_SPEC.md`**: the product details. Target user, principles, the key surfaces (onboarding/connect, the take-action feed, the insight card, the brain view), and the MVP feature list.
- **`planning/GO_TO_MARKET.md`**: segments and beachhead, positioning and wedge, launch sequence, channels.
- **`planning/BUSINESS_PLAN.md`**: business model (hosted subscription, specifics deferred), market, cost structure, risks.
- **`planning/ERD.md`**: the proposed (pre-code) core data model derived from the architecture.
- **`planning/ENGINEERING_ROADMAP.md`**: the granular engineering decision log, especially how heterogeneous data is diarized/synthesized into a brain with semantic and intent-based query patterns.

## Local development

The repo is being scaffolded as a Turborepo + npm-workspaces monorepo (`apps/api` Fastify REST API, `apps/web` Vite + React SPA, `packages/database` Prisma + pgvector brain schema) with a Dockerized `dev:stack` (Postgres + pgvector, Redis, Infisical). The full bootstrap plan and work breakdown live in `planning/specs/repo-stack-bootstrap/PLAN.md`. This section is filled in with prerequisites, `npm run dev:stack`, and the port map once the stack lands.

## Pitch

`pitch/` holds the pre-seed VC deck (HTML, open `pitch/index.html`), with four framings: `main`, `platform`, `roi`, `visionary`. The deck currently uses the name "Stafr"; the product name is being reconciled to CoBrain (see the naming note in the founding-strategy PR).

## Lifting from Stafr

CoBrain lifts hardened pieces (credential vault, the Gmail connector) from the existing Stafr codebase (`crew-workforce`) and rebuilds the agent loop from scratch, because the old loop's core abstraction is the wrong shape. See the pivot doc for the keep-vs-rebuild line.
