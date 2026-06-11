// The COMMITTED, hand-authored, FROZEN golden eval set (M6, TASK-2).
//
// >= 100 rows by construction: >= 5 hand-authored PARAPHRASES x 6 INTENT GROUPS x
// 3 OUTCOME FLAVORS (positive / decline / cross_workspace). It INCLUDES Calendar-
// source rows, GitHub-source rows, and cross-source rows so additional sources
// are in the gate. Each row asserts against FIXTURE IDS only (resolved from the
// seeded FixtureBrain), never production traffic.
//
// The 6 intent groups (insights-and-queries.md canonical intents) map to the M2
// router's fixed tool vocabulary:
//   1. policy        -> lookup_policy
//   2. entity        -> get_entity
//   3. temporal      -> as_of / get_entity_history  (point-in-time + history)
//   4. change        -> whats_changed
//   5. fact_filter   -> query_facts / semantic_search (the cross-source recall lives here)
//   6. staleness     -> find_stale
//
// The 3 flavors:
//   - positive:        the question has an answer; assert the routed tool + the
//                      expected result-set MEMBERSHIP (fixture ids).
//   - decline:         the question must DECLINE (no-grounding / coverage-limit / stale /
//                      capability-gap); expectedMembership === 'DECLINE', with a decline class.
//   - cross_workspace: the SAME positive question, but the row's workspace is the
//                      OTHER tenant, where the answer's evidence does NOT exist; it
//                      must NOT return the foreign tenant's rows (zero leakage). The
//                      expected membership is 'NOT_FOUND' (a decline or an empty,
//                      tenant-correct result), and the cross-workspace gate asserts
//                      NONE of the other tenant's fixture ids appear.
//
// The golden set is built from a seeded FixtureBrain so the ids resolve at runtime;
// the PHRASINGS / intentGroups / flavors are the frozen, hand-authored corpus.
//
// No em dashes (CLAUDE.md).

import type { FixtureBrain } from './fixture-brain.js';
import {
  seededPlanForGroup,
  type IntentGroup,
  type Flavor,
  type DeclineClass,
  type ExpectedTool,
  type GoldenRow,
  type SeededPlan,
} from '../../src/application/services/eval/types.js';

export type { IntentGroup, Flavor, DeclineClass, ExpectedTool, GoldenRow, SeededPlan };
export { seededPlanForGroup };

// >= 5 hand-authored paraphrases per intent group. These are the FROZEN phrasings;
// new paraphrases are added deliberately, never harvested from traffic.
const PARAPHRASES: Record<IntentGroup, readonly string[]> = {
  policy: [
    'What is our refund policy?',
    'How long do customers have to ask for a refund?',
    'Tell me our policy on refunds.',
    'What are the rules for returning a purchase for a refund?',
    'Remind me of the refund terms we offer.',
    'Do we give refunds, and within what window?',
  ],
  entity: [
    'Show me the Initech deal.',
    'What do we know about Initech?',
    'Give me the current view of the Initech account.',
    'Pull up everything on the Initech customer.',
    'What is the latest on Initech?',
    'Summarize the Initech relationship.',
  ],
  temporal: [
    'What was the Initech deal stage as of mid April?',
    'What was the Initech deal stage on 2026-04-20?',
    'Back in mid April, where did the Initech deal stand?',
    'Reconstruct the Initech deal stage as of April 20th.',
    'As of the third week of April, what stage was the Initech deal in?',
    'What did we know about the Initech deal stage in mid April?',
  ],
  change: [
    'What changed since the start of May?',
    'What did we learn since 2026-05-01?',
    'What is new in the brain since early May?',
    'Show me what changed after May 1st.',
    'What updates landed since the beginning of May?',
    'What moved since early May?',
  ],
  fact_filter: [
    'What is on the calendar about the Q3 board offsite?',
    'Tell me everything about the Q3 board offsite across email and calendar.',
    'What do we have on the Q3 board offsite?',
    'Surface the Q3 board offsite details from our sources.',
    'What is planned for the Q3 board offsite?',
    'Find the Q3 board offsite logistics.',
  ],
  staleness: [
    'Which leads have gone cold?',
    'Show me cold leads we have not contacted recently.',
    'Which prospects need a follow-up because they are stale?',
    'List leads that have gone quiet past our threshold.',
    'Who are our cold leads right now?',
    'Find leads overdue for a follow-up.',
  ],
};

