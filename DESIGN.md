# Design

## Source Context

This document captures the canonical ConnectAI design direction for `cobrain-os`.
It consolidates:

- The root product and planning docs in this repository.
- The downloaded ConnectAI Design System at `/home/sebastian/Downloads/ConnectAI Design System (2)`.
- The design interview decisions from June 1, 2026.

Where this document differs from predecessor-product or early ConnectAI UI kit language, this document wins for future product design.

## Design Register

ConnectAI has two related registers:

1. **Product app:** design serves the work. It should feel precise, calm, dense where useful, and trustworthy under repeated daily use.
2. **Brand and marketing:** design carries the thesis. It can use more editorial pacing, warmer paper surfaces, and more dramatic dark sections when explaining the company brain and learning layer.

The product app is the primary register for implementation in `apps/web`.

## Core Identity

ConnectAI is warm editorial paper meets a precise instrument. The product direction now leads with **Atelier Dark** as the default identity and supports **Quiet Instrument Light** as a polished work mode.

### Default Product Theme: Atelier Dark

Use dark atelier for the product's first impression, Signals, Brain, governance, trust, and learning surfaces.

Core values:

- `--bg`: `#10140F`, void
- `--surface`: `#141A16`, base
- `--panel`: `#1B231E`, panel
- `--panel-raised`: `#212B25`, raised panel
- `--fg`: `#F3F1E8`, warm cream
- `--fg-muted`: `#9CA89F`, muted cream-green
- `--accent`: `#3F9B82`, brightened forest
- `--accent-ink`: `#BFE6D9`, accent text on dark
- `--gold`: `#E0B860`, premium and learning emphasis
- `--clay`: `#CF7350`, human warmth and warnings
- `--slate`: `#6F8FD6`, authority and structured evidence
- `--line`: `rgba(243, 241, 232, 0.10)`
- `--line-strong`: `rgba(243, 241, 232, 0.22)`

### Light Product Theme: Quiet Instrument

Light mode is a real product mode for daylight, long reading, and screenshots where clarity is the point. It should feel quieter and more tool-like than editorial paper.

Core values:

- `--bg`: `#F6F4ED`
- `--surface`: `#FFFFFF`
- `--panel`: `#FFFFFF`
- `--panel-sunken`: `#EFECE3`
- `--fg`: `#17201B`
- `--fg-muted`: `#617068`
- `--fg-subtle`: `#8A978F`
- `--accent`: `#256D5A`
- `--accent-wash`: `rgba(37, 109, 90, 0.10)`
- `--line`: `rgba(23, 32, 27, 0.12)`
- `--line-strong`: `rgba(23, 32, 27, 0.24)`

### Brand and Marketing Theme: Editorial Paper

Marketing and deck surfaces may use editorial paper and atelier dark depending on the section.

Use dark product screenshots for brain, learning, trust, governance, and company OS depth. Use light product screenshots for everyday workflow, onboarding, connecting sources, and clarity.

Editorial paper values:

- Oat: `#EDEAE0`
- Paper: `#F6F4ED`
- Pure panel: `#FFFFFF`
- Ink: `#17201B`
- Forest: `#256D5A`
- Clay: `#B75B38`
- Slate: `#314D86`
- Gold: `#D7A842`

## Typography

Use the ConnectAI font system:

- **Newsreader:** editorial display and brand moments.
- **Geist:** product UI, body copy, labels, buttons, navigation, dense surfaces.
- **Geist Mono:** timestamps, breadcrumbs, metadata, freshness, confidence, source labels, and compact technical texture.

Product UI should be mostly Geist. Newsreader is allowed for onboarding, empty states, brand moments, and major Brain/Signals headings, but not for dense labels, tables, buttons, or routine controls.

Use fixed product type scales, not viewport-fluid product typography. Marketing and deck surfaces may use larger editorial type, but product surfaces should keep stable sizing.

Recommended product scale:

- `--text-xs`: `11px`
- `--text-sm`: `13px`
- `--text-base`: `15px`
- `--text-md`: `17px`
- `--text-lg`: `20px`
- `--text-xl`: `25px`
- `--text-2xl`: `32px`

Rules:

- Sentence case for headings, buttons, labels, and tabs.
- Mono uppercase labels are allowed sparingly for metadata and system texture.
- Do not use a tiny uppercase eyebrow on every section.
- Body copy should stay concrete and short.

