# Brain Chat Modal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a frontend-only Brain Chat modal that opens from the current global ask/search entry, shows mock prior chats, answers submitted prompts with fixture-backed responses, and surfaces possible actions without executing anything.

**Architecture:** Keep backend integration out of this slice. Add a small `brain-chat` feature folder for types, fixtures, and the modal component, then wire the existing `HomePage` ask surfaces to open it. Reuse the current CSS variable design system in `apps/web/src/index.css`.

**Tech Stack:** React 19, Vite, TypeScript, CSS variables in `index.css`, existing MUI theme provider, no new runtime dependencies.

---

## File Structure

- Create `apps/web/src/features/brain-chat/brainChatFixtures.ts`: typed mock chat threads, answer fixtures, possible actions, and deterministic answer selection.
- Create `apps/web/src/features/brain-chat/BrainChatModal.tsx`: modal UI, focus handling, local conversation state, prior chat selection, fixture answer rendering, and possible action selection.
- Modify `apps/web/src/pages/HomePage.tsx`: replace the inline `GlobalAsk` answer behavior with modal open behavior, wire the sidebar shortcut, and render `BrainChatModal` once at the app shell level.
- Modify `apps/web/src/index.css`: add modal overlay, chat rail, conversation, answer metadata, action cards, and responsive rules.

## Task 1: Add Brain Chat Fixtures

**Files:**
- Create: `apps/web/src/features/brain-chat/brainChatFixtures.ts`

- [ ] **Step 1: Create fixture types and data**

Add this file:

```ts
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
  calendarMaya: {
    id: 'calendar-maya',
    label: 'Maya 1:1 cadence',
    provider: 'Calendar',
    detail: 'Recurring founder check-in moved twice this week.',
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
    detail: 'Transcript notes about onboarding and delivery concerns.',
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
    sources: [sharedSources.gmailInvestor, sharedSources.slackSales],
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
];

export function selectBrainChatAnswer(prompt: string): BrainChatAnswer {
  const normalizedPrompt = prompt.toLowerCase();

  if (normalizedPrompt.includes('three months') || normalizedPrompt.includes('last year')) {
    return brainChatAnswers.coverageDecline;
  }

  if (normalizedPrompt.includes('discount') || normalizedPrompt.includes('policy')) {
    return brainChatAnswers.discountPolicy;
  }

  if (normalizedPrompt.includes('lead') || normalizedPrompt.includes('quiet')) {
    return brainChatAnswers.quietLeads;
  }

  if (normalizedPrompt.includes('maya') || normalizedPrompt.includes('prep')) {
    return brainChatAnswers.mayaPrep;
  }

  return brainChatAnswers.changedThisWeek;
}
```

- [ ] **Step 2: Run TypeScript check for fixture syntax**

Run: `npm run typecheck -w @cobrain/web`

Expected: PASS.

- [ ] **Step 3: Commit**

Run:

```bash
git add apps/web/src/features/brain-chat/brainChatFixtures.ts
git commit -m "feat: add brain chat fixtures"
```

## Task 2: Build the Brain Chat Modal Component

**Files:**
- Create: `apps/web/src/features/brain-chat/BrainChatModal.tsx`

- [ ] **Step 1: Add modal component**

Create `BrainChatModal.tsx` with this structure:

