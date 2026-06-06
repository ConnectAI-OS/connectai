# Connector Spec: Stripe

## 0. Contract conformance

Conforms to `@connectai/connectors-core`. `read()` is reduce-and-discard: it returns a `ReadResult`
carrying derived `LakeRecord[]` records, never raw provider bodies. `read()` honors `query.window`
(`sinceCursor`, `after`, `before`, `limit`) and returns `nextCursor` for the orchestrator. The read
kind `payment` maps to `EpisodeKind.PAYMENT` at the ingestion boundary.

## 1. Identity

- connectorId: `stripe`
- displayName: `Stripe`
- provider: `STRIPE`
- status: `BUILT`

## 2. Mechanism

- mechanism: `API`
- Sanctioned API exists?: `YES`, `https://docs.stripe.com/api`
- Decision: Stripe has a sanctioned REST API and Stripe Apps OAuth, so browser automation is forbidden.
  Stripe Apps docs describe OAuth 2.0 and restricted API key auth methods for apps. API mode is compliant.

## 3. Auth model

- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`, via Stripe Apps OAuth 2.0 for production SaaS onboarding.
- capabilities().scopes value: `invoice_read`, `subscription_read`, `payment_intent_read`,
  `charge_read`, `customer_read`, `balance_read`, `payout_read`
- New scopes / new secrets / new vault access beyond standard?: `YES`, new Stripe app client
  credentials plus per-tenant Stripe OAuth access and refresh tokens.
- Vault custody: per-tenant tokens live only in the vault under `cred_<id>`. DB rows hold only the
  credential id and non-sensitive account metadata.
- Token refresh: not implemented in this connector PR. A failed access token probe maps to
  `ACTION_REQUIRED`; refresh-token rotation remains an open dependency before live activation.

## 3b. Provider provisioning

- One-time platform app registration: create a Stripe App with `stripe_api_access_type` set to
  `oauth`, set `distribution_type` to `public` or private beta as appropriate, configure
  `allowed_redirect_uris` for `/oauth/stripe/callback`, grant `invoice_read`, `subscription_read`,
  `payment_intent_read`, `charge_read`, `customer_read`, `balance_read`, and `payout_read`, upload the
  app, and submit for Stripe review before public distribution. Store `STRIPE_CLIENT_ID` and
  `STRIPE_CLIENT_SECRET` in the platform secret manager.
- Per-user onboarding: user starts ConnectAI OAuth, selects the Stripe account, and approves the Stripe
  App install permissions. Restricted API key paste is allowed only for private smoke or gated beta.
- Preconditions / gating: Stripe account owner or administrator permissions. Public marketplace
  distribution requires Stripe App review.
- Approval / review lead time: Stripe App review is human-owned and not performed by this PR.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities

- reads: `[ "payment" ]`
- actions: `[]`
- per read kind to EpisodeKind: `payment -> PAYMENT`

## 5. Record mapping

- Provider unit: invoice primary. Secondary objects are subscription, payment intent, charge, and payout
  when enabled and bounded by `window.limit`.
- kind: `payment`
- externalId rule: `<object_type>:<stripe_object_id>`, for example `invoice:in_...`.
- occurredAt: object `created`, subscription `current_period_end` fallback, payout `arrival_date`
  fallback.
- participantsHash basis: Stripe object ids such as customer id, subscription id, payment intent id,
  and charge id. Names and emails never feed durable output.
- breadcrumb: `{ provider: "STRIPE", externalId, permalink }` with a Stripe Dashboard URL, never a
  hosted invoice or receipt URL.
- derived text: reduced payment facts: object type, amount class, currency, status, billing reason,
  subscription status, payment status, failure signal, churn signal, and recurring signal.

## 6. Privacy mapping (GOVERNED-RAW, database rules section 2)

- Derived durably: payment status facts, amount minor unit, currency, object status enums, billing
  reason enums, subscription status enums, payout status, recurring flag, failure signal, churn signal.
- Raw durably, ONLY on `rawChunks` (token-windowed via the shared windowRawText): the object's
  human-readable free text. customer names and emails, descriptions, invoice line text, statement
  descriptors, cancellation comments, free-text metadata. This is the recall substrate; it never
  reaches `derived`, the breadcrumb, or any other non-rawChunks field.
- Never collected as raw at all: exact numeric amounts and Stripe object ids (these are signals and
  participantsHash), and navigational URLs (receipt URLs, hosted invoice URLs, invoice PDFs) because
  they embed account ids / object secrets, carry no recall value, and the breadcrumb permalink already
  handles navigation.
- Confirm: connector tests include forbidden strings and negative privacy fixtures for email and invoice
  line leaks, plus assertions that amounts, ids, and URLs are absent from rawText and from every
  non-rawChunks field.

## 7. Sync / backfill

- incremental delta: list objects with `created[gte]` from `window.sinceCursor`.
- cold-start window: list invoices from `window.after`, with `window.before` as an upper bound.
- backfill: bounded pages with `starting_after`, capped by `window.limit`.
- cursor: max observed object timestamp as ISO string in `nextCursor`.
- cadence: use the standard connector sync cadence. Stripe webhooks are not part of this PR.

## 8. Rate limits and pagination

- provider limits: Stripe uses standard API rate limiting and returns 429 for rate pressure.
- pagination: cursor pagination with `starting_after`, page limit up to 100.
- backoff: 429 surfaces as `STRIPE_RATE_LIMITED` for the orchestrator to retry later.

## 9. Health check

- API: `GET /v1/balance`, requiring `balance_read`. 401 and 403 become `ACTION_REQUIRED`; 429 and 5xx
  remain transient `ERROR`.
- Browser layout health check: `N/A`, API connector.

## 10. ToS posture

- tosRisk: `LOW`
- ToS notes: Stripe publishes the REST API and Stripe Apps OAuth. Browser automation is not used.

## 11. Error / ACTION_REQUIRED conditions

- `STRIPE_UNAUTHORIZED`, `STRIPE_FORBIDDEN`, `STRIPE_RESTRICTED_KEY_MISSING_PERMISSION` map to
  `ACTION_REQUIRED`.
- `STRIPE_RATE_LIMITED` and `STRIPE_PROVIDER_ERROR` map to `ERROR`.

## 12. Act semantics

- N/A. Stripe connector is read-only in this PR.

## 13. Test fixtures and golden cases

- recorded fixtures: synthetic offline fixtures in `stripe-connector.test.ts` and `stripe-transport.test.ts`.
- golden read cases: `payment` read over two synthetic payment objects, with `nextCursor`.
- knownForbiddenStrings: customer name, customer email, invoice line text, description, receipt URL,
  tax id, cancellation comment, metadata.
- negative privacy fixture: email leak and invoice line verbatim leak.
- API eval fixture: derived-only Stripe payment chunk in `apps/api/test/eval/fixture-brain.ts` with a
  Stripe-only semantic search row and a mixed Stripe plus Gmail plus Google Calendar semantic search row.
- Local Ollama proof: `scripts/dev/stripe-query-proof.ts` proves Stripe-only and mixed-source answers
  over derived-only mock records with `qwen2.5:latest`.

## 14. Open dependencies

- PR #72 must land or be incorporated because it supplies `ReadQuery.kind = payment`,
  `EpisodeKind.PAYMENT`, and ingestion mapping.
- Provider provisioning is `NOT_STARTED`.
- Stripe OAuth refresh-token rotation is not implemented in this PR and must be handled before live
  production activation.
- Human review required because this adds new provider secrets, scopes, vault access, and high-sensitivity
  financial derivation rules.
