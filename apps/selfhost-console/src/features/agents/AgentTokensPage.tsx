/**
 * AgentTokensPage (S11; reworked S14; re-skinned to "Connect an agent" in S6 of the
 * self-host console redesign). The operator surface for pointing an AI agent at the
 * company brain over the read-only MCP server (POST /mcp).
 *
 * S6 brings this screen to the mockup's "Connect an agent" structure while keeping the
 * existing behavior and endpoints: the read-only-MCP framing, the endpoint chip, a
 * read-only TOOLS note, a CLIENT PICKER (a console-local list of MCP clients with a
 * copyable, endpoint-only config/command snippet per client), a DISABLED "Install in
 * {client}" button as the seam for S8's true one-click, the shared AccessTokensPanel as
 * the headless PAT fallback, and a CONNECTED AGENTS list (GET /connected-agents +
 * revoke).
 *
 * SCOPE: the client list here is the console-local BASELINE (features/agents/
 * agentClients.ts). The shared client registry promoted into packages/ui is S7; the
 * real per-client one-click install is S8, which swaps the local list for the shared
 * registry and wires the now-disabled install button. The MCP endpoint derivation, the
 * PAT behavior, and auth are unchanged.
 *
 * TOOLS NOTE: the MCP server is inference-free (the `ask` tool was removed, repo
 * CLAUDE.md 2026-06-19); the tools are read-only search and read over the brain, so the
 * note never asserts an `ask` tool.
 *
 * Composed from shared @connectai/ui pieces (PageHeader-style header, CodeSnippet,
 * AccessTokensPanel) over the injected console client. Light and dark both resolve from
 * tokens only. No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";

import { AccessTokensPanel, CodeSnippet } from "@connectai/ui";

import PageHeader from "@/components/PageHeader";
import { apiBaseUrl } from "@/services/api";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";
import { consoleUiClient } from "@/services/uiClient";
import { AGENT_CLIENTS } from "@/features/agents/agentClients";
import ConnectedAgentsPanel from "@/features/agents/ConnectedAgentsPanel";

// A small mono caption style for the sub-labels inside cards (Endpoint, file hints).
// Distinct from PageHeader's page eyebrow (a sub-label within content, not the kicker),
// so it is a one-off here rather than a shared primitive.
const monoLabel = {
  fontFamily: "var(--con-mono)",
  fontSize: 11,
  letterSpacing: "0.1em",
  textTransform: "uppercase" as const,
  color: "text.secondary",
};

export default function AgentTokensPage() {
  const { publicBaseUrl } = useRuntimeConfig();
  const mcpEndpoint = `${(publicBaseUrl || apiBaseUrl).replace(/\/+$/, "")}/mcp`;

  // Which client's snippet is shown. Defaults to the first registry entry so the picker
  // always has a selection and the snippet is never empty.
  const [selectedId, setSelectedId] = useState<string>(AGENT_CLIENTS[0]?.id ?? "");
  const selected = AGENT_CLIENTS.find((c) => c.id === selectedId) ?? AGENT_CLIENTS[0];

  return (
    <Box component="section" aria-labelledby="agents-title" sx={{ maxWidth: 880 }}>
      <PageHeader
        section="Agents"
        title="Connect an agent"
        titleId="agents-title"
        description="Point any MCP client at this instance. Pick your client and install it, or paste the config yourself. It is read-only: an agent can search and read the brain over the MCP server, never mutate anything. It never reaches your provider APIs, and revoking access cuts it off immediately."
      />

      {/* Endpoint chip: the MCP endpoint + the bearer/OAuth auth note. */}
      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Typography sx={{ ...monoLabel, mb: 0.5, display: "block" }}>Endpoint</Typography>
        <CodeSnippet value={`POST ${mcpEndpoint}`} testId="mcp-endpoint" />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          JSON-RPC 2.0, read-only. A client connects with OAuth on first use (it gets its
          own scoped, revocable token, no secret in the config), or sends a Personal
          Access Token as{" "}
          <Box component="code" sx={{ fontFamily: "var(--con-mono)" }}>
            Authorization: Bearer &lt;token&gt;
          </Box>
          .
        </Typography>
      </Paper>

      {/* Tools note: the MCP server is inference-free; the tools are read-only search/read. */}
      <Paper variant="outlined" sx={{ p: 2, mb: 3 }} data-testid="agent-tools-note">
        <Typography sx={{ ...monoLabel, mb: 0.5, display: "block" }}>Tools</Typography>
        <Typography variant="body2" color="text.secondary">
          The MCP server is inference-free. The agent gets read-only tools to{" "}
          <Box component="strong" sx={{ color: "text.primary", fontWeight: 600 }}>
            search
          </Box>{" "}
          and{" "}
          <Box component="strong" sx={{ color: "text.primary", fontWeight: 600 }}>
            read
          </Box>{" "}
          the company brain. There is no write path, and no answer is composed on this
          instance: the agent retrieves the grounded source material and reasons over it
          with its own model.
        </Typography>
      </Paper>

      {/* Client picker: tabs to choose a client, then its copyable endpoint-only snippet
          plus the disabled "Install in {client}" seam for S8's true one-click. */}
      <Paper variant="outlined" sx={{ p: 2, mb: 3 }} data-testid="client-picker">
        <Typography sx={{ ...monoLabel, mb: 1, display: "block" }}>Choose your client</Typography>
        <Box
          role="tablist"
          aria-label="MCP clients"
          sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}
        >
          {AGENT_CLIENTS.map((client) => {
            const active = client.id === selected?.id;
            return (
              <Button
                key={client.id}
                role="tab"
                aria-selected={active}
                data-testid={`client-tab-${client.id}`}
                size="small"
                variant={active ? "contained" : "outlined"}
                onClick={() => setSelectedId(client.id)}
                sx={{ textTransform: "none" }}
              >
                {client.name}
              </Button>
            );
          })}
        </Box>

        {selected ? (
          <Box sx={{ display: "grid", gap: 1.25 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
              {/* The disabled install button: the seam S8 wires for true one-click. */}
              <Button
                variant="contained"
                disabled
                data-testid={`client-install-${selected.id}`}
                sx={{ textTransform: "none" }}
              >
                Install in {selected.name}
              </Button>
              <Typography variant="caption" color="text.secondary" data-testid="client-install-note">
                One-click install is coming. For now, copy the config below into your client.
              </Typography>
            </Box>

            <Typography sx={{ ...monoLabel, mt: 0.5, display: "block" }}>{selected.fileHint}</Typography>
            <CodeSnippet value={selected.snippet(mcpEndpoint)} testId="client-snippet" />
            <Typography variant="body2" color="text.secondary">
              The config carries only the endpoint URL. {selected.name} runs OAuth on
              first connect and gets its own scoped, revocable access, which then appears
              in Connected agents below.
            </Typography>
          </Box>
        ) : null}
      </Paper>

      {/* Connected agents: the OAuth-connected agents list + revoke (GET /connected-agents). */}
      <ConnectedAgentsPanel />

      {/* PAT fallback: the headless path. The shared panel mints/lists/revokes the
          long-lived bearer token, which is a secret to treat with care. */}
      <Paper variant="outlined" sx={{ p: 2, mt: 3 }}>
        <Typography sx={{ ...monoLabel, mb: 0.5, display: "block" }}>Headless fallback</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          For a client that cannot do OAuth, mint a Personal Access Token and send it as a
          Bearer token. Unlike the OAuth path, this is a long-lived secret: treat it with
          care, and revoke it the moment it is no longer needed.
        </Typography>
        <AccessTokensPanel client={consoleUiClient} />
      </Paper>
    </Box>
  );
}
