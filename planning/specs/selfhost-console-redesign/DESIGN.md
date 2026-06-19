# Self-Host Console Redesign: DESIGN / SPEC

> Status: PROPOSED. Drives delivery via `/specToProvenPR` (see `EXECUTION_PLAN.md`).
> Owner: Joi (founder). Authored 2026-06-19.
> No em dashes in prose (CLAUDE.md): commas, colons, periods, parentheses.

## 0. One-line

Re-skin the existing, functionally-complete self-host operator console (`apps/selfhost-console`) to the refined Claude Design mockup, preserving all current behavior and API wiring, and add a working light/dark theme toggle.

## 1. Context and intent

The self-host console is a **separate, already-shipping Vite + React app** at `apps/selfhost-console` (port 5273), distinct from `apps/web` (the SaaS + marketing app, port 5173). Every screen in the new mockup already exists as a real, wired implementation, and every backend endpoint those screens depend on already exists in `apps/api`. (Full inventory in section 4.)

Therefore this is **a design-fidelity redesign of an existing app, not a greenfield build.** The mockup "refines the experience": it elevates layout, typography, copy, status treatment, and motion to the ConnectAI editorial design language. The work is to bring each existing screen up to the mockup's visual and interaction fidelity without regressing functionality, and to add the one genuinely new capability the mockup introduces (a light/dark theme toggle).

### Reference artifacts

- **Mockup (source of truth for look + interaction):** Claude Design project `dd356302-5d03-444b-b2ea-b7e5eb2b464d` ("Connect AI self-hosted mockup"), file `Self-Host Setup.dc.html`. Local copy committed at `planning/specs/selfhost-console-redesign/reference/Self-Host Setup.dc.html` (use as the design-verify baseline).
- **Mockup token system:** `_ds/connectai-design-system-.../colors_and_type.css` in that project (see section 5, the token reconciliation, which is the foundation of the whole redesign).
- **Prior console specs (read, do not duplicate):** `planning/specs/oss-selfhost-console/` (the console's product/engineering spec and stages), `planning/specs/ui-redesign-handoff/` (the apps/web redesign precedent).

## 2. Scope decisions (locked with founder, 2026-06-19)

1. **Boot / Terminal "Step 0" screen: OUT OF SCOPE as an app screen.** The mockup depicts running `make selfhost` and copying the setup token. That is the operator's own shell; the real terminal is the source of truth. We do not build a faux-terminal or a live boot view inside the console. The console setup flow continues to begin at the Welcome step. (The mockup's boot screen remains useful as marketing/docs material, handled elsewhere.)
2. **Light/dark theme toggle: IN SCOPE.** The console is currently hard-locked to light (`createConnectAITheme("light")` in `apps/selfhost-console/src/main.tsx`). The mockup ships a working theme toggle in the top chrome, and the token set already defines both palettes. We wire a real toggle, persist the preference, and ship both palettes verified across every screen.
3. **Fidelity rule: VISUAL RE-SKIN, KEEP BEHAVIOR.** Where the mockup and the live app diverge, current functionality, the real provider/data set, and the existing API wiring win. We adopt the mockup's look, layout, and copy; we reconcile data to what is actually wired (see section 6, Connections and Agents).

## 3. Non-goals (explicit)

