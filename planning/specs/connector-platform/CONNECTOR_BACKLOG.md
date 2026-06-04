# CONNECTOR_BACKLOG.md: The Next 10 Connectors

> Prioritized backlog of the next 10 apps to build connectors for, feeding the agent-driven connector factory. Selection lens: **raw startup ubiquity**. Company-brain signal and agent-buildability are the tie-breakers.

No em dashes anywhere in this doc (CLAUDE.md). Commas, colons, periods, and parentheses only.

## Overview

### The selection lens: raw startup ubiquity

The question this backlog answers is narrow on purpose: what does a typical seed-to-Series-B startup actually run on, intensely, every day? Not "what is a large market" and not "what is technically interesting", but "what tool is open in a tab right now at most of our target companies". Ubiquity is the primary axis. Two tie-breakers rank apps that are roughly equally ubiquitous:

1. **Signal for the company brain.** Does the data carry dense, derivable intelligence about how the company actually operates (decisions, deals, money, incidents, customer voice), or is it thin metadata?
2. **Agent-buildability.** Can the `/buildConnector` agent go from idea to PR mostly autonomously? A clean REST or GraphQL API with OAuth or a simple bearer token is buildable. A browser-only app, a 4-week app-review gate, or a unit that does not fit our schema is not.

Build priority = ubiquity x signal x buildability. The ranking below is that product, not raw ubiquity alone. That is why GitHub (extreme ubiquity, but a known persistence-side EpisodeKind gap) sits where it does, and why a clean, high-signal API like Linear ranks at the top.

A contract note up front: the `@connectai/connectors-core` `Connector` contract uses free dotted-string `kind`s on `LakeRecord` and `ReadQuery`. A connector emits a dotted read kind (for example `'issue.item'`); it does NOT emit an `EpisodeKind`. The `EpisodeKind` enum lives at the persistence boundary (`packages/database`), and the ingestion orchestrator maps a `LakeRecord` kind to it. So the "schema change" this doc keeps flagging is a persistence-layer change (a new `EpisodeKind` enum member plus migration plus orchestrator mapping), not a `connectors-core` contract change. The one contract-side touch is registering a brand-new dotted read kind in the `ReadQuery` union in `packages/connectors-core/src/types.ts`, which is a human-gated coordination change with the contract owner (see the EpisodeKind gap and Factory readiness sections).

### Excluded, and why

Already done, in progress, or being specced now, so out of scope for this list:

- **Gmail, Google Calendar, Google Drive** (Google suite): done or in progress.
- **Slack, Granola, Notion**: being specced now.

This backlog is the next 10 strictly beyond those six.

### Headline finding: most of these need a persistence-side schema change before they can be built

The `EpisodeKind` enum at the persistence boundary (`packages/database`) has exactly five members: `EMAIL_THREAD`, `CHAT_THREAD`, `MEETING_TRANSCRIPT`, `CALENDAR_EVENT`, `DOCUMENT`. Those five describe communication and documents. They do not describe the operational nouns that startups run on: a CRM deal, a tracked issue, a payment, a support ticket, a financial transaction.

The connector contract itself does not constrain this: a connector emits a free dotted-string `kind` on its `LakeRecord`s, so emitting `'issue.item'` or `'crm.record'` is no contract change. The gap is at the **persistence boundary**: the ingestion orchestrator can only map a `LakeRecord` kind to an `Episode` if a matching `EpisodeKind` enum member exists. Of the 10 apps below, **only 2 map to the existing five kinds cleanly** (Zoom -> `MEETING_TRANSCRIPT`, Calendly -> `CALENDAR_EVENT`). The other **8 require at least one new `EpisodeKind` enum member plus a migration**. This is the single most important thing the factory needs to know: for most of the highest-value startup tools, adding the connector is **not** a registry-entry-only operation. It is a persistence-layer schema change first (new enum member + migration + orchestrator mapping, owned by the database/ingestion layer), then a connector. The factory must stop for human review on those, because a new `EpisodeKind` ripples into ingestion, synthesis, the brain pipeline, and the ERD. Separately, registering a brand-new dotted read kind in the `ReadQuery` union in `packages/connectors-core/src/types.ts` is a contract-side edit (a coordination point with the contract owner), even when the new read is shaped like an existing one. See the EpisodeKind gap analysis and Factory readiness sections.

