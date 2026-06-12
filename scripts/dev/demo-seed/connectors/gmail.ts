// The Gmail demo-connector seed: wires the REAL GmailConnector against the provider mock server so the
// emitted LakeRecords (and their rawChunks) are genuinely connector-parsed from canned payloads, not
// hand-built. It reuses the canonical buildGmailTransports (the same builder server-connectors.ts uses
// in production) with a mock token repository in place of the vault. The provider base URL is supplied
// to that builder via GMAIL_API_URL, which the orchestrator (run.ts) sets once for the whole run to
// point at the mock server. No em dashes (CLAUDE.md).
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { ok, type AppResult } from "@connectai/result";
import { GmailConnector } from "@connectai/connections";
import { buildGmailTransports } from "../../../../packages/connections/src/connectors/server-connectors.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const gmailFixtures = require(join(__dirname, "..", "..", "..", "test", "mock-fixtures", "gmail.js")) as {
  ACCOUNT_EMAIL: string;
};
const ACCOUNT_EMAIL = gmailFixtures.ACCOUNT_EMAIL;

// Only the token source is mocked (no vault); the transports are real and hit GMAIL_API_URL.
function mockGmailRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(ACCOUNT_EMAIL),
  };
}

export const gmailSeed: DemoConnectorSeed = {
  connectorKey: "gmail",
  provider: "GMAIL",
  async read({ workspaceId, providerAccountId }) {
    const connector = new GmailConnector({
      repository: mockGmailRepository(),
      ...buildGmailTransports(fetch),
    });
    const result = await connector.read({ kind: "email.thread", workspaceId, providerAccountId });
    if (!result.ok) {
      throw new Error(`gmail read failed: ${JSON.stringify(result.error)}`);
    }
    return result.data.records as readonly LakeRecord[];
  },
};
