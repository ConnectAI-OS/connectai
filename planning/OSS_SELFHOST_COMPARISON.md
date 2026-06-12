# ConnectAI as Source-Available OSS: Comparison vs. macro-inc/macro

> Strategic gap analysis. Written 2026-06-10. No code changed by this doc.
> Purpose: decide our open-source / self-host posture, and answer the specific question
> "should the product UI live in the public repo, or do we build a separate self-host UI?"
>
> Two source reports back this doc: a deep read of our own repo, and a cited deep-dive of
> `macro-inc/macro` (its actual tree, license, and self-host docs). No em dashes (CLAUDE.md).

---

## 0. TL;DR

1. **The licensing fork (BSL vs full-open AGPL): keep BSL 1.1, do not chase macro to AGPL.**
   Macro just went the *opposite* direction we did. They moved **BSL -> AGPLv3 on 2026-05-31**;
   we moved toward **paid-production BSL** a week later (`9dfa154`, Additional Use Grant = None).
   Full-open is the wrong copy for a pre-revenue alpha: AGPL gives away the production right that
   is currently our only monetization lever, and the "fully open, monetize via hosting" model only
   works once the hosted product is good enough to win on convenience. We are not there yet. BSL
   keeps the source-transparency trust benefit (read, modify, evaluate freely) while reserving
   production. The 2030 Apache flip is our credible "it becomes truly open" promise.

2. **The UI fork (your premise): do NOT go headless. Keep a self-host UI in the repo, but split
   the *cloud-commercial* surfaces out of it, not the UI itself.** Your instinct that "the product
   UI doesn't make sense to expose" is half right. The half that is right: the SPA today carries
   marketing pages, Stripe billing, and a hard Firebase-auth dependency, which are cloud-business
   concerns, not self-host concerns. The half that is wrong: shipping a headless API with *no* UI
   would make our self-host DX **worse than macro's**, and self-host DX is the single axis where
   macro is weak and we could win. Our `apps/web` is already a cleanly decoupled SPA (it imports
   nothing from other workspace packages, only a generated OpenAPI client), so the fix is a
   feature-flagged "operator" build of the *same* app, not a second app you rewrite.

3. **The real white space is self-host DX, and it is macro's blind spot.** Macro is fully open but
   their self-host path is explicitly "a work in progress", dev-assets-only, and needs AWS + KMS +
   SOPS + Pulumi + FusionAuth + LiveKit + PostHog accounts to stand up. We already ship a
   production-faithful `docker-compose.selfhost.yml` with a bundled vault and bundled local Ollama.
   If we make self-host genuinely one-command and document it, we out-execute a $30M-funded,
   fully-open competitor on the exact axis they ceded.

4. **Two quick hygiene fixes before more eyes land on the repo:** the pitch deck (`pitch/`) is
   public marketing IP and should leave the product repo, and the `cobrain` / `@connectai` /
   `cobrain_dev` branding is inconsistent.

---

## 1. The two products, side by side

| | **ConnectAI (us)** | **macro-inc/macro** |
|---|---|---|
| What it is | Self-improving company OS: sense -> derive -> propose -> approve -> act -> learn loop over connected tools | Unified workspace (email, tasks, docs, canvas, CRM, calls, agents) with shared AI memory |
| Thesis overlap | High. Both are "shared memory across a company's tools + agents that draft external actions" | Direct adjacency |
| Stack | TS monorepo (Fastify API, React SPA, Prisma/pgvector, Ollama/Anthropic inference) | Rust backend (65+ crates) + SolidJS/Tauri desktop client + Python transcription agent |
| License | **BSL 1.1**, Additional Use Grant = None, flips to Apache-2.0 on 2030-06-09 | **AGPLv3**, unmodified. "Fully open source, not 'open core'." |
| License trajectory | Moved *toward* paid-production BSL (2026-06-09) | Moved *away* from BSL: **BSL -> AGPL on 2026-05-31** |
| What's in the public repo | Full source: API, loop-svc, web SPA, 17 connectors, brain pipeline, schema, planning docs, **pitch deck** | Full source: frontend, Rust backend, infra, docs, transcription agent. Nothing structural withheld |
| Self-host | Production-faithful docker-compose, bundled Infisical + Ollama. Gated to licensed production use | Permitted under AGPL but "**not our primary focus**", WIP, dev-assets-only |
| Self-host deps | Docker, Postgres/pgvector, bundled Infisical, Ollama (or AI Gateway key), **Firebase auth (hard)** | Docker, **AWS + KMS + SOPS**, Pulumi, **FusionAuth**, LiveKit, PostHog, Postgres |
| Managed offering | Yes, positioned as the simplest path. Contact sales | Yes, `app.macro.com`, **$40/user/mo** (Stripe), free tier |
| Funding | Venture-backed (Stafr) | "$30m led by a16z" (README claim; external press confirms up to ~$21.3M) |
| Contributor terms | **DCO** sign-off (`git commit -s`), no CLA | None surfaced (no CONTRIBUTING / CLA / DCO found) |
| Stars / traction | Alpha, pre-traction | 238 stars, 21 forks, 3,602 commits, 129 releases |

