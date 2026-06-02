# Brain Chat Modal Spec

_Created: 2026-06-02_
_Owner: Product and Design_
_Status: proposed for confirmation_

## Goal

Turn the current global ask/search entry into a large Brain Chat modal that lets the founder ask CoBrain natural-language questions about the business. The experience should feel like ChatGPT or HyperAgent adapted to CoBrain: conversational, fast to enter, grounded in the company brain, and able to suggest next actions without executing anything.

This is a frontend prototype first. It uses realistic CoBrain fixtures and does not require the query backend, retrieval tools, persisted chat storage, or real action execution.

## Product Context

This slice belongs to MVP-0 TASK-15, "Query, answer, reflection, and proffered-insight surface design." It is the UI shell for the product promise described in `planning/specs/company-brain-queryable-mvp/product.md`: first make the company queryable, then make it actionable.

The current product shell already has:

- A persistent `GlobalAsk` strip in `apps/web/src/pages/HomePage.tsx`.
- A sidebar `Ask CoBrain` shortcut.
- Mock Signals, Brain, Connections, and Ledger data.
- A design language defined through `apps/web/src/index.css` tokens and the product shell conventions in `DESIGN.md`.

The current ask behavior is too shallow: submit waits briefly and prints a static inline answer status. This spec replaces that behavior with a full modal conversation.

## User

The first user is the AI-native founder using CoBrain as an operating layer for their company. They expect the product to understand the business context already present in Gmail, Calendar, Slack, Granola, and the derived Brain. They do not want a search engine, a dashboard they configure, or a mode-heavy interface.

## Key Decisions

- Submitting the top ask/search input opens a large modal, not a new page.
- The modal is a Brain Chat surface, not a simple search result panel.
- The user writes in natural language. The model infers intent. No mode chips are shown in the first prototype.
- Previous chats are visible as mock prior user chats related to the platform.
- Answers include a plain-language response and possible actions.
- The prototype follows the current in-app visual style.
- Backend retrieval, persistence, and real action execution are out of scope.

## Entry Points

### Global Ask Strip

The current `GlobalAsk` input remains persistent at the top of the workspace. On submit:

1. Empty input is ignored or disabled.
2. The modal opens immediately.
3. The submitted query appears as the latest user message.
4. The modal shows a short thinking state.
5. A deterministic fixture answer appears with possible actions.

### Sidebar Ask Shortcut

The sidebar `Ask CoBrain` shortcut opens the same modal seeded with "What changed this week?" It should not navigate or switch views.

## Modal Anatomy

The modal should be large enough to work as a command center while still clearly feeling temporary and dismissible.

Recommended layout:

- Header: "Ask CoBrain", workspace name, freshness or coverage status, close button.
- Left rail: mock prior chats with concise titles and timestamps.
- Main conversation: current user question, assistant answer, and composer.
- Answer support area: source chips, freshness, coverage, and possible actions.
- Footer or inline composer: natural-language input with submit button.

On mobile, the modal collapses to a single-column conversation. Prior chats become a horizontal or compact list above the conversation, or are hidden behind a simple "Previous" control if space is too tight.

## Answer Contract

Every positive fixture answer should include:

- Direct answer: a concise response to the user's question.
- Sources: lightweight source chips or rows using existing CoBrain sources, such as Gmail, Calendar, Slack, Granola, and Brain policy.
- Freshness: an "as of" timestamp.
- Coverage: a note when the mocked answer is limited to a recent window or connected sources.
- Possible actions: proposed next steps. These are review or draft affordances, not executed actions.

Possible action examples:

- Draft a Gmail follow-up.
- Create a Calendar prep block.
- Summarize what changed this week.
- Show the supporting sources.
- Find stale leads.
- Turn the answer into a Signal for review.

Action controls in this prototype may update local UI state, such as "Selected for review," but must not imply that an email was sent, a calendar event was created, or a real external action happened.

## Mock Prior Chats

The prior chat rail should use platform-relevant examples:

- "What changed this week?"
- "Which leads have gone quiet?"
- "What is our discount policy?"
- "Prep me for Maya 1:1."
- "Where are investor threads stuck?"

Selecting a prior chat loads a mock thread into the modal. It should not persist anything outside React local state.

## Supported Fixture Intents

The prototype does not need an explicit mode selector. It should still make the answer fixtures feel aligned with the MVP retrieval intents:

- Cross-source lookup: "What's latest with Acme?"
- Entity history: "Give me the whole history with Maya."
- Policy or procedure: "How do we handle discounts?"
- Temporal as-of: "What did this look like three months ago?"
- What-changed: "What changed this week?"
- Open semantic search: "Find threads where customers sounded frustrated."

The initial fixture matching can be simple deterministic keyword routing inside the frontend. It is only a prototype bridge until TASK-8 and TASK-9 build the real typed retrieval tools and answer router.

## States

The modal should cover these visible states:

- Closed.
- Empty, with prior chats and suggested example questions.
- Composing.
- Loading or thinking.
- Answered.
- Prior chat selected.
- Possible action selected.
- Declined because no grounding exists.
- Coverage-limited, for questions that reach outside the mocked source window.
- Stale source warning, for Slack or another mocked disconnected source.

## Trust and Safety Boundaries

- The UI must not present ungrounded claims as certain.
- The UI must not show a real action as executed.
- The UI must not introduce backend query endpoints in this slice.
- The UI must not accept or display a user-editable workspace id.
- The UI must keep retrieval and action language scoped as mocked, proposed, or for review.
- Decline states should say what is missing, such as no grounding, not enough coverage, or stale source.

## Accessibility and Interaction

- Opening the modal focuses the composer.
- Escape closes the modal.
- The close button is keyboard reachable and has an accessible label.
- Focus should not disappear behind the overlay.
- After close, focus should return to the trigger where practical.
- The modal should not create horizontal overflow on narrow screens.
- Dynamic answer text and button labels must fit within their containers.

## Out of Scope

- Real retrieval, query routing, embeddings, citations, or source re-fetch.
- Backend chat endpoints.
- Persisted chat history.
- Multi-user access or source ACL filtering.
- Real approval-gated Gmail or Calendar execution.
- General take-action loop.
- Edit-driven learning.
- New design language or redesign of the product shell.

## Acceptance Criteria

- Submitting the global ask input opens a large modal with the submitted query.
- The sidebar shortcut opens the same modal with the "What changed this week?" seed.
- The modal shows mock prior user chats.
- The modal shows a loading state before a fixture answer.
- Fixture answers include a direct answer and possible actions.
- Source, freshness, and coverage metadata are visible in the answer area.
- Possible action buttons do not imply real execution.
- The modal closes with Escape and the close button.
- The prototype remains visually consistent with the existing app shell in dark and light themes.
- Frontend lint, typecheck, and build pass after implementation.

