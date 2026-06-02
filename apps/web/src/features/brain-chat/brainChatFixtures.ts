export type BrainChatSource = {
  id: string;
  label: string;
  provider: 'Gmail' | 'Calendar' | 'Slack' | 'Granola' | 'Brain';
  detail: string;
  freshness: string;
  stale?: boolean;
};

export type BrainChatAction = {
  id: string;
  label: string;
  detail: string;
  kind: 'draft' | 'review' | 'search' | 'calendar' | 'signal';
};

export type BrainChatAnswer = {
  id: string;
  title: string;
  intent: 'cross-source' | 'history' | 'policy' | 'as-of' | 'changed' | 'semantic' | 'decline';
  answer: string;
  freshness: string;
  coverage: string;
  sources: BrainChatSource[];
  actions: BrainChatAction[];
  warning?: string;
};

export type BrainChatThread = {
  id: string;
  title: string;
  prompt: string;
  timestamp: string;
  answer: BrainChatAnswer;
};

const sharedSources: Record<string, BrainChatSource> = {
  gmailInvestor: {
    id: 'gmail-investor',
    label: 'Dana at Sequoia thread',
    provider: 'Gmail',
    detail: 'Data room follow-up and May metrics request.',
    freshness: 'Sample sync: 4 min ago',
  },
  gmailLeads: {
    id: 'gmail-leads',
    label: 'Launch lead follow-ups',
    provider: 'Gmail',
    detail: 'Arcadia, Northstar, and Morrow Labs stalled after pricing and scheduling asks.',
    freshness: 'Sample sync: 4 min ago',
  },
  gmailAcme: {
    id: 'gmail-acme',
    label: 'Acme contract thread',
    provider: 'Gmail',
    detail: 'Acme asked for implementation timing, renewal terms, and support coverage.',
    freshness: 'Sample sync: 12 min ago',
  },
  gmailFrustration: {
    id: 'gmail-frustration',
    label: 'Delivery concern threads',
    provider: 'Gmail',
    detail: 'Two customers used urgent language around delivery timing and onboarding gaps.',
    freshness: 'Sample sync: 9 min ago',
  },
  calendarMaya: {
    id: 'calendar-maya',
    label: 'Maya 1:1 cadence',
    provider: 'Calendar',
    detail: 'Recurring founder check-in moved twice this week and is missing from Friday.',
    freshness: 'Sample sync: 4 min ago',
  },
  brainPolicy: {
    id: 'brain-policy',
    label: 'Discount policy',
    provider: 'Brain',
    detail: 'Annual discounts over 15 percent require founder approval.',
    freshness: 'Sample policy: confirmed today',
  },
  slackSales: {
    id: 'slack-sales',
    label: 'Sales channel',
    provider: 'Slack',
    detail: 'Launch lead discussion and buyer objections.',
    freshness: 'Sample state: session expired yesterday',
    stale: true,
  },
  granolaReview: {
    id: 'granola-review',
    label: 'April customer review',
    provider: 'Granola',
    detail: 'Transcript notes about onboarding, delivery concerns, and open commitments.',
    freshness: 'Sample sync: 18 min ago',
  },
};

