# Connector Factory

> The repeatable, agent-driven path from "we should connect X" to a merged connector PR, with little
> to no human intervention for the easy cases. Conforms to `@connectai/connectors-core`. No em dashes.

## 1. The thesis

Connecting tools is the growth engine of the company brain. If every new integration costs a senior
engineer a week, the brain grows linearly with headcount. The factory makes a new connector cost a
filled spec plus four implemented methods plus recorded fixtures, most of which an agent can do, so the
brain grows with compute, not headcount. The two things that make this safe to automate are (a) a
single contract every connector satisfies and (b) a golden harness that mechanically proves a connector
is correct and privacy-clean before it can merge.

## 2. What is already shipped (the contract, do not reinvent)

`@connectai/connectors-core` (foundation-lift F5) is the source of truth:

```ts
export interface Connector {
  capabilities(): CapabilityDescriptor;                       // { connectorId, provider, reads[], actions[], scopes[] }
  read(query: ReadQuery): Promise<AppResult<ReadResult>>;    // kind-discriminated query; each arm carries an optional window?: ReadWindow
  act(action: ConnectorAction): Promise<AppResult<ActionOutcome>>;
  healthCheck(): Promise<AppResult<ConnectionStatus>>;        // { HEALTHY | ACTION_REQUIRED | ERROR }
}
// ReadResult = { records: LakeRecord[]; nextCursor?: string; cursorReset?: boolean }
// ReadWindow = { sinceCursor?: string; after?: Date; before?: Date; limit?: number }
// LakeRecord = { connectorId, kind, derived, breadcrumb{provider,externalId,permalink?}, occurredAt, participantsHash?, lastMessageDirection?: "INBOUND"|"OUTBOUND", messageCount? }
// The last two LakeRecord fields are the optional M4 allowed-durable fields (a derived direction enum plus a count).
```

Key invariants the factory enforces, lifted from the shipped `GmailConnector`:
- `read()` is **synthesize-and-discard**: fetch, pass raw content to a pluggable synthesizer, drop the
  raw, return a `ReadResult` (`{ records, nextCursor }`) carrying the derived `LakeRecord[]`, only
  `derived` text. Raw bodies, subjects, names, emails, per-message ids never reach a `LakeRecord`.
  `read()` honors the optional `query.window` (`{ sinceCursor, after, before, limit }`) and returns the
  advanced `nextCursor` in the `ReadResult`, which the orchestrator persists and passes back as the next
  `window.sinceCursor`.
- `participantsHash` is a **single** opaque sha256 over the sorted participant set, built by the shared
  `hashParticipants()` helper. Never an array, never a raw handle.
- Errors flow through `AppResult` (`ok`/`err({code,message,statusHint})`), never thrown.
- `ConnectionStatus` is the tagged union; a re-auth need is `{state:'ACTION_REQUIRED', reason}`.
- The dotted read `kind` (for example `chat.thread`) is mapped to the `EpisodeKind` enum at the
  persistence boundary by the ingestion orchestrator, not by the connector.

## 3. The factory package (`packages/connector-factory`, built on this branch)

Real code, green on this branch (typecheck clean, 11/11 tests). Additive: it does not touch
`connectors-core`, `connections`, the schema, the seed, or `apps/api`.

| Surface | File | Role |
|---|---|---|
| Privacy lint | `src/privacy-lint.ts` | `lintLakeRecords(records, { knownForbiddenStrings })` returns structured violations. The load-bearing check: unexpected/forbidden keys, an email in `derived`, a known raw value echoed verbatim, a non-opaque `participantsHash`, an email in a breadcrumb id, a bad `occurredAt`. Importable at the ingestion boundary as a last-line assertion too. |
| Golden harness | `src/harness.ts` | `runConnectorContractTests(config)`: asserts `capabilities()` shape, well-formed records (kind in capabilities, breadcrumb present, permalink parseable, `occurredAt` Date or null), the privacy lint is clean, `act()` outcomes, and a valid `healthCheck()` state. Mechanism-agnostic, offline. |
| Codegen templates | `templates/` | `SPEC_TEMPLATE.md` (the 14-section spec), `connector.ts.hbs` (the DI connector class), `contract.test.ts.hbs` (the two-line harness call). |

