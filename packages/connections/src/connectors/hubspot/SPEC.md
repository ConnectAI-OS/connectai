# HubSpot Connector SPEC

## Status

BUILT, pending human provisioning and live smoke.

## Purpose

Let the company brain see CRM pipeline, customer relationship state, deal stages, ownership, revenue intent, and stalled opportunities from HubSpot without persisting raw CRM names, emails, notes, descriptions, or body text.

## Mechanism Decision

Mechanism: API.

Official HubSpot docs confirm sanctioned REST APIs for:

- OAuth public app install and token management: `https://app.hubspot.com/oauth/authorize` and `/oauth/2026-03/token`.
- Deal listing and search: `/crm/objects/2026-03/deals` and `/crm/objects/2026-03/deals/search`.
- Deal detail retrieval with association IDs through the `associations=contacts,companies` query parameter.
- Cursor pagination through `paging.next.after`.
- Current API root: `https://api.hubapi.com`.

Browser automation is forbidden because the sanctioned API exists.

## Auth

Production auth model: HubSpot OAuth 2.0 public app.

Required scopes:

- `oauth`
- `crm.objects.deals.read`
- `crm.objects.companies.read`
- `crm.objects.contacts.read`
- `crm.objects.owners.read`

Private app tokens are not wired for production. They may be used only for isolated internal smoke if a separate safe harness is added later.

New secrets/scopes/vault access beyond standard: YES.

Vault payload:

```json
{
  "provider": "hubspot",
  "refreshToken": "vault-only",
  "hubId": "portal-id",
  "scopes": ["oauth", "crm.objects.deals.read"]
}
```

No access token is persisted. Access tokens are generated from the refresh token and held in memory only.

## Provider Provisioning Checklist

Status: NOT_STARTED.

- Human operator creates the HubSpot public app.
- Human operator configures redirect URI: `${API_PUBLIC_BASE}/oauth/hubspot/callback`.
- Human operator stores `HUBSPOT_CLIENT_ID` and `HUBSPOT_CLIENT_SECRET` in the platform secret manager.
- Human operator requests and verifies the exact scopes listed above.
- Human operator confirms whether app review, private distribution, or marketplace listing is needed before customer use.
- Human operator runs live smoke: OAuth connect, sync, query, disconnect, reconnect, revocation, and CRM permission failure.

## Read Contract

Connector id: `hubspot`.

Read kind: `crm.record`.

Natural record unit: one HubSpot deal.

Persisted LakeRecord fields:

- `derived`: synthesized CRM signal text only.
- `breadcrumb`: `{ "provider": "HUBSPOT", "externalId": "<deal-id>", "permalink": "<optional-live-url>" }`.
- `occurredAt`: HubSpot `hs_lastmodifieddate` or object `updatedAt`.
- `participantsHash`: optional opaque hash over owner id, associated company ids, and associated contact ids.
- `rawChunks`: GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider content). Token-windowed raw of the deal's human-readable free text (deal name + description / note body), assembled by the transport into a `rawText` blob and windowed via the shared `windowRawText`. This is the durable retrieval substrate. Raw is carried ONLY here; it is an empty array when the deal has no free text.

Raw fields carried ONLY on `rawChunks` (never on any other LakeRecord field):

- deal names
- notes / descriptions / body text
- free-text property values that the transport assembles into `rawText`

Excluded from `rawText` (skip numeric/id-only fields):

- exact amount values (the derived signal carries amount CLASS, not the figure)
- pure object/owner/company/contact ids (kept only as opaque participant handles)
- raw custom property text (custom-property handling stays disabled; see Custom Properties below)

## Signal Mapping

The transport requests default deal metadata, the deal's free-text properties (`dealname`, `description`), and association IDs. The free-text feeds `rawChunks` only (see Read Contract); the metadata is reduced into the derived signal:

- deal stage id
- pipeline id
- amount class: `none`, `small`, `medium`, `large`, `enterprise`, or `unknown`
- close timing: `overdue`, `next_30_days`, `next_90_days`, `future`, `closed_or_unknown`, or `unknown`
- owner assigned boolean
- company association count
- contact association count
- recent engagement signal from default deal activity timestamps and counts
- stalled boolean

Associated contact and company records are not fetched. Only associated object IDs are used transiently for counts and the participant hash.

## Sync

Cold and incremental reads use HubSpot CRM search with `hs_lastmodifieddate` filters. The connector advances `ReadResult.nextCursor` to the maximum safe updated timestamp seen in the page. HubSpot pagination uses `paging.next.after`.

## Rate Limits

Official HubSpot limits documentation describes tiered quotas and `429` responses with `Retry-After`. The transport maps HTTP 429 to `HUBSPOT_RATE_LIMITED` so the sync layer can treat it as an upstream backoff condition.

## Custom Properties

Custom property schema handling is intentionally disabled in this PR. Custom properties may contain raw names, emails, free text, or tenant-specific sensitive values. Any future custom property support must use an explicit allowlist and a privacy review.

## ToS And App Review

ToS risk: LOW for sanctioned API read access. Marketplace, app review, public distribution, and customer-facing install approval are human provisioning responsibilities and are not complete in this PR.

## Human Testing

Required after provisioning:

- OAuth connect succeeds.
- Sync reads deals into derived `crm.record` episodes.
- Query can cite derived CRM records.
- Disconnect drops the vault credential and revokes the HubSpot refresh token best effort.
- Reconnect restores READY state.
- Revoked HubSpot grant maps to ACTION_REQUIRED.
- Missing CRM scope maps to ACTION_REQUIRED.

## Stop Gate

Stop reason after PR open: HubSpot requires new provider provisioning, new OAuth client credentials, new OAuth scopes, and a new vaulted refresh-token path. Human provisioning is NOT_STARTED.