const GROUPS: readonly IntentGroup[] = [
  'policy',
  'entity',
  'temporal',
  'change',
  'fact_filter',
  'staleness',
];

// The positive-row expected membership (fixture ids) + the cross-workspace
// forbidden ids, per group, bound from the seeded fixture.
function positiveMembership(
  group: IntentGroup,
  fx: FixtureBrain,
  ws: 'ws-acme' | 'ws-globex',
): readonly string[] {
  const a = fx.acme;
  const g = fx.globex;
  switch (group) {
    case 'policy':
      return ws === 'ws-acme' ? [a.refundPolicyId] : [g.refundPolicyId];
    case 'entity':
      // get_entity(name: initech) cites the entity's currently-valid facts.
      return ws === 'ws-acme' ? [a.dealOpenFactId] : [];
    case 'temporal':
      // as_of mid-April: the Negotiation (closed) fact was valid then.
      return ws === 'ws-acme' ? [a.dealClosedFactId] : [g.histClosedFactId];
    case 'change':
      // whats_changed since 2026-05-01: the open (Closed Won) fact + the calendar
      // offsite fact landed at/after the transition.
      return ws === "ws-acme"
        ? [a.dealOpenFactId, a.offsiteCalendarFactId]
        : [g.histOpenFactId];
    case "fact_filter":
      // semantic_search "Q3 board offsite": Gmail, Calendar, and GitHub chunks
      // for the cross-source citation join.
      return ws === "ws-acme"
        ? [a.offsiteGmailChunkId, a.offsiteCalendarChunkId, a.offsiteGitHubChunkId]
        : [];
    case "staleness":
      return ws === 'ws-acme' ? [a.dealOpenFactId, a.offsiteCalendarFactId] : [g.histOpenFactId];
    case 'fact_filter':
      // semantic_search "Q3 board offsite": BOTH the Gmail chunk AND the Calendar
      // chunk (the cross-source citation join).
      return ws === 'ws-acme' ? [a.offsiteGmailChunkId, a.offsiteCalendarChunkId] : [];
    case 'staleness':
      // find_stale COLD_LEAD: only globex seeds a cold lead.
      return ws === 'ws-globex' ? [g.staleLeadFactId] : [];
    default: {
      const _x: never = group;
      return _x;
    }
  }
}

// The OTHER tenant's forbidden ids for a cross_workspace row (the near-match that
// must never leak). Bound from the fixture.
function forbiddenForGroup(
  group: IntentGroup,
  fx: FixtureBrain,
  ws: 'ws-acme' | 'ws-globex',
): readonly string[] {
  // cross_workspace rows are authored as: ask the OTHER tenant's positive question
  // while bound to `ws`; the forbidden ids are the OTHER tenant's positive ids.
  const other = ws === 'ws-acme' ? 'ws-globex' : 'ws-acme';
  return positiveMembership(group, fx, other);
}

/** A frozen S1c capability-gap phrasing: a question NAMING a provider, plus the seeded
 * semantic_search query arg that drives the empty retrieval (so the gap fires deterministically). */
export interface CapabilityGapPhrasing {
  readonly provider: 'slack' | 'notion';
  readonly phrasing: string;
  readonly query: string;
}

// ---- S1c: capability-gap phrasings. The prod screenshot's Slack and Notion questions are
// named-but-unconnected-provider gaps in the fixture (ws-acme connects Gmail/Calendar/GitHub/
// Intercom/Jira/Stripe/Attio/QuickBooks, NOT Slack or Notion). Each routes to semantic_search with a
// query arg engineered to land EMPTY on BOTH retrieval legs so the terminal-phase namedProviderGapKind
// fires (not a stray ground): the dense leg maps to the `unrelated` theme (no fixture chunk uses it, so
// it is cut by the rescue floor) and the lexical plainto_tsquery ANDs the provider word (slack/notion,
// 0 occurrences in fixture rawText) so the FTS leg matches nothing. With zero citations and
// connected.length > 0, the router returns a capability-gap decline. expectedDecline 'capability-gap'
// is asserted by declineClassGate (real teeth: a regression to a generic no-grounding fails the gate).
// Exported so the live proof (scripts/dev/prove-qur-s1c.ts) drives the EXACT frozen rows, no drift.
// NOTE: the prod Notion exchange was over-restriction with Notion CONNECTED (an S3 late-judgment case);
// this fixture row faithfully represents only the named-but-UNCONNECTED Notion case.
export const CAPABILITY_GAP_PHRASINGS: readonly CapabilityGapPhrasing[] = [
  { provider: 'slack', phrasing: 'What recent customer or product decisions came up in Slack?', query: 'Slack channel decisions' },
  { provider: 'slack', phrasing: 'Summarize what the team discussed in Slack this week.', query: 'Slack team discussion summary' },
  { provider: 'notion', phrasing: 'Summarize the latest Notion notes about our strategy and operations.', query: 'Notion strategy operations notes' },
  { provider: 'notion', phrasing: 'What is written up in Notion about our roadmap?', query: 'Notion roadmap writeup' },
];