A connector's whole test file is: import the harness, hand it a fixture-wired connector, declare the
expected capabilities and a read case with `knownForbiddenStrings`. If it passes, the connector is
well-formed and privacy-clean by construction.

## 4. Where a generated connector lands

Mirrors the shipped Gmail/Calendar layout (no new top-level home, no collision with the contract owner):

```
packages/connections/src/connectors/
  <id>/SPEC.md                       # filled spec
  <id>-connector.ts                  # class <Pascal>Connector implements Connector
  __tests__/<id>-connector.test.ts   # runConnectorContractTests + offline fixtures
```

Plus, when the connector advertises a brand new read or action kind, a one-line addition to the
`ReadQuery` / `ConnectorAction` unions in `packages/connectors-core/src/types.ts`. That edit is a
**contract change owned by the contract owner**, so it is a human-gated coordination point (see gates).

Two mechanical prerequisites the agent must handle or the gates go red for non-obvious reasons:
- The host package (`packages/connections`) must list `@connectai/connector-factory` in its
  `devDependencies`, or the generated test's `import "@connectai/connector-factory/harness"` will not
  resolve and `turbo run typecheck` fails.
- If the connector's read kind is not already in the `ReadQuery` union, the generated `connector.ts`
  and test will not typecheck until the union arm is added, which is a Gate B stop (see stage 2b).

## 5. The `/buildConnector` pipeline (idea to PR)

Ordered stages an agent runs. The skill lives at `.claude/skills/buildConnector`.

| Stage | Action | Output |
|---|---|---|
| 0. Intake | App name + one-line purpose. Create an isolated worktree. | slug `<id>` |
| 1. Research | Does a sanctioned API exist? OAuth or key? Exact scopes? Rate limits, pagination, ToS, anti-bot posture. | research note |
| 2. Mechanism decision (HARD RULE) | If a sanctioned API exists, `mechanism = API` and browser is forbidden. Only a genuine no-API tool becomes `BROWSER` (`tosRisk` >= MEDIUM). | mechanism + tosRisk |
| 2b. Contract-kind check (STOP EARLY) | Is the read kind already in the `ReadQuery` union in `connectors-core`? If NOT, this is a contract edit: STOP for human review NOW, before codegen, rather than discovering it as a red typecheck at stage 6. Propose the literal union arm in the escalation. | proceed or stop |
| 3. Fill the spec | Fill `SPEC_TEMPLATE.md` from research. Anything unanswerable goes under "open dependencies", not guessed. | `SPEC.md` |
| 4. Generate code | Add `@connectai/connector-factory` to the host package devDependencies. Instantiate `connector.ts.hbs`, then implement the four methods against the provider's real shapes. | `<id>-connector.ts` |
| 5. Fixtures + tests | Record provider responses (API docs/sandbox, or a sidecar dry-run for browser) into fixtures, wire `runConnectorContractTests`, supply non-empty `knownForbiddenStrings`, add the negative privacy fixture. | tests |
| 6. Gates | Run, capturing evidence: `turbo run typecheck`, the golden harness, the privacy lint, the mechanical secrets/scope/egress diff (see section 6), and `/cso` (security: SSRF, no secrets, vault custody). | gate evidence |
| 7. Self-review | Run `/review` on the diff, address findings inline. | review pass |
| 8. PR | `/shipRelease --no-deploy`. PR body carries the spec link, the mechanism justification, the auth model with an explicit "new secrets/scopes/vault access beyond standard: YES/NO" line, and the gate evidence. | open PR |
| 9. Gate B (self-merge) | See below. Either self-merge or label `needs-human` with the exact stop reason. | merged or escalated |

## 6. Autonomy gates (founder decision: fully autonomous self-merge for the easy cases)

**Self-merge (no human) only if ALL hold:**
1. `tosRisk == LOW`, and
2. `mechanism == API`, and
3. auth is standard OAuth or an API-key paste, with **no new OAuth scopes, no new secrets, no new vault
   access** beyond the standard pattern, and
4. **no new contract kind** was added to `connectors-core` and **no new `EpisodeKind` migration** was
   needed (the connector reuses an existing read kind end to end), and
5. every gate is green: typecheck, golden harness, privacy lint, `/cso` has no High/Critical, `/review`
   has no blocking finding.