## Logo and Iconography

Use the ConnectAI D4C Company C mark from the design system:

- `connectai-mark.svg` on paper and light surfaces.
- `connectai-mark-paper.svg` on dark atelier.
- `connectai-mark-mono.svg` when the mark must inherit `currentColor`.

The Company C mark is the brand asset, not a generic icon. Do not replace it with a Lucide brain icon.

Use Lucide-style line icons for interface controls:

- Stroke weight: `1.8px` at small sizes, `2px` at 24px and above.
- Sizes: `16px`, `18px`, `20px`, `24px`.
- Icons inherit `currentColor`.
- No emoji as icons.

## App Shell

The product uses a **sidebar-only shell**. Do not combine a top navigation bar and sidebar.

Sidebar hierarchy:

### Primary Work

1. **Signals:** proposed external actions waiting for owner decision.
2. **Brain:** durable knowledge and Learning review.
3. **Connections:** source health, missing tools, and reconnection.

### Trust and Utility

4. **Ledger:** proposed actions, approvals, rejections, edits, executions, outcomes, and brain-change history.

Settings and account controls can live at the bottom of the sidebar or in a profile menu when needed.

### Global Ask

Ask ConnectAI is a persistent global input in the shell, not a sidebar destination. It should be available from every surface and can open into a command/search style panel. It answers from the company brain with grounding, citations, freshness, and coverage.

## Surfaces

### Signals

Signals replaces the older "take-action feed" language. It is the daily decision surface where users accept, edit, reject, snooze, or batch-review ConnectAI's proposed external actions.

Signals is not an infinite scrolling feed. It is a focused review console:

- One primary signal in focus.
- Evidence and rationale visible without excessive scrolling.
- Clear statement of what ConnectAI noticed.
- Clear proposed action, drafted in the owner's voice.
- Confidence and risk state visible.
- Source breadcrumbs available.
- Controls: approve, edit, reject, snooze.
- Next signal advances after decision.

Batch review is allowed only for same-action groups. Examples: "3 cold lead follow-ups" or "5 calendar cleanup suggestions." A batch must show per-item differences and allow exclusions before approval.

Signals should not announce every learning event. After an edit and approval, it may show restrained confirmation such as "edit saved" or "recorded in Ledger."

### Brain

Brain is the durable asset surface. It defaults to what ConnectAI knows, not a review queue.

Brain contains:

- **Voice:** how the owner writes, with examples and provenance.
- **Policies:** rules the business runs by, editable and owner-approved.
- **Entities:** people, companies, accounts, deals, and relationships.
- **Playbooks:** repeatable patterns ConnectAI has learned.
- **Learning review:** proposed brain/context mutations that the owner accepts or denies.

Every accepted item is versioned, diffable, and revertible. Brain should make the product feel trustworthy because it is legible and controllable.

The core delight pattern in Brain is the **learning diff**:

- What ConnectAI previously believed or drafted.
- What changed because of the owner's edit, approval, rejection, or outcome.
- Why ConnectAI is proposing the update.
- What future behavior this affects.
- Accept and deny controls.

Learning review should use a quiet count, not loud announcements. It should be available inside Brain and surfaced with restraint in the sidebar or Brain header.

### Connections

Connections shows source health and missing tools.

Each connection state needs one clear action:

- Connected, with last synced time.
- Action required, with the reason and the single reconnection action.
- Not connected, with why ConnectAI suggests connecting it.

Connection-gap signals can originate from the learning loop, but the resolution belongs in Connections.

### Ledger

Ledger is a first-class trust destination, lower priority than daily work.

Ledger records:

- Proposed signals.
- Approvals, edits, rejections, and snoozes.
- External actions executed through connectors.
- Outcomes and source breadcrumbs.
- Brain learning proposals.
- Accepted, denied, reverted, and superseded brain changes.

Ledger should be filterable by action, source, date, actor, and brain-change type. It should be readable enough for a founder, not just an audit log dump.

### Onboarding

Onboarding can use more generous editorial pacing than the daily app. It should make "connecting is seeding the brain" feel immediate.

Key requirements:

- Connect Gmail first.
- Connect Calendar next when relevant.
- Show that ConnectAI is deriving the company brain from connected sources.
- Do not over-explain internal architecture.
- Emphasize that nothing sends or changes without approval.

## Layout and Density

