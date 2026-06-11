/**
 * AgentTokensPage (S11, reworked in S14): the operator surface for connecting AI
 * agents to the company brain. The agent path (read-only MCP server at POST /mcp +
 * `cmcp_` Personal Access Token auth) is already built; this page exposes it.
 *
 * S14: this is now a thin COMPOSITION of shared @connectai/ui pieces (PageHeader,
 * CodeSnippet, AccessTokensPanel) over the injected console client, instead of the
 * S11 hand-rolled MUI. The same AccessTokensPanel renders in the web connect flow, so
 * the agent-token UI is one shared surface, consistent with how this page composes
 * the shared ConnectionHealth/AnswerView elsewhere. No em dashes (CLAUDE.md).
 */

import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";

import { AccessTokensPanel, CodeSnippet } from "@connectai/ui";

import PageHeader from "@/components/PageHeader";
import { apiBaseUrl } from "@/services/api";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";
import { consoleUiClient } from "@/services/uiClient";

// A small local caption style for the "Agent endpoint" label inside the card. This is
// deliberately distinct from PageHeader's page eyebrow (a sub-label within content, not
// the page kicker), so it is a one-off here rather than a shared primitive.
const monoLabel = {
  fontFamily: "var(--con-mono)",
  fontSize: 11,
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  color: "text.secondary",
} as const;

export default function AgentTokensPage() {
  const { publicBaseUrl } = useRuntimeConfig();
  const mcpEndpoint = `${(publicBaseUrl || apiBaseUrl).replace(/\/+$/, "")}/mcp`;

  return (
    <Box component="section" aria-labelledby="agents-title" sx={{ maxWidth: 880 }}>
      <PageHeader
        title="Agents"
        titleId="agents-title"
        description="Mint a read-only token so your own AI agents can query the company brain over the MCP server. An agent sends it as a Bearer token and reads under this workspace's access and egress controls. It never reaches your provider APIs and never mutates anything. Revoking a token cuts it off immediately."
      />

      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Typography sx={{ ...monoLabel, mb: 0.5, display: "block" }}>Agent endpoint</Typography>
        <CodeSnippet value={`POST ${mcpEndpoint}`} testId="mcp-endpoint" />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          JSON-RPC 2.0, read-only. Point any MCP client at this URL with{" "}
          <Box component="code" sx={{ fontFamily: "var(--con-mono)" }}>
            Authorization: Bearer &lt;your token&gt;
          </Box>
          . See SELF_HOSTING.md, "Connect your agents," for a copy-paste client config.
        </Typography>
      </Paper>

      <AccessTokensPanel client={consoleUiClient} />
    </Box>
  );
}
