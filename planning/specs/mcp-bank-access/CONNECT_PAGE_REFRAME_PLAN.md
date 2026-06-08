# Connect Page OAuth Reframe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild `apps/web/src/features/connect/ConnectAssistantPage.tsx` so OAuth is the hero path (MUI-style per-client config blocks, tokenless), PAT is a collapsed headless-only fallback, and a status-fetch failure never blanks the page.

**Architecture:** Split the one monolithic page into a data module (`clientConfigs.ts`) plus four focused section components. Sections 1 and 2 (hero, per-client setup) are pure static content with no API dependency. Sections 3 and 4 (connected agents, advanced tokens) each own their own fetch, loading, error, and empty state, so one failing fetch only degrades its own section. No backend or API-client changes.

**Tech Stack:** React 18 + TypeScript, Vite, MUI (`TextField`/`MenuItem` for the PAT form), Vitest + Testing Library + `@testing-library/user-event`. Existing app CSS classes: `onb-card`, `lead`, `muted`, `pending`, `txt`, `btn btn-primary|btn-secondary|btn-ghost`.

**Verification plan (written before implementation, per specToProvenPR step 2):** The stage is proven in the running web app (`pnpm --filter @cobrain/web dev` against a `dev:stack` API, or with the status endpoints failing) by observing ALL of:
1. The hero MCP URL and at least the Claude + Cursor + bridge client blocks render, and Copy puts the URL/snippet on the clipboard. (Static, must render even with the API down.)
2. With `/connected-agents` and `/access-tokens` both failing (e.g. signed out, or API stopped), the page shows NO top-level error banner; sections 1 and 2 still render fully; sections 3 and 4 each show their own soft inline notice. This is the exact regression from the screenshot (one 404 blanked the page behind a banner).
3. The Advanced (PAT) section is collapsed by default; expanding it reveals the mint form and the `--header` snippet; the OAuth client blocks contain no `Bearer`/`--header`/token text.
4. Returning focus to the window triggers a refetch of `/connected-agents` (observed as a second GET in the Network panel / a re-render of the list).

Independent cross-check for proof: the network panel shows the literal request paths (`GET /connected-agents`, `GET /access-tokens`) and the failing-case response body shape, cross-referenced against the running API's actual route list.

---

## File Structure

- Create: `apps/web/src/features/connect/clientConfigs.ts` — `MCP_URL` + the `CLIENT_CONFIGS` data table (single source of truth for per-client setup). One responsibility: the connect content.
- Create: `apps/web/src/features/connect/clientConfigs.test.ts` — unit test for the tokenless invariant + URL interpolation.
- Create: `apps/web/src/features/connect/CopyButton.tsx` — the reused copy-to-clipboard button (extracted from the page).
- Create: `apps/web/src/features/connect/ConnectHero.tsx` — section 1 (static).
- Create: `apps/web/src/features/connect/ClientSetup.tsx` — section 2 (static, renders `CLIENT_CONFIGS`).
- Create: `apps/web/src/features/connect/ConnectedAgents.tsx` — section 3 (fetches `/connected-agents`, refetch-on-focus, own error/empty).
- Create: `apps/web/src/features/connect/AdvancedTokens.tsx` — section 4 (collapsed; fetches `/access-tokens`; mint/list/revoke; own error).
- Modify: `apps/web/src/features/connect/ConnectAssistantPage.tsx` — thin composition of the four sections; page-level error banner removed.
- Modify: `apps/web/src/features/connect/ConnectAssistantPage.test.tsx` — update existing PAT tests to expand the Advanced section first; add degradation + refetch-on-focus tests.

---

### Task 1: `clientConfigs` data module + tokenless invariant test