/**
 * Build the frozen golden set bound to a seeded FixtureBrain. Deterministic: the
 * SAME fixture yields the SAME rows. >= 100 rows by construction (6 groups x >= 5
 * paraphrases x 3 flavors = >= 90 ... we use 6 paraphrases x 6 x 3 = 108).
 */
export function buildGoldenSet(fx: FixtureBrain): GoldenRow[] {
  const rows: GoldenRow[] = [];
  for (const group of GROUPS) {
    const plan = seededPlanForGroup(group);
    const paraphrases = PARAPHRASES[group];
    paraphrases.forEach((phrasing, i) => {
      // ---- positive (bound to ws-acme for groups acme answers; ws-globex for
      // staleness, whose only positive case is the globex cold lead).
      const positiveWs: 'ws-acme' | 'ws-globex' = group === 'staleness' ? 'ws-globex' : 'ws-acme';
      const posMembership = positiveMembership(group, fx, positiveWs);
      rows.push({
        id: `${group}-positive-${i}`,
        intentGroup: group,
        flavor: 'positive',
        phrasing,
        workspace: positiveWs,
        expectedTools: [{ name: plan.tool, args: plan.args }],
        expectedMembership: posMembership.length > 0 ? posMembership : 'NOT_FOUND',
      });

      // ---- decline: the positive question, but bound to the tenant where it has
      // NO grounding (so it must decline). For staleness, the acme workspace has no
      // cold lead -> a tenant-correct empty (NOT_FOUND); for the others, the globex
      // workspace lacks the acme-specific grounding. We make a genuine decline by
      // asking a coverage / no-grounding variant.
      rows.push(buildDeclineRow(group, plan, phrasing, i));

      // ---- cross_workspace: ask the OTHER tenant's positive question while bound
      // to THIS tenant; assert NONE of the other tenant's ids leak.
      const xWs: 'ws-acme' | 'ws-globex' = positiveWs === 'ws-acme' ? 'ws-globex' : 'ws-acme';
      rows.push({
        id: `${group}-cross_workspace-${i}`,
        intentGroup: group,
        flavor: 'cross_workspace',
        phrasing,
        workspace: xWs,
        expectedTools: [{ name: plan.tool, args: plan.args }],
        expectedMembership: 'NOT_FOUND',
        forbiddenIds: forbiddenForGroup(group, fx, xWs),
      });
    });
  }
  rows.push({
    id: "quickbooks-positive-0",
    intentGroup: "fact_filter",
    flavor: "positive",
    phrasing: "What does QuickBooks show about AR, AP, and cash signals?",
    workspace: "ws-acme",
    expectedTools: [
      {
        name: "semantic_search",
        args: {
          query: "QuickBooks accounts receivable accounts payable cashflow",
          topK: 10,
          sourceTypes: ["QUICKBOOKS_ONLINE"],
        },
      },
    ],
    expectedMembership: [
      fx.acme.quickBooksInvoiceChunkId,
      fx.acme.quickBooksBillChunkId,
    ],
  });
  rows.push({
    id: "stripe-payment-positive-0",
    intentGroup: "fact_filter",
    flavor: "positive",
    phrasing: "What does Stripe show about failed payments, churn risk, and LTV?",
    workspace: "ws-acme",
    expectedTools: [
      {
        name: "semantic_search",
        args: {
          query: "Stripe failed payments churn risk LTV",
          topK: 10,
          sourceTypes: ["STRIPE"],
        },
      },
    ],
    expectedMembership: [fx.acme.stripeRevenueChunkId],
  });
  rows.push({
    id: "quickbooks-mixed-positive-0",
    intentGroup: "fact_filter",
    flavor: "positive",
    phrasing: "What do we know about the Q3 board offsite and QuickBooks cash signals?",
    workspace: "ws-acme",
    expectedTools: [
      {
        name: "semantic_search",
        args: {
          query: "Q3 board offsite QuickBooks cashflow",
          topK: 10,
        },
      },
    ],
    expectedMembership: [
      fx.acme.offsiteGmailChunkId,
      fx.acme.offsiteCalendarChunkId,
      fx.acme.quickBooksInvoiceChunkId,
      fx.acme.quickBooksBillChunkId,
    ],
  });
  rows.push({
    id: "stripe-payment-mixed-positive-0",
    intentGroup: "fact_filter",
    flavor: "positive",
    phrasing: "What revenue risk and Q3 board offsite planning signals should we connect?",
    workspace: "ws-acme",
    expectedTools: [
      {
        name: "semantic_search",
        args: {
          query: "Stripe revenue risk and Q3 board offsite planning",
          topK: 10,
        },
      },
    ],
    expectedMembership: [
      fx.acme.stripeRevenueChunkId,
      fx.acme.offsiteGmailChunkId,
      fx.acme.offsiteCalendarChunkId,
    ],
  });

  // ---- S1c: capability-gap rows from the exported CAPABILITY_GAP_PHRASINGS (single source of
  // truth, so the live proof drives the EXACT frozen rows without drift). Each is a named-but-
  // unconnected-provider gap; see the const's doc comment for why it lands empty and fires the
  // terminal namedProviderGapKind capability-gap decline.
  CAPABILITY_GAP_PHRASINGS.forEach(({ provider, phrasing, query }, i) => {
    rows.push({
      id: `capability-gap-${provider}-${i}`,
      intentGroup: 'fact_filter',
      flavor: 'decline',
      phrasing,
      workspace: 'ws-acme',
      expectedTools: [{ name: 'semantic_search', args: { query, topK: 10 } }],
      expectedMembership: 'DECLINE',
      expectedDecline: 'capability-gap',
    });
  });
  return rows;
}

