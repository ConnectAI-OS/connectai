import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';

import darkMark from '@/assets/cobrain-mark-paper.svg';
import lightMark from '@/assets/cobrain-mark.svg';
import { getHealth } from '@/services/generated/api-client';
import { createCobrainTheme } from '@/theme';

const healthProbe: typeof getHealth = getHealth;
void healthProbe;

gsap.registerPlugin(useGSAP);

type ViewId = 'signals' | 'brain' | 'connections' | 'ledger';
type ThemeMode = 'dark' | 'light';
type SignalKind = 'single' | 'batch';
type SignalRisk = 'high' | 'review';
type LearningState = 'pending' | 'accepted' | 'denied';
type BrainArea = 'Policy' | 'Entity' | 'Voice' | 'Playbook';

type SourceEvidence = {
  name: string;
  detail: string;
  freshness: string;
};

type Signal = {
  id: string;
  kind: SignalKind;
  title: string;
  source: string;
  noticedAt: string;
  confidence: string;
  risk: SignalRisk;
  observation: string;
  proposedAction: string;
  draft: string;
  why: string;
  evidence: string[];
  items?: Array<{ name: string; detail: string; included: boolean }>;
};

type LearningDiff = {
  id: string;
  area: BrainArea;
  source: string;
  sources: SourceEvidence[];
  before: string;
  after: string;
  why: string;
  affects: string;
  output: {
    insight: string;
    action: string;
  };
  state: LearningState;
};

type KnowledgeRecord = {
  id: string;
  area: BrainArea;
  title: string;
  summary: string;
  learnings: string[];
  confidence: string;
  sources: SourceEvidence[];
};

const signals: Signal[] = [
  {
    id: 'sequoia-reply',
    kind: 'single',
    title: 'Investor diligence reply',
    source: 'Gmail - Dana at Sequoia',
    noticedAt: '2 min ago',
    confidence: 'High confidence',
    risk: 'high',
    observation: 'Dana asked about the data room twice and has not received a reply in two days.',
    proposedAction: 'Approve and send',
    draft:
      'Hi Dana, sorry for the lag. The refreshed data room link is below, with the May metrics added. Happy to walk through the numbers Thursday if useful.',
    why: 'Stalled diligence threads slow the round, and your current raise threads usually get same-day replies.',
    evidence: [
      'Gmail thread: Dana - data room follow-up',
      'Calendar: partner update block Thursday',
      'Brain policy: investor threads get same-day handling',
    ],
  },
  {
    id: 'cold-lead-batch',
    kind: 'batch',
    title: 'Cold lead follow-ups',
    source: 'Gmail - 3 launch threads',
    noticedAt: '18 min ago',
    confidence: 'Review carefully',
    risk: 'review',
    observation: 'Three qualified launch leads have gone quiet after the first reply.',
    proposedAction: 'Approve 3 follow-ups',
    draft:
      'Send a short re-engagement note that references the last ask, offers a Tuesday slot, and keeps the tone warm but direct.',
    why: 'These are same-action follow-ups, so they can be reviewed as a group while still allowing exclusions.',
    evidence: [
      'Gmail: Arcadia buying committee',
      'Gmail: Northstar founder intro',
      'Brain voice: short, direct follow-up style',
    ],
    items: [
      {
        name: 'Arcadia',
        detail: 'Asked for pricing, no reply after 4 days.',
        included: true,
      },
      {
        name: 'Northstar',
        detail: 'Warm intro, no reply after 5 days.',
        included: true,
      },
      {
        name: 'Morrow Labs',
        detail: 'Requested a Tuesday slot, no reply after 3 days.',
        included: true,
      },
    ],
  },
  {
    id: 'calendar-hold',
    kind: 'single',
    title: 'Missing founder check-in',
    source: 'Google Calendar - Maya 1:1',
    noticedAt: '42 min ago',
    confidence: 'High confidence',
    risk: 'high',
    observation:
      'Your recurring 1:1 with Maya moved twice this week and is not on the calendar for Friday.',
    proposedAction: 'Approve and schedule',
    draft:
      'Create a 30-minute hold Friday at 2:00 PM named Maya 1:1, then send a note offering to move it if that time is bad.',
    why: 'Recurring 1:1s that fall off the calendar tend to disappear for weeks.',
    evidence: [
      'Calendar: Maya 1:1 moved twice',
      'Gmail: Maya asked to keep Friday reviews',
      'Ledger: prior 1:1 recovery approved',
    ],
  },
];