A second structural finding: nearly every app here has a sanctioned API with OAuth or a bearer/API key, so the HARD RULE (never browser-drive an app that has a sanctioned API) keeps the entire list at `mechanism=API` and `tosRisk=LOW`. There is no browser-fallback connector in this set. The friction is the schema, not the access mechanism.

## Ranked backlog

| Rank | App | Category | Mechanism | Auth model | Natural unit | EpisodeKind (or NEW) | tosRisk | sessionKind | Build effort | Signal for company-brain | Primary gotcha |
|------|-----|----------|-----------|------------|--------------|----------------------|---------|-------------|--------------|--------------------------|----------------|
| 1 | **Linear** | Issue tracking | API | OAuth 2.0 (public) or personal API key; also PKCE + client_credentials | Issue (+ comments, project) | **NEW: ISSUE_TRACKER_ITEM** | LOW | OAUTH_TOKEN | S | What is being built, by whom, priority, blockers, cycle velocity | GraphQL only (no REST); OAuth access token expires in 24h, must refresh |
| 2 | **HubSpot** | CRM / marketing | API | OAuth 2.0 (public) or private-app token; legacy API keys retired 2022 | CRM object: deal, contact, company, engagement | **NEW: CRM_RECORD** | LOW | OAUTH_TOKEN | M | Pipeline, deal stage, owner, customer relationships, revenue intent | Object model is large and customizable; associations and custom properties vary per tenant |
| 3 | **GitHub** | Code / dev | API | GitHub App installation token, OAuth app, or PAT | Issue, pull request, repo activity | **NEW: ISSUE_TRACKER_ITEM** (PR/issue) | LOW | OAUTH_TOKEN | M | Engineering throughput, what shipped, review load, code-level decisions | PR and code diffs are bodies; derive only. GitHub App install flow + JWT-to-installation-token exchange adds setup |
| 4 | **Stripe** | Payments / billing | API | Secret API key (restricted keys); OAuth/Connect exists but not recommended for new platforms | Charge, invoice, subscription, payout | **NEW: PAYMENT** | LOW | OAUTH_TOKEN (restricted-key value, vaulted) | M | Real revenue, MRR, churn, failed payments, customer LTV signal | Card / PAN data must never persist (see Privacy). High-volume event firehose; needs cursor pagination + event-type filtering |
| 5 | **Zoom** | Meetings | API | OAuth 2.0 (user) or Server-to-Server OAuth | Meeting + cloud recording transcript | **MEETING_TRANSCRIPT** (fits) | LOW | OAUTH_TOKEN | M | Meeting content, decisions, customer/sales calls, same as Granola surface | 4-week Zoom app review for production; transcript only on Pro+, processes ~2x meeting length after the call |
| 6 | **Intercom** | Customer support / messaging | API | OAuth 2.0 (Bearer); no refresh tokens, token valid until revoked | Conversation (support / sales thread) | **NEW: SUPPORT_TICKET** | LOW | OAUTH_TOKEN | M | Customer pain, product gaps, feature demand, support load, churn risk | Conversation parts contain customer PII and bodies; derive only. No refresh-token rotation (long-lived token to vault) |
| 7 | **Jira** | Issue tracking (PM) | API | OAuth 2.0 (3LO) via Atlassian; cloudId-scoped | Issue (+ comments, epics) | **NEW: ISSUE_TRACKER_ITEM** | LOW | OAUTH_TOKEN | M | Roadmap, sprint state, blockers, cross-team work (heavier orgs than Linear) | Atlassian 3LO + per-site cloudId resolution; JQL pagination; ADF body format for descriptions/comments |
| 8 | **QuickBooks Online** | Accounting / finance | API | OAuth 2.0 Authorization Code only (no API keys, no basic auth) | Invoice, bill, payment, ledger entry | **NEW: PAYMENT** (financial txn) | LOW | OAUTH_TOKEN | M | Cash position, burn, AR/AP, vendor + customer financial relationships | Access token 1h / refresh token 100 days, must rotate refresh token. 2025 App Partner Program adds usage pricing on reads |
| 9 | **Calendly** | Scheduling | API | Personal access token or OAuth 2.x (Bearer) | Scheduled event (+ invitee) | **CALENDAR_EVENT** (fits) | LOW | OAUTH_TOKEN | S | Who is meeting whom, sales/demo cadence, external relationship signal | Thin payloads; main value is the relationship graph, not content. Invitee email is PII (hash, do not persist) |
| 10 | **Attio** | CRM (startup-native) | API | Single-workspace access token (Bearer) or OAuth 2.0 (for published apps) | Record: deal, company, person | **NEW: CRM_RECORD** | LOW | OAUTH_TOKEN | S | Modern startup pipeline + relationship graph; cleaner model than HubSpot | Smaller install base than HubSpot (ranked lower on ubiquity); schema is per-workspace customizable |

