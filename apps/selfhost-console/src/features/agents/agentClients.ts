/**
 * Console-local MCP client registry (S6 BASELINE for the S8 true-one-click work).
 *
 * A small static list of the MCP clients an operator is most likely to point at the
 * read-only MCP server: for each, a copyable config/command SNIPPET that carries ONLY
 * the endpoint URL (no secret). OAuth is the default credential path: the client runs
 * the existing OAuth + consent flow on first connect and receives its own scoped,
 * revocable token, so nothing sensitive ever lands in the snippet, a deep-link, or the
 * clipboard. The long-lived PAT stays the headless fallback (the AccessTokensPanel),
 * not anything embedded here.
 *
 * SCOPE: this is the console-local baseline ONLY. The shared client registry promoted
 * into packages/ui (so apps/web and the console share one source of truth) is S7's
 * deliverable; S8 swaps this const out for it and wires the real per-client one-click
 * install. Until then this drives the picker + snippet + the disabled install seam.
 *
 * No em dashes (CLAUDE.md).
 */

/** A single MCP client the operator can connect, with its endpoint-only snippet. */
export interface AgentClient {
  /** Stable id (used as the tab key and the disabled install button target). */
  id: string;
  /** Human label shown on the tab + in the install button. */
  name: string;
  /** Where the snippet goes (a CLI command, a config file path), shown above the code. */
  fileHint: string;
  /** Build the copyable config/command for this client against the live MCP endpoint. */
  snippet: (mcpEndpoint: string) => string;
}

/**
 * The clients the console offers. The snippet for each carries ONLY `mcpEndpoint`:
 * Claude Code / Codex add the server by command, Cursor / VS Code / Claude Desktop by
 * an MCP config block with `{ "url": "<mcpEndpoint>" }`. OAuth runs on first connect.
 */
export const AGENT_CLIENTS: AgentClient[] = [
  {
    id: "cursor",
    name: "Cursor",
    fileHint: "~/.cursor/mcp.json",
    snippet: (mcpEndpoint) =>
      `{
  "mcpServers": {
    "connectai": {
      "url": "${mcpEndpoint}"
    }
  }
}`,
  },
  {
    id: "vscode",
    name: "VS Code",
    fileHint: ".vscode/mcp.json",
    snippet: (mcpEndpoint) =>
      `{
  "servers": {
    "connectai": {
      "type": "http",
      "url": "${mcpEndpoint}"
    }
  }
}`,
  },
  {
    id: "claude-code",
    name: "Claude Code",
    fileHint: "Run in your terminal",
    snippet: (mcpEndpoint) => `claude mcp add --transport http connectai ${mcpEndpoint}`,
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    fileHint: "Settings, then Connectors, then Add custom connector",
    snippet: (mcpEndpoint) => mcpEndpoint,
  },
  {
    id: "codex",
    name: "Codex",
    fileHint: "~/.codex/config.toml",
    snippet: (mcpEndpoint) =>
      `[mcp_servers.connectai]
url = "${mcpEndpoint}"`,
  },
];
