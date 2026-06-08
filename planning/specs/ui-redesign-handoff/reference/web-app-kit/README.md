# ConnectAI — Web App UI Kit

A cosmetic, interactive recreation of the ConnectAI product. Not production code —
high-fidelity components you can lift and recompose.

Open `index.html`. The flow: **onboarding → connect Gmail → enter the app →
the take-action feed.** Approve / edit / reject cards, ask the brain, browse the
company brain, manage connections. Toggle light/dark from the avatar row.

## Surfaces (from `PRODUCT_SPEC.md`)
- **Onboarding / connect** (`Onboarding`) — connecting *is* seeding the brain.
- **Take-action feed** (`FeedScreen`) — the daily home; insight cards + a read-only proffered insight.
- **Insight card** (`InsightCard`) — the atomic unit. SideBySide: observation (left, read-only) / draft (right, editable). Approve / Edit / Reject. Editing captures the training signal.
- **Ask the brain** (`AskScreen`) — grounded, cited, freshness-stamped answers.
- **Company brain** (`BrainScreen`) — voice / policies / entities / playbooks, each revertible, with a pending-mutation banner.
- **Connections** (`ConnectionsScreen`) — connected / action-required / not-connected; one CTA per problem.

## Files
| File | What |
|------|------|
| `index.html` | Entry — loads React + the kit |
| `kit.css` | All component styles (imports the design tokens) |
| `icons.jsx` | Inline line-icon set (`<Icon name… />`), Lucide-style |
| `ui.jsx` | Sample data (`window.CoData`) + `Sidebar`, `InsightCard` |
| `screens.jsx` | `FeedScreen`, `AskScreen`, `BrainScreen`, `ConnectionsScreen`, `Onboarding` |
| `app.jsx` | Shell, view state, theme toggle |

## Notes
- Components export onto `window` (separate Babel scopes don't share scope).
- Theme is driven by `data-theme` on `<html>`.
- Everything is fake/mock — buttons mutate local state only.
