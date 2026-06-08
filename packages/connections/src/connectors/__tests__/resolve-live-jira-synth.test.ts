// Focused test for the live JIRA synth adapter inside resolveLiveConnector (resolve-live-connector.ts,
// the JIRA branch). The sync loop injects a `{ text } => string` textSynthesize; the JIRA branch wraps
// it in a `{ rawText, facts, issueKey } => string` adapter (the connector's JiraSynthesize shape) that
// folds rawText + a few status-code-only fact tokens into the `text` field. That closure shipped with
// NO test. resolveLiveConnector itself needs Prisma + vault (buildJiraConnector), so we mock the
// factory to (a) capture the exact JiraSynthesize the adapter built, and (b) hand back a fixture-backed
// JiraConnector wired with that captured synthesize. We then prove:
//   1. the adapter forwards rawText into the injected textSynthesize input, and
//   2. driving a real read() through it keeps every NON-rawChunks field (derived/breadcrumb/
//      participantsHash) raw-free while rawChunks carries the raw (governed-raw invariant).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ok } from "@connectai/result";
import { JiraConnector, type JiraClient, type JiraIssueFacts, type JiraSynthesize } from "../jira-connector.js";

// Capture slot for the JiraSynthesize the resolve-live JIRA branch builds and passes to the factory.
let capturedSynthesize: JiraSynthesize | undefined;

const RAW_SUMMARY = "Checkout regression blocks beta launch";
const RAW_DESCRIPTION = "Dana Park wrote that card payments fail on the hosted checkout page.";
const RAW_COMMENT = "Evan Rao decided to freeze rollout until the gateway test passes.";
const EMAIL_A = "dana@acme.example";
const ACCOUNT_A = "5b10a2844c20165700aaa111";
const ACCOUNT_B = "5b10a2844c20165700bbb222";
const ISSUE_KEY = "ENG-42";
const ISSUE_ID = "cloud-123:10042";

const facts: JiraIssueFacts = {
  statusCategory: "IN_PROGRESS",
  priorityBand: "BLOCKER",
  blocker: true,
  sprintState: "ACTIVE",
  epicExternalId: "ENG-7",
  commentCount: 1,
  issueType: "BUG",
};

function fixtureClient(): JiraClient {
  return {
    async listIssues() {
      return ok({
        items: [
          {
            externalId: ISSUE_ID,
            issueKey: ISSUE_KEY,
            occurredAt: new Date("2026-06-03T15:30:00.000Z"),
            rawText: [RAW_SUMMARY, RAW_DESCRIPTION, RAW_COMMENT, EMAIL_A].join("\n"),
            participantHandles: [ACCOUNT_A, ACCOUNT_B],
            permalink: `https://acme.atlassian.net/browse/${ISSUE_KEY}`,
            facts,
          },
        ],
      });
    },
    async getMyself() {
      return ok("5b10a2844c20165700self00");
    },
  };
}

// Mock the live factory: capture the synthesize the adapter built, and return a fixture-backed
// connector wired with it so a real read() exercises the actual shipped closure end to end.
vi.mock("../jira/server.js", () => ({
  buildJiraConnector: vi.fn(async (a: { synthesize?: JiraSynthesize }) => {
    capturedSynthesize = a.synthesize;
    return ok({
      registry: { register() {} } as never,
      jira: new JiraConnector({ client: fixtureClient(), ...(a.synthesize ? { synthesize: a.synthesize } : {}) }),
    });
  }),
}));

// Imported after the mock is registered so the JIRA branch picks up the mocked factory.
const { resolveLiveConnector } = await import("../resolve-live-connector.js");

describe("resolveLiveConnector JIRA synth adapter (raw-safety)", () => {
  beforeEach(() => {
    capturedSynthesize = undefined;
  });

  it("forwards rawText into the injected textSynthesize input (and folds in status-code-only facts)", async () => {
    const seen: { text: string }[] = [];
    const textSynthesize = vi.fn(async (input: { text: string }) => {
      seen.push(input);
      // The compose step deliberately does NOT echo raw back; it returns a synthesized line.
      return "Synthesized: issue is a blocker in active sprint work.";
    });

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "a1",
      provider: "JIRA",
      synthesizers: { textSynthesize },
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.data.connectorId).toBe("jira");
    expect(resolved.data.readKind).toBe("issue.item");

    // The adapter the JIRA branch built was handed to the factory.
    expect(capturedSynthesize).toBeDefined();

    // Drive the captured adapter directly: it MUST forward rawText into the textSynthesize input.
    const out = await capturedSynthesize!({ issueKey: ISSUE_KEY, rawText: RAW_SUMMARY, facts });
    expect(textSynthesize).toHaveBeenCalledTimes(1);
    expect(out).toBe("Synthesized: issue is a blocker in active sprint work.");
    const forwarded = seen[0]!.text;
    expect(forwarded).toContain(RAW_SUMMARY); // raw is forwarded into compose input
    expect(forwarded).toContain(`issue=${ISSUE_KEY}`);
    expect(forwarded).toContain(`status=${facts.statusCategory}`);
    expect(forwarded).toContain(`priority=${facts.priorityBand}`);
    expect(forwarded).toContain(`blocker=${facts.blocker}`);
    expect(forwarded).toContain(`sprint=${facts.sprintState}`);
    expect(forwarded).toContain(`epic=${facts.epicExternalId}`);
  });

  it("keeps derived/breadcrumb/participantsHash raw-free while rawChunks carries the raw, end to end", async () => {
    // A realistic compose: synthesize over the forwarded text but emit only synthesized prose. The
    // governed-raw invariant must hold on the LakeRecord the wired connector returns.
    const textSynthesize = vi.fn(
      async (): Promise<string> => "Jira blocker recorded; rollout frozen until validation passes.",
    );

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "a1",
      provider: "JIRA",
      synthesizers: { textSynthesize },
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const read = await resolved.data.connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const record = read.data.records[0]!;

    // rawChunks carries the raw substrate (recoverable)...
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_SUMMARY);
    expect(reconstructed).toContain(RAW_COMMENT);

    // ...and EVERY non-rawChunks field (derived, breadcrumb, participantsHash) is raw-free.
    const serializedNonRaw = JSON.stringify(nonRaw);
    for (const raw of [RAW_SUMMARY, RAW_DESCRIPTION, RAW_COMMENT, EMAIL_A, ACCOUNT_A, ACCOUNT_B]) {
      expect(serializedNonRaw).not.toContain(raw);
    }
    expect(record.derived).toBe("Jira blocker recorded; rollout frozen until validation passes.");
    expect(record.breadcrumb.provider).toBe("JIRA");
    expect(record.breadcrumb.externalId).toBe(ISSUE_ID);
    expect(typeof record.participantsHash).toBe("string");
    expect(record.participantsHash).not.toContain(ACCOUNT_A);
  });
});
