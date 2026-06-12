# Encryption-at-rest + key separation for the governed-raw zone (CON-12)

> Status: PROPOSED (awaiting CEO sign-off on the one-way-door mechanism choice, section 7).
> Author: FoundingEngineer. Date: 2026-06-12. Issue: CON-12 (parent CON-7; evidence CON-2 gap-audit §2, §6 T10).
> Binding rule satisfied: `.claude/rules/database.md` §5 (key separation) and §7 (residual risks).
> No em dashes (CLAUDE.md): commas, colons, periods, parentheses.

## 1. The gate, in one paragraph

Under governed-raw (founder decision 2026-06-05, binding), ConnectAI durably stores chunked raw
provider content (`Chunk.rawText`) plus ANN vectors over it (`Embedding.vector`), per workspace. That
zone is the company's crown jewels. `.claude/rules/database.md` §5 requires it encrypted at rest with
key separation from other zones; §7 names the residual risks (embedding-inversion, breach blast
radius). Today that zone is **plaintext at rest** (gap-audit §2). This is acceptable for founder-only
dogfooding (the current Google-OAuth-Test-mode, founder-emails-only posture), and a **hard blocker
before any non-founder / external live account**. This doc specifies how the gate is satisfied, why it
is satisfied at the storage layer (not the application column layer), the key-separation topology, the
operator runbook, and the code that makes the blocker un-slippable.

## 2. The load-bearing constraint: why storage-layer, not column-layer

The instinct is "encrypt the `rawText` column." That does not work here, and the binding rule already
says so (§5: column encryption is a deferred upgrade; §7: it does not remove the inversion risk while
vectors are plaintext). Concretely:

- **`Chunk.rawText` is lexically searched.** The hybrid-retrieval lexical leg runs Postgres FTS over a
  GIN `to_tsvector('english', coalesce("rawText",''))` index (`retrieval/hybrid-search.ts`,
  `parent-expand.ts`, `spreading-activation.ts`). Application-level ciphertext is unsearchable by FTS:
  encrypting the column destroys the lexical leg (exact invoice numbers, SKUs, error codes, names).
- **`Embedding.vector` is ANN searched.** Dense recall is a pgvector HNSW cosine search. A vector
  cannot be both application-encrypted and ANN-indexable. And the vector is itself a lossy
  reconstruction surface (§7 embedding-inversion), so encrypting `rawText` while the vector stays
  plaintext buys little. This is exactly the rule's stated reason for deferring column encryption.

Therefore the GA gate is met at the **storage layer**: the entire governed-raw Postgres is encrypted at
rest (data files, WAL, backups, snapshots) under a key ConnectAI controls and separates, while the
engine still operates on decrypted-in-memory rows so FTS and ANN keep working. Application column
envelope encryption on `rawText` remains the documented future upgrade (section 6), to be revisited
only alongside an inversion-resistant vector story.

## 3. Key-separation architecture (what "separated keys" means here)

Three independent secrets, no two derivable from another. A compromise of one does not yield the data.

| Secret | Holds | Where it lives | Separated from |
|---|---|---|---|
| **App credential keys** (`cred_<id>`) | OAuth tokens, session state | Vault only (Infisical); never in the DB (§5 bullet 1, already true) | The DB entirely |
| **Governed-raw DB encryption key (DEK/CMEK)** | Decrypts the governed-raw Postgres at rest | Cloud KMS (provider-managed envelope) / customer-managed key, NOT in app env, NOT in the vault project that holds `cred_<id>` | App credentials and the vault |
| **DB connection credentials** | Auth to query the zone (already split: `connectai_query` least-privilege role, RLS-enforced) | Vault / platform secret store | The at-rest key (knowing the password does not decrypt a stolen disk/snapshot) |

The key property: stealing the Infisical vault (app credentials) does not decrypt a stolen governed-raw
disk image, and stealing a disk image / snapshot does not yield app credentials or the live DB password.
That is the "key separation from other zones" §5 demands.

## 4. Chosen mechanism per deploy target

Production runs on **Railway** with a managed `pgvector/pgvector:pg16` Postgres
(`deploy/env.production.example`). Self-host is the Docker-compose `db` service on a local volume.

### 4a. Production (Railway), RECOMMENDED

1. **At-rest encryption:** Railway volumes sit on GCP-backed block storage encrypted at rest (AES-256)
   by default. For true ConnectAI-controlled key separation, provision the governed-raw Postgres on a
   backing store with a **customer-managed encryption key (CMEK)** in a cloud KMS, administratively
   separate from the Infisical project and the app service env. (If Railway cannot expose CMEK on its
   managed Postgres, the fallback is a dedicated managed Postgres on GCP Cloud SQL / Neon / Crunchy with
   CMEK, pointed at by `DATABASE_URL`; the app is storage-agnostic.)
