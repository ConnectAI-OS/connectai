// Unit (S3 / sec-1): buildServer FAILS FAST (throws at boot) when a self-host
// inference provider (COBRAIN_INFERENCE_PROVIDER=ollama|byo) is selected while
// COBRAIN_DEPLOYMENT_MODE is NOT selfhost. This is the belt-and-suspenders arm
// of the fail-closed inference guard: a half-configured self-host instance must
// crash loudly rather than silently boot in cloud mode with the guard DORMANT.
//
// Cloud / prod boot (no self-host inference signal) is UNAFFECTED.
//
// Hermetic: @connectai/database and @connectai/tool-bus are mocked so buildServer
// can be imported without a real DB or live tool registry. The guard runs as one
// of the first statements in buildServer (before any prisma/tool-bus use), so the
// throw path never reaches the mocked internals.
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@connectai/database", () => ({
  prisma: {},
  createDatabaseLedgerPort: () => ({}),
  appendLedgerEntry: async () => ({}),
  runWithWorkspace: (_ws: string, fn: () => void) => fn(),
  Prisma: {},
  ActionOutcome: { SUCCESS: "SUCCESS", FAILURE: "FAILURE" },
  BrainStatus: { PROPOSED: "PROPOSED", APPROVED: "APPROVED", REJECTED: "REJECTED" },
  DerivedEntityKind: {
    PERSON: "PERSON",
    CUSTOMER: "CUSTOMER",
    LEAD: "LEAD",
    INVOICE: "INVOICE",
    PROJECT: "PROJECT",
    OTHER: "OTHER",
  },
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

const ENV_KEYS = [
  "NODE_ENV",
  "COBRAIN_INFERENCE_PROVIDER",
  "COBRAIN_DEPLOYMENT_MODE",
] as const;

describe("buildServer boot fail-fast on incoherent self-host inference config", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    // A recognized environment so the dev-backdoor guard is not what fires here.
    process.env["NODE_ENV"] = "test";
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("THROWS when COBRAIN_INFERENCE_PROVIDER=ollama but COBRAIN_DEPLOYMENT_MODE is unset", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    expect(() => buildServer()).toThrow(/refusing to boot/i);
    expect(() => buildServer()).toThrow(/COBRAIN_DEPLOYMENT_MODE=selfhost/);
  });

  it("THROWS when COBRAIN_INFERENCE_PROVIDER=byo but COBRAIN_DEPLOYMENT_MODE is unset", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    expect(() => buildServer()).toThrow(/refusing to boot/i);
  });

  it("does NOT throw when ollama + COBRAIN_DEPLOYMENT_MODE=selfhost (guard armed)", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    expect(() => buildServer()).not.toThrow();
  });

  it("does NOT throw on the cloud/prod path (no self-host inference signal)", () => {
    // Neither var set -> the multi-tenant SaaS default. The guard is a no-op.
    expect(() => buildServer()).not.toThrow();
  });
});