The single most important row: **macro is fully open but self-host-thin; we are source-available but
self-host-ready.** Their openness is a trust and recruiting play, not a self-host-first product. That
is the gap to attack.

---

## 2. The strategy question you asked: full-open (macro) vs open-core / BSL (us)

You asked me to evaluate the fork rather than assume it. Here is the honest case on each side and the
recommendation.

### 2.1 The case for matching macro (go full-open, AGPL, ship everything)

- **Trust and adoption.** "Fully open source, not open core" is a clean, repeatable line. AGPL copyleft
  still blocks a competitor from building a closed SaaS on our code (they would have to open their
  fork or buy a license), so it is not as giveaway as MIT.
- **Community and recruiting.** macro uses the open repo as a hiring and credibility magnet. 238 stars
  in ~7 months is real top-of-funnel.
- **Moat is not the code anyway.** For both products the moat is the running system: the connected
  accounts, the accumulated brain, the operational burden of self-hosting. Open code does not hand a
  competitor your customers' brains.

### 2.2 The case for staying BSL (where we are)

- **AGPL gives away the one thing we sell.** Our monetization today is the production right itself
  (BSL grant = None means all production use needs a license or our cloud). Macro can afford full-open
  because they already have a hosted product at $40/user/mo and a16z money. We are alpha. Giving away
  production before the hosted product can win on convenience removes the lever with nothing to replace it.
- **Macro's full-open works *because* their self-host is hard.** This is the subtle point. macro can be
  fully open precisely because standing it up yourself requires AWS + KMS + FusionAuth + LiveKit +
  PostHog. The license is permissive; the operational reality is the moat. If *our* self-host is easy
  (our actual differentiator), full-open would be a real giveaway in a way it is not for them.
- **BSL keeps the trust benefit and the open promise.** Read, modify, evaluate freely covers the
  developer-trust and security-audit use cases. The 2030 Apache flip is a binding "this becomes truly
  open" commitment. We lose very little of the openness narrative.
- **Reversibility.** BSL -> AGPL later is easy and reads as generous (it is exactly the move macro just
  made). AGPL -> BSL later is a trust-destroying rug-pull. Start tighter; loosen when the hosted product
  can carry the revenue.

### 2.3 Recommendation

**Stay BSL 1.1. Do not chase macro to AGPL now.** Revisit only when the hosted product is good enough
that we would win the "just use our cloud" decision on convenience, at which point full-open becomes a
growth accelerant rather than a giveaway. Until then, the right competitive response to macro is not to
match their license, it is to **beat them on self-host DX**, which their AGPL openness does not actually
deliver.

One framing fix regardless of the decision: today our README leans "commercial product with published
source." That is accurate but cold next to macro's warm "fully open source." Soften the *voice* toward
"source-available, audit-and-evaluate freely, converts to Apache-2.0" without changing the terms. The
trust win is mostly tone.

---

## 3. The UI question: headless, or self-host UI?

This is your concrete premise: *the repo contains the product UI, which probably should not be exposed,
and a separate self-hostable UI would need to be built.* Splitting it apart:

### 3.1 What is actually true about `apps/web` today

- It is a Vite + React SPA, roughly 5k+ LOC across feature folders: `feed` (Signals), `brain`, `connect`
  / `connections`, `ask`, `auth`, `billing`, `marketing`.
- **It is already cleanly decoupled.** It imports nothing from the other workspace packages. It talks to
  the backend only through a generated OpenAPI client (`services/generated/api-types.ts`). The API does
  not depend on the web app in reverse. So "extract the UI" is not a detangling project, it is already
  detangled.
- The API is **fully usable headless**: every brain / proposal / connection endpoint exists without the
  SPA. A self-hoster *could* run API-only today.

### 3.2 Why "headless, no UI" is the wrong call

- **It makes our self-host DX worse than macro's.** macro ships a full client. If a self-hoster clones us
  and gets a JSON API and no screen, we lose on the exact axis where we should win. The owner-approval
  loop ("surface one signal, approve/edit/reject") is inherently a UI experience. Headless guts the
  product's core interaction for the self-host audience.