const learningDiffs: LearningDiff[] = [
  {
    id: 'apology-clause',
    area: 'Voice',
    source: 'Edited Signal - investor diligence reply',
    sources: [
      {
        name: 'Gmail',
        detail: 'Dana diligence reply edit',
        freshness: '2 min ago',
      },
      {
        name: 'Granola',
        detail: 'Fundraise prep notes',
        freshness: 'Today',
      },
    ],
    before: 'Long apologies when replies are late.',
    after: 'Keep apologies to one clause, then move to the useful detail.',
    why: 'You shortened two late investor replies before approval and kept the useful link in the first paragraph.',
    affects: 'Future investor and customer follow-up drafts.',
    output: {
      insight: 'Late replies perform better when the useful detail lands before the explanation.',
      action: 'Apply this voice rule to future investor and customer follow-up drafts.',
    },
    state: 'pending',
  },
  {
    id: 'discount-policy',
    area: 'Policy',
    source: 'Approved policy lookup',
    sources: [
      {
        name: 'Drive',
        detail: 'Pricing memo v3',
        freshness: 'Yesterday',
      },
      {
        name: 'Gmail',
        detail: 'Three approved pricing replies',
        freshness: 'Today',
      },
      {
        name: 'Slack',
        detail: 'Sales approvals channel',
        freshness: 'Today',
      },
    ],
    before: 'Discount policy was inferred from scattered sales threads.',
    after: 'Annual discounts over 15 percent require founder approval.',
    why: 'Three approved replies used this threshold, and no source contradicts it.',
    affects: 'Pricing replies, proposal drafts, and policy answers.',
    output: {
      insight: 'The discount threshold is now consistent across pricing docs and approved replies.',
      action: 'Use this threshold before drafting discounts or answering pricing questions.',
    },
    state: 'pending',
  },
  {
    id: 'maya-cadence',
    area: 'Entity',
    source: 'Calendar gap - Maya 1:1',
    sources: [
      {
        name: 'Calendar',
        detail: 'Maya 1:1 moved twice',
        freshness: '42 min ago',
      },
      {
        name: 'Slack',
        detail: 'Friday review reminder',
        freshness: 'Yesterday',
      },
    ],
    before: 'Maya was treated as a normal internal contact.',
    after: 'Maya prefers Friday review holds and asks to keep 1:1s from slipping across weeks.',
    why: 'The recurring check-in moved twice, and Maya explicitly asked to preserve Friday reviews.',
    affects: 'Calendar recovery Signals and answers about Maya cadence.',
    output: {
      insight: 'Maya has a relationship-specific cadence that should survive calendar churn.',
      action: 'Propose a recovery hold when Maya 1:1 disappears from the week.',
    },
    state: 'pending',
  },
  {
    id: 'metric-nudge',
    area: 'Playbook',
    source: 'Outcome - investor follow-up',
    sources: [
      {
        name: 'Gmail',
        detail: 'Two replied investor threads',
        freshness: 'Today',
      },
      {
        name: 'Calendar',
        detail: 'Partner update block',
        freshness: 'Today',
      },
      {
        name: 'Granola',
        detail: 'Investor update notes',
        freshness: 'Yesterday',
      },
    ],
    before: 'Nudge quiet diligence threads with a generic check-in.',
    after: 'Nudge quiet diligence threads with one fresh metric.',
    why: 'Metric-backed nudges received replies in two recent raise threads.',
    affects: 'Signals for quiet investor threads.',
    output: {
      insight: 'Quiet diligence threads respond when the follow-up carries a current operating metric.',
      action: 'Propose metric-backed follow-ups for quiet investor threads.',
    },
    state: 'accepted',
  },
];