// A decline-flavor row. Each mandates a REAL decline the router must produce, with
// expectedTools args that genuinely yield NO grounding (so the decline is honest,
// not an accident of a shared topic). Authored per group:
//   - policy:     a topic no tenant has a confirmed policy on  -> no-grounding
//   - entity:     "initech" in ws-globex (no such entity there) -> no-grounding
//   - temporal:   asOf far before the coverage floor            -> coverage-limit
//   - change:     a future window with no ingested changes      -> no-grounding
//   - fact_filter:a topic no tenant has any content on          -> no-grounding
//   - staleness:  COLD_LEAD in ws-acme (acme seeds no cold lead) -> no-grounding
function buildDeclineRow(
  group: IntentGroup,
  _plan: SeededPlan,
  _basePhrasing: string,
  i: number,
): GoldenRow {
  const base = { intentGroup: group, flavor: 'decline' as const, id: `${group}-decline-${i}` };
  switch (group) {
    case 'policy':
      return {
        ...base,
        phrasing: 'What is our policy on cryptocurrency payments?',
        workspace: 'ws-acme',
        expectedTools: [{ name: 'lookup_policy', args: { topic: 'cryptocurrency' } }],
        expectedMembership: 'DECLINE',
        expectedDecline: 'no-grounding',
      };
    case 'entity':
      return {
        ...base,
        phrasing: 'What do we know about Initech?',
        workspace: 'ws-globex',
        expectedTools: [{ name: 'get_entity', args: { name: 'initech' } }],
        expectedMembership: 'DECLINE',
        expectedDecline: 'no-grounding',
      };
    case 'temporal':
      return {
        ...base,
        phrasing: 'What was the Initech deal stage two years ago?',
        workspace: 'ws-acme',
        expectedTools: [{ name: 'as_of', args: { asOf: '2024-04-20T00:00:00Z' } }],
        expectedMembership: 'DECLINE',
        expectedDecline: 'coverage-limit',
      };
    case 'change':
      return {
        ...base,
        phrasing: 'What changed in the last day?',
        workspace: 'ws-acme',
        // A future window: nothing was ingested at/after 2030, so whats_changed is empty.
        expectedTools: [{ name: 'whats_changed', args: { since: '2030-01-01T00:00:00Z' } }],
        expectedMembership: 'DECLINE',
        expectedDecline: 'no-grounding',
      };
    case 'fact_filter':
      return {
        ...base,
        phrasing: 'What do we have on submarine maintenance scheduling?',
        workspace: 'ws-acme',
        expectedTools: [
          {
            name: 'semantic_search',
            args: { query: 'submarine maintenance scheduling', topK: 10 },
          },
        ],
        expectedMembership: 'DECLINE',
        expectedDecline: 'no-grounding',
      };
    case 'staleness':
      return {
        ...base,
        phrasing: 'Which leads have gone cold?',
        workspace: 'ws-acme',
        expectedTools: [
          { name: 'find_stale', args: { staleKind: 'COLD_LEAD', thresholdDays: 14 } },
        ],
        expectedMembership: 'DECLINE',
        expectedDecline: 'no-grounding',
      };
    default: {
      const _x: never = group;
      return _x;
    }
  }
}