- **The decoupling means we get the UI almost for free.** Because `apps/web` is already a pure API
  client, the marginal cost of shipping it for self-host is near zero. Withholding it spends effort to
  *remove* value.

### 3.3 What is actually wrong with shipping the *product* SPA as-is

Your instinct is right about *these* surfaces, which are cloud-business concerns, not self-host concerns:

- **`features/marketing/`**: public landing / pricing pages. Irrelevant and slightly weird in a
  self-hosted operator console.
- **`features/billing/` + Stripe**: the subscription paywall is a *cloud* concern. A licensed self-host
  should not see a Stripe upsell.
- **Firebase auth (hard dependency)**: every request verifies against Firebase, with no pluggable
  backend in code. This is the single biggest self-host blocker (a self-hoster must create a Firebase
  project just to log in). It is also a coupling to a Google-hosted service inside an otherwise
  self-contained stack.

### 3.4 Recommendation: one app, two builds, not two apps

Do not build a second UI. Produce a **feature-flagged "operator" build of the same SPA**:

- A build/runtime flag (e.g. `VITE_DEPLOYMENT=selfhost`) that **excludes** `marketing` and `billing`
  routes and the Stripe surface.
- Replace the hard Firebase dependency with a **pluggable auth interface**: Firebase remains the cloud
  default; self-host gets a simple first-party option (local users, or OIDC). This is the highest-value
  self-host item and it is a real engineering task, not a flag.
- Keep `feed`, `brain`, `connect`, `connections`, `ask`: the actual product loop. That *is* the
  self-host UI.

This gives self-hosters a real console, costs us no second codebase, and turns the UI from a liability
you wanted to hide into the thing that beats macro on self-host. If, later, we want the cloud product to
diverge visually, the flag boundary is already the seam to split on.

(If the strategic goal were instead to keep the polished product UI as a paid/cloud-only differentiator,
the same seam supports that: ship the operator build open, keep premium UI behind the flag. The seam is
the same either way, which is why building it is low-regret.)

---

## 4. Dimension-by-dimension findings and actions

### 4.1 Repo boundary (what is in / out of the public repo)

| Item | In repo today | Verdict | Action |
|---|---|---|---|
| API, loop-svc, packages (brain, connectors, inference, vault, tool-bus) | Yes | Keep. This is the product and the credibility | None |
| `apps/web` product SPA | Yes | Keep, but flag out cloud surfaces (section 3) | Operator build + pluggable auth |
| 17 connectors | Yes | Keep. A real strength vs macro | None |
| Planning docs, ERD, DESIGN.md, PRODUCT.md | Yes | Keep. Good contributor context, no business secrets | None |
| `.claude/rules/database.md` (governed-raw posture) | Yes | Keep. Transparency is a trust asset | None |
| **`pitch/connectai/` (pptx + slides, ~9MB)** | Yes | **Remove.** Marketing IP, not product. Bloats the repo and reads as unfinished | Move to a private repo |
| `logos/` | Yes | Keep (public brand anyway), or thin | Optional |
| Secrets / tokens in plaintext | **None found** | Good | None |
| Domain identifiers in tests (`connai.dev`, `stafr.app`) | Yes | Non-sensitive (public), but audit | Low priority |

**Net:** the boundary is already close to right. The one clear "should not be here" item is the pitch
deck. Everything else stays; the UI gets reshaped, not removed.

### 4.2 Self-host DX (the white space)

What we have that macro does not: a production-faithful `docker-compose.selfhost.yml` (Postgres/pgvector,
bundled Infisical vault, bundled Ollama, api + loop-svc + web), billing off by default, a documented
3-4 step bring-up.

Gaps to close, in priority order:

1. **Pluggable auth (highest value).** Firebase is a hard dependency with no bypass. This is *the*
   self-host blocker and is already flagged pre-GA in `deploy/env.production.example`. Add a first-party
   / OIDC auth path. macro has the same shape of problem (FusionAuth), so solving this cleanly is a
   direct win over them.
2. **One-command boot.** We are at 3-4 steps with a separate Infisical provisioning script. Wrap it:
   a single `make selfhost` / `docker compose up` that provisions the vault, runs migrations, and comes
   up healthy. macro explicitly does *not* have this ("work in progress"). This is where we lap them.
3. **Lighten the vault for small deployments.** Infisical drags in its own Postgres + Redis just to hold
   secrets. The dev AES-256-GCM file fallback already exists; offer a documented "lite" self-host profile
   that uses it, so a small self-hoster does not run three extra containers.
