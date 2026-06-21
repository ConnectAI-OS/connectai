/**
 * ConnectedAgentsPanel (S6): the agents that completed OAuth against the read-only MCP
 * server (from McpConsent via GET /connected-agents), with a Revoke action. It mirrors
 * apps/web's ConnectedAgents.tsx (same contract, same revoke path) but in the console's
 * MUI + token style.
 *
 * It owns its own load / error / empty state so a fetch failure here never blanks the
 * Agents page. Refetch-on-window-focus is the connect-confirmation: when the owner tabs
 * back from approving in their client, the new agent appears without a manual reload. A
 * monotonic request id keeps an out-of-order focus-refetch from overwriting fresher
 * state, and invalidates any in-flight load at unmount.
 *
 * BASELINE: until S7/S8 enable the one-click OAuth install, this list is typically
 * empty (the empty state explains that). It is wired now so connected agents surface
 * the moment one-click lands. No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

import { listConnectedAgents, revokeConnectedAgent, type ConnectedAgent } from "@/services/connected-agents";

const monoLabel = {
  fontFamily: "var(--con-mono)",
  fontSize: 11,
  letterSpacing: "0.1em",
  textTransform: "uppercase" as const,
  color: "text.secondary",
};

/** Compact "last used" rendering: a short locale date, or "never used" when null. */
function lastUsed(iso: string | null): string {
  if (!iso) return "never used";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "never used";
  return `last used ${d.toLocaleDateString()}`;
}

export default function ConnectedAgentsPanel() {
  const [agents, setAgents] = useState<ConnectedAgent[]>([]);
  // Load failure (no data) vs action failure (revoke): kept separate so a transient
  // revoke error surfaces a notice WITHOUT blanking the already-loaded list.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Monotonic request id: only the latest load() applies its result.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const list = await listConnectedAgents();
      if (id !== latest.current) return;
      setAgents(list);
      setLoadError(null);
      // A successful refresh is the canonical "state is fresh now" point: clear any
      // prior revoke-failure notice so it cannot outlive the data it referred to.
      setActionError(null);
    } catch {
      if (id !== latest.current) return;
      // Soft, fixed notice: never surface the raw "Request failed with status N" string.
      setLoadError("Could not load connected agents.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Connect-confirmation: re-check when the window regains focus (the owner just
    // approved OAuth in another window). Cheap, no polling infrastructure.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      // Invalidate any in-flight load so it cannot setState after teardown.
      latest.current++;
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const revoke = async (clientId: string) => {
    setActionError(null);
    try {
      await revokeConnectedAgent(clientId);
      await load();
    } catch {
      setActionError("Could not revoke that agent, try again.");
    }
  };

  return (
    <Paper variant="outlined" sx={{ p: 2 }} data-testid="connected-agents">
      <Typography sx={{ ...monoLabel, mb: 1, display: "block" }}>Connected agents</Typography>

      {actionError ? (
        <Typography variant="body2" role="status" sx={{ mb: 1.5, color: "warning.main" }}>
          {actionError}
        </Typography>
      ) : null}

      {loadError ? (
        <Typography variant="body2" role="status" color="text.secondary" data-testid="connected-agents-error">
          {loadError}
        </Typography>
      ) : agents.length === 0 ? (
        <Typography variant="body2" color="text.secondary" data-testid="connected-agents-empty">
          No agents connected yet. Agents you connect over OAuth will appear here once they sign in.
        </Typography>
      ) : (
        <Stack component="ul" spacing={0} data-testid="connected-agents-list" sx={{ listStyle: "none", p: 0, m: 0 }}>
          {agents.map((a) => (
            <Box
              key={a.clientId}
              component="li"
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1.5,
                py: 1,
                borderTop: "1px solid",
                borderColor: "divider",
              }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontWeight: 600 }}>{a.clientName ?? a.clientId}</Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                  {a.readCount} read{a.readCount === 1 ? "" : "s"}, {lastUsed(a.lastUsedAt)}
                  {a.revokedAt ? " (revoked)" : ""}
                </Typography>
              </Box>
              {a.revokedAt ? null : (
                <Button
                  variant="text"
                  size="small"
                  color="inherit"
                  data-testid={`revoke-agent-${a.clientId}`}
                  onClick={() => void revoke(a.clientId)}
                  sx={{ textTransform: "none" }}
                >
                  Revoke
                </Button>
              )}
            </Box>
          ))}
        </Stack>
      )}
    </Paper>
  );
}
