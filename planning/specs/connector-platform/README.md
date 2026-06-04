# Connector Platform

> How ConnectAI connects a business's tools, and how it gets to "connect whatever you have" without a
> human writing each integration by hand. Connecting more tools is the growth engine of the company
> brain: more connected signal, more derived intelligence, more useful proposals.

This spec set has three nested layers. Read them in order.

| Doc | What it covers |
|---|---|
| `README.md` (this) | The model, how the pieces fit, the build status. |
| `CONNECTOR_FACTORY.md` | The repeatable, agent-driven path from "idea" to a merged connector PR: the codegen template, the golden harness, and the `/buildConnector` pipeline with its autonomy gates. |
| `SLACK_CONNECTOR.md`, `GRANOLA_CONNECTOR.md`, `NOTION_CONNECTOR.md` | Three worked connector specs filled against the shipped contract. The first two are launch connectors; Notion is the worked "+1" that stress-tests the template. |
| `BROWSER_AGENT_BACKEND.md` | The "connect whatever you have" path for apps with no usable API: a self-hosted browser-agent backend, the `browser-use` evaluation, and the session-capture custody model. |
| `CONNECTOR_BACKLOG.md` | The next 10 net-new apps (raw startup ubiquity), ranked, with the EpisodeKind-gap analysis. |

## The model (already shipped, this spec conforms to it)

ConnectAI already ships the unifying contract from pivot section 2.4 as `@connectai/connectors-core`:

```ts
interface Connector {
  capabilities(): CapabilityDescriptor;
  read(query: ReadQuery): Promise<AppResult<ReadResult>>;   // ReadResult = { records: LakeRecord[]; nextCursor?: string; cursorReset?: boolean }
  act(action: ConnectorAction): Promise<AppResult<ActionOutcome>>;
  healthCheck(): Promise<AppResult<ConnectionStatus>>;
}
```

One interface, two mechanisms behind it: `API` connectors (Gmail, Calendar, Slack, Granola, Notion)
and, for the long tail, `BROWSER` connectors. The agent loop resolves a `Connector` by id from the
registry and calls the four methods; it never learns which mechanism backs the connection. Adding a
tool is a registry entry plus a one-time login, not a change to the loop.

The load-bearing privacy property lives in `read()`: a connector fetches, synthesizes the raw content,
and DISCARDS the raw. What it returns is a `ReadResult` (`{ records, nextCursor }`) carrying the derived
`LakeRecord[]`, where each `LakeRecord` is derived text plus a `{ provider, externalId, permalink }`
breadcrumb plus a single opaque `participantsHash`. Raw bodies, subjects, display names, email addresses,
and per-message ids never cross that boundary (binding rule: `.claude/rules/database.md`). `read()`
honors the optional `query.window` (`{ sinceCursor, after, before, limit }`) for incremental and bounded
fetches and returns the advanced `nextCursor` in the `ReadResult`, which the orchestrator persists.
A `LakeRecord` may also carry the optional M4 allowed-durable fields `lastMessageDirection`
(`"INBOUND" | "OUTBOUND"`) and `messageCount` (a derived direction enum plus a count).

## What this spec set adds

1. **The connector factory** (`packages/connector-factory`, real code on this branch): a
   mechanism-agnostic **golden contract-test harness** plus a **privacy lint** over `LakeRecord`s,
   plus the **codegen template** and **spec template** a new connector is generated from. This is what
   makes "idea to PR" repeatable: a new connector is "fill the spec, implement four methods, pass the
   harness."

2. **The `/buildConnector` pipeline**: the ordered, agent-run stages from an app name to a merged PR,
   with explicit autonomy gates (fully autonomous self-merge for LOW-risk API connectors on green;
   stop for human review on browser mechanism, HIGH ToS risk, new secrets/scopes, a new contract kind,
   or any red gate).

3. **Two worked launch connectors + one stress-test**: Slack and Granola (both API, both LOW ToS risk
   after the Granola official-API finding), and Notion as the worked "+1".

4. **The browser-agent backend**: the design and the `browser-use` evaluation for the apps that have
   no usable API, with the hard rule that we never browser-drive an app that has a sanctioned API.

5. **The 10-app backlog**: the next net-new connectors to feed the factory, ranked by raw startup
   ubiquity, with the finding that the real bottleneck is the `EpisodeKind` persistence enum, not the
   connector contract.

## Status on this branch (`epic/connector-platform`, based on `epic/mvp0-build`)

| Piece | State |
|---|---|
| `@connectai/connectors-core` contract | Shipped (foundation-lift F5). This spec conforms to it; it does not change it. |
| `packages/connector-factory` (harness + privacy lint + templates) | Built here. Typechecks clean, 11/11 tests green. |
| `/buildConnector` skill | Defined here (`.claude/skills/buildConnector`). |
| Slack / Granola / Notion connector code | Specced here; implementation is a factory run, not in this branch. |
| Browser-agent backend (`apps/browser-sidecar`) | Designed here; not built. |

## Design decisions baked in

- Granola is an **API** connector. Its official REST API shipped in early 2026; the old local-file and
  reverse-engineered paths are dead or fallback-only. See `GRANOLA_CONNECTOR.md`.
- The browser backend is **`browser-use` as a self-hosted Python sidecar** (Stagehand fallback).
  Browser Use Cloud is ruled out because its Profiles store the session `storageState` on their
  servers, which violates vault custody. See `BROWSER_AGENT_BACKEND.md`.
- **Never browser-drive an app that has a sanctioned API.** A founder rule, enforced as a gate in
  `/buildConnector`.