**Files:**
- Create: `apps/web/src/features/connect/clientConfigs.ts`
- Test: `apps/web/src/features/connect/clientConfigs.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// clientConfigs.test.ts
import { describe, it, expect } from "vitest";

import { MCP_URL, CLIENT_CONFIGS } from "@/features/connect/clientConfigs";

describe("clientConfigs", () => {
  it("derives MCP_URL from the api base url", () => {
    // The test env sets VITE_API_BASE_URL to http://localhost:4000 (see vite/test config).
    expect(MCP_URL).toBe("http://localhost:4000/mcp");
  });

  it("has the expected client lineup", () => {
    expect(CLIENT_CONFIGS.map((c) => c.id)).toEqual([
      "claude",
      "claude-code",
      "cursor",
      "vscode",
      "bridge",
    ]);
  });

  it("every OAuth client block is tokenless (no Bearer/header/token text)", () => {
    // The whole point of the reframe: the hero/per-client configs must NOT carry a
    // static token. The only place a token appears is the Advanced PAT section.
    const forbidden = /bearer|--header|authorization|access token|\bAUTH\b/i;
    for (const cfg of CLIENT_CONFIGS) {
      const text = [cfg.snippet ?? "", ...(cfg.steps ?? [])].join("\n");
      expect(text, `client ${cfg.id} must be tokenless`).not.toMatch(forbidden);
    }
  });

  it("every client block references the live MCP URL", () => {
    for (const cfg of CLIENT_CONFIGS) {
      const text = [cfg.snippet ?? "", ...(cfg.steps ?? [])].join("\n");
      expect(text, `client ${cfg.id} must reference MCP_URL`).toContain(MCP_URL);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @cobrain/web test -- clientConfigs`
Expected: FAIL (module `clientConfigs` does not exist).

- [ ] **Step 3: Write minimal implementation**

```ts
// clientConfigs.ts
// Single source of truth for the /connect per-client setup. OAuth is the hero path,
// so EVERY block here is tokenless: the client runs the OAuth browser dance itself
// (mcp-remote and native remote-MCP clients both do). A static token belongs ONLY in
// the Advanced PAT fallback (AdvancedTokens.tsx), never here. The tokenless invariant
// is enforced by clientConfigs.test.ts. No em dashes (CLAUDE.md).

import { apiBaseUrl } from "@/services/api";

export const MCP_URL = `${apiBaseUrl}/mcp`;

export type ClientConfig = {
  id: string;
  name: string;
  // native: UI-only steps. cli: a shell command. json: a config file block. bridge: the
  // mcp-remote stdio wrapper for stdio-only clients.
  kind: "native" | "cli" | "json" | "bridge";
  steps?: string[];
  fileHint?: string;
  snippet?: string;
};

export const CLIENT_CONFIGS: ClientConfig[] = [
  {
    id: "claude",
    name: "Claude (Desktop or claude.ai)",
    kind: "native",
    steps: [
      "Open Settings, then Connectors.",
      "Click Add custom connector.",
      `Paste ${MCP_URL} and click Add.`,
      "Click the connector to Connect. Sign in to ConnectAI and approve read-only access.",
    ],
  },
  {
    id: "claude-code",
    name: "Claude Code (CLI)",
    kind: "cli",
    snippet: `claude mcp add --transport http connectai-bank ${MCP_URL}`,
  },
  {
    id: "cursor",
    name: "Cursor",
    kind: "json",
    fileHint: "~/.cursor/mcp.json",
    snippet: `{
  "mcpServers": {
    "connectai-bank": {
      "url": "${MCP_URL}"
    }
  }
}`,
  },
  {
    id: "vscode",
    name: "VS Code",
    kind: "json",
    fileHint: ".vscode/mcp.json",
    snippet: `{
  "servers": {
    "connectai-bank": {
      "type": "http",
      "url": "${MCP_URL}"
    }
  }
}`,
  },
  {
    id: "bridge",
    name: "Any other client (mcp-remote bridge)",
    kind: "bridge",
    snippet: `{
  "mcpServers": {
    "connectai-bank": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${MCP_URL}"]
    }
  }
}`,
  },
];
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @cobrain/web test -- clientConfigs`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/features/connect/clientConfigs.ts apps/web/src/features/connect/clientConfigs.test.ts
git commit -m "feat(connect): tokenless per-client config data + invariant test"
```

---

### Task 2: Extract `CopyButton`

**Files:**
- Create: `apps/web/src/features/connect/CopyButton.tsx`

No behavior change (it is currently an inline component in the page, covered by the integration test). Pure extraction so the section components can share it.

- [ ] **Step 1: Create the component**

```tsx
// CopyButton.tsx
import { useState } from "react";

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn btn-secondary"
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/features/connect/CopyButton.tsx
git commit -m "refactor(connect): extract CopyButton for reuse across sections"
```

---

### Task 3: Section components (hero, client setup, connected agents, advanced tokens)

**Files:**
- Create: `apps/web/src/features/connect/ConnectHero.tsx`
- Create: `apps/web/src/features/connect/ClientSetup.tsx`
- Create: `apps/web/src/features/connect/ConnectedAgents.tsx`
- Create: `apps/web/src/features/connect/AdvancedTokens.tsx`

These are built together because they are the four parts of one page; the integration test in Task 5 is their behavioral spec. Each API-backed section owns its own state so a failure stays local.

- [ ] **Step 1: Create `ConnectHero.tsx`**

```tsx
// ConnectHero.tsx
// Section 1: the static hero. The MCP server URL + a copy button + how-it-works.
// No API dependency, so this always renders even if the status endpoints are down.
import { CopyButton } from "@/features/connect/CopyButton";
import { MCP_URL } from "@/features/connect/clientConfigs";

