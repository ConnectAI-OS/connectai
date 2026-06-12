# ConnectAI Business Plan

> **Positioning note (2026-06-12).** Current direction: ConnectAI is **self-hostable infrastructure**, a governed-raw company-brain **database** plus an **MCP server** that agents and apps build on, offered in **two modalities** (self-host as the primary path, managed cloud as the second). The self-improving-company loop this plan reasons about (Signals, one-tap approvals, learning diffs) is a **reference proof-of-concept** on that substrate; signal/insight generation and proactive "next action" prompting are **deferred**, not the near-term product. The live SaaS keeps running the loop as a demo. The market and cost reasoning below predate the reframe and assume the loop as the headline; re-read them with the substrate (database + MCP) as the thing being sold. See [CON-41](/CON/issues/CON-41) and the repo `README.md`.

> Market reasoning, cost structure, and risks for ConnectAI, the self-improving company OS for SMB owner-operators. As of May 2026. Monetization is deliberately deferred (see section 2). Competitor proof points are sourced from `COMPETITIVE_LANDSCAPE.md`; the product thesis and moat are sourced from `SELF_IMPROVING_COMPANY_REFRAME.md`.

---

## 1. Executive summary

ConnectAI is a managed company OS for small-business owner-operators: connect the tools you already use (Gmail, Slack, Granola, the CRM, the accounting tool, the DM inboxes), ConnectAI ingests them into a derived company brain, and AI workers run Sales, Finance, Marketing, and Operations by proposing actions you approve with one tap. The defensible part is the learning loop: every time the owner edits a proposed action before approving it, the worker gets better at that specific business. It is built for the non-technical owner-operator (the plumber, the salon owner, the three-person agency) who will never hire an engineer to wire up agents, never write a skill file, and should never have to manage another system. Why now: the frontier models are finally good enough to operate a business loop end to end, the cost of inference is falling fast enough to make always-on ingestion economical, and the breadth competitors have shipped multi-function suites but none has a real self-improving brain that learns from the owner's edits. That intersection (non-technical owner, whole company, ingested brain, one-tap approve, learns from your edits) is the open white space documented in `COMPETITIVE_LANDSCAPE.md`.

---

## 2. Business model (working assumption)

ConnectAI will be a hosted, subscription product. The exact pricing, packaging, and unit economics are deliberately deferred and will be decided later, so everything in this section is provisional. The one guiding principle we hold to is that pricing should align with the value delivered to the owner (the owner-hours saved and the outcomes produced), not a per-seat tax on a business that has few or no seats to begin with. How that principle gets expressed in actual prices and packages is an open question for a later pass.

---

## 3. Market

Qualitative sizing only. Precise TAM figures are not fabricated here; the points below note where real sizing work is still needed before any number is asserted.

- **US SMB owner-operators and very-small service businesses are a large, fragmented base.** The target is the plumber, the salon owner, the independent agency, the solo professional services firm: businesses with few or no employees where the owner personally runs Sales, Finance, Marketing, and Operations. This is precisely the population that will never hire an engineer to build a self-improving loop for themselves, which is the whole reason ConnectAI exists (see `SELF_IMPROVING_COMPANY_REFRAME.md` section 1).
- **The segment is enormous in count and underserved in software depth.** The defining trait is not company size in revenue but the absence of staff to delegate to: the owner is the bottleneck, and that bottleneck is the buying trigger.
- **Global expansion is plausible but gated on connectors and payments.** The same owner-operator profile exists worldwide; the constraint is supported tool connectors and payments coverage per market, not demand.
- **Competitor traction is the firm proof point that the segment is real and monetizing.** Motion reports 10k+ B2B customers and mid-eight-figure ARR (per `COMPETITIVE_LANDSCAPE.md`), which confirms the SMB AI-suite segment is real and paying today. ConnectAI's reachable share of that is the number that still needs real sizing.

**Bottom line:** the segment is large and clearly buying AI suites already; the honest gap is a real bottom-up sizing exercise. That pass is still owed: US Census / SBA small-business counts, segmented by the verticals where the connector set lands first, before any revenue projection is committed to.

---

## 4. Cost structure

| Cost | Nature | Notes |
|------|--------|-------|
| **LLM inference** | Variable, per workspace | The inference each worker consumes to ingest, reason, and propose actions. Scales with how much real work workers do for a business. The dominant variable cost tied to product usage. |
| **Managed browser infrastructure** | Variable, per session | For the browser-use connectors (tools with no clean API), each session runs on managed, anti-detection browser infrastructure and carries a per-session cost. This scales with how many browser-driven actions workers take and is the other genuinely variable infrastructure line. |
| **Hosting** | Largely fixed, scales in steps | Multi-tenant cloud, the data lake (the durable derived-intelligence zone plus tightly governed raw ingestion per `SELF_IMPROVING_COMPANY_REFRAME.md` section 3), the database, and the runtime. Grows in steps with tenant count, not linearly per request. |
| **Team** | Fixed, dominant early | A small founding team (engineering, plus go-to-market) is the largest cost line until scale. |

The structural point: the two genuinely variable lines are inference and managed browser sessions, both of which track product usage. Hosting is mostly fixed with step changes, and the team is the dominant fixed line in the early stage.

---

## 5. Key risks

- **Trust and privacy.** A company brain ingests a business's most sensitive systems (email, Slack, CRM). The model depends on owners trusting ConnectAI with that. The mitigation is architectural: a derived-durable lake with ephemeral or tightly governed raw content (per `SELF_IMPROVING_COMPANY_REFRAME.md` section 3), learning from owner edits and outcomes rather than from stored customer messages. Privacy is treated as a feature, not apologized for as a constraint. If trust breaks, the whole thing breaks, because ingestion is the precondition for the brain.
- **Commoditization speed (mindshare is not revenue).** The frontier moves weekly and open-source entrants appear fast (Paperclip went 0 to 44k GitHub stars in three weeks with zero revenue and no moat, per `COMPETITIVE_LANDSCAPE.md`). Mindshare can be captured with no value captured. The bet is that the per-business accrued brain and the edit-driven learning loop are the one asset a fast-moving frontier does not hand to everyone for free.
- **A competitor (Motion) adding a learning layer.** Motion is the strongest threat on breadth, price, and distribution (10k+ customers, mid-eight-figure ARR). Today it has no self-improving brain, which is exactly the seam ConnectAI attacks. If Motion ships a learning layer, it becomes the dominant threat, because it already has the breadth and the customers. The defense is to build the edit-driven learning loop deep and fast enough that the per-business accrued brain is a real switching cost before a breadth player can bolt learning on.