export const brainChatAnswers: Record<string, BrainChatAnswer> = {
  changedThisWeek: {
    id: 'changed-this-week',
    title: 'What changed this week',
    intent: 'changed',
    answer:
      "Three things moved this week: Dana asked for refreshed raise materials twice, Maya's recurring check-in fell off Friday, and two launch leads went quiet after pricing questions. The highest-leverage move is to clear the investor reply first, then restore the Maya 1:1 before Friday.",
    freshness: 'Fixture answer, sample as of 2:14 PM',
    coverage: 'Sample coverage: Gmail, Calendar, Granola, and the approved Brain. Slack is stale.',
    sources: [
      sharedSources.gmailInvestor,
      sharedSources.calendarMaya,
      sharedSources.granolaReview,
      sharedSources.slackSales,
    ],
    actions: [
      {
        id: 'draft-investor-reply',
        label: 'Draft investor reply',
        detail: 'Prepare a short Gmail response with the refreshed data room link.',
        kind: 'draft',
      },
      {
        id: 'schedule-maya',
        label: 'Stage Maya hold draft',
        detail: 'Prepare a Friday calendar hold for review. Nothing is created.',
        kind: 'calendar',
      },
      {
        id: 'turn-into-signal',
        label: 'Stage Signal',
        detail: 'Stage the two highest-risk changes for owner review.',
        kind: 'signal',
      },
    ],
    warning: 'Slack is action-required, so newer Slack activity is excluded.',
  },
  quietLeads: {
    id: 'quiet-leads',
    title: 'Quiet launch leads',
    intent: 'semantic',
    answer:
      'Arcadia, Northstar, and Morrow Labs are the quiet launch leads. Arcadia asked for pricing and has not replied in four days. Northstar came through a warm intro and went silent after the first reply. Morrow Labs requested a Tuesday slot and never confirmed.',
    freshness: 'Fixture answer, sample as of 2:14 PM',
    coverage: 'Sample coverage: recent 30-day Gmail window plus approved lead summaries.',
    sources: [sharedSources.gmailLeads, sharedSources.slackSales],
    actions: [
      {
        id: 'batch-follow-ups',
        label: 'Draft 3 follow-ups',
        detail: 'Create one same-action batch with per-lead exclusions.',
        kind: 'draft',
      },
      {
        id: 'show-threads',
        label: 'Review source threads',
        detail: 'Inspect the cited lead threads in the answer panel.',
        kind: 'search',
      },
    ],
    warning: 'Slack context may be incomplete until the source is reconnected.',
  },
  discountPolicy: {
    id: 'discount-policy',
    title: 'Discount policy',
    intent: 'policy',
    answer:
      'The current discount policy is that annual discounts over 15 percent require founder approval. Standard annual discounts up to 15 percent can be offered when the customer commits to an annual term.',
    freshness: 'Fixture policy, sample confirmed today',
    coverage: 'Sample coverage: authoritative Brain policy, with supporting sales threads available.',
    sources: [sharedSources.brainPolicy],
    actions: [
      {
        id: 'copy-policy',
        label: 'Draft reply wording',
        detail: 'Prepare a short policy-safe wording for a pricing email.',
        kind: 'draft',
      },
      {
        id: 'review-policy',
        label: 'Review policy source',
        detail: 'Inspect the source and confirmation history before using it.',
        kind: 'review',
      },
    ],
  },
  mayaPrep: {
    id: 'maya-prep',
    title: 'Maya 1:1 prep',
    intent: 'history',
    answer:
      'Maya has asked to keep Friday reviews consistent, and the check-in moved twice this week. The useful prep is to cover hiring blockers, the April customer review follow-up, and whether the recurring time should move permanently.',
    freshness: 'Fixture answer, sample as of 2:14 PM',
    coverage: 'Sample coverage: Calendar and Granola are current. Gmail is a recent 30-day window.',
    sources: [sharedSources.calendarMaya, sharedSources.granolaReview],
    actions: [
      {
        id: 'create-prep-block',
        label: 'Draft prep block',
        detail: 'Prepare a 15-minute calendar prep block for review. Nothing is created.',
        kind: 'calendar',
      },
      {
        id: 'summarize-history',
        label: 'Summarize history',
        detail: 'Produce a shorter timeline for the meeting notes.',
        kind: 'review',
      },
    ],
  },
  investorStuck: {
    id: 'investor-stuck',
    title: 'Investor threads stuck',
    intent: 'cross-source',
    answer:
      'The stuck investor thread is Dana at Sequoia. She asked about the refreshed data room twice, and there is no later outbound reply in the connected Gmail window. Calendar also has a partner update block Thursday, so the reply should go before that meeting.',
    freshness: 'Fixture answer, sample as of 2:14 PM',
    coverage: 'Sample coverage: Gmail and Calendar are current. Full raise history uses summaries.',
    sources: [sharedSources.gmailInvestor, sharedSources.calendarMaya],
    actions: [
      {
        id: 'draft-dana-reply',
        label: 'Draft Dana reply',
        detail: 'Write the data room response and include the May metrics note.',
        kind: 'draft',
      },
      {
        id: 'find-raise-gaps',
        label: 'Search raise gaps',
        detail: 'Look for other investor threads waiting on founder action.',
        kind: 'search',
      },
    ],
  },
  acmeLatest: {
    id: 'acme-latest',
    title: 'Latest with Acme',
    intent: 'cross-source',
    answer:
      'Acme is waiting on implementation timing and support coverage. The last sample thread shows they are still interested, but the next useful move is a short reply that confirms rollout timing and offers a technical follow-up.',
    freshness: 'Fixture answer, sample as of 2:14 PM',
    coverage: 'Sample coverage: Gmail contract thread plus Brain account summary.',
    sources: [sharedSources.gmailAcme, sharedSources.brainPolicy],
    actions: [
      {
        id: 'draft-acme-reply',
        label: 'Draft Acme reply',
        detail: 'Prepare a response about rollout timing and support coverage.',
        kind: 'draft',
      },
      {
        id: 'review-acme-history',
        label: 'Review Acme history',
        detail: 'Open the sample account history inside this modal.',
        kind: 'review',
      },
    ],
  },
  frustratedCustomers: {
    id: 'frustrated-customers',
    title: 'Customer frustration threads',
    intent: 'semantic',
    answer:
      'The sample brain finds two delivery concern threads and one onboarding gap. The pattern is not churn yet, but the language is urgent enough to review before the next customer update.',
    freshness: 'Fixture answer, sample as of 2:14 PM',
    coverage: 'Sample coverage: recent Gmail window and Granola customer review.',
    sources: [sharedSources.gmailFrustration, sharedSources.granolaReview],
    actions: [
      {
        id: 'summarize-frustration',
        label: 'Summarize concerns',
        detail: 'Prepare a short brief of the customer concerns for review.',
        kind: 'review',
      },
      {
        id: 'stage-customer-signal',
        label: 'Stage customer Signal',
        detail: 'Stage the delivery concern pattern as a read-only Signal.',
        kind: 'signal',
      },
    ],
  },
  coverageDecline: {
    id: 'coverage-decline',
    title: 'Coverage limited',
    intent: 'decline',
    answer:
      'I cannot reconstruct that far back from the current mock brain. The prototype only has recent-window fixtures, so it should decline instead of pretending to know the answer.',
    freshness: 'No grounded fixture answer',
    coverage: 'The requested period is outside the mocked coverage window.',
    sources: [],
    actions: [
      {
        id: 'ask-recent-window',
        label: 'Ask recent window',
        detail: 'Reframe the question around this week or the last 30 days.',
        kind: 'search',
      },
    ],
    warning: 'Coverage-limited answer.',
  },
  noGroundingDecline: {
    id: 'no-grounding-decline',
    title: 'No grounded fixture',
    intent: 'decline',
    answer:
      'I do not have a grounded fixture for that question. This prototype should decline rather than return a confident unrelated answer.',
    freshness: 'No grounded fixture answer',
    coverage: 'Try Acme, Maya, investor threads, quiet leads, discount policy, or customer frustration.',
    sources: [],
    actions: [
      {
        id: 'try-suggested-query',
        label: 'Try suggested query',
        detail: 'Ask one of the fixture-backed example questions.',
        kind: 'search',
      },
    ],
    warning: 'No matching fixture.',
  },
};

