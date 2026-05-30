# CoBrain M1-M3 Scaffold

This first implementation pass establishes the workspace, shared contracts, safe fixtures, and visual foundations only. It intentionally does not implement connector runtimes, retrieval, approval execution, durable ledger writes, or full product screens.

## Package Boundaries

- `apps/web`: Vite React app with real routes for Command Center, onboarding/connect, ask, Company Brain, Connections, and Ledger.
- `apps/api`: Fastify scaffold with route/plugin/test conventions and read-only fixture-backed routes.
- `packages/contracts`: Zod schemas, inferred TypeScript types, and API envelope helpers.
- `packages/fixtures`: Contract-validated mock data that follows the derived-durable, raw-ephemeral privacy posture.
- `packages/api-client`: Mock and HTTP adapters behind the same frontend data interface.
- `packages/ui`: CoBrain tokens, app shell, navigation, command surface, card, drawer, and trust/status primitives.

## Reference Decisions

- `crew-workforce` reference applied: npm workspaces, Turbo root scripts, shared package boundaries, and focused package scripts.
- FairShareEstate reference applied: typed route contracts and `{ ok, data | error }` API envelopes. Domain models were not copied.
- Mockup reference applied: warm ivory, ink, forest, ochre, compact editorial density, small radii, and restrained operational UI primitives.

## Privacy Guardrails

Fixtures contain derived summaries, redacted breadcrumbs, opaque hashes, and connection health metadata only. They must not contain raw email or calendar bodies, subjects, snippets, participant names, addresses, tokens, secrets, or provider message IDs.

