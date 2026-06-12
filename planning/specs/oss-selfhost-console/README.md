# Self-Host Operator Console (spec)

Planning artifacts for a standalone, self-hostable operator console for ConnectAI, born from the OSS / self-host posture comparison against `macro-inc/macro` (see [`../../OSS_SELFHOST_COMPARISON.md`](../../OSS_SELFHOST_COMPARISON.md)). Self-host DX is the competitor's blind spot and our white space; this console is the bet on it. No product code yet, this is the design + plan.

## Read in this order

| Doc | What it is |
|-----|-----------|
| [`plan.md`](./plan.md) | 1-page consolidated summary, decisions, chosen design direction, open questions |
| [`product.md`](./product.md) | Operator-facing requirements (EARS), MVP scope, acceptance criteria, success metrics |
| [`engineering.md`](./engineering.md) | Architecture: standalone app + shared `packages/ui`, pluggable auth, hardened bootstrap, fail-closed inference guard, ADRs |
| [`design-brief.md`](./design-brief.md) | Experience goals, key moments, the chosen Swiss-grid direction |
| [`TASKS.md`](./TASKS.md) | Task breakdown with dependency graph |
| [`reviews/`](./reviews/) | Five-lens autoplan review (product, arch, design, devex, security) + `consolidated-review.md` |
| [`design/`](./design/) | Four-variant design shotgun (HTML + PNG). Chosen: `variant-2-mockup.html` (Swiss-grid). `mockups-contact-sheet.html` shows all four side by side. |

## Decisions of record (2026-06-10)

- **Standalone app** (`apps/selfhost-console`) + shared `packages/ui`, not a flagged build of the cloud SPA. Maintainability / separation of concerns.
- **Self-host licensing deferred** (later problem); the console carries no billing surface.
- **Pluggable auth**: first-party local provider (argon2id, signed session, first admin via the bootstrap token) as the self-host default; OIDC by config against the operator's own IdP; Firebase stays cloud.
- **Inference**: local Ollama default + bring-your-own hosted key (REQ-O4, in v1), with a fail-closed guard at the gateway chokepoint that forbids ConnectAI's billed gateway in self-host (text and embeddings).
- **Lite file-vault deferred** (conflicts with the binding `database.md` key-separation rule); v1 runs bundled Infisical.
- **Design direction**: Swiss-grid · Ops dashboard (light, Quiet Instrument register).
