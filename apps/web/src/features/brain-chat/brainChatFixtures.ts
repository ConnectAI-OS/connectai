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
    freshness: 'Synced 4 min ago',
  },
  gmailLeads: {
    id: 'gmail-leads',
    label: 'Launch lead follow-ups',
    provider: 'Gmail',
    detail: 'Arcadia, Northstar, and Morrow Labs stalled after pricing and scheduling asks.',
    freshness: 'Synced 4 min ago',
  },
  calendarMaya: {
    id: 'calendar-maya',
    label: 'Maya 1:1 cadence',
    provider: 'Calendar',
    detail: 'Recurring founder check-in moved twice this week and is missing from Friday.',
    freshness: 'Synced 4 min ago',
  },
  brainPolicy: {
    id: 'brain-policy',
    label: 'Discount policy',
    provider: 'Brain',
    detail: 'Annual discounts over 15 percent require founder approval.',
    freshness: 'Confirmed today',
  },
  slackSales: {
    id: 'slack-sales',
    label: 'Sales channel',
    provider: 'Slack',
    detail: 'Launch lead discussion and buyer objections.',
    freshness: 'Session expired yesterday',
    stale: true,
  },
  granolaReview: {
    id: 'granola-review',
    label: 'April customer review',
    provider: 'Granola',
    detail: 'Transcript notes about onboarding, delivery concerns, and open commitments.',
    freshness: 'Synced 18 min ago',
  },
};

export const brainChatAnswers: Record<string, BrainChatAnswer> = {
  changedThisWeek: {
    id: 'changed-this-week',
    title: 'What changed this week',
    intent: 'changed',
    answer:
      "Three things moved this week: Dana asked for refreshed raise materials twice, Maya's recurring check-in fell off Friday, and two launch leads went quiet after pricing questions. The highest-leverage move is to clear the investor reply first, then restore the Maya 1:1 before Friday.",
    freshness: 'Answered as of 2:14 PM',
    coverage: 'Covers Gmail, Calendar, Granola, and the approved Brain. Slack is stale.',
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
        label: 'Restore Maya 1:1',
        detail: 'Create a Friday calendar hold and note that the time can move.',
        kind: 'calendar',
      },
      {
        id: 'turn-into-signal',
        label: 'Turn into Signal',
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
    freshness: 'Answered as of 2:14 PM',
    coverage: 'Recent 30-day Gmail window plus approved lead summaries.',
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
        label: 'Show source threads',
        detail: 'Open the cited lead threads in the answer panel.',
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
    freshness: 'Policy confirmed today',
    coverage: 'Authoritative Brain policy, with supporting sales threads available.',
    sources: [sharedSources.brainPolicy],
    actions: [
      {
        id: 'copy-policy',
        label: 'Use in reply',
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
    freshness: 'Answered as of 2:14 PM',
    coverage: 'Calendar and Granola are current. Gmail coverage is the recent 30-day window.',
    sources: [sharedSources.calendarMaya, sharedSources.granolaReview],
    actions: [
      {
        id: 'create-prep-block',
        label: 'Create prep block',
        detail: 'Draft a 15-minute calendar prep block before the 1:1.',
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
    freshness: 'Answered as of 2:14 PM',
    coverage: 'Gmail and Calendar are current. Full raise history is still represented by summaries.',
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
        label: 'Find raise gaps',
        detail: 'Look for other investor threads waiting on founder action.',
        kind: 'search',
      },
    ],
  },
  coverageDecline: {
    id: 'coverage-decline',
    title: 'Coverage limited',
    intent: 'decline',
    answer:
      'I cannot reconstruct that far back from the current mock brain. The prototype only has recent-window fixtures, so it should decline instead of pretending to know the answer.',
    freshness: 'No grounded answer',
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
    normalizedPrompt.includes('january')
  ) {
    return brainChatAnswers.coverageDecline;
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

  return brainChatAnswers.changedThisWeek;
}