## Per-app notes

### 1. Linear (issue tracking)

API base: `https://api.linear.app/graphql`. Docs: linear.app/developers. Linear exposes a single GraphQL endpoint, no REST. Auth supports a personal API key (static, user-scoped, sent in the `Authorization` header) and OAuth 2.0 for multi-user apps, including PKCE and the `client_credentials` grant for server-to-server. OAuth access tokens are valid for 24 hours and must be refreshed. For ConnectAI we use OAuth (`OAUTH_TOKEN`) so each connected workspace is its own session. Episode mapping: each Linear issue (with its comments and parent project) becomes one Episode of a new `ISSUE_TRACKER_ITEM` kind, breadcrumbed by `{ provider: "linear", externalId: issueId, permalink: issueUrl }`. Build priority is #1 because Linear is the default issue tracker across modern startups, the API is clean and well-documented, and the signal (what is being built, priorities, blockers, cycle velocity) is dense. The only real friction is the new EpisodeKind, which it shares with GitHub and Jira, so building Linear first also de-risks those two.

### 2. HubSpot (CRM / marketing)

API base: `https://api.hubapi.com`. Docs: developers.hubspot.com. Legacy API keys were retired in 2022. The two supported paths are OAuth 2.0 (for multi-account public apps, with refresh tokens) and private-app access tokens (static, single-account). ConnectAI uses OAuth 2.0 so connection is one-tap per tenant. Episode mapping: HubSpot deals (and optionally contacts, companies, engagements) map to a new `CRM_RECORD` kind. The deal is the highest-signal unit: stage, amount, owner, close date, associated company. Build priority #2: HubSpot is the most common CRM in our seed-to-Series-B band, and pipeline data is core company-brain signal (revenue intent, who owns what relationship). Effort is M because the CRM object model is large, associations are graph-shaped, and custom properties differ per tenant, so the connector must read the schema, not assume it.

### 3. GitHub (code / dev)

API base: `https://api.github.com` (REST) and `https://api.github.com/graphql` (GraphQL). Docs: docs.github.com. Three auth modes: a GitHub App installation token (recommended for an integration like ours), an OAuth app token, or a personal access token. The GitHub App flow signs a JWT as the app, then exchanges it at `/app/installations/{id}/access_tokens` for a short-lived installation token. ConnectAI uses the App installation model (stored as `OAUTH_TOKEN`). Episode mapping: issues and pull requests map to `ISSUE_TRACKER_ITEM` (shared with Linear/Jira); PR descriptions and diffs are bodies and must be derived, never stored verbatim. Build priority #3: GitHub is near-universal at startups and the engineering signal is excellent (what shipped, review load, throughput), but the installation-token dance and the EpisodeKind gap make it M effort, and it ranks just under HubSpot because pipeline/revenue signal edges out raw eng activity for the owner persona.

### 4. Stripe (payments / billing)

API base: `https://api.stripe.com`. Docs: docs.stripe.com. Stripe authenticates with secret API keys; we use **restricted keys** scoped to read-only on the objects we ingest. Stripe Connect OAuth exists but Stripe itself no longer recommends OAuth for new platforms, so the simplest sanctioned path is a vaulted restricted key per tenant (stored under the `OAUTH_TOKEN` session kind as an opaque credential value). Episode mapping: charges, invoices, subscriptions, and payouts map to a new `PAYMENT` kind. Build priority #4: Stripe is how most startups actually take money, so it carries the single highest-value financial signal (real MRR, churn, failed payments, LTV). Effort is M because it is a high-volume event firehose needing cursor pagination and event-type filtering, and because of the privacy constraint: card numbers, PANs, and full customer billing details must never persist (derive aggregates and status only).