2. **Key separation:** KMS key in its own key ring with least-privilege IAM, NOT shared with any other
   ConnectAI store; the app role can use the DB but cannot read/export the KMS key material.
3. **Backups/snapshots:** inherit the CMEK (encrypted), with the same key-access policy.
4. **Attest:** set `COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED=true` only after (1)-(3) are verified.

### 4b. Self-host

Put the `db-data` volume on an encrypted disk (LUKS, or a cloud encrypted block device) whose key is
held outside the app's secret store (e.g. a TPM/KMS-released key, or an operator-entered passphrase not
stored alongside `cred_<id>`). Then attest. Documented in `deploy/selfhost/.env.example`.

## 5. The code gate (this PR): making the blocker un-slippable

The binding rule previously called this "enforced at the deploy layer," which can silently slip (the
exact CEO concern in refinement #2). This PR adds a machine-checkable layer that does not break the
blessed founder posture:

- `atRestEncryptionAttested()` (`packages/inference/src/governed-raw-flag.ts`): fail-closed opt-in,
  reads `COBRAIN_GOVERNED_RAW_AT_REST_ATTESTED`. Default **false** (un-attested unless explicitly set).
- `governedRawSafeForNonFounderLiveAccounts()`: `!governedRawEnabled() || atRestEncryptionAttested()`.
  The reusable predicate the **future non-founder-onboarding path MUST gate on**. This is the code
  embodiment of the first-class CON-12 blocker the CEO required on that milestone.
- `describeGovernedRawAtRestPosture()` + a loud loop-svc boot warning when prod is governed-raw-ON and
  un-attested. Surfaces the posture without hard-blocking founder dogfooding.

Deliberately NOT a hard prod boot block: prod today is blessed founder-only dogfooding; blocking it
would break a sanctioned state. Enforcement binds at the non-founder gate, where it belongs.

## 6. Deferred upgrade (documented, per §5)

Column-level envelope-per-workspace encryption on `rawText` (per-workspace DEK wrapped by a vault-held
KEK). Deferred because (a) it breaks the FTS lexical leg and (b) plaintext ANN vectors bound its value
(§7). Revisit only with an inversion-resistant vector approach (ANN over encrypted vectors, or a
private vector store). Tracked as a follow-up, not part of the GA gate.

## 7. One-way-door decisions needing CEO sign-off

Per the FoundingEngineer charter (one-way-door architecture / privacy posture, write the decision, get
sign-off before building infra), the following need your call before provisioning:

1. **Mechanism:** storage-layer CMEK on managed Postgres (section 4a) as the GA gate, with app-column
   envelope encryption explicitly deferred (section 6). Approve / adjust.
2. **Topology:** keep the governed-raw zone in the single app Postgres (encrypted whole) vs. split it
   onto a dedicated encrypted instance. Recommendation: single encrypted Postgres now (simpler, the
   whole DB is governed data anyway); split only if a future zone needs a different trust boundary.
3. **KMS choice / spend:** which KMS (GCP KMS via Railway/Cloud SQL) and the small recurring cost. This
   may warrant a board-approval for the hosting line item.

The code gate, env wiring, runbook, and governance blocker (this PR + CON-12 wiring) ship now and are
mechanism-agnostic. Only the actual KMS/CMEK provisioning waits on this sign-off.

## 8. §5/§7 satisfaction map (for the GA checklist)

| Rule clause | Satisfied by |
|---|---|
| §5 raw+derived zone encrypted at rest | Section 4: storage-layer encryption of the governed-raw Postgres (data + WAL + backups) |
| §5 key separation from other zones | Section 3: KMS/CMEK key separate from vault `cred_<id>` and DB password |
| §5 secrets vault-only (no plaintext in DB) | Already true (`packages/vault`, `cred_<id>`); unchanged |
| §7 embedding-inversion | Storage encryption + RLS + access audit; column encryption deferred (vectors still plaintext) |
| §7 breach blast radius (now includes raw) | Storage encryption + key separation + least-privilege `connectai_query` + RLS |
| §7 cross-tenant isolation | RLS-scoped raw/vector/edge rows + RLS-filtered vector index (unchanged) |
| Un-slippability (CEO refinement #2) | `governedRawSafeForNonFounderLiveAccounts()` gate + CON-12 first-class blocker on the onboarding milestone |
