import { describe, expect, it } from "vitest";
import {
  actionDecisionSchema,
  answerEnvelopeSchema,
  brainFactSchema,
  brainUpdateProposalSchema,
  citationSchema,
  connectionSummarySchema,
  insightActionCardSchema,
  ledgerEntrySchema,
  liveWorkItemSchema,
  procedureVersionSchema,
  workspaceSummarySchema
} from "@cobrain/contracts";
import {
  allFixtures,
  mockActionDecision,
  mockAnswer,
  mockBrainFacts,
  mockBrainUpdateProposals,
  mockConnections,
  mockInsightCards,
  mockLedgerEntries,
  mockLiveWorkItems,
  mockProcedureVersions,
  mockWorkspaceSummary,
  safeCitations
} from "./index";

describe("CoBrain fixtures", () => {
  it("pass every shared contract", () => {
    expect(workspaceSummarySchema.safeParse(mockWorkspaceSummary).success).toBe(true);
    mockConnections.forEach((item) => {
      expect(connectionSummarySchema.safeParse(item).success).toBe(true);
    });
    expect(answerEnvelopeSchema.safeParse(mockAnswer).success).toBe(true);
    safeCitations.forEach((item) => {
      expect(citationSchema.safeParse(item).success).toBe(true);
    });
    mockInsightCards.forEach((item) => {
      expect(insightActionCardSchema.safeParse(item).success).toBe(true);
    });
    expect(actionDecisionSchema.safeParse(mockActionDecision).success).toBe(true);
    mockLedgerEntries.forEach((item) => {
      expect(ledgerEntrySchema.safeParse(item).success).toBe(true);
    });
    mockBrainFacts.forEach((item) => {
      expect(brainFactSchema.safeParse(item).success).toBe(true);
    });
    mockProcedureVersions.forEach((item) => {
      expect(procedureVersionSchema.safeParse(item).success).toBe(true);
    });
    mockBrainUpdateProposals.forEach((item) => {
      expect(brainUpdateProposalSchema.safeParse(item).success).toBe(true);
    });
    mockLiveWorkItems.forEach((item) => {
      expect(liveWorkItemSchema.safeParse(item).success).toBe(true);
    });
  });

  it("avoid durable raw private content canaries", () => {
    const serialized = JSON.stringify(allFixtures);
    const lower = serialized.toLowerCase();

    expect(serialized).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    expect(lower).not.toContain('"subject"');
    expect(lower).not.toContain('"snippet"');
    expect(lower).not.toContain('"rawbody"');
    expect(lower).not.toContain('"rawcontent"');
    expect(lower).not.toContain('"sender"');
    expect(lower).not.toContain('"recipient"');
    expect(lower).not.toContain('"participantname"');
    expect(lower).not.toContain('"providermessageid"');
    expect(lower).not.toContain('"threadid"');
    expect(lower).not.toContain('"calendareventid"');
    expect(lower).not.toContain('"token"');
    expect(lower).not.toContain('"secret"');
  });

  it("covers the Company Brain category set", () => {
    const categories = new Set(mockBrainFacts.map((fact) => fact.category));

    expect(categories).toEqual(new Set([
      "voice",
      "policies",
      "entities",
      "playbooks",
      "autonomy_permissions"
    ]));
  });

  it("covers the Command Center card type and section set", () => {
    const cardTypes = new Set(mockInsightCards.map((card) => card.cardType));
    const sections = new Set(mockInsightCards.map((card) => card.section));

    expect(cardTypes).toEqual(new Set([
      "email_reply",
      "calendar",
      "brain_update",
      "connection_recommendation",
      "browser_planned_action",
      "generic_insight"
    ]));
    expect(sections).toEqual(new Set([
      "needs_you_now",
      "proposed_actions",
      "learning",
      "awareness"
    ]));
    mockInsightCards.filter((card) => card.proposedAction).forEach((card) => {
      expect(card.proposedAction?.approvalRequired).toBe(true);
      expect(card.proposedAction?.executionMode).toBe("requires_owner_approval");
    });
  });
});