### 5. Zoom (meetings)

API base: `https://api.zoom.us/v2`. Docs: developers.zoom.us. Auth is OAuth 2.0 (user-authorized) or Server-to-Server OAuth for account-level access; ConnectAI uses user OAuth (`OAUTH_TOKEN`). Episode mapping: a Zoom cloud-recording transcript maps directly to the existing `MEETING_TRANSCRIPT` kind, so **no schema change is needed**, which is why it is one of only two registry-friendly apps here. Build priority #5 despite the clean fit because of two real gotchas: production use requires passing Zoom's app-review process (roughly 4 weeks), and transcripts are Pro-plan-and-above only and become available roughly 2x the meeting duration after the call ends. The signal overlaps Granola (meeting content, decisions, sales calls), so Zoom is the API-native complement to the Granola surface.

### 6. Intercom (customer support / messaging)

API base: `https://api.intercom.io`. Docs: developers.intercom.com. Auth is OAuth 2.0 with a Bearer token; notably Intercom does **not** use refresh tokens, so the access token is long-lived and valid until the user revokes it or the app deauthorizes. We store that token in the vault under `OAUTH_TOKEN`. Episode mapping: an Intercom conversation (a support or sales thread) maps to a new `SUPPORT_TICKET` kind. Build priority #6: Intercom is the default support/messaging layer for a large share of startups, and the signal is excellent for the brain (customer pain, feature demand, churn-risk language, support load). Effort is M because conversation parts carry heavy customer PII and message bodies that must be derived not stored, and the entity-resolution of contacts to companies needs the hashed-handle treatment.

### 7. Jira (issue tracking, PM)

API base: `https://your-domain.atlassian.net/rest/api/3` reached via `https://api.atlassian.com/ex/jira/{cloudId}`. Docs: developer.atlassian.com. Auth is OAuth 2.0 (3LO) through Atlassian, scoped per site by `cloudId`, stored as `OAUTH_TOKEN`. Episode mapping: Jira issues (with comments and epics) map to `ISSUE_TRACKER_ITEM`, shared with Linear and GitHub. Build priority #7: Jira is ubiquitous but skews to the heavier, later-stage and enterprise-adjacent end of our band where Linear has taken the lighter-weight startup share, so it ranks below Linear on ubiquity-within-segment. Effort is M: the Atlassian 3LO flow plus cloudId resolution, JQL-based pagination, and the Atlassian Document Format (ADF) for issue bodies all add real connector work.

### 8. QuickBooks Online (accounting / finance)

API base: `https://quickbooks.api.intuit.com/v3/company/{realmId}`. Docs: developer.intuit.com. Auth is OAuth 2.0 Authorization Code flow **exclusively**: no API keys, no basic auth. Access tokens last 1 hour, refresh tokens last 100 days and rotate on use, so the connector must persist and roll the refresh token (vaulted, `OAUTH_TOKEN`). Episode mapping: invoices, bills, payments, and ledger entries map to the new `PAYMENT` kind (financial transaction), shared with Stripe. Build priority #8: QuickBooks Online is the dominant SMB/startup accounting system, and the signal (cash position, burn, AR/AP, vendor and customer financial relationships) is high. It ranks below Stripe because Stripe sits closer to the revenue event and is more universally present; QBO also added usage-based pricing on reads under Intuit's 2025 App Partner Program, which is a cost gotcha to flag.

### 9. Calendly (scheduling)

API base: `https://api.calendly.com`. Docs: developer.calendly.com. Auth is a personal access token (internal apps) or OAuth 2.x (public apps), both Bearer; ConnectAI uses OAuth (`OAUTH_TOKEN`). Episode mapping: a scheduled event with its invitee maps cleanly to the existing `CALENDAR_EVENT` kind, so **no schema change** is required, making Calendly the second registry-friendly app. Build priority #9: very common at startups, but the payloads are thin (the value is the relationship graph and meeting cadence, not content), so the signal-per-episode is lower than the operational tools above. Effort is S. Privacy note: invitee email addresses are PII and must be hashed into `participantsHash`, never persisted as addresses.

