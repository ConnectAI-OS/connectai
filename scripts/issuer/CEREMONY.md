# ConnectAI License Issuer: Key Custody & Ceremony Runbook

> Owner: CTO. Scope: CON-52 (follow-up of [CON-34](/CON/issues/CON-34) PR2 / [CON-51](/CON/issues/CON-51)).
> This is a **commercial-release prerequisite**, not a CON-51 merge blocker. No em dashes (CLAUDE.md).

The ConnectAI self-host license is a PASETO **v4.public** (Ed25519) token. A self-host
instance verifies it OFFLINE against a pinned **public-key trust bundle** baked into the
commercial image. The signing **private key** is the company's single most sensitive
crypto secret: anyone holding it can mint a license for any tier, any limits, forever.
It therefore must be **born in, and never leave, an offline issuer ceremony**.

This runbook is the binding procedure. The tool it drives is
[`connectai-issuer.mjs`](./connectai-issuer.mjs), the hardened production shape of
`packages/license/src/issuer.testkit.ts` (which is test-only and never shipped).

---

## 0. Why this is not done by an agent / in CI

Generating the signing private key inside an agent run, CI, or any networked or
model-observed host would transit the private key through an environment that can
copy, log, or exfiltrate it, and **permanently contaminate its provenance**. There is
no recovery from that: the key would have to be treated as compromised from birth.

So the keygen step is the one deliberate human, air-gapped action in this layer.
Everything else (the tooling, the build wiring, the rotation mechanism, the
end-to-end proof on a throwaway key) is automated and already in the repo. The
ceremony reduces the human action to **running one command on an air-gapped box and
carrying out the 32-byte public half**.

---

## 1. The air-gap issuer host

Requirements:

- A host with **no network interface enabled** during the ceremony (physically
  disconnected, or a clean VM with networking removed). Wi-Fi off, ethernet unplugged.
- A stock **Node.js 18+** (the tool uses only `node:crypto`/`node:fs`; no `npm install`).
- A **secret store** for the resulting private key. See **Custody mechanism** below
  for the pinned direction (encrypted offline vault first; HSM as a documented
  upgrade). Two custodians, dual-control where possible.
- Copy only `scripts/issuer/connectai-issuer.mjs` onto the host (via read-only media).
  The tool is self-contained; it needs nothing else from the monorepo.

### Custody mechanism (pinned direction)

Decided by CEO + CTO, recorded in [CON-55](/CON/issues/CON-55) (the durable record of
the [CON-52](/CON/issues/CON-52) custody/timing decision). Concrete custodian
identities and the physical storage location are confirmed **at ceremony time** (team
shape may change before the first commercial release).

- **First key: encrypted offline vault on an air-gapped host.** This is the chosen
  mechanism for the first signing key, not a fallback. Encrypted vault on removable
  media kept in a safe, generated and stored entirely offline.
- **HSM: the documented upgrade.** Move custody to an HSM (or hardware security
  token) when **commercial volume** or a **contractual security commitment** (a
  customer DPA / security addendum) warrants it. The ceremony and rotation steps below
  are unchanged by the storage medium, so this upgrade is a custody migration, not a
  re-keying event.
- **Custodians: two-person control, CEO + CTO as joint custodians.** Neither acts on
  the private key alone; the chain-of-custody record below is signed by both.

Verify the tool is intact before trusting it (run on any host, online is fine):

```bash
node scripts/issuer/connectai-issuer.mjs selftest
# -> selftest OK  kid=prod-2026  bundle={"prod-2026":"..."}
```

`selftest` does an in-process keygen -> sign -> verify (and a wrong-key negative
check). It writes no key. A passing selftest proves the tool's PAE/sign is a faithful
mirror of the shipped verifier (`packages/license/src/paseto-v4.ts`), which is also
enforced in CI by `packages/license/src/issuer-ceremony.test.ts`.

---

## 2. The keygen ceremony (air-gapped)

On the air-gapped host:

```bash
# Active key for 2026. kid convention is pinned: prod-<YYYY>[a-z]  (see section 5).
node connectai-issuer.mjs keygen --kid prod-2026 --out ./out --created 2026-06-12
```

This writes two files into `./out`:

| File | Sensitivity | Disposition |
| --- | --- | --- |
| `issuer-prod-2026.private.json` | **SECRET** (seed + pub) | Move into HSM / offline vault. Then **shred** the on-disk copy and any temp media. Never commit, never image, never email. |
| `issuer-prod-2026.public.json` | Public | Safe to carry off the air-gap host. Feeds the release build. |

The tool prints the trust-bundle fragment to stderr for convenience:

```
{"prod-2026":"<base64url-ed25519-public-key>"}
```

`keygen` **refuses to overwrite** an existing `*.private.json`: re-keying is a
deliberate act (remove the file first), never an accident.

### Chain of custody (record this, sign it physically)

1. Date, location, custodians present.
2. `kid` generated, and the SHA-256 of `issuer-<kid>.private.json` (witness the
   integrity of what went into the vault).
3. Where the private key now lives (HSM slot / vault id) and who holds access.
4. Confirmation the on-disk private copy and any scratch media were shredded.
5. The exported public key (paste the base64url; it is public, so this record can
   live in the normal docs store).

Keep this custody record out of the repo (it names access holders). The **public**
key is the only artifact that crosses back to engineering.

---

