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