- **Mockup presentation chrome is not productized.** The mockup's top-bar "Instrument vs Atelier" direction toggle, the "Jump to any screen" `<select>`, and the "Restart demo" button are prototype scaffolding for previewing the deck. They are NOT built into the console. (The wizard's "atelier narrative pane" is likewise a presentation-only variant; the console uses the "instrument" stepper layout.)
- No new backend endpoints **except for the one-click install machinery (section 6.7)**, a deliberate founder-approved exception. Every OTHER screen's data contract already exists (section 4); for those, a mockup affordance with no backing endpoint degrades to the existing supported path, it does not get a new API. The one-click work is scoped: it enables/verifies the OAuth server that already exists, adds a shared client registry, and (optionally) a small install landing route; it invents no new product surface.
- No change to `apps/web` behavior or appearance. Shared-token changes (section 5) must be strictly additive so the SaaS app renders identically. (Promoting `clientConfigs.ts` into a shared module per section 6.7 must keep apps/web's behavior identical.)
- No changes to auth model, RLS, license enforcement, or the governed-raw posture. One-click install reuses the existing OAuth/consent/PAT model and its read-only scope; it does not widen scope or change RLS. This is otherwise a UI layer.

## 4. What exists today (baseline inventory)

Frontend lives in `apps/selfhost-console/src/`. Backend routes in `apps/api/src/`.

| Mockup screen | Frontend (today) | Backend contract (today) | Redesign disposition |
|---|---|---|---|
| Boot / terminal | none | n/a | OUT OF SCOPE (section 2.1) |
| Wizard, Welcome | `features/setup/steps/WelcomeStep.tsx` | n/a (static) | Re-skin |
| Wizard, Administrator | `features/setup/steps/AuthStep.tsx` | `POST /bootstrap/setup`, `GET /bootstrap/status`, setup token from `apps/api/src/auth/setup-token.ts` | Re-skin |
| Wizard, Inference | `features/setup/steps/InferenceStep.tsx` | `GET/POST /setup/inference/config`, `GET /setup/inference/models`, `POST /setup/inference/models/pull` | Re-skin |
| Wizard, Done | `features/setup/steps/DoneStep.tsx` | n/a (summary) | Re-skin |
| Login | `features/auth/LoginPage.tsx` | `POST /auth/local/login` | Re-skin |
| Health | `features/health/HealthPage.tsx` | `GET /health/components` (per-component status, latency, cause) | Re-skin |
| Connections | `features/connections/ConnectionsPage.tsx` | `GET /connections`, `POST /connections/*`, `DELETE /connections/:provider` | Re-skin + provider reconcile |
| Ask | `features/ask/AskPage.tsx` | `POST /query` (answer, citations, freshness, caveat) | Re-skin |
| Agents | `features/agents/AgentTokensPage.tsx` | `GET/POST /access-tokens`, `POST /access-tokens/:id/revoke`, `POST /mcp`, `/connected-agents` | Re-skin + client-picker |
| License | `features/license/LicensePage.tsx` | `GET /license`, `POST /license/import` | Re-skin |
| Settings | `features/settings/SettingsPage.tsx` | `POST /auth/local/password`, `GET /config` | Re-skin |
| Shell / nav | `components/AppShell.tsx` | n/a | Re-skin + add theme toggle |

Wizard orchestration: `features/setup/SetupWizard.tsx`. Auth state: `context/LocalAuthContext.tsx`. Routing: `App.tsx` (`/login`, `/setup` public, `/health` `/connections` `/ask` `/agents` `/license` `/settings` auth-gated, `HomeRedirect`). MUI theme factory: `packages/ui/src/theme/theme.ts`.

**Implication:** Apart from the one-click install machinery (section 6.7, stage S7), no `apps/api` work and no new endpoints are required. The bulk of the redesign is confined to `apps/selfhost-console/src/`, `packages/ui` (shared tokens, theme, leaf components, client registry), and tests; the one-click install adds a scoped slice of `apps/api/src/routes/mcp/oauth` enablement/verification (and an optional install landing route).

Agents one-click install additionally depends on (already built, see section 6.7): the OAuth server under `apps/api/src/routes/mcp/oauth/` (discovery, DCR `POST /mcp/oauth/register`, `GET /mcp/oauth/authorize` + consent, `POST /mcp/oauth/token`, JWKS), the `POST /mcp` 401 auth challenge, `/access-tokens` (PAT), `/connected-agents` (list + revoke), and `GET /config` (`publicBaseUrl`).

## 5. Foundation: token reconciliation (the load-bearing change)

The mockup is built on a **richer and repolarized** token system (`colors_and_type.css`) than production (`packages/ui/src/styles/tokens.css`). Two gaps must be closed before any screen can reach fidelity:

1. **Missing tokens.** The mockup references tokens the production file does not define, including: `--accent-faint`, `--accent-ring`, `--line-subtle`, `--ok-wash`, `--warn-wash`, `--alert-wash`, `--idle-wash`, `--fg-on-ink`, `--inverse-bg/--inverse-fg`, `--shadow-card`, `--shadow-xs/--shadow-sm/--shadow-deck`, the full type scale (`--text-*`, `--leading-*`, `--tracking-*`, `--weight-*`), the spacing scale (`--space-*`), `--radius-xs/--radius-2xl`, and the motion alias `--ease`. It also uses the `.t-eyebrow` / `.t-display` / `.t-h1` / `.t-h2` / `.t-lead` / `.t-body` / `.t-small` / `.t-mono` / `.t-serif-italic` type-role classes.
2. **Polarity.** Production `tokens.css` defines `:root` as the **dark** default with `:root[data-theme='light']` as the light override. The mockup defines `:root` / `[data-theme="light"]` as the **light** default with `[data-theme="dark"]` as the override.

### Approach (additive, non-regressing)

- Promote the mockup's token set into the shared layer so both palettes carry the full superset of tokens and the `.t-*` classes resolve in both themes.
- **Do not flip the `:root` default polarity** out from under `apps/web`. Instead, make theming explicit by `data-theme` attribute and ensure both a `[data-theme='light']` and a `[data-theme='dark']` selector resolve every token. The console sets `data-theme` explicitly (section 7); `apps/web` keeps whatever it sets today. Verify `apps/web` renders byte-for-byte unchanged (it is the non-regression gate for this stage).
- Keep the file's existing header discipline (single source of truth, no Tailwind pulled in, no em dashes).
- The `.t-*` type-role classes land in the shared layer (`tokens.css` section 6 already defines them in the mockup file; co-locate or add to `app-kit.css`), so screens can use semantic type roles instead of inline font rules.

This stage ships no visible console change on its own; its acceptance is "all mockup tokens resolve in both themes AND apps/web is visually unchanged."

## 6. Screen-by-screen spec

For every screen: translate the mockup's `.dc.html` (DesignCompiler `{{ }}` / `sc-if` / `sc-for` prototype) into the existing React + MUI + CSS-var components. Match layout, spacing, type roles, status colors, copy, and the listed motion. Keep the existing data fetching, state, error handling, and endpoints.

### 6.1 Shell + chrome (`AppShell.tsx`)
- Top chrome: ConnectAI wordmark with mono "self-host console" suffix, accent on "AI". Right side: theme toggle only. **Exclude** the mockup's direction toggle, jump select, and restart button (section 3).
- Left nav rail to mockup fidelity: "Operate" group (Health, Connections, Ask, Agents), "Admin" group (License, Settings), "Help" (Docs external link), footer with account email + Sign out. Preserve the existing mobile drawer collapse (CON-117).
- Per-item badges/meta where the mockup shows them (e.g. status dots), sourced from existing state.

### 6.2 Setup wizard (Welcome, Admin, Inference, Done)
- Use the **instrument stepper** header (numbered step chips + brand mark), not the atelier hero pane.
- **Welcome:** "Let's stand up your instance" title, lead copy, 3 numbered preview rows. Continue.
- **Administrator:** readonly one-time setup-token field with the "carried from your terminal" affordance when prefilled, email, password + confirm (two-column), optional workspace. Copy: "It's invalidated the instant this administrator is created." Preserve `AuthStep` validation, `POST /bootstrap/setup`, auto-login, and the 401/410/400 handling.
- **Inference:** two provider cards (Bundled Ollama, marked Recommended, vs Your own endpoint, marked BYO). Ollama path: model rows with status pill (missing/pulling/present), per-row Download, progress bar + percent, "download all", ready banner. BYO path: read-only env card (`BYO_INFERENCE_BASE_URL`, env-pinned, 1024-dim embed note). Preserve the existing model-poll and pull behavior and the readiness gate.
- **Done:** "The loop is closed", success mark, summary rows (admin, inference provider, etc.), enter-console CTA to `/health`.

### 6.3 Login (`LoginPage.tsx`)
- Centered card: brand mark, "ConnectAI Console" eyebrow, "Sign in" serif h1, lead, email + password, error banner, submit. Footer line: "No external identity provider, local password only." Preserve the `bootstrap/status` pre-check that routes unconfigured instances to `/setup`.

### 6.4 Health (`HealthPage.tsx`)
- "It's alive" eyebrow, "Health" serif h1, Refresh action. Overall status banner with `checkedAt`. Component table with columns Component / Status / Cause / Latency, one row per component from `GET /health/components` (database, migrations, vault, inference, connectors). Empty-brain dashed CTA card ("Your brain is empty, give it something to know") linking to Connections, shown when no sources are connected. Preserve the 5s auto-poll.

### 6.5 Connections (`ConnectionsPage.tsx`)
- "Connect your first source" with the sovereign-by-default copy. Provider grid of cards (glyph, tint, method label, connected ✓ready state). Selecting a provider opens the detail panel: method toggle (where multiple methods exist), credential field + hint, the read-only-scopes reassurance note ("one live read before storing"), connect button, and the connected success state linking to Ask.
- **Provider reconciliation (fidelity rule):** render the **actually wired** roster, not the mockup's illustrative six. Wired today: sovereign Google Workspace, sovereign Microsoft 365, GitHub, Discord, Granola, and the token providers (Slack, Notion, Linear, Stripe, Intercom, Calendly). Apply the mockup's card + detail visual treatment to the real set and its real methods/fields/hints. Preserve live-validate, vault, queue-ingest, disconnect, and the license-gate-on-write behavior.

### 6.6 Ask (`AskPage.tsx`)
- Centered "Ask your company anything." with eyebrow "answered on your own inference". Ask bar + button, suggestion chips when empty, thinking state (animated dots + "N sources matched"), answer card (as-of line, answer body, "Grounded in" citation list with index, label, breadcrumb). Preserve `POST /query` and the best-effort-with-caveat rendering (caveat is load-bearing UI per CLAUDE.md, surface it, do not bury it).

### 6.7 Agents (`AgentTokensPage.tsx`), with TRUE one-click install
- "Connect an agent", read-only-MCP framing. Endpoint chip (`POST /mcp`, bearer/OAuth note). The "search_brain & ask, read-only" tools note. The mockup's two-step structure is preserved visually, but the hero is the **one-click install**, and the access-token path is the headless fallback.

**True one-click is a first-class requirement of this redesign (founder decision, 2026-06-19).** It is NOT degraded to copy-config. The design leverages the MCP machinery that already exists (see below) so the new work is a client registry + per-client install construction in the console, plus a scoped amount of backend enablement/verification.

**What already exists (do not rebuild):** a full OAuth 2.1 MCP authorization server in `apps/api/src/routes/mcp/oauth/` (discovery at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, JWKS, Dynamic Client Registration `POST /mcp/oauth/register` per RFC 7591, `GET /mcp/oauth/authorize` + server-rendered consent, `POST /mcp/oauth/token`), gated by `MCP_OAUTH_ENABLED`. `POST /mcp` already returns a 401 `WWW-Authenticate` challenge with `resource_metadata`. PATs (`/access-tokens`) exist as the headless bearer path. The console reads the public endpoint from `GET /config` (`publicBaseUrl` → `${publicBaseUrl}/mcp`).

**Credential model: OAuth is the default, no secret in the link.** The one-click install registers the ConnectAI MCP server *URL* with the client; on first connect the client runs the existing OAuth + consent flow and receives its OWN scoped, revocable token (surfaced in the existing `/connected-agents` list). No long-lived secret is ever placed in a deep-link, clipboard, or URL. The PAT (long-lived bearer) is offered only for headless clients that cannot do OAuth, with an explicit "secret, treat with care" affordance.

**Per-client one-click (best available action; OAuth credential by default):**
- **Cursor / Windsurf:** deep-link install URI (e.g. `cursor://...mcp/install?name=connectai&config=<base64url JSON>`) where the config payload is `{ "url": "<mcpEndpoint>" }`. One click opens the client and adds the server; OAuth runs on first connect.
- **VS Code / VS Code Insiders:** `vscode:mcp/install?<urlencoded JSON>` deep link (with the `code --add-mcp '{...}'` command as the copy fallback). OAuth on connect.
- **Claude Code / other CLI clients (Codex, etc.):** one-click "copy + run" of a single command, `claude mcp add --transport http connectai <mcpEndpoint>` (OAuth on connect); a headless variant appends `--header "Authorization: Bearer <PAT>"` only if the operator chooses the PAT path.
- **Claude Desktop:** open the native connectors UI with the endpoint prefilled where the client supports it, else a one-click "copy URL + open" with OAuth on connect.
- **Headless / non-OAuth clients:** the access-token fallback, mint a PAT (the mockup's "create access token", shown once, read-only) and one-click into a deep-link/config that embeds it, or copy the config snippet.

**Client registry:** introduce a single shared registry (promote/extend the existing static `apps/web/src/features/connect/clientConfigs.ts` into a shared module under `packages/ui` so console and web share it) describing each client: id, name, glyph, transport, supports-OAuth, install method (`deeplink` | `command` | `config`), deep-link/command/snippet templates, and config-file hint. The console renders the strongest available action per client from this registry.

**Preserve:** PAT mint/list/revoke via `AccessTokensPanel` and the per-(workspace,user) cap; the `/connected-agents` list + revoke; read-only scope.

(The backend enablement and the install construction are sequenced as their own stages in `EXECUTION_PLAN.md`, S7 then S8.)

### 6.8 License (`LicensePage.tsx`)
- "License" with the on-box, no-phone-home framing. Status banner (tier, active/grace/expired, licensed-through date, writes enabled/paused). Entitlement section (detail rows + usage meters from `GET /license`). Import panel: paste signed token textarea + Import + Upload file, with the "verified on-box, unverifiable rejected and never stored" copy. Preserve `POST /license/import` and its friendly error codes. Remains dormant on cloud (`armed:false`).

### 6.9 Settings (`SettingsPage.tsx`)
- "Settings". Change-administrator-password card (current, new, confirm, success state, "takes effect immediately, no restart"). Instance-configuration card: env-pinned, read-only config rows from `GET /config` (authMode, inferenceMode, publicBaseUrl, etc.) with the "edit compose/.env and redeploy" note. Preserve `POST /auth/local/password` and its 403 `current_password_incorrect` non-redirect handling.

## 7. Theme toggle (new capability)

- Add a console theme context (light/dark), default light (matches mockup default and current behavior), persisted to `localStorage`, applied by setting `data-theme` on the root element AND switching the MUI theme (`createConnectAITheme(mode)`).
- Toggle control lives in the top chrome (section 6.1).
- Acceptance: every one of the 11 in-scope screens is verified in BOTH themes against the mockup; no hardcoded colors remain that break in dark (all color via tokens).

## 8. Acceptance criteria (whole redesign)

1. Every in-scope screen visually matches `Self-Host Setup.dc.html` at mobile, tablet, and desktop widths, in both light and dark, verified with `/design-verify-web` (or `design-comparison` MCP) against the committed mockup baseline.
2. No functional regression: all existing `apps/selfhost-console` tests pass, and each screen's existing endpoint calls, state, error paths, and gates are unchanged.
3. `apps/web` is visually and behaviorally unchanged (shared-token non-regression gate).
4. Light/dark toggle works, persists, and is correct on all screens.
5. No mockup-only scaffolding (direction toggle, jump select, restart, atelier pane, faux boot screen) ships.
6. **True one-click install works end to end:** from the Agents screen, a single click installs ConnectAI into a deep-link-capable client (verified with at least one, e.g. Cursor or VS Code) and a single copy-and-run command installs it into a CLI client (e.g. Claude Code); on first connect the client completes the existing OAuth + consent flow and appears in `/connected-agents`; no long-lived secret is placed in any link or clipboard on the OAuth path; the PAT headless fallback still works for non-OAuth clients.
7. Backend changes are confined to enabling/verifying the existing MCP OAuth machinery, the shared client registry, and the optional install route; no changes to auth model, RLS, license enforcement, the read-only MCP scope, or the governed-raw posture.
8. No em dashes in any added prose/copy (CLAUDE.md).

## 9. Risks

- **Shared-token regression to apps/web** is the top risk. Mitigation: additive-only token changes, explicit `data-theme`, apps/web visual diff as a hard gate in the foundation stage.
- **Provider-roster drift** between mockup and reality. Mitigation: the keep-behavior rule (section 6.5); render the wired set.
- **Dark-mode color leaks** from any inline/hardcoded colors in current screens. Mitigation: token-only color audit during each screen stage; dark verification per screen.
- **One-click install: credential-in-link leakage.** Mitigation: OAuth is the default credential, so the deep-link/command carries only the server URL and the client mints its own scoped token via the existing consent flow; a long-lived PAT is embedded in a link only on the explicit, labeled headless path.
- **One-click install: OAuth under self-host local auth.** The `authorize` flow redirects to login when no session exists; this must work with the console's local-auth session, not just Firebase. Mitigation: S7 verifies the full authorize + consent + token exchange against a local-auth self-host stack, and confirms `MCP_OAUTH_ENABLED` is on (or defaulted on) for self-host and discovery is reachable at `publicBaseUrl`.
- **One-click install: per-client deep-link drift.** Client URI schemes and command syntaxes change across versions. Mitigation: the install templates live in one shared client registry (section 6.7) so they are updated in one place; each client declares its install method and the console renders the strongest available action, with a copyable command/config always present as the fallback for that same client.
- **Shared client registry regressing apps/web.** Promoting `clientConfigs.ts` into a shared module touches the SaaS Connect surface. Mitigation: apps/web visual + behavior non-regression gate (same as the token stage).
