// Shared, app-agnostic MCP per-client setup registry (@connectai/ui). Single source
// of truth for the /connect per-client setup, consumed by BOTH apps/web (the OAuth
// hero /connect page) and apps/selfhost-console (the S8 true-one-click install).
//
// OAuth is the hero path, so EVERY template here is TOKENLESS: the client runs the
// OAuth browser dance itself (mcp-remote and native remote-MCP clients both do). A
// static token belongs ONLY in an Advanced PAT fallback, never here. apps/web's
// clientConfigs.test.ts enforces that invariant.
//
// The registry is template-driven: CLIENT_REGISTRY holds per-client TEMPLATES (pure
// functions of the mcp URL + a server name), and buildClientConfigs(mcpUrl, serverName)
// materializes them into ClientConfig rows for a given workspace. The materialized row
// carries BOTH the resolved presentation strings (steps / fileHint / snippet, what the
// stacked /connect blocks render) AND the install metadata the true-one-click install
// needs (transport, supportsOAuth, installMethod, and the command / deeplink builders).
//
// No em dashes (CLAUDE.md).

/** How the client talks to the MCP server. `http` is native remote MCP (Streamable
 * HTTP); `stdio-bridge` is a client that needs the mcp-remote stdio bridge. */
export type ClientTransport = 'http' | 'stdio-bridge';

/** How a one-click install hands the config to the client. `deeplink` opens a
 * client URL scheme, `command` runs a CLI line, `config` writes a config file. */
export type ClientInstallMethod = 'deeplink' | 'command' | 'config';

/**
 * A materialized per-client setup config for one workspace's mcp URL.
 *
 * Presentation fields (`steps`, `fileHint`, `snippet`) are what apps/web's stacked
 * /connect blocks render: the block renders off which are present (steps => an ordered
 * walkthrough, snippet => a copyable config/command, fileHint => where the snippet goes).
 *
 * Install fields (`transport`, `supportsOAuth`, `installMethod`, `command`, `deeplink`)
 * are what the true-one-click install (S8) drives off: they are TOKENLESS by construction.
 */
export type ClientConfig = {
  id: string;
  name: string;

  // Presentation (resolved strings; apps/web renders these unchanged).
  steps?: string[];
  fileHint?: string;
  snippet?: string;

  // Install metadata.
  transport?: ClientTransport;
  supportsOAuth: boolean;
  installMethod: ClientInstallMethod;

  // Install template builders (tokenless), parameterized by the mcp URL. Present only
  // for the install method that applies: `command` for a CLI line, `deeplink` for a
  // client URL scheme, `snippet` (above) for a config file. All are pre-resolved for
  // the row's own mcp URL, but re-exposed as functions so a caller can rebuild for a
  // different URL without re-running the whole builder.
  command?: (mcpUrl: string) => string;
  deeplink?: (mcpUrl: string) => string;
};

/**
 * A per-client TEMPLATE: pure functions of the mcp URL and a server name (label). The
 * builder runs these to produce a ClientConfig. Keeping these as functions (not baked
 * strings) is what makes the registry reusable across workspaces and across apps.
 */
export type ClientTemplate = {
  id: string;
  name: string;
  transport?: ClientTransport;
  supportsOAuth: boolean;
  installMethod: ClientInstallMethod;
  steps?: (mcpUrl: string, serverName: string) => string[];
  fileHint?: string;
  snippet?: (mcpUrl: string, serverName: string) => string;
  command?: (mcpUrl: string, serverName: string) => string;
  deeplink?: (mcpUrl: string, serverName: string) => string;
};

/**
 * base64url (RFC 4648 §5) without padding, the encoding Cursor's deeplink expects.
 * Self-contained (no Buffer, no btoa) so the registry compiles in any tsconfig (the
 * UI source is compiled by each host app's bundler, and apps/web's tsconfig has no
 * node types). UTF-8 encodes first, then base64-encodes the bytes.
 */