**Stop for human review (label `needs-human`, post the exact reason) if ANY hold:**
- `mechanism == BROWSER`, or `tosRisk == HIGH`, or
- new OAuth scopes / new secrets / new vault access beyond standard, or
- a new `ReadQuery`/`ConnectorAction` kind (a contract edit), or a new `EpisodeKind` enum member +
  migration (a persistence edit), or
- any gate is red.

The new-contract-kind and new-EpisodeKind stops are why most backlog apps (see `CONNECTOR_BACKLOG.md`)
land as human-reviewed first-of-their-kind connectors: the first issue tracker, the first CRM, the
first payment source each introduces a kind. Once the kind exists, the next connector of that shape
(for example the second issue tracker) can ride the autonomous path.

**Conditions 3 and the egress check must be MECHANICAL, not self-attested.** An agent that writes "no
new secrets/scopes" in the PR body while the diff actually adds one must not be trusted to self-merge.
Before self-merge, `/buildConnector` runs a static diff over the connector diff and BLOCKS self-merge
(falls back to `needs-human`) if any of the following is present and not reflected truthfully in the PR
disclosure:
- the `scopes` array in `capabilities()` differs from the approved baseline for this connector,
- any new vault / `cred_` access, env var read, or secret reference appears in the connector code,
- any outbound host beyond the provider's documented API base(s) appears (an egress allowlist: an API
  connector may only call its declared provider host[s]; anything else is a stop). This mirrors the
  browser sidecar's domain allowlist, extended to API connectors so a connector cannot exfiltrate raw
  content in `read()` before discarding it while the returned record stays lint-clean.

The privacy lint is inside this trust boundary, so its limits are the gate's limits: it is a tripwire
that backs a constrained synthesizer, not a full PII detector (see `packages/connector-factory/src/
privacy-lint.ts` header). A connector whose synthesizer free-forms arbitrary text can still emit a name
the lint does not recognize; that is why each read case must declare `knownForbiddenStrings` and the
synthesizer should emit from a constrained fact/decision vocabulary rather than copy provider prose.

## 7. Skill reuse

`/buildConnector` composes existing skills rather than reimplementing them: `/cso` for the security
gate, `/review` for self-review, `/shipRelease --no-deploy` to open the PR. The connector-specific work
(mechanism decision, spec fill, codegen, fixtures, the privacy lint, the self-merge gate) is inline.

## 8. Open coordination points (with the contract owner / ingestion)

1. **Contract kinds.** A new dotted read/action kind is an edit to `connectors-core/src/types.ts`.
   Treat the contract package as owned; `/buildConnector` proposes the union addition in the PR and
   stops for human review.
2. **EpisodeKind enum.** Persisting a new record kind as an `Episode` needs an `EpisodeKind` member +
   migration in `packages/database` and an ingestion-orchestrator mapping. Database/ingestion owns
   this; the connector PR depends on it.
3. **act() to the ledger.** `act()` returns plain data; the executor in `apps/api` writes the hashed
   `ActionLedgerEntry` (with the redacted sentinel for comms) and flips the proposal state. Connectors
   must be idempotent because the ledger is append-only and a retry must not double-send.
4. **Participant hash (unsalted today).** The shipped `hashParticipants()` is a single, UNSALTED sha256
   over the normalized, sorted participant set. The same handle yields the same digest within AND across
   workspaces, so it does NOT provide cross-workspace non-correlation, and the digest of a known address
   is precomputable. Adding a per-workspace salt sourced from the vault (to break cross-workspace
   correlation and precompute-reversal) is a RECOMMENDED, human-gated change to the shared helper, owned
   by the contract owner. Until then, no connector spec should claim cross-workspace non-correlation.
5. **Provider provisioning is human work, separate from merge.** Neither the factory nor the harness can
   register an OAuth app, obtain platform client credentials, pass a provider app review, or set up a
   partner program. The factory only SURFACES this work: SPEC section 3b enumerates the out-of-band human
   steps and a provisioning status, and `/buildConnector` carries the checklist into the PR and labels it
   `needs-provisioning` when not LIVE. Self-merging the code does NOT activate the connection. A connector
   serves real workspaces only once its section-3b provisioning reaches LIVE. This is the most common
   reason a green, merged LOW-risk API connector is still not usable, and it must never be reported as
   "connected."
