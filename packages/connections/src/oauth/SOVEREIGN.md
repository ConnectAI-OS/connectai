# Sovereign connect (Option E): Google service account + Microsoft 365 tenant app

> Engineering reference for CON-32. Implements Option E of the self-host credential plan (CON-17 / CON-28).
> The marquee enterprise unlock: connect Google Workspace and Microsoft 365 with **zero per-user OAuth**
> and **zero ConnectAI-owned OAuth app**. The credential lives entirely in the customer's own cloud
> tenant. No em dashes (CLAUDE.md).

## Why this exists

Option D (token-paste, sibling issue) cannot connect Google or Microsoft: those providers do not hand a
user a long-lived API token to paste. Their sovereign primitive is an **admin-provisioned tenant
credential**:

- **Google Workspace**: a service account the admin creates in their **own** GCP project, granted
  **domain-wide delegation (DWD)**. ConnectAI signs a JWT assertion with the SA private key and exchanges
  it for an access token scoped to an impersonated mailbox (`sub`). One SA key reads any selected mailbox
  in the domain.
- **Microsoft 365**: an app the admin registers in their **own** Entra tenant with admin-consented
  **application permissions**. ConnectAI uses the client-credentials (app-only) grant to read tenant-wide.

## Code map

| Piece | File |
|-------|------|
| Token-mint primitives + credential schemas + user enumeration | `oauth/sovereign.ts` |
| Google resolution branch (refresh vs DWD mint) | `connectors/server-connectors.ts` (`resolveAccountSecret`, `mintGoogleAccessTokenFor`) |
| M365 resolution branch (refresh vs app-only mint) | `connectors/microsoft-365/server.ts` |
| Per-user Graph targeting (`/me` vs `/users/{id}`) | `connectors/microsoft-365/transport.ts` (`userId`) |
| Connect endpoints (validate-live, vault, provision accounts) | `apps/api/.../connections/connect-sovereign.ts` |
| Routes + OpenAPI contract | `apps/api/src/routes/connections.ts`, `apps/api/src/openapi/registry.ts` |
| Tests (mint success + failure, both providers) | `oauth/__tests__/sovereign.test.ts` |
| Tests (connect service: fan-out, validate-before-write) | `apps/api/test/connections/connect-sovereign.unit.test.ts` |

The connector mechanics downstream of the token getter are identical for OAuth and sovereign accounts:
the only difference is whether `getAccessToken` refreshes a user token or mints a tenant token.

## Vault credential shapes (the connect flow writes these to `cred_<id>`)

Credentials live in the vault only (database rules section 5); the DB row holds the vault reference and
non-sensitive metadata. One `ProviderAccount` is created **per selected mailbox/user**; the credential is
shared across them (referenced via `connection.credentialId`), and the per-account impersonation target is
the account's `externalAccountId`.

### Google (`SovereignGoogleCredential`)

```jsonc
{
  "kind": "google-service-account",
  "serviceAccountKey": { /* the SA JSON key file the admin downloads + uploads, verbatim */ },
  "subjects": ["ceo@customer.com", "ops@customer.com"], // connect-flow mailbox selection
  "scopes": [                                            // optional; defaults below if omitted
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/calendar.readonly"
  ]
}
```

### Microsoft 365 (`SovereignMicrosoftCredential`)

```jsonc
{
  "kind": "microsoft-365-app",
  "tenantId": "<entra-tenant-id>",
  "clientId": "<app-registration-client-id>",
  "clientSecret": "<client-secret-or-cert>",
  "userIds": ["u1-or-upn", "u2-or-upn"]                  // connect-flow user selection
}
```

## API contract for the console (frontend sibling)

The backend exposes these HTTP endpoints (all authRequired, session-scoped SR-1; the credential is
request-only, vault-only, never echoed back). The console wires the UX:

1. **Enumerate (optional, before commit).** `POST /connections/sovereign/microsoft/users`
   `{ tenantId, clientId, clientSecret }` mints an app-only token and returns
   `{ users: { id, email, displayName? }[] }` so the operator can pick which users to ingest. No write.
   (Google mailbox enumeration via the Admin SDK Directory API is a CON-32 follow-up; for Google the
   operator supplies `subjects` directly.)
2. **Connect (key / tenant upload + selection + provision, one call).**
   - `POST /connections/sovereign/google` `{ serviceAccountKey, subjects[], scopes? }` connects Google
     Workspace: one account per mailbox across Gmail + Calendar (only the connectors whose scope was
     granted are provisioned). Defaults to `gmail.readonly` + `calendar.readonly`.
   - `POST /connections/sovereign/microsoft` `{ tenantId, clientId, clientSecret, userIds[] }` connects
     Microsoft 365: one account per selected user.
   - Both return `{ provider, status: "READY", accountsCreated, providerConnectionIds[], brainConnectionIds[] }`.
3. **Live validation before READY (server-side, automatic).** Each connect mints a token and makes one
   read call (Gmail/Calendar profile, or Graph `/users`) BEFORE vaulting or writing anything, so a
   misconfigured DWD grant or missing admin consent fails at connect time, not at first ingest.
4. **Selection + account creation (server-side).** For each selected mailbox/user a READY
   `ProviderAccount` is created whose `externalAccountId` is the mailbox address (Google `sub`) or the
   user id/UPN (M365 `/users/{id}`); the one credential is shared across them.

## Least-scope guidance (database rules section 7: broad credential blast-radius)

A tenant credential is broad by construction, so minimize what it can reach:

- **Google DWD**: grant the service account **only** the read scopes actually ingested
  (`gmail.readonly`, `calendar.readonly`, `drive.readonly`). Never grant write/send/modify scopes for a
  read-only brain. DWD scope grants are explicit in the Admin console (Security > API controls > Domain-wide
  delegation): list exactly the scopes above and no others.
- **Microsoft app-only**: grant **only** `Mail.Read`, `Calendars.Read`, `Files.Read.All`,
  `Sites.Read.All`, `ChannelMessage.Read.All`. Do not grant `.ReadWrite` or `Directory.ReadWrite`. Prefer a
  certificate credential over a client secret where the tenant supports it.
- **Tenant scoping**: the M365 token URL is pinned to the customer's tenant id (`/{tenant}/oauth2/...`),
  never `/common`, so the credential cannot reach another tenant.
- **No standing tokens**: minted access tokens are short-lived (~1h) and never cached or persisted; only
  the long-lived credential (SA key / client secret) is stored, and only in the vault.

## Key rotation

- **Rotate on a schedule** (recommended 90 days) and **immediately on suspected compromise**.
- **Google**: create a new SA key in the GCP project, update the stored `serviceAccountKey` in the vault
  (`writeSecret('cred_<id>', ...)`), validate a mint, then delete the old key in GCP. DWD grants are on the
  service account (its client id), so a key swap needs no re-consent.
- **Microsoft**: add a new client secret/cert in the app registration, update `clientSecret` in the vault,
  validate a mint, then remove the old secret. Admin consent is on the app, so a secret swap needs no
  re-consent.
- **Revocation = blast-radius kill switch**: deleting the SA key (Google) or removing the app secret and
  revoking admin consent (Microsoft) instantly invalidates every minted token across all mailboxes, since
  all accounts share the one credential.

## Out of scope (tracked elsewhere)

- Console UI (frontend sibling).
- Licensing (sibling).
- Token-paste providers (Option D, sibling).
- Google Admin SDK user-enumeration helper, and Teams **channel** reads under app-only
  (`ChannelMessage.Read.All` targets channels, not the per-user `/users/{id}/chats` 1:1 surface): CON-32
  follow-up.
