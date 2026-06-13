# @connectai/license

Self-host license / entitlement layer for ConnectAI (CON-34). The selfhost-mode
analogue of the SaaS Stripe entitlement path — it validates a **signed offline
license token** instead of a Stripe subscription row, and **degrades gracefully**
instead of hard-403'ing.

> This is contract enforcement for good-faith licensees, **not** anti-piracy DRM.
> Every mechanism is tamper-**evident** and lapse-**graceful**, not tamper-proof.
> A determined operator with shell + DB access can always defeat it; that is
> acceptable and in scope by design (CON-34 design §0).

## What's in this package (PR1: pure core)

| Module | Responsibility |
| --- | --- |
| `paseto-v4.ts` | PASETO v4.public (Ed25519) verify + sign, dependency-free (`node:crypto` only). No `alg` header → the JWT `alg:none`/confusion class is structurally impossible. |
| `verify.ts` | Verify a license token against the bundled trust bundle; validate claim shape. Pure, I/O-free. |
| `state.ts` | Degradation state machine: `active → grace → degraded`, plus `unlicensed` and broker-only `frozen`. **Reads are never gated.** |
| `trust-bundle.ts` | Pinned `{ kid → Ed25519 public key }`, kid-based rotation. Fail-closed (empty bundle trusts nothing). |
| `counters.ts` | Metered capacity (`block N+1, keep N`). Never taxes a read/query. |
| `gate.ts` | Deployment-mode mutual exclusion — license layer arms iff `selfhost`; dormant in `cloud` so it never double-gates the Stripe path. |
| `heartbeat.ts` | Opt-in control-plane heartbeat client + data contract. Off for `sovereign_airgap`. Refresh channel, never a kill channel. Server endpoint is a follow-up. |

## Design decisions (CTO-confirmed, CON-48)

- **Token format:** PASETO v4.public (Ed25519). No JWS fallback unless forced.
- **`grace_days` default:** 30. Per-tier override stays in the claim.
- **Tier enum** (`sovereign_airgap` / `connected_selfhost` / `broker`) is a locked,
  add-only contract. `broker` string is locked now though the tier is deferred (CON-37).
- **`hard_stop`** is honored **only** when `tier === "broker"`. The sovereign
  buyer-elected termination path is a deferred CEO decision and is inert here.

## The air-gap guarantee is structural

The verify + state core imports **only `node:crypto`** and local modules — there
is no network-capable import anywhere in the offline path. `src/airgap.test.ts`
asserts this statically (import allow-list) and at runtime (fetch tripwire), so
"zero phone home" is a property of the code, not a config toggle.

## Security review gate

`paseto-v4.ts` / `verify.ts` / `trust-bundle.ts` are the trust anchor. Per the
backend charter and the CTO merge gate, a **SecurityEngineer review is required
before merge** (PASETO suite choice, trust-bundle pinning + rotation, the
clock-rollback high-water-mark limits, and confirmation the heartbeat payload
carries zero brain data). The CTO owns scheduling that review. No self-merge.

## Scope

- **This PR (PR1):** the pure core above + offline tests + the cloud/self-host
  mutual-exclusion test.
- **PR2:** `SelfHostLicense` table (`packages/database`) + console import.
- **PR3:** enforcement hooks in `apps/api` (`licenseGuard`) + `apps/loop-svc`.

```bash
npm run test --workspace @connectai/license       # 52 offline tests
npm run typecheck --workspace @connectai/license
```
