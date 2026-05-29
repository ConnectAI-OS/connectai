# CoBrain

> The self-improving company OS for small business.

CoBrain connects the tools a business already uses (Gmail, Slack, Granola, the CRM, the accounting tool), derives a durable **company brain** from them, and runs continuous agents that proactively propose actions. The owner approves each one with a single tap, and every edit they make teaches the system their voice. The company gets measurably better at running itself every week, with the owner always at the edge.

This is the commoditized version of the "recursive self-improving company" thesis: not a co-pilot bolted onto an existing tool, but a company that senses, decides, acts, and learns on its own, governed by one-tap approvals an owner already trusts.

## Status

Founding strategy and architecture. No product code yet. See `planning/` for the thinking:

- **`planning/SELF_IMPROVING_COMPANY_REFRAME.md`**: the why. Maps the five-layer self-improving-company loop and where the opportunity sits.
- **`planning/SELF_IMPROVING_COMPANY_PIVOT.md`**: the what and how. Greenfield build plan, system architecture, the hybrid API + browser-use connection model, and a two-slice MVP.
- **`planning/COMPETITIVE_LANDSCAPE.md`**: the field. Where CoBrain sits against Stafr, Gooseworks, Motion, Ema, Paperclip, Goose, and the rest.
- **`planning/BUSINESS_ANGLES.md`**: the business models on the table, including the open-source agent-harness angle.

CoBrain lifts hardened pieces (credential vault, the Gmail connector) from the existing Stafr codebase (`crew-workforce`) and rebuilds the agent loop from scratch, because the old loop's core abstraction is the wrong shape. See the pivot doc for the keep-vs-rebuild line.
