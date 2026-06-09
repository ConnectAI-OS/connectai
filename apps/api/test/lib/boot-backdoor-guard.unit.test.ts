// Unit: buildServer FAILS FAST (throws at boot) when the dev-only connector-stub
// backdoor env var (COBRAIN_DEV_STUB_ACT) is set but this is NOT a recognized
// development environment. This guarantees the backdoor env can never silently
// ship to / run in production. (Auth has no dev backdoor: identity is always
// resolved via Firebase, so there is no COBRAIN_DEV_AUTH_SUBJECT to guard.)
//
// Hermetic: @connectai/database and @connectai/tool-bus are mocked so buildServer
// can be imported without a real DB or live tool registry. The guard runs as
// the very first statement in buildServer (before any prisma/tool-bus use), so
// the throw path never reaches the mocked internals.
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock @connectai/database: buildServer's import tree pulls the prisma singleton,
// the ledger port factory, several enums, and helpers at module load. Provide
// inert stubs so no DB is constructed and module evaluation succeeds.
vi.mock("@connectai/database", () => ({
  prisma: {},
  createDatabaseLedgerPort: () => ({}),
  appendLedgerEntry: async () => ({}),
  runWithWorkspace: (_ws: string, fn: () => void) => fn(),
  Prisma: {},
  ActionOutcome: { SUCCESS: "SUCCESS", FAILURE: "FAILURE" },
  BrainStatus: { PROPOSED: "PROPOSED", APPROVED: "APPROVED", REJECTED: "REJECTED" },
  // M2: the query-tool entity-type map imports DerivedEntityKind (a value) at
  // module load via buildServer's tree. Provide the enum stub so the import
  // resolves under this mock.
  DerivedEntityKind: {
    PERSON: "PERSON",
    CUSTOMER: "CUSTOMER",
    LEAD: "LEAD",
    INVOICE: "INVOICE",
    PROJECT: "PROJECT",
    OTHER: "OTHER",
  },
  // The query ROUTER (#159) imports EpisodeKind (a value) at module load to inject
  // the provider-agnostic kind vocabulary into the classifier prompt. buildServer's
  // tree pulls it, so the mock must export it or module evaluation fails.
  EpisodeKind: {
    EMAIL_THREAD: "EMAIL_THREAD",
    CHAT_THREAD: "CHAT_THREAD",
    MEETING_TRANSCRIPT: "MEETING_TRANSCRIPT",
    CALENDAR_EVENT: "CALENDAR_EVENT",
    DOCUMENT: "DOCUMENT",
    ISSUE_TRACKER_ITEM: "ISSUE_TRACKER_ITEM",
    CRM_RECORD: "CRM_RECORD",
    PAYMENT: "PAYMENT",
    SUPPORT_TICKET: "SUPPORT_TICKET",
  },
  EMBEDDING_DIM: 1024,
  ExternalProvider: { GOOGLE: "GOOGLE" },
  ProposedActionState: {
    PENDING: "PENDING",
    APPROVED: "APPROVED",
    EDITED: "EDITED",
    EXECUTED: "EXECUTED",
    REJECTED: "REJECTED",
  },
  ProviderAccountKind: { GMAIL: "GMAIL", CALENDAR: "CALENDAR" },
}));

// Partially mock @connectai/tool-bus: keep the real defineTool (used at module
// load by answer-question-tool) but make the boot-time registry mutations
// (registerAllTools / registerToolIfAbsent / setLedgerPort) no-ops so a repeated
// buildServer in this test does not touch a real ledger/registry.
vi.mock("@connectai/tool-bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@connectai/tool-bus")>();
  return {
    ...actual,
    registerAllTools: () => undefined,
    registerToolIfAbsent: () => undefined,
    setLedgerPort: () => undefined,
  };
});

import { buildServer } from "../../src/index.js";

const ENV_KEYS = ["NODE_ENV", "COBRAIN_DEV_STUB_ACT"] as const;

describe("buildServer boot fail-fast on dev backdoor env outside dev", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("THROWS when NODE_ENV=production and COBRAIN_DEV_STUB_ACT is set", () => {
    process.env["NODE_ENV"] = "production";
    process.env["COBRAIN_DEV_STUB_ACT"] = "1";
    expect(() => buildServer()).toThrow(/refusing to start/i);
    expect(() => buildServer()).toThrow(/COBRAIN_DEV_STUB_ACT/);
  });

  it("THROWS when NODE_ENV is UNKNOWN (e.g. 'staging') and a backdoor env is set", () => {
    process.env["NODE_ENV"] = "staging";
    process.env["COBRAIN_DEV_STUB_ACT"] = "1";
    expect(() => buildServer()).toThrow(/refusing to start/i);
  });

  it("THROWS when NODE_ENV is UNSET and a backdoor env is set (fail-closed)", () => {
    // NODE_ENV deleted in beforeEach.
    process.env["COBRAIN_DEV_STUB_ACT"] = "1";
    expect(() => buildServer()).toThrow(/refusing to start/i);
  });

  it("does NOT throw in production when NO backdoor env is set", () => {
    process.env["NODE_ENV"] = "production";
    expect(() => buildServer()).not.toThrow();
  });

  it("does NOT throw in development with the backdoor env set", () => {
    process.env["NODE_ENV"] = "development";
    process.env["COBRAIN_DEV_STUB_ACT"] = "1";
    expect(() => buildServer()).not.toThrow();
  });
});