const brainKnowledge: KnowledgeRecord[] = [
  {
    id: 'voice-one-clause-apology',
    area: 'Voice',
    title: 'Founder voice',
    summary: 'How CoBrain should write when it drafts for you.',
    learnings: [
      'Late replies get one apology clause, then the useful detail.',
      'Investor updates lead with the link, metric, or decision needed.',
    ],
    confidence: 'Accepted',
    sources: [
      {
        name: 'Gmail',
        detail: 'Investor reply edits',
        freshness: 'Today',
      },
      {
        name: 'Granola',
        detail: 'Fundraise prep notes',
        freshness: 'Today',
      },
    ],
  },
  {
    id: 'policy-discount-threshold',
    area: 'Policy',
    title: 'Pricing rules',
    summary: 'Operating rules CoBrain can cite before answering or drafting.',
    learnings: [
      'Annual discounts above 15 percent need founder approval.',
      'Pricing proposals should cite the latest approved memo.',
    ],
    confidence: 'High confidence',
    sources: [
      {
        name: 'Drive',
        detail: 'Pricing memo v3',
        freshness: 'Yesterday',
      },
      {
        name: 'Slack',
        detail: 'Sales approvals channel',
        freshness: 'Today',
      },
    ],
  },
  {
    id: 'entity-dana-sequoia',
    area: 'Entity',
    title: 'Relationships and cadence',
    summary: 'People, accounts, and recurring relationship preferences.',
    learnings: [
      'Dana at Sequoia prefers short diligence updates with fresh operating metrics.',
      'Maya prefers Friday review holds and asks to keep 1:1s from slipping across weeks.',
    ],
    confidence: 'Fresh',
    sources: [
      {
        name: 'Gmail',
        detail: 'Diligence thread',
        freshness: '2 min ago',
      },
      {
        name: 'Calendar',
        detail: 'Partner update block',
        freshness: 'Today',
      },
    ],
  },
  {
    id: 'playbook-quiet-investor-nudge',
    area: 'Playbook',
    title: 'Investor follow-up playbook',
    summary: 'Repeatable patterns CoBrain can use when proposing Signals.',
    learnings: [
      'Quiet diligence threads should be nudged after two days.',
      'Metric-backed nudges get better replies than generic check-ins.',
      'Follow-up drafts should include one fresh metric when available.',
    ],
    confidence: 'Accepted',
    sources: [
      {
        name: 'Gmail',
        detail: 'Two replied investor threads',
        freshness: 'Today',
      },
      {
        name: 'Granola',
        detail: 'Investor update notes',
        freshness: 'Yesterday',
      },
    ],
  },
  {
    id: 'entity-maya-cadence',
    area: 'Entity',
    title: 'Team cadence',
    summary: 'Internal routines and relationship-specific scheduling facts.',
    learnings: [
      'Maya prefers Friday review holds.',
      'Moved 1:1s should not be allowed to slip across weeks.',
      'Calendar recovery Signals should include a moveable hold, not a hard schedule change.',
    ],
    confidence: 'Fresh',
    sources: [
      {
        name: 'Calendar',
        detail: 'Moved 1:1 events',
        freshness: '42 min ago',
      },
      {
        name: 'Slack',
        detail: 'Friday review reminder',
        freshness: 'Yesterday',
      },
    ],
  },
];

const connections = [
  {
    name: 'Gmail',
    state: 'Connected',
    detail: 'Synced 4 min ago, 1,204 threads',
    cta: 'View source',
  },
  {
    name: 'Google Calendar',
    state: 'Connected',
    detail: 'Synced 4 min ago, action proof available',
    cta: 'View source',
  },
  {
    name: 'Slack',
    state: 'Action required',
    detail: 'Session expired, reconnect before CoBrain trusts new messages',
    cta: 'Reconnect',
  },
  {
    name: 'Granola',
    state: 'Connected',
    detail: 'Meeting transcripts available for query',
    cta: 'View source',
  },
  {
    name: 'Google Drive',
    state: 'Not connected',
    detail: 'Suggested because Signals hit a gap on deal docs',
    cta: 'Connect',
  },
];

