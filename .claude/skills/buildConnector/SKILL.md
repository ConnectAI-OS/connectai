---
name: buildConnector
description: Build a new ConnectAI data-source connector from an app name to a merged PR. Use when adding an integration (Slack, Notion, Linear, HubSpot, etc.) to the company brain. Researches the app, decides API vs browser mechanism, fills the connector spec, generates and implements the Connector against @connectai/connectors-core, wires the golden harness, runs the gates, and either self-merges (LOW-risk API) or stops for human review.
---

# buildConnector

Take a connector from idea to a green, mergeable PR with little human intervention for the easy cases.
Every connector conforms to `@connectai/connectors-core` and must pass the `@connectai/connector-factory`
golden harness before it can merge.

## Inputs

- App name + one-line purpose (for example: "Linear, so the brain sees engineering issues and cycles").

## Required reading before you start

- `planning/specs/connector-platform/CONNECTOR_FACTORY.md` (the pipeline + the gates: authoritative)
- `planning/specs/connector-platform/README.md` (the model)
- `packages/connectors-core/src/types.ts` (the contract: do not change it without human review)
- `packages/connections/src/connectors/gmail-connector.ts` (the reference implementation)
- `packages/connector-factory/templates/` (the codegen + spec templates)
- `.claude/rules/database.md` (binding privacy posture)
- For a browser connector: `planning/specs/connector-platform/BROWSER_AGENT_BACKEND.md`

## Procedure (create a TodoWrite item per stage)

1. **Intake.** Derive a slug `<id>`. Create an isolated git worktree for the work.

2. **Research the integration surface.** Does a sanctioned API exist? OAuth or API key? Exact scopes?
   Rate limits, pagination, ToS clauses, anti-bot posture. Write a short research note.

3. **Mechanism decision (HARD RULE).** If a sanctioned API exists, `mechanism = API`; browser is
   forbidden. Only a genuine no-API tool becomes `mechanism = BROWSER` (`tosRisk >= MEDIUM`,
   `sessionKind = BROWSER_STORAGE_STATE`). Record the decision and why it is compliant.

3b. **Contract-kind check (STOP EARLY).** Open `packages/connectors-core/src/types.ts`. Is your read
   kind already in the `ReadQuery` union (today only `email.thread`, `calendar.event`)? If NOT, the
   connector needs a new union arm, which is a contract change you must NOT self-merge. STOP HERE for
   human review, proposing the literal union arm, before generating code. Discovering this now saves a
   wasted codegen that cannot typecheck. (The matching `EpisodeKind` enum member may already exist, in
   which case no migration is needed; the `ReadQuery` arm is still required.)

4. **Fill the spec.** Copy `templates/SPEC_TEMPLATE.md` to
   `packages/connections/src/connectors/<id>/SPEC.md` and fill every section from research. Put
   anything you cannot answer under "open dependencies"; never guess auth or scopes.

5. **Generate + implement.** Add `"@connectai/connector-factory": "*"` to the `devDependencies` of
   `packages/connections/package.json` (the generated test imports its harness). Instantiate
   `templates/connector.ts.hbs` to `packages/connections/src/connectors/<id>-connector.ts` and implement
   the four methods against the provider's real shapes. The template `Client` is a SKELETON: real
   providers are usually multi-stage (list then fetch per unit), so widen it to fit, following the Gmail
   reference. Keep: `AppResult` returns (no throws), synthesize-and-discard the raw inside `read()`,
   `hashParticipants()` for the single opaque handle, `derived` text only on the `LakeRecord`.

6. **Fixtures + tests.** Record provider responses (API docs/sandbox, or a sidecar dry-run for browser)
   as offline fixtures (the template uses an inline `fixtureClient()`; keep that pattern unless the
   provider needs many cases, then add a `fixtures/` directory and load it). Instantiate
   `templates/contract.test.ts.hbs` to
   `packages/connections/src/connectors/__tests__/<id>-connector.test.ts`. Provide a non-empty
   `knownForbiddenStrings` (the real names/emails/subjects/body fragments) so the lint proves
   synthesize-and-discard, and supply at least one `negativePrivacyCases` entry (the harness requires
   both).

7. **Run the gates, capture evidence.** In order: `turbo run typecheck`, the package's `test` (the
   golden harness), the privacy lint, and `/cso` on the diff (SSRF, no secrets in code, vault custody).
   Record green/red for each.

