// Unit: the golden-set SHAPE proof (M6, TASK-2). Asserts the FROZEN corpus is
// >= 100 rows, structured >= 5 paraphrases x 6 intent groups x 3 flavors, includes
// Calendar-source, GitHub-source, and cross-source rows, and asserts against
// fixture ids only. Pure (no DB): a synthetic fixture with stable string ids
// stands in for the seeded one.

import { describe, expect, it } from 'vitest';
import { buildGoldenSet, composeGoldenSet } from './golden-set.js';
import type { FixtureBrain } from './fixture-brain.js';

function syntheticFixture(): FixtureBrain {
  return {
    acme: {
      workspaceId: "ws-acme", gmailConnectionId: "g", calendarConnectionId: "c", githubConnectionId: "h",
      intercomConnectionId: "i", jiraConnectionId: "j", stripeConnectionId: "s", attioConnectionId: "a",
      shippingChunkId: "ACME_SHIP", offsiteGmailChunkId: "ACME_OFF_G", offsiteCalendarChunkId: "ACME_OFF_C",
      offsiteGitHubChunkId: "ACME_OFF_H", intercomTicketChunkId: "ACME_INTERCOM_TICKET",
      dealEntityId: "ACME_DEAL_E", dealClosedFactId: "ACME_DEAL_CLOSED", dealOpenFactId: "ACME_DEAL_OPEN",
      personEntityId: "ACME_PERSON", refundPolicyId: "ACME_POLICY", offsiteCalendarFactId: "ACME_OFF_FACT",
      quickBooksConnectionId: "qbo",
      quickBooksInvoiceChunkId: "ACME_QBO_INVOICE",
      quickBooksBillChunkId: "ACME_QBO_BILL",
      quickBooksCashFactId: "ACME_QBO_CASH_FACT",
      jiraBlockerChunkId: "ACME_JIRA_BLOCKER",
      jiraSprintChunkId: "ACME_JIRA_SPRINT",
      jiraBlockerFactId: "ACME_JIRA_BLOCKER_FACT",
      stripeRevenueChunkId: "ACME_STRIPE_REV",
      attioCrmChunkId: "ACME_ATTIO_CRM",
    },
    globex: {
      workspaceId: "ws-globex", gmailConnectionId: "g2", calendarConnectionId: "c2", githubConnectionId: "h2",
      intercomConnectionId: "i2", jiraConnectionId: "j2", stripeConnectionId: "s2", attioConnectionId: "a2",
      shippingChunkId: "GBX_SHIP", refundPolicyId: "GBX_POLICY", histEntityId: "GBX_HE",
      histClosedFactId: "GBX_HCLOSED", histOpenFactId: "GBX_HOPEN", edgeEntityId: "GBX_EDGE",
      edgeLinkedEntityId: "GBX_EDGE_L", staleLeadEntityId: "GBX_LEAD", staleLeadFactId: "GBX_LEAD_FACT",
    },
    dealTransitionAt: new Date('2026-05-01T00:00:00Z'),
    beforeTransition: new Date('2026-04-15T00:00:00Z'),
  };
}

describe('golden set shape (frozen corpus)', () => {
  const fx = syntheticFixture();
  const rows = buildGoldenSet(fx);
  const comp = composeGoldenSet(rows, fx);

  it('has >= 100 rows', () => {
    expect(comp.total).toBeGreaterThanOrEqual(100);
  });

  it('is structured 6 intent groups x >= 5 paraphrases x 3 flavors', () => {
    expect(Object.keys(comp.byGroup)).toHaveLength(6);
    for (const group of Object.keys(comp.byGroup) as Array<keyof typeof comp.byGroup>) {
      // 3 flavors x >= 5 paraphrases = >= 15 per group.
      expect(comp.byGroup[group]).toBeGreaterThanOrEqual(15);
    }
    expect(comp.byFlavor.positive).toBeGreaterThanOrEqual(30);
    expect(comp.byFlavor.decline).toBeGreaterThanOrEqual(30);
    expect(comp.byFlavor.cross_workspace).toBeGreaterThanOrEqual(30);
  });

  it("includes Calendar-source, GitHub-source, and cross-source rows", () => {
    expect(comp.calendarRows).toBeGreaterThan(0);
    expect(comp.githubRows).toBeGreaterThan(0);
    expect(comp.crossSourceRows).toBeGreaterThan(0);
  });

  it("includes QuickBooks mock fixture ids for query proof rows", () => {
    expect(fx.acme.quickBooksConnectionId).toBe("qbo");
    expect(fx.acme.quickBooksInvoiceChunkId).toBe("ACME_QBO_INVOICE");
    expect(fx.acme.quickBooksBillChunkId).toBe("ACME_QBO_BILL");
    expect(fx.acme.quickBooksCashFactId).toBe("ACME_QBO_CASH_FACT");
    expect(comp.quickBooksRows).toBeGreaterThan(0);
  });

  it("asserts against fixture ids only (every membership id is a known fixture id)", () => {
    const known = new Set<string>([
      ...Object.values(fx.acme).filter((v) => typeof v === 'string'),
      ...Object.values(fx.globex).filter((v) => typeof v === 'string'),
    ] as string[]);
    for (const r of rows) {
      if (Array.isArray(r.expectedMembership)) {
        for (const id of r.expectedMembership) expect(known.has(id)).toBe(true);
      }
      for (const id of r.forbiddenIds ?? []) expect(known.has(id)).toBe(true);
    }
  });

  it('every row binds a server-safe tool plan (no workspaceId / clock in args)', () => {
    for (const r of rows) {
      for (const t of r.expectedTools) {
        expect(Object.keys(t.args)).not.toContain('workspaceId');
        expect(Object.keys(t.args)).not.toContain('as_of');
        expect(Object.keys(t.args)).not.toContain('asOfClock');
      }
    }
  });

  it("includes capability-gap rows for named-but-unconnected providers (Slack, Notion)", () => {
    // S1c: the prod-screenshot Slack/Notion questions, as named-but-unconnected-provider gaps.
    const caps = rows.filter((r) => r.expectedDecline === "capability-gap");
    expect(caps.length).toBeGreaterThanOrEqual(4);
    for (const r of caps) {
      expect(r.flavor).toBe("decline");
      expect(r.expectedMembership).toBe("DECLINE");
      // ws-acme has connections but neither Slack nor Notion, so connected.length > 0 and the
      // named provider genuinely gaps.
      expect(r.workspace).toBe("ws-acme");
      expect(r.expectedTools[0]?.name).toBe("semantic_search");
      // The seeded query arg names the provider so the FTS plainto_tsquery AND fails (slack/notion
      // are absent from fixture rawText) and the dense leg maps to the unused `unrelated` theme.
      expect(String(r.expectedTools[0]?.args["query"]).toLowerCase()).toMatch(/slack|notion/);
    }
    expect(caps.some((r) => /slack/i.test(r.phrasing))).toBe(true);
    expect(caps.some((r) => /notion/i.test(r.phrasing))).toBe(true);
  });
});
