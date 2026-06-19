# Self-Host Console Redesign: EXECUTION PLAN

> Drives `/specToProvenPR`. Spec: `DESIGN.md` (this directory). Mockup baseline: `reference/Self-Host Setup.dc.html`.
> Each stage is one PR. Each PR is: planned, implemented, **proven in the running app**, then driven to **zero review findings** before it opens. Green tests are necessary, not sufficient: proof is the screen rendered correctly in-app, in both themes, at all breakpoints, diffed against the mockup. No deferring findings to a follow-up. No em dashes (CLAUDE.md).

## Conventions for every stage

- **Surface area:** confined to `apps/selfhost-console/src/`, `packages/ui/`, and tests, with ONE exception: the one-click install stage (S7) also touches `apps/api/src/routes/mcp/oauth/` (enable/verify the existing OAuth server) and may add a small install landing route. No other `apps/api` changes; no new product endpoints elsewhere.
- **Prove-in-app:** run the console (`apps/selfhost-console`, port 5273) against a local stack; capture the screen with `/verify-web` and diff against `reference/Self-Host Setup.dc.html` via `/design-verify-web` (or `design-comparison` MCP). Required at mobile / tablet / desktop, in **light and dark**.
- **Behavior parity:** the screen's existing endpoint calls, state machine, error handling, and gates are unchanged unless the spec says otherwise. Run the screen's existing tests plus any added.
- **Non-regression gate (every stage that touches `packages/ui`):** `apps/web` renders unchanged (visual diff of at least the marketing landing + one SaaS surface).
- **Review-loop:** `/review` (or `/code-review`) to zero findings, including a code-simplicity and an accessibility pass, before the PR opens.

## Dependency graph

```
S1 (tokens) -> S2 (shell + theme) -> S3 (wizard)
                                   \-> S4 (login)
                                   \-> S5 (health + connections)
                                   \-> S6 (ask + agents re-skin)
                                   \-> S9 (license + settings)

S7 (MCP one-click backend: enable/verify OAuth + client registry + install route)
        -> S8 (agents one-click UI)     [S8 also depends on S6 + S2]
```
S1 then S2 are strictly sequential (foundation). S3, S4, S5, S6, S9 each depend only on S2 and are otherwise independent (parallelize or order by value). S7 (backend) is independent of the re-skin stages and can run early; S8 layers true one-click onto the S6-reskinned Agents screen and depends on both S7 and S6.

---

## Stage 1: Token reconciliation (foundation, no visible console change)

**Goal:** make every token and `.t-*` type-role class the mockup uses resolve in both light and dark, additively, without changing `apps/web`.

**Do:**
- In `packages/ui/src/styles/tokens.css` (and `app-kit.css` for the `.t-*` classes if co-location is cleaner), add the full mockup superset: `--accent-faint`, `--accent-ring`, `--line-subtle`, `--ok-wash`, `--warn-wash`, `--alert-wash`, `--idle-wash`, `--fg-on-ink`, `--inverse-bg/fg`, `--shadow-card/xs/sm/deck`, type scale (`--text-*`, `--leading-*`, `--tracking-*`, `--weight-*`), spacing scale (`--space-*`), `--radius-xs/2xl`, `--ease`, and the `.t-eyebrow/.t-display/.t-h1/.t-h2/.t-h3/.t-lead/.t-body/.t-small/.t-mono/.t-serif-italic` classes. Source values from the mockup's `colors_and_type.css`.
- Ensure both `[data-theme='light']` and `[data-theme='dark']` resolve every token. Do NOT flip the existing `:root` default polarity (see DESIGN.md section 5).
- Keep the file header discipline and the "no Tailwind in this layer" rule.

**Prove:** a throwaway probe page (or Storybook/dev harness) showing every new token + `.t-*` class in both themes. **`apps/web` visual diff shows zero change** (hard gate).

**Acceptance:** all mockup tokens resolve in both themes; apps/web unchanged; build green.

---

## Stage 2: Shell, top chrome, and theme toggle

**Goal:** the console frame matches the mockup and a real light/dark toggle works everywhere.

**Do:**
- Add a console theme context (light/dark), default light, persisted to `localStorage`, applied via `data-theme` on root + `createConnectAITheme(mode)` in `apps/selfhost-console/src/main.tsx`.
- Re-skin `components/AppShell.tsx`: top chrome (wordmark with accented "AI" + mono "self-host console", theme toggle on the right), left nav rail (Operate / Admin / Help groups, footer account + Sign out), preserve mobile drawer (CON-117).
- **Exclude** the mockup's direction toggle, jump select, and restart button (DESIGN.md section 3).