## 3. Bundle the public key(s) for the release

Combine the current key and the pre-provisioned next key (section 5) into one bundle:

```bash
node connectai-issuer.mjs bundle issuer-prod-2026.public.json issuer-prod-2027.public.json
# -> {"prod-2026":"<pub2026>","prod-2027":"<pub2027>"}
```

This single-line JSON is `COBRAIN_LICENSE_TRUST_BUNDLE`. It is **public keys only**;
it is safe in CI, in the image, and in the repo's release config.

---

## 4. Arm the commercial release build

The commercial image is armed by baking the bundle in at build time. The OSS / eval
image omits it and stays dormant. Mechanism (already wired):

- The merged app `Dockerfile` (CON-194: the single image for both the api and
  worker roles) declares `ARG COBRAIN_LICENSE_TRUST_BUNDLE=""` ->
  `ENV COBRAIN_LICENSE_TRUST_BUNDLE=$...`. One baked bundle arms BOTH enforcement
  points (the api request path and the worker brain-mutating jobs). Default empty
  keeps a misbuilt or OSS image **fail-closed** (trusts no key -> behaves
  UNLICENSED, never silently ACTIVE).
- `scripts/selfhost/build-images.sh` passes the bundle through **only** when
  `LICENSE_TRUST_BUNDLE` is set in the build environment:

```bash
# COMMERCIAL release: arm enforcement.
LICENSE_TRUST_BUNDLE='{"prod-2026":"<pub2026>","prod-2027":"<pub2027>"}' \
  TAG=v0.1.0 PUSH=1 REGISTRY=ghcr.io/your-org \
  scripts/selfhost/build-images.sh

# OSS / eval release: leave LICENSE_TRUST_BUNDLE unset -> dormant image.
TAG=v0.1.0 scripts/selfhost/build-images.sh
```

A runtime `COBRAIN_LICENSE_TRUST_BUNDLE` env still **overrides** the baked default,
so an operator can rotate via env without a rebuild (section 5).

### Verify the armed image end to end

On a commercial-mode instance built with the bundle above:

1. `isLicenseEnforcementArmed()` is `true` (the bundle is non-empty).
2. Mint a real license against the bundled `kid` in the ceremony:
   ```bash
   # on the air-gap host, using the offline private key
   node connectai-issuer.mjs sign \
     --key issuer-prod-2026.private.json \
     --claims license-acme.json   # { lic, tier, iat, exp, grace_days, limits, ... }
   ```
3. Import the token in the console **License** page (or `POST /license/import`).
4. State goes `ACTIVE`; capacity-limited writes are allowed up to the license limits.

The wiring of steps 1 to 4 is proven on a throwaway key in CI
(`packages/license/src/issuer-ceremony.test.ts`); the only production-specific
variable is swapping in the real bundled key.

---

## 5. Rotation runbook

The trust bundle always ships **CURRENT + NEXT**, so a rotation never bricks a box
holding a license signed by the outgoing key.

**kid convention (pinned, CON-52):**

- Active annual key: `prod-<YYYY>` (e.g. `prod-2026`).
- Pre-provisioned next key: `prod-<YYYY+1>` (e.g. `prod-2027`), generated in the same
  ceremony and bundled now, signing nothing yet.
- Mid-cycle / compromise rotation: append a lowercase suffix, `prod-<YYYY>b`,
  `prod-<YYYY>c`, ... (the tool enforces `prod-[0-9]{4}[a-z]?`).

**Planned rotation (annual):**

1. The new key already shipped as `next` in the prior release bundle. Begin signing
   new licenses with it.
2. In the next release, advance the bundle to `{ <new-current>, <new-next> }` and drop
   the fully-expired oldest key once no live license references it.

**Emergency rotation (suspected private-key compromise):**

1. Air-gap ceremony: `keygen --kid prod-<YYYY>b`.
2. Ship a new trust bundle that **includes `prod-<YYYY>b` and EXCLUDES the compromised
   kid**. Removing the compromised public key is what revokes every token it signed:
   those tokens become `untrusted_kid` and the instance degrades to UNLICENSED
   (reads still work; writes gate per the state machine).
3. Re-issue legitimate customers a license signed by `prod-<YYYY>b`.
4. **Out-of-band rotation (air-gapped operator):** a fully offline customer who cannot
   pull a new image sets `COBRAIN_LICENSE_TRUST_BUNDLE` to the new bundle via env (it
   overrides the baked default) and imports the re-issued signed license. No phone-home,
   no network: the new public key and the new signed token both arrive out of band.

> Note on posture (CON-34 design section 0): this layer is **good-faith contract
> enforcement, not anti-piracy DRM**. Emptying the bundle disarms enforcement by
> design; that is the accepted, tamper-evident, graceful posture. Rotation defends
> against a leaked *signing key* (forged licenses), which is the real threat the
> custody discipline in this runbook exists to contain.

---

## 6. Hard rules (never violate)

- The signing **private key** is born only on an air-gapped host, lives only in
  HSM / offline vault custody, and is **never** in the repo, an image, a log, CI, or
  any agent run.
- Only the **32-byte public half** ever leaves the air gap.
- `issuer.testkit.ts` and its key are **test only**, never shipped, never used to sign
  a real customer license.
- The OSS / eval image ships with an **empty** trust bundle (dormant). Only the
  commercial release is armed.
