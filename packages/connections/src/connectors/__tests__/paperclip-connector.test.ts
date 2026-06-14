// Paperclip connector contract test: the golden harness plus an offline fixture client. No network.
// The fixture's raw issue / comment / run / approval text + actor handles are listed in
// knownForbiddenStrings, so the harness proves synthesize-and-discard actually discarded them from the
// returned LakeRecords. Phase 2 (CON-82) adds the agent.run + agent.decision read kinds and the
// activity-graph participants (with the agent display-label carve-out).

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { PaperclipConnector, type PaperclipClient } from "../paperclip-connector.js";

// Raw values the connector consumes transiently. None may appear in any returned LakeRecord (except in
// the sanctioned rawChunks carrier, or as a display label on a participant edge for the carve-out).
const RAW_TITLE = "Phase 1: build the Paperclip connector";
const RAW_DESCRIPTION =
  "We need the productionized PAPERCLIP connector covering issues plus comments plus identities.";
const RAW_COMMENT = "Dana Park: I will own the cursor incrementality. Evan Rao: sounds good.";
const RAW_DOC_BODY = "Design revision: fold runs and approvals under the task as governed raw.";
const RAW_TEXT = `CON-78: ${RAW_TITLE}\n\nStatus: in_progress\n\n${RAW_DESCRIPTION}\n\n--- comment ---\n${RAW_COMMENT}\n\n--- document plan (rev 1) ---\n${RAW_DOC_BODY}`;
// Run + decision raw (the activity-detail snippets + approval payload). Governed raw, rawChunks only.
const RAW_RUN_DETAIL = "added a comment: Dana Park took the cursor work and shipped the spike.";
const RAW_RUN_TEXT = `Run run_1 on CON-78\n2026-06-13T12:00:00.000Z issue.comment_added: ${RAW_RUN_DETAIL}`;
const RAW_DECISION_TITLE = "Approve the governed-raw privacy flip";
const RAW_DECISION_NOTE = "The board accepts durable governed raw with one-tap purge.";
const RAW_DECISION_TEXT = `${RAW_DECISION_TITLE}\n\n${RAW_DECISION_NOTE}\n\nOutcome: approved`;
// Display names are forbidden in DERIVED but ALLOWED as a participant label (the carve-out).
const AGENT_LABEL = "DXEngineer";
const HANDLE_A = "agt_dana";
const HANDLE_B = "usr_evan";
const COMPANY_ID = "cmp_acme";
const ISSUE_ID = "iss_0001";

function fixtureClient(): PaperclipClient {
  return {
    async listTasks() {
      return ok({
        items: [
          {
            externalId: `${COMPANY_ID}:${ISSUE_ID}`,
            occurredAt: new Date("2026-06-13T12:00:00.000Z"),
            rawText: RAW_TEXT,
            participantHandles: [HANDLE_A, HANDLE_B],
            permalink: "https://paperclip.example/CON/issues/CON-78",
            identifier: "CON-78",
            status: "in_progress",
            actors: [
              { id: "agt_dx", role: "ORIGINATOR", label: AGENT_LABEL },
              { id: HANDLE_A, role: "PARTICIPANT" },
              { id: HANDLE_B, role: "PARTICIPANT" },
            ],
          },
        ],
        nextCursor: JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }),
      });
    },
    async listRuns() {
      return ok({
        items: [
          {
            externalId: `${COMPANY_ID}:run:run_1`,
            occurredAt: new Date("2026-06-13T12:00:00.000Z"),
            rawText: RAW_RUN_TEXT,
            summaryFacts: "Run on CON-78 (1 actions: issue.comment_added)",
            permalink: "https://paperclip.example/CON/agents/agt_dx/runs/run_1",
            actors: [{ id: "agt_dx", role: "ORIGINATOR", label: AGENT_LABEL }],
          },
        ],
        nextCursor: JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }),
      });
    },
    async listDecisions() {
      return ok({
        items: [
          {
            externalId: `${COMPANY_ID}:approval:apr_1`,
            occurredAt: new Date("2026-06-12T22:28:54.000Z"),
            rawText: RAW_DECISION_TEXT,
            summaryFacts: "Approval (request_board_approval) outcome: approved",
            permalink: "https://paperclip.example/CON/approvals/apr_1",
            actors: [
              { id: "usr_board", role: "ORIGINATOR" },
              { id: "agt_cto", role: "PARTICIPANT", label: "CTO" },
            ],
          },
        ],
        nextCursor: JSON.stringify({ v: 1, watermark: "2026-06-12T22:28:54.000Z" }),
      });
    },
    async ping() {
      return ok(COMPANY_ID);
    },
  };
}

// A synthesizer that emits a non-verbatim derived line (never echoes the raw issue / comment / run /
// approval text or the display names).
const synthesize = () => "An issue tracked the build of a connector and an owner took the cursor work.";

