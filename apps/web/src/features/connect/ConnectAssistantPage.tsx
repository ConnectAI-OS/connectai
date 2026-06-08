// M6 "Connect your assistant": the in-app surface that owns the connect journey.
// It shows the canonical MCP server URL + per-client instructions, manages
// Personal Access Tokens (the non-OAuth fallback, shown once at mint), and shows
// the connection status (which agents are connected, when they last queried, how
// many reads) from the M4 audit log via /connected-agents. No em dashes
// (CLAUDE.md).

import { useCallback, useEffect, useState } from "react";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";

import { apiRequest, apiBaseUrl } from "@/services/api";

const MCP_URL = `${apiBaseUrl}/mcp`;

// 0 = never expires; otherwise a finite lifetime in days. A finite default keeps a
// leaked token from living forever; "Never" stays available for trusted CLIs.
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

// The expiry phrase for a token row: expired / expires <date> / no expiry. A
// revoked token shows " - revoked" instead (handled at the call site).
function expiryNote(expiresAt: string | null): string {
  if (!expiresAt) return "no expiry";
  if (new Date(expiresAt).getTime() <= Date.now()) return "expired";
  return `expires ${when(expiresAt)}`;
}

function CopyButton({ value }: { value: string }) {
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
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export default function ConnectAssistantPage() {
  const [tokens, setTokens] = useState<Pat[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [label, setLabel] = useState("");
  const [ttlDays, setTtlDays] = useState(90);
  const [minted, setMinted] = useState<{ label: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [t, a] = await Promise.all([
        apiRequest<{ tokens: Pat[] }>("/access-tokens", { method: "GET" }),
        apiRequest<{ agents: Agent[] }>("/connected-agents", { method: "GET" }),
      ]);
      setTokens(t.tokens);
      setAgents(a.agents);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const mintToken = async () => {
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
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create token");
    } finally {
      setBusy(false);
    }
  };

  const revokeToken = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/access-tokens/${id}/revoke`, { method: "POST" });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to revoke token");
    }
  };

  const revokeAgent = async (clientId: string) => {
    setError(null);
    try {
      await apiRequest(`/connected-agents/${encodeURIComponent(clientId)}/revoke`, { method: "POST" });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to revoke agent");
    }
  };

  const remoteSnippet = `{
  "mcpServers": {
    "connectai-bank": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${MCP_URL}", "--header", "Authorization:\${AUTH}"],
      "env": { "AUTH": "Bearer <your access token>" }
    }
  }
}`;

  return (
    <main style={{ maxWidth: "48rem", display: "flex", flexDirection: "column", gap: 24 }}>
      {error ? (
        <div className="pending" role="alert">
          <span className="txt">{error}</span>
        </div>
      ) : null}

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
        <h3>In Claude (Desktop or claude.ai)</h3>
        <ol>
          <li>Settings, Connectors, Add custom connector.</li>
          <li>
            Paste the URL above and connect. Sign in to ConnectAI when prompted and approve read-only
            access.
          </li>
          <li>Your agent now has the search and ask tools.</li>
        </ol>
        <h3>Other clients (CLI, custom agents) via a token</h3>
        <p>Create a Personal Access Token below, then add this to your client config:</p>
        <pre style={{ overflowX: "auto", padding: "0.8rem", background: "var(--surface-2, #f3f3f3)", borderRadius: 8 }}>
          {remoteSnippet}
        </pre>
      </section>

      <section className="onb-card">
        <h2>Personal access tokens</h2>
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
          <button className="btn btn-primary" type="button" disabled={busy || !label.trim()} onClick={() => void mintToken()}>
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
                  <button className="btn btn-ghost" type="button" onClick={() => void revokeToken(t.id)}>
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="onb-card">
        <h2>Connected agents</h2>
        {agents.length === 0 ? (
          <p className="muted">No agents connected via OAuth yet.</p>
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
                  <button className="btn btn-ghost" type="button" onClick={() => void revokeAgent(a.clientId)}>
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
