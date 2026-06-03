export type WorkbenchSourceProvider =
  | 'Gmail'
  | 'Calendar'
  | 'Slack'
  | 'Granola'
  | 'Brain'
  | 'Ledger'
  | 'Connections';

export type WorkbenchActionStatus = 'draft' | 'saved' | 'staged' | 'approved' | 'rejected';

export type WorkbenchRouteKind = 'brain' | 'ledger' | 'signals' | 'connections';

export type WorkbenchSource = {
  id: string;
  provider: WorkbenchSourceProvider;
  title: string;
  detail: string;
  freshness: string;
  health?: 'current' | 'stale' | 'missing';
};

export type WorkbenchFinding = {
  id: string;
  label: string;
  detail: string;
};

export type WorkbenchAction = {
  id: string;
  type: 'email' | 'calendar' | 'policy' | 'connection' | 'learning' | 'none';
  title: string;
  description: string;
  draft: string;
  status: WorkbenchActionStatus;
  canApprove: boolean;
  approvalReason: string;
  ledgerNote: string;
};

export type WorkbenchRoute = {
  id: string;
  kind: WorkbenchRouteKind;
  label: string;
  detail: string;
};

export type BrainWorkbenchCase = {
  id: string;
  title: string;
  query: string;
  summary: string;
  conclusion: string;
  confidence: string;
  freshness: string;
  coverage: string;
  risk: string;
  findings: WorkbenchFinding[];
  sources: WorkbenchSource[];
  action: WorkbenchAction;
  routes: WorkbenchRoute[];
  ledger: {
    status: string;
    detail: string;
  };
  historyStatus: string;
};