runConnectorContractTests({
  makeConnector: () => new PaperclipConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "paperclip", reads: ["issue.item", "agent.run", "agent.decision"], actions: [] },
  reads: [
    {
      name: "recent company issues with comments + document revisions",
      query: { kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [RAW_TITLE, RAW_DESCRIPTION, RAW_COMMENT, RAW_DOC_BODY, "Dana Park", "Evan Rao", HANDLE_A, HANDLE_B],
      minRecords: 1,
    },
    {
      name: "agent runs over the activity feed",
      query: { kind: "agent.run", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [RAW_RUN_DETAIL, "Dana Park"],
      minRecords: 1,
    },
    {
      name: "approval decisions",
      query: { kind: "agent.decision", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [RAW_DECISION_TITLE, RAW_DECISION_NOTE],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "actor email leaked into derived",
      records: [
        {
          connectorId: "paperclip",
          kind: "issue.item",
          derived: "Issue opened by dana@acme.example about the connector.",
          breadcrumb: {
            provider: "PAPERCLIP",
            externalId: `${COMPANY_ID}:${ISSUE_ID}`,
            permalink: "https://paperclip.example/CON/issues/CON-78",
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
    {
      name: "run detail leaked into derived (agent.run)",
      records: [
        {
          connectorId: "paperclip",
          kind: "agent.run",
          derived: `The run did: ${RAW_RUN_DETAIL}`,
          breadcrumb: { provider: "PAPERCLIP", externalId: `${COMPANY_ID}:run:run_1` },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      knownForbiddenStrings: [RAW_RUN_DETAIL],
      expectRule: "VERBATIM_LEAK",
    },
  ],
});

describe("PaperclipConnector.read (governed raw + activity graph)", () => {
  it("folds issue + comment + document-revision rawText onto rawChunks (recoverable) and NOWHERE else", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({ kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_COMMENT);
    expect(reconstructed).toContain(RAW_DOC_BODY); // document revision folded under the task

    // The raw comment / document body appears NOWHERE outside rawChunks (derived, breadcrumb, participants).
    expect(JSON.stringify(nonRaw)).not.toContain(RAW_COMMENT);
    expect(JSON.stringify(nonRaw)).not.toContain(RAW_DOC_BODY);
  });

  it("emits activity-graph participants with roles + the agent display-label carve-out, and the lint passes them", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({ kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    expect(record.participants).toBeDefined();
    const origin = record.participants!.find((p) => p.role === "ORIGINATOR");
    expect(origin).toBeDefined();
    expect(origin!.label).toBe(AGENT_LABEL); // display-label carve-out renders the agent's name
    expect(origin!.handle).toMatch(/^[a-f0-9]{64}$/); // handle stays an opaque digest, never the raw id
    // The lint PASSES a record whose participant label carries a display name (the sanctioned carve-out).
    const clean = lintLakeRecords([record], { knownForbiddenStrings: [AGENT_LABEL] });
    expect(clean).toHaveLength(0);
  });

  it("the lint still REDS a known raw value smuggled into a non-label participant field", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({ kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    // Smuggle a raw comment into a participant rawRoleTag (NOT the sanctioned label/personKey): must fire.
    const leaked = {
      ...record,
      participants: [{ ...record.participants![0]!, rawRoleTag: RAW_COMMENT }],
    };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_COMMENT] });
    expect(violations.some((v) => v.rule === "VERBATIM_LEAK" || v.rule === "FORBIDDEN_KEY")).toBe(true);
  });

  it("agent.run and agent.decision reads carry breadcrumbs + advance their own cursor", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const runs = await connector.read({ kind: "agent.run", workspaceId: "w1", providerAccountId: "a1" });
    expect(runs.ok).toBe(true);
    if (!runs.ok) return;
    expect(runs.data.records[0]!.kind).toBe("agent.run");
    expect(runs.data.records[0]!.breadcrumb.permalink).toContain("/runs/run_1");
    expect(runs.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }));

    const decisions = await connector.read({ kind: "agent.decision", workspaceId: "w1", providerAccountId: "a1" });
    expect(decisions.ok).toBe(true);
    if (!decisions.ok) return;
    expect(decisions.data.records[0]!.kind).toBe("agent.decision");
    expect(decisions.data.records[0]!.breadcrumb.permalink).toContain("/approvals/apr_1");
  });

  it("carries the advanced updatedAt watermark as nextCursor (issues)", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({ kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nextCursor).toBe(JSON.stringify({ v: 1, watermark: "2026-06-13T12:00:00.000Z" }));
  });

  it("read() and act() are read-only: act rejects every kind", async () => {
    const connector = new PaperclipConnector({ client: fixtureClient(), synthesize });
    const acted = await connector.act({
      kind: "email.send",
      workspaceId: "w1",
      providerAccountId: "a1",
      body: "x",
    });
    expect(acted.ok).toBe(false);
  });
});