export const brainChatThreads: BrainChatThread[] = [
  {
    id: 'thread-changed',
    title: 'What changed this week?',
    prompt: 'What changed this week?',
    timestamp: 'Today',
    answer: brainChatAnswers.changedThisWeek,
  },
  {
    id: 'thread-leads',
    title: 'Which leads have gone quiet?',
    prompt: 'Which leads have gone quiet?',
    timestamp: 'Yesterday',
    answer: brainChatAnswers.quietLeads,
  },
  {
    id: 'thread-policy',
    title: 'What is our discount policy?',
    prompt: 'What is our discount policy?',
    timestamp: 'Mon',
    answer: brainChatAnswers.discountPolicy,
  },
  {
    id: 'thread-maya',
    title: 'Prep me for Maya 1:1',
    prompt: 'Prep me for Maya 1:1.',
    timestamp: 'Fri',
    answer: brainChatAnswers.mayaPrep,
  },
  {
    id: 'thread-investors',
    title: 'Where are investor threads stuck?',
    prompt: 'Where are investor threads stuck?',
    timestamp: 'Thu',
    answer: brainChatAnswers.investorStuck,
  },
];

export function selectBrainChatAnswer(prompt: string): BrainChatAnswer {
  const normalizedPrompt = prompt.toLowerCase();

  if (
    normalizedPrompt.includes('three months') ||
    normalizedPrompt.includes('last year') ||
    normalizedPrompt.includes('january') ||
    normalizedPrompt.includes('as of')
  ) {
    return brainChatAnswers.coverageDecline;
  }

  if (normalizedPrompt.includes('acme') || normalizedPrompt.includes('latest')) {
    return brainChatAnswers.acmeLatest;
  }

  if (
    normalizedPrompt.includes('frustrated') ||
    normalizedPrompt.includes('complained') ||
    normalizedPrompt.includes('complaint') ||
    normalizedPrompt.includes('churn') ||
    normalizedPrompt.includes('delivery')
  ) {
    return brainChatAnswers.frustratedCustomers;
  }

  if (normalizedPrompt.includes('discount') || normalizedPrompt.includes('policy')) {
    return brainChatAnswers.discountPolicy;
  }

  if (
    normalizedPrompt.includes('lead') ||
    normalizedPrompt.includes('quiet') ||
    normalizedPrompt.includes('stale')
  ) {
    return brainChatAnswers.quietLeads;
  }

  if (normalizedPrompt.includes('maya') || normalizedPrompt.includes('prep')) {
    return brainChatAnswers.mayaPrep;
  }

  if (
    normalizedPrompt.includes('investor') ||
    normalizedPrompt.includes('dana') ||
    normalizedPrompt.includes('raise')
  ) {
    return brainChatAnswers.investorStuck;
  }

  if (normalizedPrompt.includes('changed') || normalizedPrompt.includes('this week')) {
    return brainChatAnswers.changedThisWeek;
  }

  return brainChatAnswers.noGroundingDecline;
}
