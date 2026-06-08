// clientConfigs.test.ts
import { describe, it, expect } from "vitest";

import { MCP_URL, CLIENT_CONFIGS } from "@/features/connect/clientConfigs";

describe("clientConfigs", () => {
  it("derives MCP_URL from the api base url", () => {
    expect(MCP_URL).toBe("http://localhost:4000/mcp");
  });

  it("has the expected client lineup", () => {
    expect(CLIENT_CONFIGS.map((c) => c.id)).toEqual([
      "claude",
      "claude-code",
      "cursor",
      "vscode",
      "bridge",
    ]);
  });

  it("every OAuth client block is tokenless (no Bearer/header/token text)", () => {
    const forbidden = /bearer|--header|authorization|access token|\bAUTH\b/i;
    for (const cfg of CLIENT_CONFIGS) {
      const text = [cfg.snippet ?? "", ...(cfg.steps ?? [])].join("\n");
      expect(text, `client ${cfg.id} must be tokenless`).not.toMatch(forbidden);
    }
  });

  it("every client block references the live MCP URL", () => {
    for (const cfg of CLIENT_CONFIGS) {
      const text = [cfg.snippet ?? "", ...(cfg.steps ?? [])].join("\n");
      expect(text, `client ${cfg.id} must reference MCP_URL`).toContain(MCP_URL);
    }
  });
});