### 10. Attio (CRM, startup-native)

API base: `https://api.attio.com/v2`. Docs: docs.attio.com. Auth is a single-workspace access token (Bearer) for internal use, or OAuth 2.0 for published apps; both pass the token in the `Authorization: Bearer` header. ConnectAI uses OAuth (`OAUTH_TOKEN`). Episode mapping: Attio records (deals, companies, people) map to `CRM_RECORD`, shared with HubSpot. Build priority #10: Attio is the cleanest, most startup-native CRM here with a genuinely nice REST API (so buildability is high, effort S), but its install base is still smaller than HubSpot's, which is the only reason it sits at the bottom on the ubiquity axis. Once `CRM_RECORD` exists for HubSpot, Attio is close to registry-entry-only. The schema is per-workspace customizable, so the connector must read object definitions rather than hardcode them.

## EpisodeKind gap analysis

This is the key structural deliverable, and it is a **persistence-boundary** finding, not a connector-contract one. The connector contract takes free dotted-string read kinds, so no connector needs a contract change just to emit a new kind of record. What is missing is the matching `EpisodeKind` enum member that lets the ingestion orchestrator persist that record as an `Episode`. The current enum (`packages/database`) is `{ EMAIL_THREAD, CHAT_THREAD, MEETING_TRANSCRIPT, CALENDAR_EVENT, DOCUMENT }`. Eight of the ten apps need an enum member that does not exist yet. Each proposed addition below is a new `EpisodeKind` enum member plus a migration (and the orchestrator mapping from the connector's dotted read kind to it):

| Proposed new EpisodeKind enum member | Apps that need it | Natural unit it represents | Rationale |
|--------------------------------------|-------------------|----------------------------|-----------|
| **CRM_RECORD** | HubSpot (#2), Attio (#10) | A deal / contact / company record and its engagement history | A CRM deal is not a thread, document, or event. It is a stateful record with a stage, owner, and amount. It needs its own kind so synthesis can derive pipeline facts and relationship claims. |
| **ISSUE_TRACKER_ITEM** | Linear (#1), GitHub (#3), Jira (#7) | An issue or pull request with status, assignee, and discussion | Three of the ten share this. An issue is a stateful work item, not a chat thread. This is the highest-leverage new kind: building it once unblocks the three most ubiquitous dev tools. |
| **PAYMENT** | Stripe (#4), QuickBooks Online (#8) | A financial transaction: charge, invoice, payment, payout, ledger entry | Money movement is its own unit with amount, status, counterparty, and currency. It carries the most sensitive data and the highest financial signal, so it warrants a dedicated kind with strict redaction rules. |
| **SUPPORT_TICKET** | Intercom (#6) | A customer support / sales conversation thread with resolution state | Closest existing kind is CHAT_THREAD, but a support conversation has ticket semantics (status, assignee, customer, resolution) that the brain should model distinctly to derive churn-risk and feature-demand signal. |

Fits the existing five, no new kind needed:

- **Zoom (#5)**: `MEETING_TRANSCRIPT`.
- **Calendly (#9)**: `CALENDAR_EVENT`.

Note on a fifth candidate kind, `FORM_RESPONSE`: none of these 10 apps requires it (Calendly's routing-form submissions are secondary, and we map Calendly to `CALENDAR_EVENT`). Flagging it as a likely future need if Typeform / Google Forms / survey tools enter a later backlog, but it is **not** proposed for this batch to avoid speculative schema.

Net: this batch requires **4 new `EpisodeKind` enum members** (`CRM_RECORD`, `ISSUE_TRACKER_ITEM`, `PAYMENT`, `SUPPORT_TICKET`), each with its migration and orchestrator mapping at the persistence boundary. Adding all four is the prerequisite work that unblocks 8 of the 10 connectors. Independently, the first connector to emit each new dotted read kind also needs that kind registered in the `ReadQuery` union in `packages/connectors-core/src/types.ts` (one human-gated contract edit per new read kind, coordinated with the contract owner), but that is a small, one-time touch per kind, separate from the database migration.

## Privacy notes

These connectors pull the company's most sensitive data, so the binding posture (DERIVED-DURABLE, RAW-EPHEMERAL, per `.claude/rules/database.md`) applies with extra force. Raw bodies pass through the ephemeral `EpisodeRaw` zone under TTL and are never durable. The crown-jewel zone (derived-durable) plus the vault are encrypted at rest with key separation. Specific call-outs:

- **Stripe (#4) and QuickBooks Online (#8): financial data.** Never persist card numbers, PANs, CVCs, full bank-account numbers, or raw billing addresses. Derive only: aggregate revenue, MRR, status (paid / failed / refunded), churn signal, and breadcrumbs back to the Stripe/QBO object. The action ledger stores a redacted sentinel for any money-moving action, never the instrument. The `PAYMENT` kind must carry explicit forbidden-field rules mirroring section 2 of the database rule.

- **Intercom (#6): customer PII in conversation bodies.** Conversation parts contain customer names, emails, and verbatim message text. Persist only derived atomic statements (the pain, the feature request, the resolution) plus a `participantsHash`. Never persist contact display names, email addresses, or raw message bodies. Same treatment as the Gmail connector.

- **HubSpot (#2) and Attio (#10): CRM PII.** Contact and company records carry names and emails. Resolve to hashed/opaque handles for entity resolution; persist derived relationship claims and deal facts, never the raw contact card. Breadcrumb back to the CRM for live re-fetch.

- **Calendly (#9): invitee emails.** Hash invitee identities into `participantsHash`; never persist the address.

- **GitHub (#3): code and PR bodies.** Diffs and PR descriptions are bodies. Derive the decision and the change summary; never store verbatim code or full PR text in a durable row.

- **No secrets in the DB.** Every credential here (Stripe restricted key, OAuth tokens, refresh tokens, Bearer tokens) lives only in the vault (Infisical) under the `cred_<id>` convention. DB rows hold a vault key plus non-sensitive metadata, never plaintext, never in logs. The QuickBooks refresh token rotates and must be re-written to the vault on each refresh.

## Factory readiness

This tells the `/buildConnector` agent which connectors can go fully autonomous (idea to PR) and which must stop for human review. Throughout this section, **"needs schema change first" means a persistence-layer change**: a new `EpisodeKind` enum member plus migration in `packages/database`, plus the ingestion-orchestrator mapping from the connector's dotted read kind to it. It is owned by the database/ingestion layer, NOT a `connectors-core` contract change (the connector emits a free dotted-string kind regardless). The one contract-side coordination is registering a brand-new dotted read kind in the `ReadQuery` union in `packages/connectors-core/src/types.ts`, a human-gated edit with the contract owner that the first connector to use each new kind triggers. Classification:

| App | Classification | Why |
|-----|---------------|-----|
| Zoom (#5) | **Registry-entry only** | Fits `MEETING_TRANSCRIPT`, sanctioned OAuth API. The only blocker is the external Zoom app-review gate (a human/process step outside the codebase), not a schema change. Connector code can be generated autonomously. |
| Calendly (#9) | **Registry-entry only** | Fits `CALENDAR_EVENT`, simple Bearer/OAuth API, thin payloads. Lowest-risk autonomous build in the batch. |
| Linear (#1) | **Needs schema change first** | Requires `ISSUE_TRACKER_ITEM`. Once that kind exists, Linear is registry-friendly. Build the kind under human review, then the connector can be autonomous. |
| GitHub (#3) | **Needs schema change first** | Requires the `ISSUE_TRACKER_ITEM` enum member (shared) plus, if we ever write back (comment/close), a new action kind added to the `ConnectorAction` union in `packages/connectors-core/src/types.ts` (another human-gated contract edit). GitHub App install flow needs a one-time human setup. |
| Jira (#7) | **Needs schema change first** | Requires `ISSUE_TRACKER_ITEM` (shared). After the kind lands, the cloudId/3LO connector is buildable, though M effort. |
| HubSpot (#2) | **Needs schema change first** | Requires `CRM_RECORD`. Per-tenant custom-property reading also means the connector must introspect schema at runtime, which the factory should flag for review. |
| Attio (#10) | **Needs schema change first** | Requires `CRM_RECORD` (shared). After HubSpot lands the kind, Attio is close to registry-entry-only. |
| Stripe (#4) | **Needs schema change first** | Requires `PAYMENT` plus dedicated forbidden-field redaction rules in the database rule. High privacy sensitivity mandates human review of the derivation/redaction logic, not just the kind. |
| QuickBooks Online (#8) | **Needs schema change first** | Requires `PAYMENT` (shared) plus refresh-token rotation handling and the same financial redaction rules as Stripe. Human review required. |
| Intercom (#6) | **Needs schema change first** | Requires `SUPPORT_TICKET`. Heavy customer-PII derivation means the redaction path needs human review before autonomy. |

Summary for the factory:

- **Browser fallback needed: none.** Every app has a sanctioned API, so the HARD RULE keeps all 10 at `mechanism=API`. No browser connector in this batch.
- **Fully autonomous now (registry-entry only): 2** (Zoom, Calendly), with Zoom carrying an external app-review gate. Both reuse an existing dotted read kind (`meeting.transcript`, `calendar.event`) that is already in the `ReadQuery` union and already maps to an existing `EpisodeKind`, so neither needs a contract edit or a migration.
- **Blocked on a persistence-side schema change first: 8.** Adding the 4 new `EpisodeKind` enum members (`ISSUE_TRACKER_ITEM`, `CRM_RECORD`, `PAYMENT`, `SUPPORT_TICKET`) plus their migrations and orchestrator mappings is the critical path, owned by the database/ingestion layer. Sequence the kinds before the connectors: `ISSUE_TRACKER_ITEM` first (unblocks 3 apps), then `CRM_RECORD` (2 apps) and `PAYMENT` (2 apps), then `SUPPORT_TICKET` (1 app). Each of these 8 also introduces a new dotted read kind, so the first connector per kind triggers one human-gated `ReadQuery`-union edit in `packages/connectors-core/src/types.ts` alongside the database migration.
- **Financial and PII-heavy connectors (Stripe, QBO, Intercom) require human review of the derivation/redaction logic** even after their EpisodeKind exists, because the privacy posture is doing load-bearing work there.

## Provider provisioning burden (human work, separate from code)

This is an axis ORTHOGONAL to factory readiness above. Even a fully autonomous, schema-ready connector is not usable until a human registers the ConnectAI app with the provider, obtains and vaults the platform client credentials, and clears any provider app review. The code can merge; the connection cannot go live until this is LIVE. SPEC section 3b captures it per connector; `/buildConnector` labels the PR `needs-provisioning` until done. Rough burden for this batch:

| App | Provisioning burden | Notes |
|-----|--------------------|-------|
| Calendly (#9) | Low | OAuth app registration, instant; no review. |
| Linear (#1) | Low | OAuth app, instant. |
| Attio (#10) | Low | OAuth app / workspace token, instant. |
| Notion (already specced) | Low | Public integration registration, instant; request the no-email capability. |
| Slack (already specced) | Low to Medium | App + OAuth instant, BUT Marketplace listing (to escape the non-Marketplace 1-req/min `conversations.history` ceiling) is a multi-week review. |
| HubSpot (#2) | Medium | App registration; public-app marketplace listing if distributed; scope justification. |
| GitHub (#3) | Medium | GitHub App creation + per-install setup; private-key custody. |
| Jira (#7) | Medium | Atlassian developer app, 3LO, cloudId; marketplace listing optional. |
| Stripe (#4) | Medium to High | Stripe Connect platform setup + restricted keys; production access review for a platform reading customer data. |
| QuickBooks Online (#8) | High | Intuit developer app, production app assessment / security review before prod keys, refresh-token rotation. |
| Intercom (#6) | Medium | OAuth app; app-store review if listed. |
| Zoom (#5) | High | Zoom Marketplace app review (~4 weeks) before production; transcript scope is Pro-plan gated on the user side. |

Implication for sequencing: start the highest-burden provisioning submissions (Zoom, QuickBooks, Stripe) EARLY and in parallel with the code work, since their lead times (weeks) dominate, not the connector build.