const ledgerRows = [
  {
    event: 'Signal approved',
    detail: 'Investor diligence reply sent through Gmail',
    source: 'Dana at Sequoia',
    time: 'Today, 2:16 PM',
  },
  {
    event: 'Learning accepted',
    detail: 'Quiet diligence threads should include one fresh metric',
    source: 'Brain - Playbooks',
    time: 'Today, 1:04 PM',
  },
  {
    event: 'Signal rejected',
    detail: 'Calendar cleanup suggestion dismissed as not now',
    source: 'Calendar',
    time: 'Yesterday, 4:42 PM',
  },
  {
    event: 'Connection changed',
    detail: 'Slack marked action required after session expiry',
    source: 'Connections',
    time: 'Yesterday, 9:18 AM',
  },
];

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    signals: (
      <>
        <path d="M12 3v3" />
        <path d="M12 18v3" />
        <path d="m4.2 6.2 2.1 2.1" />
        <path d="m17.7 15.7 2.1 2.1" />
        <path d="M3 12h3" />
        <path d="M18 12h3" />
        <circle cx="12" cy="12" r="4" />
      </>
    ),
    brain: (
      <>
        <path d="M12 5a3 3 0 0 0-5.9-.6A2.7 2.7 0 0 0 4 8.8 2.8 2.8 0 0 0 4.6 14 3.2 3.2 0 0 0 8 18h4V5Z" />
        <path d="M12 5a3 3 0 0 1 5.9-.6A2.7 2.7 0 0 1 20 8.8a2.8 2.8 0 0 1-.6 5.2A3.2 3.2 0 0 1 16 18h-4" />
        <path d="M12 8v10" />
      </>
    ),
    plug: (
      <>
        <path d="M8 2v5" />
        <path d="M16 2v5" />
        <path d="M7 7h10v4a5 5 0 0 1-10 0V7Z" />
        <path d="M12 16v6" />
      </>
    ),
    ledger: (
      <>
        <path d="M6 3h9l3 3v18H6Z" />
        <path d="M14 3v7h7" />
        <path d="M9 13h8" />
        <path d="M9 17h8" />
      </>
    ),
    ask: (
      <>
        <path d="M5 12h14" />
        <path d="m13 6 6 6-6 6" />
      </>
    ),
    check: <path d="m5 13 4 4L19 7" />,
    x: (
      <>
        <path d="M6 6l12 12" />
        <path d="M18 6 6 18" />
      </>
    ),
    edit: (
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
      </>
    ),
    moon: <path d="M21 15.8A8.5 8.5 0 1 1 9.2 4a6.6 6.6 0 0 0 11.8 11.8Z" />,
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2" />
        <path d="M12 20v2" />
        <path d="M4.9 4.9 6.3 6.3" />
        <path d="m17.7 17.7 1.4 1.4" />
        <path d="M2 12h2" />
        <path d="M20 12h2" />
        <path d="m4.9 19.1 1.4-1.4" />
        <path d="m17.7 6.3 1.4-1.4" />
      </>
    ),
  };

  return (
    <svg
      aria-hidden="true"
      className="co-icon"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {paths[name]}
    </svg>
  );
}