export const brainWorkbenchCases: BrainWorkbenchCase[] = [
  {
    id: 'acme-renewal',
    title: 'Acme Renewal Timing',
    query: 'What should I do about the Acme renewal?',
    summary:
      'Prototype case: Acme renewal notes still mention the June window while the sample implementation plan now points to July 2.',
    conclusion:
      'Ask Priya to confirm whether procurement should receive the revised plan before sending anything externally.',
    confidence: 'High sample confidence from two current source rows.',
    freshness: 'Prototype snapshot: refreshed for this demo session.',
    coverage: 'Sample coverage spans Gmail renewal notes, the Brain account brief, and a ledger reminder.',
    risk: 'Medium: sending procurement the older June date could create expectation drift.',
    findings: [
      {
        id: 'acme-date-shift',
        label: 'Timing mismatch',
        detail: 'Renewal notes reference the June window, but the implementation plan now tracks toward July 2.',
      },
      {
        id: 'acme-procurement-waiting',
        label: 'Procurement dependency',
        detail: 'The sample Gmail thread has procurement waiting on a plan update before final renewal review.',
      },
      {
        id: 'acme-owner-priya',
        label: 'Owner identified',
        detail: 'Priya is the most recent Acme contact associated with timing and blocker questions.',
      },
    ],
    sources: [
      {
        id: 'acme-gmail-renewal',
        provider: 'Gmail',
        title: 'Acme renewal thread',
        detail: 'Sample thread with procurement timing questions and Priya as the active contact.',
        freshness: 'Prototype source: current sample row.',
        health: 'current',
      },
      {
        id: 'acme-brain-account',
        provider: 'Brain',
        title: 'Acme account brief',
        detail: 'Sample account note linking renewal readiness to the implementation plan date.',
        freshness: 'Prototype source: confirmed in sample Brain.',
        health: 'current',
      },
      {
        id: 'acme-ledger-note',
        provider: 'Ledger',
        title: 'Renewal follow-up note',
        detail: 'Sample ledger note says to verify the date before drafting a procurement update.',
        freshness: 'Prototype source: saved sample note.',
        health: 'current',
      },
    ],
    action: {
      id: 'draft-acme-priya-check',
      type: 'email',
      title: 'Draft Priya timing check',
      description:
        'Central composer draft only. The prototype does not send email or update external systems.',
      draft:
        'Hi Priya, quick timing check. I saw the implementation plan is now tracking toward July 2, while the renewal notes still reference the June window. Should I send procurement the revised plan, or is there another blocker I should help clear first?',
      status: 'draft',
      canApprove: true,
      approvalReason: 'The draft is grounded in current sample Gmail, Brain, and Ledger rows.',
      ledgerNote: 'Stage as sample Acme renewal clarification; no external action taken.',
    },
    routes: [
      {
        id: 'acme-route-brain',
        kind: 'brain',
        label: 'Account brief',
        detail: 'Open the compact Brain row for renewal assumptions and owner notes.',
      },
      {
        id: 'acme-route-ledger',
        kind: 'ledger',
        label: 'Decision note',
        detail: 'Review the saved sample note before approving the composer draft.',
      },
      {
        id: 'acme-route-signals',
        kind: 'signals',
        label: 'Timing signal',
        detail: 'Inspect the sample signal created by the June-to-July date shift.',
      },
    ],
    ledger: {
      status: 'Draft not saved',
      detail: 'Prototype ledger is ready to record the timing-check decision after review.',
    },
    historyStatus: 'Prior work rail: Acme renewal answer opened earlier in this sample session.',
  },
  {
    id: 'investor-diligence',
    title: 'Investor Diligence Follow-Up',
    query: 'Where is Dana waiting on diligence?',
    summary:
      'Prototype case: Dana has asked twice for refreshed data room materials, and the sample raise rail shows no later outbound reply.',
    conclusion:
      'Send a concise data room follow-up draft after confirming the May metrics note is intended for investor review.',
    confidence: 'High sample confidence from Gmail, Calendar, and Brain rows.',
    freshness: 'Prototype snapshot: current demo-window source rows.',
    coverage:
      'Sample coverage includes the Dana Gmail thread, partner update calendar hold, and Brain raise checklist.',
    risk: 'Medium: a stale data room answer could create diligence confusion.',
    findings: [
      {
        id: 'investor-two-asks',
        label: 'Repeated ask',
        detail: 'Dana asked for refreshed data room access twice in the sample Gmail thread.',
      },
      {
        id: 'investor-partner-update',
        label: 'Meeting pressure',
        detail: 'A sample partner update is on the calendar, making the reply useful before that review.',
      },
      {
        id: 'investor-metrics-note',
        label: 'Metrics caveat',
        detail: 'The Brain raise checklist says May metrics should be referenced only after founder review.',
      },
    ],
    sources: [
      {
        id: 'investor-gmail-dana',
        provider: 'Gmail',
        title: 'Dana diligence thread',
        detail: 'Sample email row with two data room follow-ups and no later outbound answer.',
        freshness: 'Prototype source: current sample row.',
        health: 'current',
      },
      {
        id: 'investor-calendar-partner',
        provider: 'Calendar',
        title: 'Partner update hold',
        detail: 'Sample calendar row for a diligence update block later this week.',
        freshness: 'Prototype source: current sample row.',
        health: 'current',
      },
      {
        id: 'investor-brain-raise',
        provider: 'Brain',
        title: 'Raise checklist',
        detail: 'Sample Brain note covering data room link, May metrics, and approved attachments.',
        freshness: 'Prototype source: approved sample brief.',
        health: 'current',
      },
    ],
    action: {
      id: 'draft-dana-data-room',
      type: 'email',
      title: 'Draft Dana reply',
      description: 'Prepare a reviewed reply in the composer; the prototype will not send it.',
      draft:
        'Hi Dana, thanks for the nudge. I am checking the refreshed data room link and May metrics note now, and I will send the clean version once the founder-reviewed packet is confirmed.',
      status: 'draft',
      canApprove: true,
      approvalReason: 'The action is a draft response and cites only sample rows marked current.',
      ledgerNote: 'Record that diligence reply was staged from sample Gmail, Calendar, and Brain context.',
    },
    routes: [
      {
        id: 'investor-route-brain',
        kind: 'brain',
        label: 'Raise checklist',
        detail: 'Open the compact checklist row for attachment and metrics caveats.',
      },
      {
        id: 'investor-route-ledger',
        kind: 'ledger',
        label: 'Diligence history',
        detail: 'Review the sample prior-work trail before saving the draft.',
      },
      {
        id: 'investor-route-signals',
        kind: 'signals',
        label: 'Waiting signal',
        detail: 'Inspect the repeated-ask signal created from the sample thread.',
      },
    ],
    ledger: {
      status: 'Ready to stage',
      detail: 'Prototype ledger can save the diligence follow-up as a reviewed draft event.',
    },
    historyStatus: 'Prior work rail: investor diligence answer and data room draft are linked.',
  },
  {
    id: 'maya-cadence',
    title: 'Maya 1:1 Cadence',
    query: 'Prep me for Maya 1:1.',
    summary:
      'Prototype case: Maya asked for consistent Friday reviews, but the sample recurring 1:1 moved twice and is absent from this Friday.',
    conclusion:
      'Stage a calendar hold draft and prepare a short agenda focused on hiring blockers and customer follow-up.',
    confidence: 'Medium-high sample confidence from Calendar, Granola, and Brain rows.',
    freshness: 'Prototype snapshot: current calendar row and sample meeting notes.',
    coverage: 'Sample coverage includes recurring calendar context, Granola notes, and Brain people history.',
    risk: 'Low: the proposed action is a reviewable calendar draft, not a live calendar change.',
    findings: [
      {
        id: 'maya-moved-twice',
        label: 'Cadence slipped',
        detail: 'The sample calendar shows two moved check-ins and no Friday hold.',
      },
      {
        id: 'maya-agenda-topics',
        label: 'Agenda themes',
        detail: 'Granola notes point to hiring blockers, customer follow-up, and whether the time should move.',
      },
      {
        id: 'maya-prefers-friday',
        label: 'Preference noted',
        detail: 'Brain people history records Friday reviews as the preferred cadence.',
      },
    ],
    sources: [
      {
        id: 'maya-calendar-cadence',
        provider: 'Calendar',
        title: 'Maya recurring 1:1',
        detail: 'Sample calendar row showing the recurring meeting moved twice this week.',
        freshness: 'Prototype source: current sample row.',
        health: 'current',
      },
      {
        id: 'maya-granola-review',
        provider: 'Granola',
        title: 'Last 1:1 notes',
        detail: 'Sample meeting notes with hiring blockers and customer review follow-up.',
        freshness: 'Prototype source: recent sample notes.',
        health: 'current',
      },
      {
        id: 'maya-brain-history',
        provider: 'Brain',
        title: 'People cadence note',
        detail: 'Sample Brain memory that Friday reviews should stay predictable when possible.',
        freshness: 'Prototype source: saved sample memory.',
        health: 'current',
      },
    ],
    action: {
      id: 'stage-maya-calendar-hold',
      type: 'calendar',
      title: 'Stage Friday hold draft',
      description:
        'Create a reviewable calendar hold draft in the composer. Nothing is placed on a live calendar.',
      draft:
        'Draft calendar hold: Maya 1:1, Friday 30 minutes. Agenda: hiring blockers, April customer follow-up, and whether Friday should remain the recurring review time.',
      status: 'staged',
      canApprove: true,
      approvalReason: 'The calendar draft is grounded in sample cadence history and does not create a live event.',
      ledgerNote: 'Save as sample cadence repair proposal after owner review.',
    },
    routes: [
      {
        id: 'maya-route-brain',
        kind: 'brain',
        label: 'People note',
        detail: 'Open the compact people-history row for cadence preference.',
      },
      {
        id: 'maya-route-ledger',
        kind: 'ledger',
        label: 'Cadence trail',
        detail: 'Review prior sample scheduling changes before approval.',
      },
      {
        id: 'maya-route-signals',
        kind: 'signals',
        label: 'Slipped cadence',
        detail: 'Inspect the sample signal for recurring meetings moved twice.',
      },
    ],
    ledger: {
      status: 'Staged calendar draft',
      detail: 'Prototype ledger is holding the proposed calendar action for review.',
    },
    historyStatus: 'Prior work rail: Maya prep and slipped-cadence signal are available.',
  },
  {
    id: 'discount-policy',
    title: 'Discount Policy Guardrail',
    query: 'What is our discount policy?',
    summary:
      'Prototype case: the sample Brain policy allows standard annual discounts up to 15 percent and requires founder approval above that threshold.',
    conclusion:
      'Use policy-safe wording and route anything over 15 percent to founder approval before offering it.',
    confidence: 'High sample confidence from the authoritative Brain policy row.',
    freshness: 'Prototype snapshot: policy row confirmed for demo use.',
    coverage: 'Sample coverage is intentionally narrow: Brain policy plus supporting ledger note.',
    risk: 'High if applied without review to a real quote; this fixture only stages wording.',
    findings: [
      {
        id: 'discount-threshold',
        label: 'Approval threshold',
        detail: 'Annual discounts over 15 percent require founder approval in the sample policy.',
      },
      {
        id: 'discount-standard',
        label: 'Standard allowance',
        detail: 'Up to 15 percent can be framed as standard when paired with an annual term.',
      },
      {
        id: 'discount-no-live-quote',
        label: 'No live quote',
        detail: 'The prototype should draft wording only and avoid creating any real pricing artifact.',
      },
    ],
    sources: [
      {
        id: 'discount-brain-policy',
        provider: 'Brain',
        title: 'Discount policy',
        detail: 'Sample authoritative policy row for annual discount approval.',
        freshness: 'Prototype source: confirmed sample policy.',
        health: 'current',
      },
      {
        id: 'discount-ledger-pricing',
        provider: 'Ledger',
        title: 'Pricing review note',
        detail: 'Sample ledger note reminding users to save founder approval before quoting above threshold.',
        freshness: 'Prototype source: saved sample note.',
        health: 'current',
      },
    ],
    action: {
      id: 'draft-policy-safe-wording',
      type: 'policy',
      title: 'Draft policy-safe wording',
      description: 'Prepare copy for review; the prototype does not update pricing systems.',
      draft:
        'For annual plans, we can discuss standard discounting up to 15 percent. Anything above that needs founder approval before I can commit to it.',
      status: 'saved',
      canApprove: true,
      approvalReason: 'The wording mirrors the sample Brain policy and does not commit to a customer-specific quote.',
      ledgerNote: 'Save sample policy wording with the discount threshold and approval caveat.',
    },
    routes: [
      {
        id: 'discount-route-brain',
        kind: 'brain',
        label: 'Policy row',
        detail: 'Open the compact policy row for the 15 percent threshold.',
      },
      {
        id: 'discount-route-ledger',
        kind: 'ledger',
        label: 'Approval note',
        detail: 'Review the sample ledger note for founder approval requirements.',
      },
      {
        id: 'discount-route-signals',
        kind: 'signals',
        label: 'Quote risk',
        detail: 'Inspect the sample signal for discounts that need approval.',
      },
    ],
    ledger: {
      status: 'Saved policy draft',
      detail: 'Prototype ledger contains the policy wording and threshold caveat as sample history.',
    },
    historyStatus: 'Prior work rail: discount-policy answer saved for compact recall.',
  },
  {
    id: 'customer-frustration',
    title: 'Customer Frustration Pattern',
    query: 'Which customers sound frustrated about delivery?',
    summary:
      'Prototype case: sample customer rows show urgent delivery language, an onboarding gap, and one stale Slack source that should be treated cautiously.',
    conclusion:
      'Stage a customer-risk brief instead of drafting a customer reply until current owner context is reviewed.',
    confidence: 'Medium sample confidence because one supporting source is stale.',
    freshness: 'Prototype snapshot: mixed current and stale sample rows.',
    coverage: 'Sample coverage includes Gmail, Granola notes, and a stale Slack row.',
    risk: 'Medium-high: stale collaboration context could miss a more recent owner update.',
    findings: [
      {
        id: 'customer-urgent-language',
        label: 'Urgent language',
        detail: 'Two sample Gmail threads use urgent wording around delivery timing.',
      },
      {
        id: 'customer-onboarding-gap',
        label: 'Onboarding gap',
        detail: 'Granola notes mention unresolved onboarding expectations after the April review.',
      },
      {
        id: 'customer-stale-slack',
        label: 'Stale source',
        detail: 'Slack context is stale, so the prototype should not infer the newest owner status from it.',
      },
    ],
    sources: [
      {
        id: 'customer-gmail-delivery',
        provider: 'Gmail',
        title: 'Delivery concern threads',
        detail: 'Sample email rows with urgent customer wording about timing and handoff gaps.',
        freshness: 'Prototype source: current sample row.',
        health: 'current',
      },
      {
        id: 'customer-granola-review',
        provider: 'Granola',
        title: 'April customer review',
        detail: 'Sample meeting notes covering onboarding misses and open delivery commitments.',
        freshness: 'Prototype source: current sample notes.',
        health: 'current',
      },
      {
        id: 'customer-slack-owner',
        provider: 'Slack',
        title: 'Customer owner channel',
        detail: 'Sample Slack row with older owner commentary about delivery risk.',
        freshness: 'Prototype source: stale sample row from yesterday.',
        health: 'stale',
      },
    ],
    action: {
      id: 'stage-customer-risk-brief',
      type: 'learning',
      title: 'Stage customer-risk brief',
      description:
        'Create an internal review brief in the composer. The prototype will not message customers.',
      draft:
        'Customer risk brief: review delivery timing language, onboarding expectations from the April notes, and the stale Slack owner thread before deciding whether to draft external replies.',
      status: 'staged',
      canApprove: false,
      approvalReason: 'Approval is blocked until stale Slack context is refreshed or explicitly excluded.',
      ledgerNote: 'Save as sample risk brief with stale-source caveat.',
    },
    routes: [
      {
        id: 'customer-route-brain',
        kind: 'brain',
        label: 'Risk memory',
        detail: 'Open the compact Brain row for recurring customer-risk themes.',
      },
      {
        id: 'customer-route-ledger',
        kind: 'ledger',
        label: 'Review trail',
        detail: 'Review the sample ledger trail for prior delivery commitments.',
      },
      {
        id: 'customer-route-signals',
        kind: 'signals',
        label: 'Frustration signal',
        detail: 'Inspect the sample signal created from urgent delivery wording.',
      },
      {
        id: 'customer-route-connections',
        kind: 'connections',
        label: 'Source health',
        detail: 'Check the stale Slack source before approving any customer-facing action.',
      },
    ],
    ledger: {
      status: 'Blocked by stale source',
      detail: 'Prototype ledger can save the brief, but approval should wait on source-health review.',
    },
    historyStatus: 'Prior work rail: delivery concern brief staged with stale-source warning.',
  },
  {
    id: 'missing-salesforce',
    title: 'Salesforce Source Missing',
    query: 'What does Salesforce say about this account?',
    summary:
      'Prototype decline: the requested CRM or Salesforce source is disconnected, so the workbench should not invent pipeline context.',
    conclusion:
      'Decline the answer and route the user to reconnect or choose an available sample source.',
    confidence: 'No grounded confidence because the requested source is missing.',
    freshness: 'No Salesforce or CRM fixture is connected in this prototype.',
    coverage: 'Available sample coverage excludes Salesforce and live CRM records.',
    risk: 'High: answering would imply access to a disconnected system.',
    findings: [
      {
        id: 'salesforce-disconnected',
        label: 'Disconnected source',
        detail: 'The Connections row marks Salesforce or CRM context as missing for this prototype.',
      },
      {
        id: 'salesforce-no-substitute',
        label: 'No substitute',
        detail: 'Gmail or Brain sample rows should not be treated as a replacement for CRM pipeline state.',
      },
      {
        id: 'salesforce-decline',
        label: 'Decline required',
        detail: 'The workbench should show a grounded decline instead of a confident answer.',
      },
    ],
    sources: [
      {
        id: 'missing-salesforce-connection',
        provider: 'Connections',
        title: 'Salesforce connection',
        detail: 'Prototype source health row showing Salesforce or CRM is not connected.',
        freshness: 'Missing source in this fixture.',
        health: 'missing',
      },
      {
        id: 'missing-salesforce-ledger',
        provider: 'Ledger',
        title: 'Connection audit note',
        detail: 'Sample ledger note records that CRM-backed answers require an active connection.',
        freshness: 'Prototype source: saved sample note.',
        health: 'current',
      },
    ],
    action: {
      id: 'decline-missing-salesforce',
      type: 'connection',
      title: 'Reconnect Salesforce',
      description:
        'Decline the requested answer and stage a connection-route prompt. No external account is opened.',
      draft:
        'I cannot answer from Salesforce or CRM in this prototype because that source is disconnected. Reconnect the source or ask from the available sample Gmail, Calendar, Granola, Brain, Ledger, or Slack rows.',
      status: 'rejected',
      canApprove: false,
      approvalReason: 'Approval is blocked because the requested source is missing.',
      ledgerNote: 'Record sample decline for disconnected Salesforce or CRM source.',
    },
    routes: [
      {
        id: 'salesforce-route-connections',
        kind: 'connections',
        label: 'Reconnect source',
        detail: 'Open the compact Connections row for the missing Salesforce source.',
      },
      {
        id: 'salesforce-route-ledger',
        kind: 'ledger',
        label: 'Decline note',
        detail: 'Review why the prototype declined instead of answering from substitutes.',
      },
      {
        id: 'salesforce-route-brain',
        kind: 'brain',
        label: 'Available samples',
        detail: 'Choose an available sample source if CRM context is not required.',
      },
    ],
    ledger: {
      status: 'Declined',
      detail: 'Prototype ledger records that the answer was rejected because Salesforce is disconnected.',
    },
    historyStatus: 'Prior work rail: missing-source decline is available for review.',
  },
];