**Prove:** shell in both themes at all breakpoints vs mockup; toggle persists across reload; nav routes intact; mobile drawer still collapses.

**Acceptance:** shell matches mockup in both themes; toggle correct; no scaffolding shipped; apps/web unchanged.

---

## Stage 3: Setup wizard (Welcome, Administrator, Inference, Done)

**Goal:** the four wizard steps reach mockup fidelity using the instrument stepper layout, behavior preserved.

**Do:** re-skin `features/setup/SetupWizard.tsx` + `steps/{Welcome,Auth,Inference,Done}Step.tsx` per DESIGN.md section 6.2. Keep `POST /bootstrap/setup`, `GET /bootstrap/status`, the inference config/model/pull calls, validation, auto-login, the readiness gate, and the 401/410/400 handling.

**Prove:** walk the full wizard against a fresh (unconfigured) local stack: setup-token entry, admin creation + auto-login, Ollama model pull progress AND the BYO read-only path, Done summary, enter-console. Both themes, all breakpoints, vs mockup.

**Acceptance:** all four steps match mockup; full bootstrap still completes end to end; tests pass.

---

## Stage 4: Login

**Goal:** returning-operator sign-in matches the mockup.

**Do:** re-skin `features/auth/LoginPage.tsx` per DESIGN.md section 6.3. Keep `POST /auth/local/login`, the error banner, and the `bootstrap/status` pre-check redirect to `/setup`.

**Prove:** sign in with valid + invalid credentials; unconfigured-instance redirect to setup; both themes / breakpoints vs mockup.

**Acceptance:** login matches mockup; auth flow unchanged; tests pass.

---

## Stage 5: Health + Connections

**Goal:** the first two console surfaces match the mockup; Connections renders the real provider roster.

**Do:**
- Health: re-skin `features/health/HealthPage.tsx` per DESIGN.md section 6.4 (overall banner, component table, empty-brain CTA), keep `GET /health/components` + 5s poll.
- Connections: re-skin `features/connections/ConnectionsPage.tsx` per DESIGN.md section 6.5. Apply the mockup card + detail-panel treatment to the **actually wired** roster (sovereign Google, sovereign Microsoft, GitHub, Discord, Granola, token providers). Keep live-validate, vault, queue-ingest, disconnect, license-gate-on-write.

**Prove:** Health against a stack with mixed component states (at least one degraded) and with zero vs some connections (empty CTA appears/disappears). Connections: pick a real provider, submit a (mock) credential through validate to connected state, and disconnect. Both themes / breakpoints vs mockup.

**Acceptance:** both screens match mockup; real roster wired; all behaviors intact; tests pass.

---

## Stage 6: Ask + Agents (re-skin only; one-click lands in S8)

**Goal:** Ask and Agents reach mockup fidelity, behavior preserved. Agents is re-skinned with the PAT + connected-agents baseline here; the true one-click affordance is layered on in S8 (so the re-skin is not blocked on backend work).

**Do:**
- Ask: re-skin `features/ask/AskPage.tsx` per DESIGN.md section 6.6 (centered composer, suggestions, thinking, answer + "Grounded in" citations). Keep `POST /query` and render the best-effort caveat as load-bearing UI (CLAUDE.md), not a footnote.
- Agents: re-skin `features/agents/AgentTokensPage.tsx` per DESIGN.md section 6.7 to the mockup shell (endpoint chip, two-step structure, client picker tabs, tools note). Wire the access-token (PAT) path and the copyable per-client config snippet, plus the existing `/connected-agents` list + revoke. Keep PAT mint/list/revoke via `AccessTokensPanel` and the cap. Leave a clear seam for the S8 one-click action per client (a placeholder/disabled "Install in {client}" is acceptable here).

**Prove:** Ask: empty state, thinking, a grounded answer with citations, AND a best-effort-with-caveat answer (caveat visible). Agents: mint a token (shown once), switch client tabs, copy a config snippet, see + revoke a connected agent. Both themes / breakpoints vs mockup.

**Acceptance:** both screens match mockup; query + PAT + connected-agents flows intact; caveat surfaced; tests pass.

---

## Stage 7: MCP one-click install, backend enablement + client registry

**Goal:** make the existing OAuth machinery the one-click credential path on self-host, and provide the shared client registry the console needs to construct installs. (Touches `apps/api/src/routes/mcp/oauth/` + `packages/ui`; this is the founder-approved backend exception.)