export function ConnectHero() {
  return (
    <section className="onb-card">
      <h2>Connect your AI assistant</h2>
      <p className="lead">
        Point your agent (Claude, Cursor, a custom client) at your ConnectAI information bank. It can
        search and read your connected sources, scoped to this workspace, and synthesize its own
        answers.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "8px 0" }}>
        <code style={{ flex: 1, padding: "0.6rem 0.8rem", background: "var(--surface-2, #f3f3f3)", borderRadius: 8 }}>
          {MCP_URL}
        </code>
        <CopyButton value={MCP_URL} />
      </div>
      <p className="muted">
        Add the server to your client. When it starts, a ConnectAI sign-in window opens; approve
        read-only access for this workspace. Nothing to copy, no token to manage.
      </p>
    </section>
  );
}
```

- [ ] **Step 2: Create `ClientSetup.tsx`**

```tsx
// ClientSetup.tsx
// Section 2: MUI-style stacked, copyable per-client setup blocks, driven by the
// CLIENT_CONFIGS data table. Static, no API dependency. Adding a client is a data
// edit in clientConfigs.ts, not new markup here.
import { CopyButton } from "@/features/connect/CopyButton";
import { CLIENT_CONFIGS, type ClientConfig } from "@/features/connect/clientConfigs";

function ClientBlock({ cfg }: { cfg: ClientConfig }) {
  return (
    <div style={{ paddingTop: 12, borderTop: "1px solid var(--line)" }}>
      <h3>{cfg.name}</h3>
      {cfg.steps ? (
        <ol>
          {cfg.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      ) : null}
      {cfg.fileHint ? <p className="muted">Add to <code>{cfg.fileHint}</code>:</p> : null}
      {cfg.snippet ? (
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <pre style={{ flex: 1, overflowX: "auto", padding: "0.8rem", background: "var(--surface-2, #f3f3f3)", borderRadius: 8 }}>
            {cfg.snippet}
          </pre>
          <CopyButton value={cfg.snippet} />
        </div>
      ) : null}
    </div>
  );
}

export function ClientSetup() {
  return (
    <section className="onb-card">
      <h2>Set up your client</h2>
      {CLIENT_CONFIGS.map((cfg) => (
        <ClientBlock key={cfg.id} cfg={cfg} />
      ))}
    </section>
  );
}
```

- [ ] **Step 3: Create `ConnectedAgents.tsx`**

```tsx
// ConnectedAgents.tsx
// Section 3: agents that completed OAuth (from McpConsent via GET /connected-agents),
// with revoke. Owns its own load/error/empty state so a failure here never touches the
// static sections. Refetch-on-window-focus is the connect-confirmation: when the owner
// tabs back from approving in their client, the new agent appears without a manual reload.
import { useCallback, useEffect, useState } from "react";

import { apiRequest } from "@/services/api";

interface Agent {
  clientId: string;
  clientName: string | null;
  scope: string;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  readCount: number;
}

function when(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString();
}

export function ConnectedAgents() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ agents: Agent[] }>("/connected-agents", { method: "GET" });
      setAgents(res.agents);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load connected agents.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Connect-confirmation: re-check when the window regains focus (the owner just
    // approved OAuth in another window/app). Cheap, no polling infrastructure.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const revoke = async (clientId: string) => {
    try {
      await apiRequest(`/connected-agents/${encodeURIComponent(clientId)}/revoke`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke agent.");
    }
  };

  return (
    <section className="onb-card">
      <h2>Connected agents</h2>
      {error ? (
        <div className="pending" role="status">
          <span className="txt">{error}</span>
        </div>
      ) : agents.length === 0 ? (
        <p className="muted">Agents you connect will appear here once they sign in.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {agents.map((a) => (
            <li key={a.clientId} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 0", borderTop: "1px solid var(--line)" }}>
              <span style={{ flex: 1 }}>
                <strong>{a.clientName ?? a.clientId}</strong>
                <small style={{ display: "block", color: "var(--fg-subtle)" }}>
                  {a.readCount} read{a.readCount === 1 ? "" : "s"}, last {when(a.lastUsedAt)}
                  {a.revokedAt ? " - revoked" : ""}
                </small>
              </span>
              {a.revokedAt ? null : (
                <button className="btn btn-ghost" type="button" onClick={() => void revoke(a.clientId)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
```

- [ ] **Step 4: Create `AdvancedTokens.tsx`**

```tsx
// AdvancedTokens.tsx
// Section 4: the PAT fallback, demoted behind a collapsed disclosure for headless /
// no-browser clients (CI, server cron). Owns its own load/error state. The ONLY place a
// static-token (--header) config snippet appears. Collapsed by default via React state
// (not <details>) so the body is absent from the DOM until expanded.
import { useCallback, useEffect, useState } from "react";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";

import { apiRequest } from "@/services/api";
import { CopyButton } from "@/features/connect/CopyButton";
import { MCP_URL } from "@/features/connect/clientConfigs";

const TTL_OPTIONS: Array<{ days: number; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
  { days: 0, label: "Never" },
];

interface Pat {
  id: string;
  label: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
  readCount: number;
}

function when(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString();
}

function expiryNote(expiresAt: string | null): string {
  if (!expiresAt) return "no expiry";
  if (new Date(expiresAt).getTime() <= Date.now()) return "expired";
  return `expires ${when(expiresAt)}`;
}

const PAT_SNIPPET = `{
  "mcpServers": {
    "connectai-bank": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${MCP_URL}", "--header", "Authorization:\${AUTH}"],
      "env": { "AUTH": "Bearer <your token>" }
    }
  }
}`;

export function AdvancedTokens() {
  const [open, setOpen] = useState(false);
  const [tokens, setTokens] = useState<Pat[]>([]);
  const [label, setLabel] = useState("");
  const [ttlDays, setTtlDays] = useState(90);
  const [minted, setMinted] = useState<{ label: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ tokens: Pat[] }>("/access-tokens", { method: "GET" });
      setTokens(res.tokens);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load tokens.");
    }
  }, []);

  // Only fetch once the owner opens the section: a headless-only fallback should not
  // pull token state (or surface its own error) for the OAuth-only majority.
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const mint = async () => {
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ id: string; label: string; token: string }>("/access-tokens", {
        method: "POST",
        body: { label: label.trim(), ttlDays: ttlDays === 0 ? null : ttlDays },
      });
      setMinted({ label: res.label, token: res.token });
      setLabel("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create token.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/access-tokens/${id}/revoke`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke token.");
    }
  };

  return (
    <section className="onb-card">
      <button
        className="btn btn-ghost"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Hide advanced" : "Advanced: connect a headless client"}
      </button>
      {open ? (
        <div style={{ marginTop: 12 }}>
          <p className="muted">
            For clients that cannot open a browser to sign in (CI jobs, server cron). Create a
            Personal Access Token, then add this to your client config:
          </p>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 16 }}>
            <pre style={{ flex: 1, overflowX: "auto", padding: "0.8rem", background: "var(--surface-2, #f3f3f3)", borderRadius: 8 }}>
              {PAT_SNIPPET}
            </pre>
            <CopyButton value={PAT_SNIPPET} />
          </div>

          {error ? (
            <div className="pending" role="alert" style={{ marginBottom: 12 }}>
              <span className="txt">{error}</span>
            </div>
          ) : null}
          {minted ? (
            <div className="pending" role="status" style={{ marginBottom: 12 }}>
              <span className="txt">
                Copy your token now, it will not be shown again:
                <br />
                <code data-testid="minted-token">{minted.token}</code>
              </span>
              <CopyButton value={minted.token} />
            </div>
          ) : null}
          <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 16 }}>
            <TextField
              label="Token name"
              size="small"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. my-cli"
              inputProps={{ "aria-label": "Token name" }}
            />
            <TextField
              select
              label="Expires"
              size="small"
              value={ttlDays}
              onChange={(e) => setTtlDays(Number(e.target.value))}
              sx={{ minWidth: 120 }}
              slotProps={{ htmlInput: { "aria-label": "Expires" } }}
            >
              {TTL_OPTIONS.map((o) => (
                <MenuItem key={o.days} value={o.days}>
                  {o.label}
                </MenuItem>
              ))}
            </TextField>
            <button className="btn btn-primary" type="button" disabled={busy || !label.trim()} onClick={() => void mint()}>
              {busy ? "Creating..." : "Create token"}
            </button>
          </div>
          {tokens.length === 0 ? (
            <p className="muted">No tokens yet.</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {tokens.map((t) => (
                <li key={t.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 0", borderTop: "1px solid var(--line)" }}>
                  <span style={{ flex: 1 }}>
                    <strong>{t.label}</strong>
                    <small style={{ display: "block", color: "var(--fg-subtle)" }}>
                      {t.readCount} read{t.readCount === 1 ? "" : "s"}, last used {when(t.lastUsedAt)}
                      {t.revokedAt ? " - revoked" : ` - ${expiryNote(t.expiresAt)}`}
                    </small>
                  </span>
                  {t.revokedAt ? null : (
                    <button className="btn btn-ghost" type="button" onClick={() => void revoke(t.id)}>
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
```

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/features/connect/ConnectHero.tsx apps/web/src/features/connect/ClientSetup.tsx apps/web/src/features/connect/ConnectedAgents.tsx apps/web/src/features/connect/AdvancedTokens.tsx
git commit -m "feat(connect): hero/client-setup/connected-agents/advanced-tokens sections"
```

---

### Task 4: Recompose `ConnectAssistantPage`

**Files:**
- Modify: `apps/web/src/features/connect/ConnectAssistantPage.tsx` (full replace)

- [ ] **Step 1: Replace the page with the thin composition**

```tsx
// ConnectAssistantPage.tsx
// M6 "Connect your assistant", reframed (2026-06-08): OAuth is the hero path. The page is a
// thin composition of four sections. Sections 1-2 are static (always render). Sections 3-4
// each own their fetch + error, so a status-fetch failure degrades only its own card and
// never blanks the page behind a top-level banner. No em dashes (CLAUDE.md).
import { ConnectHero } from "@/features/connect/ConnectHero";
import { ClientSetup } from "@/features/connect/ClientSetup";
import { ConnectedAgents } from "@/features/connect/ConnectedAgents";
import { AdvancedTokens } from "@/features/connect/AdvancedTokens";

export default function ConnectAssistantPage() {
  return (
    <main style={{ maxWidth: "48rem", display: "flex", flexDirection: "column", gap: 24 }}>
      <ConnectHero />
      <ClientSetup />
      <ConnectedAgents />
      <AdvancedTokens />
    </main>
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @cobrain/web typecheck`
Expected: PASS (no unused-import or type errors; the old `Pat`/`Agent`/`CopyButton`/state in the page are gone).

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/features/connect/ConnectAssistantPage.tsx
git commit -m "feat(connect): recompose page from sections, drop page-level error banner"
```

---

### Task 5: Update + extend the integration tests

**Files:**
- Modify: `apps/web/src/features/connect/ConnectAssistantPage.test.tsx`

The IA changed: the PAT form now lives behind the Advanced toggle, so existing PAT tests must expand it first. Add new tests for graceful degradation and refetch-on-focus.

- [ ] **Step 1: Replace the test file**

```tsx
// ConnectAssistantPage.test.tsx
// Integration spec for the reframed /connect page. apiRequest is mocked.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import { renderWithProviders } from "@/test/render";

const apiRequest = vi.fn();
vi.mock("@/services/api", () => ({
  apiBaseUrl: "http://localhost:4000",
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

const okMock = () =>
  apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
    if (path === "/access-tokens" && opts.method === "GET") return { tokens: [] };
    if (path === "/connected-agents") return { agents: [] };
    if (path === "/access-tokens" && opts.method === "POST")
      return { id: "p1", label: "my-cli", token: "cmcp_secret123" };
    return {};
  });

// Expand the collapsed Advanced (PAT) section so its form is in the DOM.
async function openAdvanced() {
  await userEvent.click(screen.getByRole("button", { name: /advanced: connect a headless client/i }));
}

beforeEach(() => {
  apiRequest.mockReset();
  okMock();
});

describe("ConnectAssistantPage", () => {
  it("shows the canonical MCP URL and per-client setup blocks", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    expect(screen.getByText("http://localhost:4000/mcp")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /claude \(desktop or claude\.ai\)/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^cursor$/i })).toBeInTheDocument();
  });

  it("renders connect instructions with NO page-level banner when both status APIs fail", async () => {
    apiRequest.mockImplementation(async () => {
      throw new Error("Request failed with status 404.");
    });
    renderWithProviders(<ConnectAssistantPage />);
    // Static sections still present.
    expect(screen.getByText("http://localhost:4000/mcp")).toBeInTheDocument();
    // Section 3 shows its OWN inline notice (role=status), not a page-scoped error.
    await waitFor(() =>
      expect(screen.getByText(/could not load connected agents/i)).toBeInTheDocument(),
    );
    // No top-level alert banner blanking the page.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("refetches connected agents when the window regains focus", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/connected-agents", { method: "GET" }));
    const before = apiRequest.mock.calls.filter((c) => c[0] === "/connected-agents").length;
    fireEvent.focus(window);
    await waitFor(() =>
      expect(apiRequest.mock.calls.filter((c) => c[0] === "/connected-agents").length).toBeGreaterThan(before),
    );
  });

  it("keeps the Advanced PAT section collapsed until expanded", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    expect(screen.queryByLabelText("Token name")).not.toBeInTheDocument();
    await openAdvanced();
    expect(screen.getByLabelText("Token name")).toBeInTheDocument();
  });

  it("mints a PAT and shows the plaintext token once", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    await userEvent.type(screen.getByLabelText("Token name"), "my-cli");
    await userEvent.click(screen.getByRole("button", { name: /create token/i }));
    await waitFor(() => expect(screen.getByTestId("minted-token")).toHaveTextContent("cmcp_secret123"));
    expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "POST", body: { label: "my-cli", ttlDays: 90 } });
  });

  it("mints with the chosen expiry, sending null ttlDays for Never", async () => {
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    await userEvent.type(screen.getByLabelText("Token name"), "forever-cli");
    await userEvent.click(screen.getByLabelText("Expires"));
    await userEvent.click(await screen.findByRole("option", { name: "Never" }));
    await userEvent.click(screen.getByRole("button", { name: /create token/i }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("/access-tokens", { method: "POST", body: { label: "forever-cli", ttlDays: null } }),
    );
  });

  it("surfaces an error (does not fail silently) when revoking a token fails", async () => {
    apiRequest.mockImplementation(async (path: string, opts: { method: string }) => {
      if (path === "/access-tokens" && opts.method === "GET")
        return { tokens: [{ id: "p1", label: "my-cli", lastUsedAt: null, createdAt: "2026-06-06", revokedAt: null, expiresAt: null, readCount: 0 }] };
      if (path === "/connected-agents") return { agents: [] };
      if (path === "/access-tokens/p1/revoke") throw new Error("revoke boom");
      return {};
    });
    renderWithProviders(<ConnectAssistantPage />);
    await openAdvanced();
    await waitFor(() => expect(screen.getByText("my-cli")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: /^revoke$/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("revoke boom"));
  });
});
```

- [ ] **Step 2: Run the connect tests to verify they pass**

Run: `pnpm --filter @cobrain/web test -- connect`
Expected: PASS (clientConfigs + ConnectAssistantPage suites green).

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/features/connect/ConnectAssistantPage.test.tsx
git commit -m "test(connect): degradation + refetch-on-focus + advanced-collapse coverage"
```

---

### Task 6: Full gate (suite + typecheck + lint)

- [ ] **Step 1: Run the web test suite**

Run: `pnpm --filter @cobrain/web test`
Expected: PASS (all suites).

- [ ] **Step 2: Typecheck + lint**

Run: `pnpm --filter @cobrain/web typecheck && pnpm --filter @cobrain/web lint`
Expected: PASS, no errors.

- [ ] **Step 3: Commit any lint fixups (if needed)**

```bash
git add -A && git commit -m "chore(connect): lint/typecheck fixups"
```

---

## Self-Review

**Spec coverage:**
- Section 1 hero (static, URL + how-it-works) -> Task 3 `ConnectHero`.
- Section 2 per-client setup (MUI-style stacked, tokenless, data-driven) -> Task 1 `clientConfigs` + Task 3 `ClientSetup`.
- Section 3 connected agents + refetch-on-focus + empty state -> Task 3 `ConnectedAgents` + Task 5 focus test.
- Section 4 advanced PAT collapsed, `--header` snippet here only -> Task 3 `AdvancedTokens` + Task 5 collapse test.
- Error handling / decoupling (no page banner, per-section notices) -> Task 4 (banner removed) + Task 5 degradation test.
- Tokenless-hero correction -> Task 1 invariant test.
- Testing section of spec -> Task 5.
- Backend unchanged (non-goal) -> respected; no api/ changes.

**Placeholder scan:** none. All code blocks are complete; the only `<your token>` string is intentional literal copy in the PAT snippet.

**Type consistency:** `ClientConfig` shape used identically in `clientConfigs.ts`, `ClientSetup.tsx`. `Agent`/`Pat` interfaces match the existing API response shapes (carried over verbatim from the original page). `CopyButton` signature `{ value, label? }` matches all call sites (all pass `value` only). `MCP_URL` imported the same way everywhere.

**Note on Cursor (from client-syntax research):** the bare-`url` form is documented but its OAuth auto-prompt is slightly uncertain; fallback is `"type": "streamable-http"`. Acceptable for v1 display copy; revisit if a user reports Cursor not prompting.