const B64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) {
      out += B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    }
    if (i + 2 < bytes.length) {
      out += B64_ALPHABET[b2 & 0x3f];
    }
  }
  return out;
}

/**
 * The per-client templates. TOKENLESS by construction: no Bearer, header, Authorization,
 * access token, or AUTH text appears in any produced string (apps/web's test asserts this).
 * OAuth is the hero path, so supportsOAuth is true for every client.
 */
export const CLIENT_REGISTRY: ClientTemplate[] = [
  {
    id: 'claude',
    name: 'Claude (Desktop or claude.ai)',
    transport: 'http',
    supportsOAuth: true,
    installMethod: 'config',
    steps: (mcpUrl) => [
      'Open Settings, then Connectors.',
      'Click Add custom connector.',
      `Paste ${mcpUrl} and click Add.`,
      'Click the connector to Connect. Sign in to ConnectAI and approve read-only access.',
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code (CLI)',
    transport: 'http',
    supportsOAuth: true,
    installMethod: 'command',
    command: (mcpUrl, serverName) =>
      `claude mcp add --transport http ${serverName} ${mcpUrl}`,
    snippet: (mcpUrl, serverName) =>
      `claude mcp add --transport http ${serverName} ${mcpUrl}`,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    transport: 'http',
    supportsOAuth: true,
    installMethod: 'deeplink',
    fileHint: '~/.cursor/mcp.json',
    snippet: (mcpUrl, serverName) => `{
  "mcpServers": {
    "${serverName}": {
      "url": "${mcpUrl}"
    }
  }
}`,
    deeplink: (mcpUrl, serverName) =>
      `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(
        serverName,
      )}&config=${base64url(JSON.stringify({ url: mcpUrl }))}`,
  },
  {
    id: 'vscode',
    name: 'VS Code',
    transport: 'http',
    supportsOAuth: true,
    installMethod: 'deeplink',
    fileHint: '.vscode/mcp.json',
    snippet: (mcpUrl, serverName) => `{
  "servers": {
    "${serverName}": {
      "type": "http",
      "url": "${mcpUrl}"
    }
  }
}`,
    deeplink: (mcpUrl, serverName) =>
      `vscode:mcp/install?${encodeURIComponent(
        JSON.stringify({ name: serverName, url: mcpUrl }),
      )}`,
  },
  {
    id: 'bridge',
    name: 'Any other client (mcp-remote bridge)',
    transport: 'stdio-bridge',
    supportsOAuth: true,
    installMethod: 'config',
    snippet: (mcpUrl, serverName) => `{
  "mcpServers": {
    "${serverName}": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${mcpUrl}"]
    }
  }
}`,
  },
];

/**
 * Materialize the registry for one workspace's mcp URL. `serverName` is the MCP server
 * label written into snippets / deeplinks / commands (default "connectai"; apps/web
 * passes "connectai-bank" to preserve its exact, test-asserted strings).
 *
 * The returned rows carry resolved presentation strings (so a presentational consumer
 * renders them directly) AND the install builders re-bound to this mcp URL.
 */
export function buildClientConfigs(
  mcpUrl: string,
  serverName = 'connectai',
): ClientConfig[] {
  return CLIENT_REGISTRY.map((t) => {
    const cfg: ClientConfig = {
      id: t.id,
      name: t.name,
      transport: t.transport,
      supportsOAuth: t.supportsOAuth,
      installMethod: t.installMethod,
    };
    if (t.steps) cfg.steps = t.steps(mcpUrl, serverName);
    if (t.fileHint) cfg.fileHint = t.fileHint;
    if (t.snippet) cfg.snippet = t.snippet(mcpUrl, serverName);
    if (t.command) cfg.command = (url: string) => t.command!(url, serverName);
    if (t.deeplink) cfg.deeplink = (url: string) => t.deeplink!(url, serverName);
    return cfg;
  });
}