**Do:**
- Verify/enable the existing OAuth server for self-host: confirm `MCP_OAUTH_ENABLED` is on (or default it on) in the self-host deploy, discovery (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, JWKS) is reachable at `publicBaseUrl`, and Dynamic Client Registration (`POST /mcp/oauth/register`) is reachable and safe for arbitrary clients (or pre-register the known clients).
- Verify/fix the full authorize + consent + token exchange under the console's LOCAL auth session (not just Firebase): `GET /mcp/oauth/authorize` redirect-to-login, consent render + decision, `POST /mcp/oauth/token` (PKCE), `POST /mcp` accepting the minted JWT and the PAT. Fix only what is needed to make the local-auth OAuth dance work end to end.
- Expose what the console needs to render install actions: ensure the public MCP endpoint and whether OAuth is enabled are readable (extend `GET /config` with `mcpOAuthEnabled` + `mcpEndpoint` if not already derivable, or rely on discovery).
- Build the shared **client registry**: promote/extend `apps/web/src/features/connect/clientConfigs.ts` into a shared module under `packages/ui` (id, name, glyph, transport, supportsOAuth, install method `deeplink|command|config`, deep-link/command/snippet templates, config-file hint). apps/web must keep using it with identical behavior.
- Optional: a small `GET /mcp/install` landing route if a target client needs an HTTP intermediary to bounce into its URI scheme. Only if a chosen client requires it.

**Prove:** against a LOCAL-auth self-host stack, drive a real client (e.g. Cursor or VS Code pointed at `${publicBaseUrl}/mcp`) through discovery → authorize → consent → token → a successful `POST /mcp` read, and confirm it appears in `/connected-agents`. Confirm PAT bearer still works. Confirm apps/web Connect surface is unchanged after the registry move.

**Acceptance:** OAuth one-click dance works end to end on local-auth self-host; client registry shared; PAT path intact; apps/web unchanged; no scope/RLS/posture change.

---

## Stage 8: Agents true one-click install (UI)

**Goal:** from the re-skinned Agents screen, true one-click install per client, OAuth credential by default.

**Do:** on top of S6's Agents screen and S7's registry + backend, implement the per-client one-click action from DESIGN.md section 6.7:
- Deep-link clients (Cursor / Windsurf / VS Code): construct the install URI with config `{ "url": "<mcpEndpoint>" }` (no secret) and open it on click.
- CLI clients (Claude Code / Codex): one-click copy-and-run of the `mcp add` command (OAuth on connect); headless variant appends the PAT header only when the operator chooses the PAT path.
- Claude Desktop: open native connectors / copy URL per registry capability.
- Headless / non-OAuth: the PAT fallback (mint shown-once token, embed in deep-link/config or copy snippet) with the "secret, treat with care" affordance.

**Prove (this is acceptance criterion 6 of DESIGN.md):** one click installs into at least one deep-link client (e.g. Cursor or VS Code), the client then completes OAuth + consent and performs a read, and shows in `/connected-agents`; one copy-and-run installs into a CLI client (e.g. Claude Code) with the same OAuth result; verify no long-lived secret appears in any link/clipboard on the OAuth path; verify the PAT fallback still installs a non-OAuth client. Both themes / breakpoints vs mockup.

**Acceptance:** true one-click works for deep-link and CLI clients with OAuth as default credential; PAT fallback works; no secret leaked on the OAuth path; screen matches mockup; tests pass.

---

## Stage 9: License + Settings

**Goal:** the two Admin surfaces reach mockup fidelity, behavior preserved.

**Do:**
- License: re-skin `features/license/LicensePage.tsx` per DESIGN.md section 6.8 (status banner, entitlement detail + meters, import panel). Keep `GET /license`, `POST /license/import` + error codes, cloud-dormant behavior.
- Settings: re-skin `features/settings/SettingsPage.tsx` per DESIGN.md section 6.9 (change-password card + success, env-pinned read-only config rows). Keep `POST /auth/local/password` (incl. 403 non-redirect) and `GET /config`.

**Prove:** License: armed instance shows entitlement; import a valid token (success) and an unverifiable token (rejected, not stored). Settings: change password (success) and wrong-current-password (inline error, no redirect); config rows read-only. Both themes / breakpoints vs mockup.

**Acceptance:** both screens match mockup; license + password flows intact; tests pass.

---

## Final stage: redesign acceptance sweep

After S1 through S9 merge, one verification pass against DESIGN.md section 8:
- Every in-scope screen, both themes, all breakpoints, diffed to mockup.
- True one-click install re-verified end to end (deep-link client + CLI client, OAuth result in `/connected-agents`, no secret leaked on the OAuth path, PAT fallback works).
- Full `apps/selfhost-console` test suite green; `apps/web` unchanged (incl. Connect surface after the client-registry move).
- Confirm no scaffolding shipped, no new product endpoints beyond the scoped one-click backend, no auth/RLS/scope/posture changes, no em dashes.