8. **Self-review.** Run `/review` on the diff. Address findings inline. Do not skip this.

8b. **Provider provisioning checklist (HUMAN work, surface it, do not attempt it).** From research, fill
   SPEC section 3b: the one-time platform OAuth app registration (provider console, client_id/secret,
   redirect URIs, requested scopes, any app review / verification / marketplace listing + lead time, and
   where the PLATFORM client credentials are vaulted), or for a key-paste the user steps + plan-tier
   gating, or for browser the one-time session-capture login. The pipeline and the harness CANNOT do any
   of this; it is out-of-band human work. Set the provisioning status (NOT_STARTED / SUBMITTED / LIVE).

9. **Open the PR.** Use `/shipRelease --no-deploy`. The PR body MUST include: the `SPEC.md` link; the
   mechanism and the never-browser-if-sanctioned-API justification; the auth model with an explicit line
   `new secrets/scopes/vault access beyond standard: YES|NO`; the gate evidence from stages 7 to 8; the
   `ReadQuery`/`EpisodeKind` impact (did you add a contract kind or need a migration?); and the
   **Provider provisioning checklist** from stage 8b with its status. If provisioning is not LIVE, label
   the PR `needs-provisioning`.

10. **Gate B: self-merge or stop.** Apply the gate from `CONNECTOR_FACTORY.md` section 6 exactly.
   Self-merging the CODE is not the same as the connection being usable: a merged LOW-risk API connector
   whose provider app is not yet registered is `needs-provisioning` and cannot serve a real workspace
   until a human completes section 3b. Never imply a connector is live just because its code merged.

## Gate B (the self-merge decision) -- apply literally

**Self-merge (fully autonomous) only if ALL hold:**
- `tosRisk == LOW`, and
- `mechanism == API`, and
- standard OAuth or API-key paste with NO new scopes, NO new secrets, NO new vault access beyond
  standard, and
- NO new `ReadQuery`/`ConnectorAction` kind was added to `connectors-core`, and NO new `EpisodeKind`
  migration was needed (the connector reuses an existing read kind end to end), and
- typecheck green AND golden harness green AND privacy lint green AND `/cso` has no High/Critical AND
  `/review` has no blocking finding.

**Otherwise STOP.** Leave the PR open, label it `needs-human`, and post the exact stop reason, one of:
`BROWSER mechanism`, `tosRisk HIGH`, `new scope/secret/vault access: <detail>`, `new contract kind:
<kind>`, `new EpisodeKind required: <name>`, or `gate red: <which>`. Never merge across a stop
condition.

## Coordination boundaries (these always stop for human review)

- Editing the `ReadQuery` / `ConnectorAction` unions in `packages/connectors-core/src/types.ts` is a
  contract change owned by the contract owner. Propose it in the PR; do not self-merge it.
- A new `EpisodeKind` enum member + migration in `packages/database` plus the ingestion-orchestrator
  mapping is a persistence change owned by the database/ingestion layer.

## Troubleshooting the gates (the two most common first failures)

- `tsc` error "Cannot find module '@connectai/connector-factory/harness'": you skipped the stage-5
  devDependency. Add `"@connectai/connector-factory": "*"` to `packages/connections/package.json`
  devDependencies and reinstall.
- `tsc` error "... is not assignable to type 'ReadQuery'" or a `kind` comparison error on your read
  kind: your kind is not in the `ReadQuery` union. This is the stage-3b stop. Do not force-cast around
  it: propose the union arm and escalate for human review.
- Privacy lint failure: the assertion message serializes the `PrivacyViolation[]` (rule id, dotted
  field, detail). Fix the connector so the field is not emitted; if it is a name the lint did not catch,
  add it to `knownForbiddenStrings` AND make the synthesizer stop copying it.

## Done means

- `SPEC.md` (including section 3b provider provisioning), `<id>-connector.ts`, and the contract test exist.
- `turbo run typecheck`, the golden harness, and the privacy lint are green.
- A PR is open with the spec link, mechanism justification, auth disclosure, gate evidence, and the
  provider provisioning checklist with its status.
- The connector was either self-merged (all gate-B conditions held) or labeled `needs-human` with the
  exact stop reason.
- If the provider app is not yet registered / approved, the PR is labeled `needs-provisioning`: the code
  is done, but the connection cannot go live until the human provisioning in section 3b is complete.
  "Code merged" never means "connection live."
