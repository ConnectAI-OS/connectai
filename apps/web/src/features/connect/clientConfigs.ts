// Per-client /connect setup for apps/web. The registry itself now lives in the shared
// @connectai/ui package (buildClientConfigs / CLIENT_REGISTRY), so apps/web and the
// self-host console build off ONE source. This file is the apps/web binding: it derives
// the workspace mcp URL and materializes the configs with the "connectai-bank" server
// name apps/web has always used.
//
// OAuth is the hero path, so every block is tokenless: the client runs the OAuth browser
// dance itself. A static token belongs ONLY in the Advanced PAT fallback
// (AdvancedTokens.tsx), never here. The tokenless invariant is enforced by
// clientConfigs.test.ts. No em dashes (CLAUDE.md).

import { buildClientConfigs, type ClientConfig } from "@connectai/ui";

import { apiBaseUrl } from "@/services/api";

export type { ClientConfig };

export const MCP_URL = `${apiBaseUrl}/mcp`;

export const CLIENT_CONFIGS: ClientConfig[] = buildClientConfigs(
  MCP_URL,
  "connectai-bank",
);