function Sidebar({
  activeView,
  setActiveView,
  theme,
  setTheme,
  pendingLearning,
}: {
  activeView: ViewId;
  setActiveView: (view: ViewId) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  pendingLearning: number;
}) {
  const mark = theme === 'dark' ? darkMark : lightMark;
  const primary = [
    { id: 'signals' as const, label: 'Signals', icon: 'signals', count: 3 },
    { id: 'brain' as const, label: 'Brain', icon: 'brain', count: pendingLearning },
    { id: 'connections' as const, label: 'Connections', icon: 'plug', count: 1 },
  ];
  const utility = [{ id: 'ledger' as const, label: 'Ledger', icon: 'ledger' }];

  return (
    <aside className="sidebar" aria-label="Workspace navigation">
      <div className="brand-lockup">
        <img src={mark} alt="" />
        <span>
          Co<b>Brain</b>
        </span>
      </div>

      <nav className="nav-block" aria-label="Primary work">
        <p className="nav-caption">Primary work</p>
        {primary.map((item) => (
          <button
            className={`nav-button ${activeView === item.id ? 'is-active' : ''}`}
            key={item.id}
            onClick={() => setActiveView(item.id)}
            type="button"
            aria-label={item.label}
          >
            <Icon name={item.icon} />
            <span className="nav-label">{item.label}</span>
            {item.count > 0 ? <span className="nav-count">{item.count}</span> : null}
          </button>
        ))}
      </nav>

      <nav className="nav-block" aria-label="Trust and utility">
        <p className="nav-caption">Trust</p>
        {utility.map((item) => (
          <button
            className={`nav-button ${activeView === item.id ? 'is-active' : ''}`}
            key={item.id}
            onClick={() => setActiveView(item.id)}
            type="button"
            aria-label={item.label}
          >
            <Icon name={item.icon} />
            <span className="nav-label">{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="ask-dock">
        <span className="ask-dock-label">Ask CoBrain</span>
        <button className="ask-shortcut" type="button">
          <span>What changed this week?</span>
          <Icon name="ask" />
        </button>
      </div>

      <div className="sidebar-footer">
        <div>
          <strong>Northwind Studio</strong>
          <span>41 threads scanned</span>
        </div>
        <button
          className="icon-button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          type="button"
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
      </div>
    </aside>
  );
}

function GlobalAsk() {
  const [query, setQuery] = useState('');
  const [asked, setAsked] = useState(false);
  const [asking, setAsking] = useState(false);

  function submitQuestion() {
    const trimmed = query.trim();
    if (!trimmed || asking) return;

    setAsked(false);
    setAsking(true);
    window.setTimeout(() => {
      setAsking(false);
      setAsked(true);
    }, 520);
  }

  return (
    <section className="global-ask" aria-label="Ask CoBrain">
      <div>
        <span className="surface-kicker">Ask from anywhere</span>
        <p>Grounded answers from the company brain, with freshness and sources.</p>
      </div>
      <form
        className="ask-form"
        onSubmit={(event) => {
          event.preventDefault();
          submitQuestion();
        }}
      >
        <input
          aria-label="Ask CoBrain"
          placeholder="Ask what changed, what is stale, or what the company knows"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="submit" aria-label="Submit question" disabled={asking}>
          <Icon name="ask" />
        </button>
      </form>
      {asking ? (
        <div className="ask-answer is-thinking" aria-live="polite">
          <span className="status-dot is-ok" />
          Checking Brain freshness and source coverage.
        </div>
      ) : null}
      {asked ? (
        <div className="ask-answer" aria-live="polite">
          <span className="status-dot is-ok" />
          Answered from Gmail, Calendar, and Brain as of 2:14 PM. Six sources available.
        </div>
      ) : null}
    </section>
  );
}

function SignalsView() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [excluded, setExcluded] = useState<Record<string, boolean>>({});
  const [decision, setDecision] = useState<string | null>(null);
  const signalScope = useRef<HTMLDivElement>(null);
  const active = signals[activeIndex];
  const decisionIcon = decision === 'Approved' ? 'check' : decision === 'Rejected' ? 'x' : 'ledger';
  const nextLabel =
    activeIndex === signals.length - 1 ? 'All Signals reviewed' : 'Advance to next Signal';

  useGSAP(
    () => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

      gsap.fromTo(
        '.signal-workbench',
        { y: 10, opacity: 0.88 },
        { y: 0, opacity: 1, duration: 0.28, ease: 'power3.out' },
      );
      gsap.fromTo(
        '.source-row',
        { y: 4, opacity: 0.62 },
        { y: 0, opacity: 1, duration: 0.24, stagger: 0.04, ease: 'power3.out' },
      );
    },
    { dependencies: [active.id], scope: signalScope },
  );

  function decide(label: string) {
    setDecision(label);
    window.setTimeout(() => {
      setDecision(null);
      setActiveIndex((current) => Math.min(current + 1, signals.length - 1));
    }, 650);
  }

  return (
    <div className="surface-grid signals-layout" ref={signalScope}>
      <section className="surface-main signal-stage">
        <div className="surface-heading signal-heading">
          <div>
            <span className="surface-kicker">Signals</span>
            <h1>{active.title}</h1>
            <p>
              One proposed external action in focus. Review the evidence, then approve, edit,
              reject, or snooze.
            </p>
          </div>
          <div className="progress-chip">
            {activeIndex + 1} of {signals.length}
          </div>
        </div>

        <article
          className={`work-surface signal-workbench ${decision ? 'is-deciding' : ''}`}
          key={active.id}
        >
          <header className="signal-workbench-header">
            <div>
              <span className={`confidence ${active.risk}`}>{active.confidence}</span>
              <span>{active.noticedAt}</span>
            </div>
            <span>{active.source}</span>
          </header>

          <div className="signal-workbench-body">
            <section className="signal-intel">
              <h2>What CoBrain noticed</h2>
              <p>{active.observation}</p>
              <div className="source-table" aria-label="Evidence sources">
                {active.evidence.map((evidence) => {
                  const [source, ...detail] = evidence.split(': ');
                  return (
                    <button className="source-row" key={evidence} type="button">
                      <span>{source}</span>
                      <strong>{detail.join(': ') || evidence}</strong>
                      <small>Open source</small>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="decision-composer">
              <div className="draft-heading">
                <div>
                  <h2>{active.kind === 'batch' ? 'Same-action batch' : 'Proposed action'}</h2>
                  <span>{active.proposedAction}</span>
                </div>
                <p>Why: {active.why}</p>
              </div>
              <blockquote>{active.draft}</blockquote>
              {active.items ? (
                <div className="batch-list" aria-label="Batch review items">
                  {active.items.map((item) => {
                    const isExcluded = excluded[item.name];
                    return (
                      <label className={isExcluded ? 'is-excluded' : ''} key={item.name}>
                        <input
                          checked={!isExcluded}
                          onChange={() =>
                            setExcluded((current) => ({
                              ...current,
                              [item.name]: !current[item.name],
                            }))
                          }
                          type="checkbox"
                        />
                        <span>
                          <strong>{item.name}</strong>
                          {item.detail}
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : null}
              <div className="action-row decision-actions">
                <button className="text-button" onClick={() => decide('Rejected')} type="button">
                  Reject
                </button>
                <button className="secondary-button" onClick={() => decide('Snoozed')} type="button">
                  Snooze
                </button>
                <button className="secondary-button" onClick={() => decide('Editing')} type="button">
                  <Icon name="edit" />
                  Edit
                </button>
                <button className="primary-button" onClick={() => decide('Approved')} type="button">
                  {active.proposedAction}
                </button>
              </div>
            </section>
          </div>

          {decision ? (
            <div className="decision-overlay" aria-live="polite">
              <span>
                <Icon name={decisionIcon} />
              </span>
              <strong>{decision}</strong>
              <small>Recorded in Ledger</small>
            </div>
          ) : null}
        </article>

        <div className="decision-strip" aria-live="polite">
          {decision ? `${decision}. Recorded in Ledger.` : nextLabel}
        </div>
      </section>

      <aside className="queue-rail">
        <div className="queue-heading">
          <span className="surface-kicker">Waiting</span>
          <span className="live-chip">
            <span />
            Sensing
          </span>
        </div>
        <div className="queue-list">
          {signals.map((signal, index) => (
            <button
              className={`queue-item ${index === activeIndex ? 'is-current' : ''}`}
              key={signal.id}
              onClick={() => setActiveIndex(index)}
              type="button"
            >
              <span>{signal.title}</span>
              <small>{signal.kind === 'batch' ? 'batch' : 'single'}</small>
            </button>
          ))}
        </div>
        <div className="source-activity" aria-label="Recent source activity">
          <div>
            <span className="activity-dot" />
            Gmail scan finished
            <time>now</time>
          </div>
          <div>
            <span className="activity-dot is-muted" />
            Calendar checked
            <time>4m</time>
          </div>
          <div>
            <span className="activity-dot is-muted" />
            Brain diff queued
            <time>8m</time>
          </div>
        </div>
      </aside>
    </div>
  );
}

function SourcePills({ sources }: { sources: SourceEvidence[] }) {
  return (
    <ul className="source-pills" aria-label="Attached sources">
      {sources.map((source) => (
        <li key={`${source.name}-${source.detail}`}>
          <strong>{source.name}</strong>
          <span>{source.detail}</span>
          <small>{source.freshness}</small>
        </li>
      ))}
    </ul>
  );
}

function LearningFocus({
  diff,
  onEdit,
  position,
  total,
  updateDiff,
}: {
  diff: LearningDiff;
  onEdit: (diff: LearningDiff) => void;
  position: number;
  total: number;
  updateDiff: (id: string, state: LearningState) => void;
}) {
  return (
    <article className={`learning-focus ${diff.state}`}>
      <div className="learning-focus-meta">
        <span>{diff.area}</span>
        <small>
          {position} of {total}
        </small>
      </div>

      <h3>{diff.after}</h3>

      <SourcePills sources={diff.sources} />

      <div className="learning-mini-output">
        <p>
          <span>Insight</span>
          {diff.output.insight}
        </p>
        <p>
          <span>Action</span>
          {diff.output.action}
        </p>
      </div>

      <p className="learning-derived">
        Derived from {diff.source}. Affects: {diff.affects}
      </p>

      <div className="learning-footer">
        <div className="action-row">
          <button className="secondary-button" onClick={() => onEdit(diff)} type="button">
            Edit
          </button>
          {diff.state === 'pending' ? (
            <>
              <button
                className="secondary-button"
                onClick={() => updateDiff(diff.id, 'denied')}
                type="button"
              >
                Deny
              </button>
              <button
                className="primary-button"
                onClick={() => updateDiff(diff.id, 'accepted')}
                type="button"
              >
                Accept learning
              </button>
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function BrainKnowledgeItem({ record }: { record: KnowledgeRecord }) {
  return (
    <article className="knowledge-cluster">
      <header>
        <div>
          <span>{record.area}</span>
          <h3>{record.title}</h3>
        </div>
        <strong>{record.confidence}</strong>
      </header>
      <p>{record.summary}</p>
      <ul className="knowledge-bullets">
        {record.learnings.map((learning) => (
          <li key={learning}>{learning}</li>
        ))}
      </ul>
      <SourcePills sources={record.sources} />
    </article>
  );
}

function LearningEditModal({
  diff,
  draft,
  onCancel,
  onDraftChange,
  onSave,
}: {
  diff: LearningDiff;
  draft: string;
  onCancel: () => void;
  onDraftChange: (value: string) => void;
  onSave: () => void;
}) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <form
        aria-labelledby="learning-edit-title"
        aria-modal="true"
        className="edit-modal"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
        role="dialog"
      >
        <header>
          <div>
            <span className="surface-kicker">{diff.area}</span>
            <h2 id="learning-edit-title">Edit learned statement</h2>
          </div>
          <button className="icon-button" onClick={onCancel} type="button">
            <Icon name="x" />
          </button>
        </header>

        <label className="edit-field">
          <span>Learned</span>
          <textarea
            autoFocus
            onChange={(event) => onDraftChange(event.currentTarget.value)}
            value={draft}
          />
        </label>

        <div className="modal-context">
          <span className="surface-kicker">Sources attached</span>
          <SourcePills sources={diff.sources} />
        </div>

        <div className="modal-actions">
          <button className="secondary-button" onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="primary-button" disabled={!draft.trim()} type="submit">
            Save learning
          </button>
        </div>
      </form>
    </div>
  );
}

function BrainView({
  diffs,
  setDiffs,
}: {
  diffs: LearningDiff[];
  setDiffs: (diffs: LearningDiff[]) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLearning, setDraftLearning] = useState('');
  const [activeLearningId, setActiveLearningId] = useState<string | null>(null);
  const [activeKnowledgeId, setActiveKnowledgeId] = useState(brainKnowledge[0]?.id ?? '');
  const pending = diffs.filter((diff) => diff.state === 'pending');
  const activeKnowledgeIndex = Math.max(
    0,
    brainKnowledge.findIndex((record) => record.id === activeKnowledgeId),
  );
  const activeKnowledge = brainKnowledge[activeKnowledgeIndex] ?? brainKnowledge[0];
  const relatedLearningItems = pending.filter((diff) => diff.area === activeKnowledge?.area);
  const activeLearningIndex = Math.max(
    0,
    relatedLearningItems.findIndex((diff) => diff.id === activeLearningId),
  );
  const activeLearning = relatedLearningItems[activeLearningIndex] ?? null;
  const editingDiff = editingId ? diffs.find((diff) => diff.id === editingId) : undefined;
  const proposedLabel = `${pending.length} proposed learning${pending.length === 1 ? '' : 's'}`;

  function openEdit(diff: LearningDiff) {
    setEditingId(diff.id);
    setDraftLearning(diff.after);
  }

  function closeEdit() {
    setEditingId(null);
    setDraftLearning('');
  }

  function saveEdit() {
    if (!editingDiff || !draftLearning.trim()) return;

    setDiffs(
      diffs.map((diff) =>
        diff.id === editingDiff.id ? { ...diff, after: draftLearning.trim() } : diff,
      ),
    );
    closeEdit();
  }

  function updateDiff(id: string, state: LearningState) {
    const remainingLearning = relatedLearningItems.find((diff) => diff.id !== id);

    setDiffs(diffs.map((diff) => (diff.id === id ? { ...diff, state } : diff)));
    setActiveLearningId(remainingLearning?.id ?? null);
  }

  return (
    <section className="surface-grid brain-layout">
      <div className="surface-heading brain-heading">
        <div>
          <span className="surface-kicker">Brain</span>
          <h1>Brain learning and knowledge.</h1>
          <p>
            New learnings stay separate from accepted records and their source attachments.
          </p>
        </div>
        <div className="progress-chip">{proposedLabel}</div>
      </div>

      <div className="brain-record-picker" aria-label="Choose brain record">
        {brainKnowledge.map((record) => {
          const hasPendingLearning = pending.some((diff) => diff.area === record.area);

          return (
            <button
              className={`${record.id === activeKnowledge?.id ? 'is-active' : ''} ${
                hasPendingLearning ? 'has-learning' : ''
              }`}
              key={record.id}
              onClick={() => {
                setActiveKnowledgeId(record.id);
                setActiveLearningId(null);
              }}
              type="button"
            >
              <span>{record.area}</span>
              {record.title}
            </button>
          );
        })}
      </div>

      <div className="brain-split" aria-label="Brain learning and knowledge">
        <section className="work-surface brain-lane learning-lane">
          <div className="brain-lane-head">
            <div>
              <span className="surface-kicker">Learning</span>
              <h2>One proposed data point</h2>
            </div>
            <strong>{pending.length} pending</strong>
          </div>
          <div className="learning-focus-list">
            {activeLearning ? (
              <LearningFocus
                diff={activeLearning}
                key={activeLearning.id}
                onEdit={openEdit}
                position={activeLearningIndex + 1}
                total={relatedLearningItems.length}
                updateDiff={updateDiff}
              />
            ) : (
              <div className="brain-empty-row">No proposed learning for this data bank item.</div>
            )}
          </div>
        </section>

        <section className="work-surface brain-lane knowledge-lane">
          <div className="brain-lane-head">
            <div>
              <span className="surface-kicker">Knowledge</span>
              <h2>Accepted data bank</h2>
            </div>
            <strong>{brainKnowledge.length} records</strong>
          </div>
          <div className="knowledge-browser">
            {activeKnowledge ? (
              <BrainKnowledgeItem key={activeKnowledge.id} record={activeKnowledge} />
            ) : null}
          </div>
        </section>
      </div>

      {editingDiff ? (
        <LearningEditModal
          diff={editingDiff}
          draft={draftLearning}
          onCancel={closeEdit}
          onDraftChange={setDraftLearning}
          onSave={saveEdit}
        />
      ) : null}
    </section>
  );
}

function ConnectionsView() {
  return (
    <section className="connections-view">
      <div className="surface-heading">
        <div>
          <span className="surface-kicker">Connections</span>
          <h1>Tool health, one action per problem.</h1>
          <p>
            CoBrain answers from last good state when a source is stale, but it never hides source
            health.
          </p>
        </div>
      </div>
      <div className="connection-list">
        {connections.map((connection) => (
          <article className="compact-card connection-row" key={connection.name}>
            <div className="connection-icon">
              <Icon name={connection.name === 'Google Calendar' ? 'signals' : 'plug'} />
            </div>
            <div>
              <h2>{connection.name}</h2>
              <p>{connection.detail}</p>
            </div>
            <span
              className={`connection-state ${connection.state.toLowerCase().replace(/\s/g, '-')}`}
            >
              {connection.state}
            </span>
            <button className="secondary-button" type="button">
              {connection.cta}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

function LedgerView() {
  return (
    <section className="ledger-view">
      <div className="surface-heading">
        <div>
          <span className="surface-kicker">Ledger</span>
          <h1>What happened, why, and what changed.</h1>
          <p>
            The audit trail stays founder-readable: actions, outcomes, source breadcrumbs, and brain
            changes in one place.
          </p>
        </div>
      </div>
      <div className="work-surface ledger-surface">
        <div className="ledger-filters" aria-label="Ledger filters">
          <button type="button">All</button>
          <button type="button">Signals</button>
          <button type="button">Learning</button>
          <button type="button">Connections</button>
        </div>
        <div className="ledger-table">
          {ledgerRows.map((row) => (
            <article className="ledger-row" key={`${row.event}-${row.time}`}>
              <div>
                <h2>{row.event}</h2>
                <p>{row.detail}</p>
              </div>
              <span>{row.source}</span>
              <time>{row.time}</time>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function HomePage() {
  const [activeView, setActiveView] = useState<ViewId>('signals');
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [diffs, setDiffs] = useState(learningDiffs);
  const pendingLearning = useMemo(
    () => diffs.filter((diff) => diff.state === 'pending').length,
    [diffs],
  );
  const muiTheme = useMemo(() => createCobrainTheme(theme), [theme]);

  useEffect(() => {
    document.documentElement.dataset.page = 'product';
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <ThemeProvider theme={muiTheme}>
      <CssBaseline />
      <main className="cobrain-app">
        <Sidebar
          activeView={activeView}
          pendingLearning={pendingLearning}
          setActiveView={setActiveView}
          setTheme={setTheme}
          theme={theme}
        />
        <section className="workspace">
          <GlobalAsk />
          <div className="workspace-scroll">
            {activeView === 'signals' ? <SignalsView /> : null}
            {activeView === 'brain' ? <BrainView diffs={diffs} setDiffs={setDiffs} /> : null}
            {activeView === 'connections' ? <ConnectionsView /> : null}
            {activeView === 'ledger' ? <LedgerView /> : null}
          </div>
        </section>
      </main>
    </ThemeProvider>
  );
}