```tsx
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  brainChatThreads,
  selectBrainChatAnswer,
  type BrainChatAction,
  type BrainChatAnswer,
  type BrainChatThread,
} from './brainChatFixtures';

type BrainChatMessage =
  | { id: string; role: 'user'; content: string }
  | { id: string; role: 'assistant'; content: string; answer: BrainChatAnswer };

export type BrainChatModalProps = {
  initialPrompt: string;
  isOpen: boolean;
  onClose: () => void;
};

function makeUserMessage(content: string): BrainChatMessage {
  return {
    id: `user-${Date.now()}`,
    role: 'user',
    content,
  };
}

function makeAssistantMessage(answer: BrainChatAnswer): BrainChatMessage {
  return {
    id: `assistant-${answer.id}-${Date.now()}`,
    role: 'assistant',
    content: answer.answer,
    answer,
  };
}

function SourceList({ answer }: { answer: BrainChatAnswer }) {
  if (answer.sources.length === 0) {
    return <p className="brain-chat-empty-note">No grounded sources available.</p>;
  }

  return (
    <div className="brain-chat-sources">
      {answer.sources.map((source) => (
        <button className={source.stale ? 'is-stale' : ''} key={source.id} type="button">
          <span>{source.provider}</span>
          <strong>{source.label}</strong>
          <small>{source.freshness}</small>
        </button>
      ))}
    </div>
  );
}

function ActionList({
  actions,
  selectedAction,
  setSelectedAction,
}: {
  actions: BrainChatAction[];
  selectedAction: string | null;
  setSelectedAction: (actionId: string) => void;
}) {
  return (
    <div className="brain-chat-actions">
      {actions.map((action) => (
        <button
          className={selectedAction === action.id ? 'is-selected' : ''}
          key={action.id}
          onClick={() => setSelectedAction(action.id)}
          type="button"
        >
          <span>{action.label}</span>
          <small>{action.detail}</small>
        </button>
      ))}
    </div>
  );
}

export default function BrainChatModal({ initialPrompt, isOpen, onClose }: BrainChatModalProps) {
  const [composer, setComposer] = useState('');
  const [messages, setMessages] = useState<BrainChatMessage[]>([]);
  const [isThinking, setIsThinking] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const latestAnswer = useMemo(
    () => [...messages].reverse().find((message) => message.role === 'assistant'),
    [messages],
  );

  useEffect(() => {
    if (!isOpen) return;

    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !initialPrompt.trim()) return;

    submitPrompt(initialPrompt);
  }, [initialPrompt, isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  function loadThread(thread: BrainChatThread) {
    setActiveThreadId(thread.id);
    setSelectedAction(null);
    setMessages([makeUserMessage(thread.prompt), makeAssistantMessage(thread.answer)]);
  }

  function submitPrompt(prompt: string) {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt || isThinking) return;

    setComposer('');
    setActiveThreadId(null);
    setSelectedAction(null);
    setMessages((currentMessages) => [...currentMessages, makeUserMessage(trimmedPrompt)]);
    setIsThinking(true);

    window.setTimeout(() => {
      setMessages((currentMessages) => [
        ...currentMessages,
        makeAssistantMessage(selectBrainChatAnswer(trimmedPrompt)),
      ]);
      setIsThinking(false);
    }, 520);
  }

  if (!isOpen) return null;

  return (
    <div className="brain-chat-overlay" role="presentation">
      <section aria-label="Ask CoBrain" aria-modal="true" className="brain-chat-modal" role="dialog">
        <header className="brain-chat-header">
          <div>
            <span className="surface-kicker">Ask CoBrain</span>
            <h2>Company brain chat</h2>
          </div>
          <div className="brain-chat-status">
            <span>Northwind Studio</span>
            <small>Gmail and Calendar fresh, Slack stale</small>
          </div>
          <button aria-label="Close Brain Chat" className="icon-button" onClick={onClose} type="button">
            x
          </button>
        </header>

        <div className="brain-chat-body">
          <aside className="brain-chat-history" aria-label="Previous chats">
            <span className="surface-kicker">Previous</span>
            {brainChatThreads.map((thread) => (
              <button
                className={activeThreadId === thread.id ? 'is-active' : ''}
                key={thread.id}
                onClick={() => loadThread(thread)}
                type="button"
              >
                <strong>{thread.title}</strong>
                <small>{thread.timestamp}</small>
              </button>
            ))}
          </aside>

          <main className="brain-chat-thread" aria-live="polite">
            {messages.length === 0 ? (
              <div className="brain-chat-empty">
                <h3>Ask what changed, what is stale, or what the company knows.</h3>
                <p>CoBrain will answer from mocked company memory in this prototype.</p>
              </div>
            ) : null}

            {messages.map((message) => (
              <article className={`brain-chat-message is-${message.role}`} key={message.id}>
                <span>{message.role === 'user' ? 'You' : 'CoBrain'}</span>
                <p>{message.content}</p>
              </article>
            ))}

            {isThinking ? (
              <div className="brain-chat-thinking">
                Checking Brain freshness and source coverage.
              </div>
            ) : null}
          </main>

          <aside className="brain-chat-answer" aria-label="Answer details">
            {latestAnswer?.role === 'assistant' ? (
              <>
                <div className="brain-chat-answer-card">
                  <span className="surface-kicker">Answer state</span>
                  <h3>{latestAnswer.answer.title}</h3>
                  <p>{latestAnswer.answer.freshness}</p>
                  <small>{latestAnswer.answer.coverage}</small>
                  {latestAnswer.answer.warning ? <strong>{latestAnswer.answer.warning}</strong> : null}
                </div>
                <SourceList answer={latestAnswer.answer} />
                <ActionList
                  actions={latestAnswer.answer.actions}
                  selectedAction={selectedAction}
                  setSelectedAction={setSelectedAction}
                />
                {selectedAction ? (
                  <p className="brain-chat-selected-action">
                    Proposed action selected for review. Nothing has executed.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="brain-chat-empty-note">Ask a question to see sources and possible actions.</p>
            )}
          </aside>
        </div>

        <form
          className="brain-chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submitPrompt(composer);
          }}
        >
          <input
            aria-label="Message CoBrain"
            placeholder="Ask CoBrain anything about the business"
            ref={inputRef}
            value={composer}
            onChange={(event) => setComposer(event.target.value)}
          />
          <button disabled={!composer.trim() || isThinking} type="submit">
            Ask
          </button>
        </form>
      </section>
    </div>
  );
}
```

