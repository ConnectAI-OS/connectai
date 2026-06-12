// The Gmail demo-connector seed: wires the REAL GmailConnector against the provider mock server so the
// emitted LakeRecords (and their rawChunks) are genuinely connector-parsed from canned payloads, not
// hand-built. The transports mirror server-connectors.ts buildGmailTransports() (not exported), with a
// mock token repository in place of the vault. The mock server is started for the read and stopped
// after, so the seed is self-contained. No em dashes (CLAUDE.md).
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { ok, type AppResult } from "@connectai/result";
import { GmailConnector } from "@connectai/connections";
import type { GmailSearchTransport } from "../../../../packages/connections/src/gmail/search.js";
import type { GmailThreadTransport } from "../../../../packages/connections/src/gmail/thread.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { startMockServer } from "../mock-server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const gmailFixtures = require(join(__dirname, "..", "..", "..", "test", "mock-fixtures", "gmail.js")) as {
  ACCOUNT_EMAIL: string;
};
const ACCOUNT_EMAIL = gmailFixtures.ACCOUNT_EMAIL;

function buildRealGmailTransports(): {
  searchTransport: GmailSearchTransport;
  threadTransport: GmailThreadTransport;
} {
  const apiBase = process.env["GMAIL_API_URL"] ?? "https://gmail.googleapis.com/gmail/v1";
  const fetchThread = async (input: { accessToken: string; threadId: string }) => {
    const response = await fetch(
      `${apiBase}/users/me/threads/${encodeURIComponent(input.threadId)}?format=full`,
      { headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" } },
    );
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  };

  const searchTransport: GmailSearchTransport = {
    async searchThreads(input) {
      const url = new URL(`${apiBase}/users/me/threads`);
      url.searchParams.set("q", input.query);
      const response = await fetch(url.toString(), {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    fetchThread,
    async listHistory(input) {
      const url = new URL(`${apiBase}/users/me/history`);
      url.searchParams.set("startHistoryId", input.startHistoryId);
      if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
      const response = await fetch(url.toString(), {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    async getProfileHistoryId(input) {
      const response = await fetch(`${apiBase}/users/me/profile`, {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
  };

  const threadTransport: GmailThreadTransport = {
    fetchThread,
    async markThreadRead() {
      return { ok: true, status: 200, data: null };
    },
  };

  return { searchTransport, threadTransport };
}

function mockGmailRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(ACCOUNT_EMAIL),
  };
}

export const gmailSeed: DemoConnectorSeed = {
  connectorKey: "gmail",
  provider: "GMAIL",
  connectorId: "gmail",
  async read({ workspaceId, providerAccountId }) {
    const server = await startMockServer();
    const prev = process.env["GMAIL_API_URL"];
    process.env["GMAIL_API_URL"] = `${server.baseUrl}/gmail/v1`;
    try {
      const connector = new GmailConnector({
        repository: mockGmailRepository(),
        ...buildRealGmailTransports(),
      });
      const result = await connector.read({ kind: "email.thread", workspaceId, providerAccountId });
      if (!result.ok) {
        throw new Error(`gmail read failed: ${JSON.stringify(result.error)}`);
      }
      return result.data.records as readonly LakeRecord[];
    } finally {
      if (prev === undefined) delete process.env["GMAIL_API_URL"];
      else process.env["GMAIL_API_URL"] = prev;
      server.stop();
    }
  },
};