Use generous spacing for onboarding, empty states, and first-run education. Use denser, work-focused layout for Signals, Brain, Connections, Ledger, and global Ask.

No nested cards. Cards are allowed for repeated items, dialogs, and framed tools, but page sections should not become cards inside cards.

Signals should fit the decision moment without heavy scrolling. If the evidence or draft is too long, use progressive disclosure with source previews, not an endlessly tall card.

## Components

### Buttons

Buttons should be plain and literal:

- "Approve"
- "Approve and send"
- "Edit"
- "Reject"
- "Snooze"
- "Accept learning"
- "Deny"
- "Revert"
- "Reconnect"

All pressable elements need hover, focus, active, disabled, and loading states.

Active press feedback:

```css
transform: scale(0.98);
transition: transform 120ms var(--ease-out);
```

### Focus

Use a visible forest focus ring:

- Dark: `0 0 0 3px rgba(63, 155, 130, 0.34)`
- Light: `0 0 0 3px rgba(37, 109, 90, 0.22)`

### Cards and Panels

Product panels use quiet borders and low elevation. Dark panels should feel like layers of an instrument, not floating glass.

Recommended dark panel:

```css
background: #1B231E;
border: 1px solid rgba(243, 241, 232, 0.10);
border-radius: 12px;
box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
```

Recommended light panel:

```css
background: #FFFFFF;
border: 1px solid rgba(23, 32, 27, 0.12);
border-radius: 12px;
box-shadow: 0 1px 0 rgba(255, 255, 255, 0.60) inset, 0 8px 28px rgba(23, 32, 27, 0.08);
```

## Motion

Motion is calm, precise, and stateful. No bounce.

Use:

- `--ease-out`: `cubic-bezier(0.23, 1, 0.32, 1)`
- `--ease-in-out`: `cubic-bezier(0.77, 0, 0.175, 1)`
- `--dur-fast`: `120ms`
- `--dur-base`: `200ms`
- `--dur-slow`: `320ms`

Motion rules:

- Animate transform and opacity by default.
- Use color and border transitions for state changes.
- Avoid page-load choreography in the product app.
- Do not animate keyboard-triggered command palette or global Ask open in a way that delays use.
- Use `prefers-reduced-motion` for every movement.

Delight should be concentrated in:

1. Brain learning diffs.
2. The moment a Signal decision records cleanly.
3. Onboarding's brain-seeding progress.

Do not celebrate every learning capture. The product should feel like it is improving quietly.

## Copy System

Preferred nouns:

- Signals
- Brain
- Learning review
- Connections
- Ledger
- Source
- Breadcrumb
- Draft
- Evidence
- Rationale
- Freshness
- Coverage

Preferred verbs:

- Notice
- Propose
- Approve
- Edit
- Reject
- Snooze
- Accept
- Deny
- Revert
- Connect
- Ask

Avoid:

- Autopilot
- AI-powered
- Supercharge
- Unleash
- Seamless
- Mission-critical
- Revolutionary
- Copilot as the primary frame

## Accessibility

Requirements:

- WCAG 2.2 AA contrast.
- Visible focus on all interactive elements.
- Full keyboard access for sidebar, global Ask, Signal review, batch review, Learning review, and Ledger filters.
- Reduced motion support.
- No color-only status.
- Source, freshness, confidence, and connection states need text labels.
- Touch targets should be at least 40px where practical.

Dark mode must not use low-contrast gray text on charcoal. Muted text still needs to be readable for long sessions.

## Implementation Notes

The current `apps/web` substrate uses MUI plus Tailwind and an older early palette with Inter. Future implementation should migrate to the ConnectAI token system:

- Replace Inter with Geist for UI.
- Add Newsreader for editorial display moments.
- Add Geist Mono for metadata.
- Replace the current legacy app palette with atelier dark plus quiet instrument light tokens.
- Keep MUI and Tailwind aligned through a shared token source.
- Prefer semantic tokens such as `--bg`, `--surface`, `--panel`, `--fg`, `--accent`, and `--line` over raw primitive values in product code.

The downloaded UI kit is useful as a visual and interaction reference, but it is not production code. Its older topbar/sidebar and separate Ask destination should be superseded by this document:

- Sidebar-only shell.
- Signals, not "take-action feed."
- Global Ask, not an Ask sidebar item.
- Brain with Learning review.
- Ledger as a first-class trust destination.
