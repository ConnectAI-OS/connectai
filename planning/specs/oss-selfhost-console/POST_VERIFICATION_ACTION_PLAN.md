# Post-Verification Action Plan: closing the self-host CTO gaps

_Source: the 2026-06-11 real-boot verification + adversarial "new CTO, wants his agents querying company data" audit. The 5 boot blockers are already fixed (PR #213). This plan covers what the audit found AFTER the stack boots: the gaps between "it runs" and "a CTO can actually use it for agents."_

Operating model is unchanged: each stage below is one spec, one plan, run by `/specToProvenPR` as a standalone app-proven, review-zero, human-merge-gated PR INTO `plan/oss-selfhost-console`. No em dashes per CLAUDE.md.

## What the audit found (grounded)

| # | Finding | Severity | Evidence |
|---|---------|----------|----------|
| F1 | The agent path the README sells (`README.md:120`, read-only MCP) is **invisible and unwired** in the self-host kit. Grep of compose + `.env.example` + Makefile + `SELF_HOSTING.md` for MCP/`/mcp`/`access-tokens`/`cmcp_`/`MCP_OAUTH_ENABLED` = 0 hits. `POST /mcp` + PAT auth ARE registered unconditionally (`apps/api/src/index.ts:245`) and work headless, but: the OAuth flow ships dark behind `MCP_OAUTH_ENABLED` (set nowhere), the PAT-mint UI exists only in `apps/web` (NOT `apps/selfhost-console`), and nothing is documented. | P0 (blocks the headline use case) | `README.md:120`, `apps/api/src/index.ts:245-250`, `apps/web/src/features/connect/AdvancedTokens.tsx`, absence in `SELF_HOSTING.md` |
| F2 | **Localhost cliff.** `VITE_API_BASE_URL` is baked into the console bundle at build time, default `http://localhost:4000` (`docker-compose.selfhost.yml:207`). A non-localhost deploy serves a console whose JS calls the operator's own machine; every request fails. The runbook's happy path is 100% localhost; the fix is one buried env-table row (`SELF_HOSTING.md:114`). | P0 (first real deploy breaks) | `docker-compose.selfhost.yml:207`, `SELF_HOSTING.md:114` |
| F3 | **Non-uniform OAuth env var names** (`GOOGLE_OAUTH_CLIENT_ID` infix vs `GITHUB_CLIENT_ID`), documented as a footgun but still hand-entered. No complete per-connector list in `.env.example`. | P1 (papercut) | `SELF_HOSTING.md:124`, `packages/connections/src/oauth/platforms.ts` |
| F4 | **Two run paths conflatable.** README "Local development" (`dev:stack`, Firebase emulator, :5173) vs self-host (`make selfhost`, local auth, :5273); no one-line steer on which to use when. | P1 (papercut) | `README.md:144-161` |
| F5 | **Setup-token UX** requires `docker compose ... logs api \| grep` mid-wizard; no helper. | P2 (polish) | `SELF_HOSTING.md:144` |
| F6 | **RAM/inference guidance optimistic.** "6 to 8 GB" with a 6.6 GB CPU model and no GPU/BYO steer for real agent workloads. | P2 (polish) | `SELF_HOSTING.md:40` |
| OK | Correctly handled, no action: cookie `Secure` derived from deploy scheme (`apps/api/src/auth/cookie-secure.ts`); local-auth no-Firebase path; operator Ask bar exists + documented. | n/a | verified |

Out of scope for this epic (founder decision, GTM not eng): no self-serve license/trial/pricing path; every adoption road ends at "contact sales" (`README.md:133-140`).

## Stages

### S11: Connect your agents (the self-host MCP path) [P0]

**Goal:** make the README's agent claim true through the documented self-host path. KEY FRAMING (D1 resolved): the MCP server is ALREADY fully built and already wired into the self-host API (`registerMcpRoutes` is called unconditionally, `apps/api/src/index.ts:245`), and BOTH auth paths already exist (PAT `cmcp_` bearer, and the full OAuth flow which only ships dark behind `MCP_OAUTH_ENABLED`). S11 is therefore EXPOSE + DOCUMENT + REUSE, not build. Maximal reuse: ship both credential models since the code for both already exists.

**Scope (net-new is small; backend is reused as-is)**
- REUSE, zero new backend: the `POST /mcp` server, PAT auth, and `/access-tokens` routes are already running in the booted self-host stack. No backend rewrite.
- Self-host console: a PAT panel (list / mint / revoke) calling the existing `POST/GET/DELETE /access-tokens`. Mint shows the `cmcp_` token once. This is a PORT of the existing `apps/web/src/features/connect/AdvancedTokens.tsx` into `apps/selfhost-console` (both share `@connectai/ui`), not a rewrite.
- Enable the already-built OAuth flow: set `MCP_OAUTH_ENABLED=true` in the self-host compose env so the existing authorize/token + connected-agents consent flow lights up (the code exists; this is config). PAT remains the headless-friendly default.
- `SELF_HOSTING.md` new section "Connect your agents": what the MCP endpoint is (`POST /mcp`, read-only, RLS + egress scoped), how to mint a PAT in the console, a copy-paste MCP-client config example using `Authorization: Bearer cmcp_...`, and a short note on the OAuth flow for third-party agent apps.
- Confirm the read-only + egress posture is correct for self-host and call it out (governed-raw egress note).

**Proof (verification plan, written before code):** boot the stack; mint a PAT in the console UI; from outside the browser, call `POST /mcp` with `Bearer cmcp_...` and get a grounded answer with a breadcrumb; revoke the PAT and confirm `POST /mcp` then 401s. Independent cross-check: the answer's cited chunk matches a hand query.

**Gates:** `/review` to zero (correctness, security, api-contract, testing) + `/cso` (this is an auth + data-egress surface) zero Critical/High.

### S12: Deploy beyond localhost [P0]

**Goal:** a CTO can stand this up on a real host/domain without hitting the baked-localhost cliff.

**Scope**
- `SELF_HOSTING.md` new section "Deploying beyond localhost": set `PUBLIC_BASE_URL`, `WEB_ORIGIN`, `VITE_API_BASE_URL` together; rebuild the console; TLS + `COOKIE_SECURE` note; the cross-site cookie caveat (`sameSite=lax` means a console and API on different registrable domains lose the cookie on POST, so keep them same-site).
- DX guard in `scripts/selfhost/up.sh` / Makefile: accept a single `PUBLIC_HOST` (or `PUBLIC_BASE_URL`) and derive/validate the three URLs; warn loudly (or refuse) when baking `localhost` into the console while bound to a non-local address.
- Keep the localhost default for eval (zero-config still works).

**Proof:** set the three vars to a non-localhost value (a hostname alias), rebuild the console, confirm the browser console talks to the API and login + Ask work end to end; confirm a stale-localhost build trips the new warning.

**Gates:** `/review` to zero. (`/cso` optional; mostly config + docs.)

### S13: Onboarding clarity papercuts [P1]

**Goal:** remove the friction that costs a first-time operator time.

**Scope**
- Generate the full commented per-connector OAuth block in `deploy/selfhost/.env.example`: all 17 connectors by their EXACT var names (source of truth: `packages/connections/src/oauth/platforms.ts`), commented out, so the operator uncomments rather than guesses (kills F3).
- README: one-line steer disambiguating `make selfhost` (run/evaluate, local auth) from `npm run dev:stack` (contribute, Firebase emulator) (F4).
- `make selfhost-token` helper that prints the current setup token; reference it in the wizard step (F5).
- Prereqs: realistic RAM and a "for real agent workloads use BYO inference or a GPU host" steer (F6).

**Proof:** the generated `.env.example` block names match the registry 1:1 (cross-check against `platforms.ts`); `make selfhost-token` returns the token on a booted stack; doc lint/build clean.

**Gates:** `/review` to zero.

## Sequencing and dependencies

- S11 and S12 are independent and both P0; they can run in either order (or parallel worktrees). Together they make the "CTO with agents" path real end to end.
- S13 (P1) is a fast-follow; no dependency on S11/S12.
- All three target `plan/oss-selfhost-console` per the operating model.

## Decisions (resolved 2026-06-11)

- **D1 (S11 credential model): RESOLVED = reuse the existing MCP implementation, ship both paths.** The MCP server + PAT auth + OAuth flow are already built and wired; S11 reuses the backend as-is, ports the PAT-mint UI into the self-host console, and flips `MCP_OAUTH_ENABLED=true` (config, the code exists). PAT is the headless default; OAuth covers third-party agent apps. `/cso` the combined surface once.
- **D2 (epic merge ordering): RESOLVED = hold PR #213, fold in S11 + S12 before merging to main.** The epic that merges should be usable for agents and deployable beyond localhost. S13 rides along or fast-follows.
- **D3 (out of eng scope, founder):** the self-serve licensing/funnel wall is a GTM decision, not part of this epic. Flagged, not planned here.
