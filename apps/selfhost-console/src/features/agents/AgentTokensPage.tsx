/**
 * AgentTokensPage (S11; reworked S14; re-skinned to "Connect an agent" in S6; true
 * one-click install in S8 of the self-host console redesign). The operator surface for
 * pointing an AI agent at the company brain over the read-only MCP server (POST /mcp).
 *
 * S8 turns the S6 disabled "Install in {client}" seam into a REAL one-click action and
 * swaps the console-local client list for the SHARED registry (@connectai/ui's
 * buildClientConfigs), so apps/web and the console drive their per-client setup from one
 * source of truth. The install control is dispatched by each client's `installMethod`:
 *
 *   - "deeplink" (Cursor, VS Code): an anchor that opens the client's URL scheme
 *     (client.deeplink(mcpEndpoint)) to add the server natively. OAuth runs on first
 *     connect. The deep-link carries ONLY the mcp URL, no secret.
 *   - "command" (Claude Code): a copy affordance over the CLI line
 *     (client.command(mcpEndpoint), e.g. `claude mcp add ...`). Copy and run it; OAuth
 *     runs on first connect. No secret in the command.
 *   - "config" (Claude Desktop, mcp-remote bridge): the copyable config/snippet + steps,
 *     pasted into the client's native connector. OAuth on connect, no secret.
 *
 * In EVERY OAuth-path install control the link / command / clipboard is tokenless: the
 * client runs the existing OAuth + consent flow on first connect and gets its own scoped,
 * revocable token. A long-lived secret appears ONLY in the headless PAT fallback below
 * (the shared AccessTokensPanel), and only when the operator explicitly mints one.
 *
 * TOOLS NOTE: the MCP server is inference-free (the `ask` tool was removed, repo
 * CLAUDE.md 2026-06-19); the tools are read-only search and read over the brain, so the
 * note never asserts an `ask` tool.
 *
 * Composed from shared @connectai/ui pieces (CodeSnippet, CopyButton, AccessTokensPanel)
 * over the injected console client. Light and dark both resolve from tokens only. No em
 * dashes (CLAUDE.md).
 */

import { useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";

import { AccessTokensPanel, CodeSnippet, CopyButton, buildClientConfigs } from "@connectai/ui";

import PageHeader from "@/components/PageHeader";
import { apiBaseUrl } from "@/services/api";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";
import { consoleUiClient } from "@/services/uiClient";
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

  // The shared per-client registry, materialized for this instance's mcp endpoint. One
  // source of truth with apps/web; tokenless by construction (no secret in any snippet,
  // deeplink, or command). Default serverName "connectai".
  const clients = buildClientConfigs(mcpEndpoint);

  // Which client is selected. Defaults to the first registry entry so the picker always
  // has a selection and the install control is never empty.
  const [selectedId, setSelectedId] = useState<string>(clients[0]?.id ?? "");
  const selected = clients.find((c) => c.id === selectedId) ?? clients[0];

  return (
    <Box component="section" aria-labelledby="agents-title" sx={{ maxWidth: 880 }}>
      <PageHeader
        section="Agents"
        title="Connect an agent"
        titleId="agents-title"
        description="Point any MCP client at this instance. Pick your client and install it in one click, or paste the config yourself. It is read-only: an agent can search and read the brain over the MCP server, never mutate anything. It never reaches your provider APIs, and revoking access cuts it off immediately."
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

      {/* Client picker: tabs to choose a client, then its true one-click install control
          (deeplink / copy-and-run command / paste config), all tokenless. */}
      <Paper variant="outlined" sx={{ p: 2, mb: 3 }} data-testid="client-picker">
        <Typography sx={{ ...monoLabel, mb: 1, display: "block" }}>Choose your client</Typography>
        <Box
          role="tablist"
          aria-label="MCP clients"
          sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}
        >
          {clients.map((client) => {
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

        {selected ? <ClientInstall key={selected.id} client={selected} mcpEndpoint={mcpEndpoint} /> : null}
      </Paper>

      {/* Connected agents: the OAuth-connected agents list + revoke (GET /connected-agents). */}
      <ConnectedAgentsPanel />

      {/* PAT fallback: the headless path. The shared panel mints/lists/revokes the
          long-lived bearer token, which is a secret to treat with care. */}
      <Paper variant="outlined" sx={{ p: 2, mt: 3 }}>
        <Typography sx={{ ...monoLabel, mb: 0.5, display: "block" }}>Headless fallback</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          For a client that cannot do OAuth, mint a Personal Access Token and send it as a
          Bearer token. Unlike the one-click OAuth path above, this is the only place a
          long-lived secret appears: treat it with care, and revoke it the moment it is no
          longer needed.
        </Typography>
        <AccessTokensPanel client={consoleUiClient} />
      </Paper>
    </Box>
  );
}

/**
 * The one-click install control for a single client, dispatched by `installMethod`. Every
 * branch is tokenless: the deep-link / command / config carries only the mcp URL, and
 * OAuth runs on first connect.
 */
function ClientInstall({
  client,
  mcpEndpoint,
}: {
  client: ReturnType<typeof buildClientConfigs>[number];
  mcpEndpoint: string;
}) {
  // deeplink (Cursor, VS Code): an anchor that opens the native client URL scheme to add
  // the server. OAuth runs on first connect. The href carries only the mcp URL.
  if (client.installMethod === "deeplink" && client.deeplink) {
    const deeplink = client.deeplink(mcpEndpoint);
    return (
      <Box sx={{ display: "grid", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
          <Button
            component="a"
            href={deeplink}
            variant="contained"
            data-testid={`client-install-${client.id}`}
            sx={{ textTransform: "none" }}
          >
            Install in {client.name}
          </Button>
          <Typography variant="caption" color="text.secondary" data-testid="client-install-note">
            Opens {client.name} and adds this server. It runs OAuth on first connect and
            gets its own scoped, revocable access, no secret in the link.
          </Typography>
        </Box>
        {client.snippet ? (
          <>
            {client.fileHint ? (
              <Typography sx={{ ...monoLabel, mt: 0.5, display: "block" }}>{client.fileHint}</Typography>
            ) : null}
            <CodeSnippet value={client.snippet} testId="client-snippet" />
          </>
        ) : null}
      </Box>
    );
  }

  // command (Claude Code): the one-click is "copy and run". A copy affordance over the
  // CLI line; no secret in the command. OAuth runs on first connect.
  if (client.installMethod === "command" && client.command) {
    const command = client.command(mcpEndpoint);
    return (
      <Box sx={{ display: "grid", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
          <CopyButton value={command} label={`Copy ${client.name} command`} testId={`client-install-${client.id}`} />
          <Typography variant="caption" color="text.secondary" data-testid="client-install-note">
            Copy and run this in your terminal. {client.name} runs OAuth on first connect
            and gets its own scoped, revocable access, no secret in the command.
          </Typography>
        </Box>
        <CodeSnippet value={command} testId="client-snippet" />
      </Box>
    );
  }

  // config (Claude Desktop, mcp-remote bridge): the copyable config snippet + steps,
  // pasted into the client's native connector. OAuth on connect, no secret in the config.
  return (
    <Box sx={{ display: "grid", gap: 1.25 }}>
      {client.steps && client.steps.length > 0 ? (
        <Box component="ol" data-testid="client-install-steps" sx={{ m: 0, pl: 2.5, display: "grid", gap: 0.5 }}>
          {client.steps.map((step, i) => (
            <Typography key={i} component="li" variant="body2" color="text.secondary">
              {step}
            </Typography>
          ))}
        </Box>
      ) : null}
      {client.snippet ? (
        <>
          {client.fileHint ? (
            <Typography sx={{ ...monoLabel, mt: 0.5, display: "block" }}>{client.fileHint}</Typography>
          ) : null}
          <CodeSnippet value={client.snippet} testId="client-snippet" />
        </>
      ) : null}
      <Typography variant="body2" color="text.secondary" data-testid="client-install-note">
        The config carries only the endpoint URL. {client.name} runs OAuth on first
        connect and gets its own scoped, revocable access, which then appears in Connected
        agents below.
      </Typography>
    </Box>
  );
}