4. **A real `SELF_HOSTING.md`.** Today the path is split across README + compose-file comments. A single
   deploy guide (prereqs, env reference, OAuth-app setup per connector, troubleshooting) is cheap and is
   exactly the doc macro is missing.

### 4.3 Licensing & governance

- **Keep BSL 1.1** (section 2). Parameters are clean: Licensor ConnectAI, grant None, Change Date
  2030-06-09, Change License Apache-2.0.
- **DCO is the right contributor mechanism** and is already in CONTRIBUTING.md (`git commit -s`). macro
  appears to have *no* contributor terms surfaced, which is arguably a gap on their side; we are ahead here.
- **Make the commercial path explicit and symmetric to macro's.** macro publishes `licensing@macro.com`
  (build-on-top) and `self-host@macro.com` (hosting). We point to `joi@stafr.app` / `sebastian@stafr.app`.
  Consider role addresses (`licensing@`, `selfhost@`) for professionalism and continuity.
- **State the production-license terms for self-host somewhere concrete.** README says self-host
  production needs a license but does not say on what basis (per-seat? flat? like our $200/mo cloud
  plan?). Even "contact us, indicative pricing $X" reduces friction.

### 4.4 Positioning & docs

- **README clarity is already a strength.** The open-vs-licensed boundary is unambiguous (better than
  many BSL projects). Keep that; warm the tone (section 2.3).
- **Add the "vs fully-open" answer.** Since a real, funded, fully-open competitor exists, a short FAQ
  entry ("Why source-available and not fully open like some alternatives?") pre-empts the obvious
  question and lets us frame BSL as a deliberate, temporary, will-flip-to-Apache choice rather than a
  hedge.
- **Fix branding consistency.** `@connectai/*` packages are correct, but the repo name `cobrain-os`, the
  `cobrain_dev` DB default, and mixed `cobrain` / `CoBrain` strings in planning docs and DESIGN.md read
  as half-finished to a first-time visitor. Do one rename pass (repo + DB defaults + doc strings).
- **Remove the pitch deck** (also a positioning fix: it is the most "internal" artifact in the repo).

---

## 5. Prioritized action list

Ranked by leverage (impact on out-executing macro vs. effort). None of these are done by this doc.

| # | Action | Dimension | Effort | Why it matters |
|---|---|---|---|---|
| 1 | Pluggable auth (Firebase optional; first-party/OIDC for self-host) | Self-host DX | M-L | Removes the #1 self-host blocker; macro has the same unsolved problem |
| 2 | One-command self-host boot + `SELF_HOSTING.md` | Self-host DX | M | Directly beats macro's "WIP" self-host on their weakest axis |
| 3 | Operator build of `apps/web` (flag out marketing + billing) | UI / repo boundary | S-M | Resolves your UI question without a second app; gives self-host a real console |
| 4 | Remove `pitch/` from the public repo | Repo boundary | S | Clear "should not be here"; quick win |
| 5 | "Lite" self-host profile (file-vault, no Infisical/Redis) | Self-host DX | S-M | Lowers the bar for small self-hosters |
| 6 | Branding cleanup pass (`cobrain` -> ConnectAI; DB defaults) | Positioning | S | Removes "half-finished" smell for new visitors |
| 7 | Warm README tone + "why not fully open" FAQ + commercial pricing hint | Positioning / licensing | S | Closes the trust gap with macro's "fully open" line without changing terms |
| 8 | Role-based commercial contact addresses | Licensing | S | Professionalism / continuity |

**Decisions to keep as-is (deliberately not on the list):** stay BSL 1.1; keep the UI in the repo (do
not go headless); keep connectors and brain pipeline open; keep DCO.

---

## 6. Sources

- Our repo: `Explore` agent deep-read of `apps/`, `packages/`, `LICENSE`, `README.md`, `CONTRIBUTING.md`,
  `docker-compose.selfhost.yml`, `deploy/selfhost/.env.example`, `pitch/`, branding strings.
- macro: cited deep-dive of `github.com/macro-inc/macro` (LICENSE.txt = AGPLv3 unmodified;
  `RUNNING_LOCALLY.md` "work in progress", dev-assets-only; `docs.macro.com/faq` BSL->AGPL on 2026-05-31,
  "fully open source, not open core", self-host needs AWS/KMS/FusionAuth/LiveKit/PostHog;
  billing $40/user/mo; repo tree js/ SolidJS+Tauri, rust/ 65+ crates, agents/ Python).
- Unconfirmed by sources (flagged): macro's $30M figure (external press tops out ~$21.3M); macro
  CLA/DCO existence (none surfaced); exact self-host AI-key requirements for macro.
