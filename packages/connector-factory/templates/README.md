# Connector codegen templates

These templates are read by `/buildConnector`, not imported as code. They produce a new connector that
conforms to `@connectai/connectors-core` and passes the golden harness in `../src/harness.ts`.

## Files

| Template | Generated to | Purpose |
|---|---|---|
| `SPEC_TEMPLATE.md` | `packages/connections/src/connectors/<id>/SPEC.md` | The 14-section connector spec, filled from research BEFORE any code. |
| `connector.ts.hbs` | `packages/connections/src/connectors/<id>-connector.ts` | The DI-injected `Connector` class. Mirrors the shipped `gmail-connector.ts`: `AppResult` returns, synthesize-and-discard in `read()`, `hashParticipants()` for the opaque handle. |
| `contract.test.ts.hbs` | `packages/connections/src/connectors/__tests__/<id>-connector.test.ts` | Two-line harness call plus offline fixtures. |

## Placeholders

| Token | Meaning | Example |
|---|---|---|
| `{{connectorId}}` | `CapabilityDescriptor.connectorId` | `slack` |
| `{{Pascal}}` | Pascal-case class prefix | `Slack` |
| `{{PROVIDER}}` | `breadcrumb.provider` label | `SLACK` |
| `{{readKind}}` | the dotted read kind | `chat.thread` |

## The contract: fill the template, implement the four methods

A new connector is "fill `SPEC.md`, implement `capabilities/read/act/healthCheck`, wire offline
fixtures." Everything else (the privacy lint, the well-formed-record checks, the health-state check) is
provided by the harness. A connector that does not pass `runConnectorContractTests` cannot merge.

## Boundary the codegen does NOT cross on its own

- Adding a brand new dotted read kind means editing the `ReadQuery` / `ConnectorAction` unions in
  `packages/connectors-core/src/types.ts`. That is a contract change owned by the contract owner, so
  `/buildConnector` stops for human review (see `CONNECTOR_FACTORY.md`).
- Mapping a new read kind to a durable `Episode` may need a new `EpisodeKind` enum member plus a
  migration in `packages/database`. That is a persistence change, also human-gated.