const casesById = new Map(brainWorkbenchCases.map((item) => [item.id, item]));

function getWorkbenchCase(id: BrainWorkbenchCase['id']) {
  return casesById.get(id) ?? brainWorkbenchCases[0];
}

export function selectBrainWorkbenchCase(prompt: string): BrainWorkbenchCase {
  const normalizedPrompt = prompt.toLowerCase();

  if (normalizedPrompt.includes('salesforce') || normalizedPrompt.includes('crm')) {
    return getWorkbenchCase('missing-salesforce');
  }

  if (normalizedPrompt.includes('acme') || normalizedPrompt.includes('renewal')) {
    return getWorkbenchCase('acme-renewal');
  }

  if (
    normalizedPrompt.includes('dana') ||
    normalizedPrompt.includes('investor') ||
    normalizedPrompt.includes('data room') ||
    normalizedPrompt.includes('raise')
  ) {
    return getWorkbenchCase('investor-diligence');
  }

  if (
    normalizedPrompt.includes('maya') ||
    normalizedPrompt.includes('1:1') ||
    normalizedPrompt.includes('one on one')
  ) {
    return getWorkbenchCase('maya-cadence');
  }

  if (normalizedPrompt.includes('discount') || normalizedPrompt.includes('policy')) {
    return getWorkbenchCase('discount-policy');
  }

  if (
    normalizedPrompt.includes('frustrated') ||
    normalizedPrompt.includes('customer') ||
    normalizedPrompt.includes('complaint') ||
    normalizedPrompt.includes('churn') ||
    normalizedPrompt.includes('delivery')
  ) {
    return getWorkbenchCase('customer-frustration');
  }

  return getWorkbenchCase('acme-renewal');
}
