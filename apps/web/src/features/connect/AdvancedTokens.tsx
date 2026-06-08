// Section 4: the PAT fallback, demoted behind a collapsed disclosure for headless /
// no-browser clients (CI, server cron). Owns its own load/error state. The ONLY place a
// static-token (--header) config snippet appears. Collapsed by default via React state
// (not <details>) so the body is absent from the DOM until expanded. No em dashes (CLAUDE.md).
import { useCallback, useEffect, useRef, useState } from "react";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";

import { apiRequest } from "@/services/api";
import { CopyButton } from "@/features/connect/CopyButton";
import { Snippet } from "@/features/connect/Snippet";
import { MCP_URL } from "@/features/connect/clientConfigs";
import { when, expiryNote } from "@/features/connect/format";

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
  revokedAt: string | null;
  expiresAt: string | null;
  readCount: number;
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

  // Monotonic request id: only the latest load() applies, so a load still in flight when
  // the section collapses or the page unmounts cannot setState late (mirrors ConnectedAgents).
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const res = await apiRequest<{ tokens: Pat[] }>("/access-tokens", { method: "GET" });
      if (id !== latest.current) return;
      setTokens(res.tokens);
      setError(null);
    } catch {
      if (id !== latest.current) return;
      setError("Could not load tokens.");
    }
  }, []);

  // Only fetch once the owner opens the section: a headless-only fallback should not
  // pull token state (or surface its own error) for the OAuth-only majority.
  useEffect(() => {
    if (open) void load();
    return () => {
      // Invalidate any in-flight load so it cannot setState after collapse or unmount.
      latest.current++;
    };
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
          <div style={{ marginBottom: 16 }}>
            <Snippet value={PAT_SNIPPET} />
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