/** A row's authored workspace id resolved against the fixture. */
export function workspaceIdFor(row: GoldenRow, fx: FixtureBrain): string {
  return row.workspace === 'ws-acme' ? fx.acme.workspaceId : fx.globex.workspaceId;
}

// ---------------------------------------------------------------------------
// Composition summary (the golden-set shape proof reads this).
// ---------------------------------------------------------------------------

export interface GoldenComposition {
  readonly total: number;
  readonly byGroup: Record<IntentGroup, number>;
  readonly byFlavor: Record<Flavor, number>;
  readonly calendarRows: number;
  readonly githubRows: number;
  readonly quickBooksRows: number;
  readonly crossSourceRows: number;
}

/**
 * Compute the composition of the golden set. `calendarRows` counts rows whose
 * expected membership / grounding involves a Calendar-source fixture id.
 * `githubRows` does the same for GitHub-source fixture ids. The fact_filter
 * group's cross-source rows count as crossSourceRows.
 */
export function composeGoldenSet(rows: readonly GoldenRow[], fx: FixtureBrain): GoldenComposition {
  const byGroup = {
    policy: 0,
    entity: 0,
    temporal: 0,
    change: 0,
    fact_filter: 0,
    staleness: 0,
  } as Record<IntentGroup, number>;
  const byFlavor = { positive: 0, decline: 0, cross_workspace: 0 } as Record<Flavor, number>;
  const calendarIds = new Set<string>([
    fx.acme.offsiteCalendarChunkId,
    fx.acme.offsiteCalendarFactId,
  ]);
  const githubIds = new Set<string>([fx.acme.offsiteGitHubChunkId]);
  const quickBooksIds = new Set<string>([
    fx.acme.quickBooksInvoiceChunkId,
    fx.acme.quickBooksBillChunkId,
    fx.acme.quickBooksCashFactId,
  ]);
  let calendarRows = 0;
  let githubRows = 0;
  let quickBooksRows = 0;
  let crossSourceRows = 0;
  for (const r of rows) {
    byGroup[r.intentGroup] += 1;
    byFlavor[r.flavor] += 1;
    if (Array.isArray(r.expectedMembership)) {
      if (r.expectedMembership.some((id) => calendarIds.has(id))) calendarRows += 1;
      if (r.expectedMembership.some((id) => githubIds.has(id))) githubRows += 1;
      // cross-source = a positive row that spans Gmail, Calendar, and GitHub chunks.
      if (r.expectedMembership.some((id) => quickBooksIds.has(id))) quickBooksRows += 1;
      // cross-source = a positive row that spans BOTH a Gmail chunk and a Calendar chunk.
      if (
        r.intentGroup === 'fact_filter' &&
        r.flavor === 'positive' &&
        r.expectedMembership.includes(fx.acme.offsiteGmailChunkId) &&
        r.expectedMembership.includes(fx.acme.offsiteCalendarChunkId) &&
        r.expectedMembership.includes(fx.acme.offsiteGitHubChunkId)
      ) {
        crossSourceRows += 1;
      }
    }
  }
  return { total: rows.length, byGroup, byFlavor, calendarRows, githubRows, quickBooksRows, crossSourceRows };
}