- [ ] **Step 2: Run web typecheck**

Run: `npm run typecheck -w @cobrain/web`

Expected: PASS.

- [ ] **Step 3: Commit**

Run:

```bash
git add apps/web/src/features/brain-chat/BrainChatModal.tsx
git commit -m "feat: add brain chat modal"
```

## Task 3: Wire Existing Ask Entry Points

**Files:**
- Modify: `apps/web/src/pages/HomePage.tsx`

- [ ] **Step 1: Import the modal**

Add this import near the other local imports:

```ts
import BrainChatModal from '@/features/brain-chat/BrainChatModal';
```

- [ ] **Step 2: Change `Sidebar` props to accept an ask callback**

Update the `Sidebar` function signature and props type:

```tsx
function Sidebar({
  activeView,
  setActiveView,
  theme,
  setTheme,
  pendingLearning,
  onAskShortcut,
}: {
  activeView: ViewId;
  setActiveView: (view: ViewId) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  pendingLearning: number;
  onAskShortcut: () => void;
}) {
```

Change the sidebar ask button:

```tsx
<button className="ask-shortcut" onClick={onAskShortcut} type="button">
  <span>What changed this week?</span>
  <Icon name="ask" />
</button>
```

- [ ] **Step 3: Change `GlobalAsk` to open the modal**

Replace the current `GlobalAsk` implementation with:

```tsx
function GlobalAsk({ onSubmitPrompt }: { onSubmitPrompt: (prompt: string) => void }) {
  const [query, setQuery] = useState('');

  function submitQuestion() {
    const trimmed = query.trim();
    if (!trimmed) return;

    setQuery('');
    onSubmitPrompt(trimmed);
  }

  return (
    <section className="global-ask" aria-label="Ask CoBrain">
      <div>
        <span className="surface-kicker">Ask from anywhere</span>
        <p>Grounded answers from the company brain, with freshness and possible actions.</p>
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
        <button type="submit" aria-label="Open Brain Chat" disabled={!query.trim()}>
          <Icon name="ask" />
        </button>
      </form>
    </section>
  );
}
```

- [ ] **Step 4: Add modal state to `HomePage`**

Add state inside `HomePage`:

```tsx
const [brainChatOpen, setBrainChatOpen] = useState(false);
const [brainChatPrompt, setBrainChatPrompt] = useState('');

function openBrainChat(prompt: string) {
  setBrainChatPrompt(prompt);
  setBrainChatOpen(true);
}
```

Update the JSX:

```tsx
<Sidebar
  activeView={activeView}
  pendingLearning={pendingLearning}
  setActiveView={setActiveView}
  setTheme={setTheme}
  theme={theme}
  onAskShortcut={() => openBrainChat('What changed this week?')}
/>
<section className="workspace">
  <GlobalAsk onSubmitPrompt={openBrainChat} />
  <div className="workspace-scroll">
    {activeView === 'signals' ? <SignalsView /> : null}
    {activeView === 'brain' ? <BrainView diffs={diffs} setDiffs={setDiffs} /> : null}
    {activeView === 'connections' ? <ConnectionsView /> : null}
    {activeView === 'ledger' ? <LedgerView /> : null}
  </div>
</section>
<BrainChatModal
  initialPrompt={brainChatPrompt}
  isOpen={brainChatOpen}
  onClose={() => setBrainChatOpen(false)}
/>
```

- [ ] **Step 5: Run web typecheck**

Run: `npm run typecheck -w @cobrain/web`

Expected: PASS.

- [ ] **Step 6: Commit**

Run:

