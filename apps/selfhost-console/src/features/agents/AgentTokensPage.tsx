/**
 * AgentTokensPage (S11, TASK-2): the operator surface for connecting AI agents to
 * the company brain. The agent path is ALREADY built (the read-only MCP server at
 * POST /mcp + `cmcp_` Personal Access Token auth); this page exposes it in the
 * self-host console so an operator can mint/list/revoke read-only tokens without
 * source-diving or hand-crafting curl.
 *
 * The flow: mint a token here, paste it into an MCP client config (shown below) as
 * `Authorization: Bearer cmcp_...`, and the agent queries the brain under the
 * workspace's RLS + governed-raw egress controls. Revocation is instant.
 *
 * AUTH: mint/list/revoke go through the cookie-authed access-tokens service (local
 * auth, no Bearer, no Firebase). The minted plaintext is shown EXACTLY once.
 *
 * RACE DISCIPLINE: a mountedRef guards async setState after unmount; a monotonic
 * `latest` ref means only the newest load() applies (newest-wins). Unlike AskPage's
 * AbortController, load() is a signal-less idempotent GET, so the `latest` guard is
 * the right tool, not request cancellation. A single `busy` flag deliberately
 * serializes mint AND revoke (the operator does one administrative action at a time
 * on a low-traffic console); this couples their disabled state on purpose.
 *
 * Note (shown-once edge): a token is revealed exactly once. If the page unmounts
 * mid-mint, the server-side token is created but never revealed; recovery is to
 * revoke the unrevealed row and mint again. No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import Snackbar from "@mui/material/Snackbar";
import Alert from "@mui/material/Alert";

import { apiBaseUrl } from "@/services/api";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";
import {
  listAccessTokens,
  createAccessToken,
  revokeAccessToken,
  type AccessToken,
} from "@/services/access-tokens";

const TTL_OPTIONS: Array<{ days: number; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
  { days: 0, label: "Never" },
];

const monoChip = {
  fontFamily: "var(--con-mono)",
  fontSize: 11,
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  color: "text.secondary",
} as const;

function when(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "never" : d.toLocaleDateString();
}

function statusLine(t: AccessToken): string {
  if (t.revokedAt) return "revoked";
  const expiry = t.expiresAt ? `expires ${when(t.expiresAt)}` : "never expires";
  return `${t.readCount} read${t.readCount === 1 ? "" : "s"}, last used ${when(t.lastUsedAt)}, ${expiry}`;
}

export default function AgentTokensPage() {
  const { publicBaseUrl } = useRuntimeConfig();
  const mcpEndpoint = `${(publicBaseUrl || apiBaseUrl).replace(/\/+$/, "")}/mcp`;

  const [tokens, setTokens] = useState<AccessToken[]>([]);
  const [label, setLabel] = useState("");
  const [ttlDays, setTtlDays] = useState(90);
  const [minted, setMinted] = useState<{ id: string; label: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const rows = await listAccessTokens();
      if (!mountedRef.current || id !== latest.current) return;
      setTokens(rows);
    } catch {
      if (!mountedRef.current || id !== latest.current) return;
      setToast("Could not load tokens.");
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
      latest.current++;
    };
  }, [load]);

  const mint = async () => {
    const trimmed = label.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const res = await createAccessToken({ label: trimmed, ttlDays: ttlDays === 0 ? null : ttlDays });
      if (!mountedRef.current) return;
      setMinted({ id: res.id, label: res.label, token: res.token });
      setCopied(false);
      setLabel("");
      await load();
    } catch (e) {
      if (!mountedRef.current) return;
      setToast(e instanceof Error ? e.message : "Could not create token.");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await revokeAccessToken(id);
      if (!mountedRef.current) return;
      // A reveal must not outlive the token it describes: if the operator revoked the
      // token they just minted, drop the now-dead plaintext + its Copy button.
      setMinted((m) => (m?.id === id ? null : m));
      await load();
    } catch (e) {
      if (!mountedRef.current) return;
      setToast(e instanceof Error ? e.message : "Could not revoke token.");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  // Copy the once-only plaintext, with explicit feedback either way: a silent failure
  // on a token shown exactly once can lose the secret. navigator.clipboard is absent
  // on a non-secure-context (plain-http self-host), so fall back to a clear instruction.
  const copyMinted = async () => {
    if (!minted) return;
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(minted.token);
      if (!mountedRef.current) return;
      setCopied(true);
    } catch {
      if (!mountedRef.current) return;
      setToast("Could not copy automatically. Select the token text and copy it manually.");
    }
  };

  return (
    <Box component="section" aria-labelledby="agents-title" sx={{ maxWidth: 880 }}>
      <Typography component="span" sx={monoChip}>
        Operate
      </Typography>
      <Typography id="agents-title" variant="h1" sx={{ mt: 0.5, mb: 1 }}>
        Agents
      </Typography>
      <Typography variant="body1" color="text.secondary" sx={{ mb: 2 }}>
        Mint a read-only token so your own AI agents can query the company brain over the MCP
        server. An agent sends it as a Bearer token and reads under this workspace's access and
        egress controls. It never reaches your provider APIs and never mutates anything. Revoking
        a token cuts it off immediately.
      </Typography>

      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Typography sx={{ ...monoChip, mb: 0.5 }}>Agent endpoint</Typography>
        <Typography
          data-testid="mcp-endpoint"
          sx={{ fontFamily: "var(--con-mono)", fontSize: 13, wordBreak: "break-all" }}
        >
          POST {mcpEndpoint}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          JSON-RPC 2.0, read-only. Point any MCP client at this URL with{" "}
          <Box component="code" sx={{ fontFamily: "var(--con-mono)" }}>
            Authorization: Bearer &lt;your token&gt;
          </Box>
          . See SELF_HOSTING.md, "Connect your agents," for a copy-paste client config.
        </Typography>
      </Paper>

      {minted ? (
        <Alert
          severity="success"
          sx={{ mb: 3 }}
          action={
            <Button color="inherit" size="small" onClick={() => void copyMinted()} data-testid="minted-copy">
              {copied ? "Copied" : "Copy"}
            </Button>
          }
          onClose={() => setMinted(null)}
        >
          <Typography data-testid="minted-caveat" sx={{ fontWeight: 600, mb: 0.5 }}>
            Copy this token now. It will not be shown again.
          </Typography>
          <Box
            component="code"
            data-testid="minted-token"
            sx={{ fontFamily: "var(--con-mono)", fontSize: 13, wordBreak: "break-all" }}
          >
            {minted.token}
          </Box>
        </Alert>
      ) : null}

      <Paper sx={{ p: 2, mb: 3 }}>
        <Stack direction="row" spacing={2} alignItems="flex-end" flexWrap="wrap" useFlexGap>
          <TextField
            label="Token name"
            size="small"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. cto-agent"
            slotProps={{ htmlInput: { "data-testid": "token-label-input", "aria-label": "Token name" } }}
          />
          <TextField
            select
            label="Expires"
            size="small"
            value={ttlDays}
            onChange={(e) => setTtlDays(Number(e.target.value))}
            sx={{ minWidth: 130 }}
            slotProps={{ htmlInput: { "aria-label": "Expires" } }}
          >
            {TTL_OPTIONS.map((o) => (
              <MenuItem key={o.days} value={o.days}>
                {o.label}
              </MenuItem>
            ))}
          </TextField>
          <Button
            variant="contained"
            disabled={busy || label.trim().length === 0}
            onClick={() => void mint()}
            data-testid="token-create-submit"
          >
            {busy ? "Working..." : "Create token"}
          </Button>
        </Stack>
      </Paper>

      {tokens.length === 0 ? (
        <Typography color="text.secondary" data-testid="agents-empty">
          No agent tokens yet.
        </Typography>
      ) : (
        <Stack spacing={0} data-testid="agents-list">
          {tokens.map((t) => (
            <Box
              key={t.id}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 2,
                py: 1.5,
                borderTop: "1px solid",
                borderColor: "divider",
              }}
            >
              <Box sx={{ flex: 1 }}>
                <Typography sx={{ fontWeight: 600 }}>{t.label}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {statusLine(t)}
                </Typography>
              </Box>
              {t.revokedAt ? null : (
                <Button
                  size="small"
                  color="inherit"
                  disabled={busy}
                  onClick={() => void revoke(t.id)}
                  data-testid={`revoke-${t.id}`}
                >
                  Revoke
                </Button>
              )}
            </Box>
          ))}
        </Stack>
      )}

      <Snackbar
        open={toast !== null}
        autoHideDuration={6000}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="error" onClose={() => setToast(null)} data-testid="agents-error-toast">
          {toast}
        </Alert>
      </Snackbar>
    </Box>
  );
}