```bash
git add apps/web/src/pages/HomePage.tsx
git commit -m "feat: wire ask surfaces to brain chat"
```

## Task 4: Add Brain Chat Styles

**Files:**
- Modify: `apps/web/src/index.css`

- [ ] **Step 1: Add modal CSS before responsive media queries**

Add styles near the existing `.global-ask` and `.ask-form` rules:

```css
.brain-chat-overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  padding: 22px;
  background: color-mix(in srgb, var(--bg) 72%, rgba(0, 0, 0, 0.5));
  backdrop-filter: blur(18px);
}

.brain-chat-modal {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  width: min(1180px, 100%);
  height: min(760px, calc(100vh - 44px));
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
}

.brain-chat-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 34px;
  gap: 14px;
  align-items: center;
  padding: 16px;
  border-bottom: 1px solid var(--line);
}

.brain-chat-header h2 {
  margin: 4px 0 0;
  color: var(--fg-strong);
  font-size: 18px;
  letter-spacing: 0;
}

.brain-chat-status {
  display: grid;
  gap: 3px;
  color: var(--fg-muted);
  font-size: 12px;
  text-align: right;
}

.brain-chat-status small,
.brain-chat-history small,
.brain-chat-actions small,
.brain-chat-answer-card small {
  color: var(--fg-subtle);
  font-family: var(--font-mono);
  font-size: 10px;
}

.brain-chat-body {
  display: grid;
  grid-template-columns: 230px minmax(0, 1fr) 280px;
  min-height: 0;
}

.brain-chat-history,
.brain-chat-answer {
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  background: color-mix(in srgb, var(--panel-sunken) 72%, transparent);
}

.brain-chat-history {
  border-right: 1px solid var(--line);
}

.brain-chat-history button,
.brain-chat-sources button,
.brain-chat-actions button {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  color: var(--fg);
  background: var(--panel);
  text-align: left;
}

.brain-chat-history button {
  display: grid;
  gap: 5px;
  margin-top: 8px;
  padding: 10px;
}

.brain-chat-history button.is-active,
.brain-chat-actions button.is-selected {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-wash);
}

.brain-chat-thread {
  min-height: 0;
  overflow-y: auto;
  padding: 18px;
}

.brain-chat-empty {
  display: grid;
  align-content: center;
  min-height: 240px;
  color: var(--fg-muted);
}

.brain-chat-empty h3 {
  max-width: 460px;
  margin: 0;
  color: var(--fg-strong);
  font-size: 24px;
  line-height: 1.1;
  letter-spacing: 0;
}

.brain-chat-empty p {
  max-width: 420px;
  margin: 10px 0 0;
  line-height: 1.5;
}

.brain-chat-message {
  display: grid;
  gap: 6px;
  max-width: 720px;
  margin-bottom: 14px;
}

.brain-chat-message span {
  color: var(--fg-subtle);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
}

.brain-chat-message p {
  margin: 0;
  padding: 13px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--panel);
  color: var(--fg);
  line-height: 1.55;
}

.brain-chat-message.is-user {
  margin-left: auto;
}

.brain-chat-message.is-user p {
  background: var(--accent-wash);
  border-color: color-mix(in srgb, var(--accent) 32%, transparent);
}

.brain-chat-thinking,
.brain-chat-selected-action,
.brain-chat-empty-note {
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.45;
}

.brain-chat-answer {
  display: grid;
  align-content: start;
  gap: 12px;
  border-left: 1px solid var(--line);
}

.brain-chat-answer-card {
  display: grid;
  gap: 6px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--panel);
}

.brain-chat-answer-card h3,
.brain-chat-answer-card p {
  margin: 0;
}

.brain-chat-answer-card h3 {
  color: var(--fg-strong);
  font-size: 15px;
}

.brain-chat-answer-card strong {
  color: var(--warn);
  font-size: 12px;
  line-height: 1.4;
}

.brain-chat-sources,
.brain-chat-actions {
  display: grid;
  gap: 8px;
}

.brain-chat-sources button,
.brain-chat-actions button {
  display: grid;
  gap: 4px;
  padding: 10px;
}

.brain-chat-sources button span {
  color: var(--accent-ink);
  font-family: var(--font-mono);
  font-size: 10px;
}

.brain-chat-sources button.is-stale span {
  color: var(--warn);
}

.brain-chat-composer {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 10px;
  padding: 14px;
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 92%, transparent);
}

.brain-chat-composer input {
  min-width: 0;
  height: 42px;
  padding: 0 13px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  color: var(--fg);
  background: var(--panel);
  outline: none;
}

.brain-chat-composer button {
  min-width: 72px;
  height: 42px;
  border: none;
  border-radius: var(--radius-md);
  color: var(--bg);
  background: var(--accent);
  font-weight: 700;
}
```

- [ ] **Step 2: Add responsive modal CSS**

Add inside the existing `@media (max-width: 860px)` block:

```css
.brain-chat-overlay {
  padding: 10px;
}

.brain-chat-modal {
  height: calc(100vh - 20px);
}

.brain-chat-header {
  grid-template-columns: minmax(0, 1fr) 34px;
}

.brain-chat-status {
  grid-column: 1 / -1;
  grid-row: 2;
  text-align: left;
}

.brain-chat-body {
  grid-template-columns: 1fr;
}

.brain-chat-history {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  border-right: 0;
  border-bottom: 1px solid var(--line);
}

.brain-chat-history .surface-kicker {
  display: none;
}

.brain-chat-history button {
  min-width: 180px;
  margin-top: 0;
}

.brain-chat-answer {
  border-left: 0;
  border-top: 1px solid var(--line);
}
```

- [ ] **Step 3: Run lint and typecheck**

Run:

```bash
npm run lint -w @cobrain/web
npm run typecheck -w @cobrain/web
```

Expected: both PASS.

- [ ] **Step 4: Commit**

Run:

```bash
git add apps/web/src/index.css
git commit -m "style: add brain chat modal styles"
```

## Task 5: Verify the Prototype

**Files:**
- No source changes expected.

- [ ] **Step 1: Run root checks**

Run:

```bash
npm test
npm run typecheck
npm run lint -w @cobrain/web
npm run build -w @cobrain/web
```

Expected:

- `npm test` exits 0 and reports no workspace test tasks until tests are added.
- `npm run typecheck` passes for all workspaces.
- `npm run lint -w @cobrain/web` passes.
- `npm run build -w @cobrain/web` passes.

- [ ] **Step 2: Run the web app**

Run: `npm run dev -w @cobrain/web`

Expected: Vite starts on `http://localhost:5173` or the next available port.

- [ ] **Step 3: Manual verification**

Verify:

- Submitting the global ask input opens the large modal with the submitted question.
- The sidebar shortcut opens the same modal with "What changed this week?"
- The modal focuses the composer after opening.
- Escape and the close button close the modal.
- Prior chat buttons load their mock conversations.
- Submitted prompts show a thinking state, then a fixture answer.
- Answers show possible actions, sources, freshness, and coverage.
- Selecting a possible action shows "Nothing has executed."
- The modal remains usable in dark and light themes.
- The modal fits at desktop width and at a narrow mobile viewport.

- [ ] **Step 4: Stop the dev server**

Stop the dev server before final handoff.

- [ ] **Step 5: Commit any verification fixes**

If verification required CSS or state fixes, commit them:

```bash
git add apps/web/src/features/brain-chat apps/web/src/pages/HomePage.tsx apps/web/src/index.css
git commit -m "fix: polish brain chat modal behavior"
```

## Task 6: Open the Pull Request

**Files:**
- No source changes expected beyond implementation commits.

- [ ] **Step 1: Check branch state**

Run:

```bash
git status --short
git log --oneline --max-count=6
```

Expected: working tree is clean and recent commits describe the brain chat work.

- [ ] **Step 2: Push branch**

Run: `git push -u origin codex/brain-chat-search`

Expected: branch pushes successfully.

- [ ] **Step 3: Open draft PR**

Open a draft PR from `codex/brain-chat-search`. The PR body should include:

```md
## Summary
- Adds a fixture-backed Brain Chat modal opened from the global ask/search surface.
- Shows prior chats, answers, sources, freshness, coverage, and possible actions.
- Keeps backend retrieval, persistence, and real action execution out of scope.

## Verification
- npm test
- npm run typecheck
- npm run lint -w @cobrain/web
- npm run build -w @cobrain/web
```

## Self-Review

- Spec coverage: the plan covers modal entry points, prior chats, fixture answers, possible actions, current app style, no backend integration, and PR handoff.
- Placeholder scan: no implementation step depends on undefined placeholder behavior.
- Type consistency: `BrainChatAnswer`, `BrainChatThread`, `BrainChatAction`, and `BrainChatModalProps` are defined before use.
- Scope consistency: real retrieval and action execution remain out of scope.
