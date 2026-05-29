# CoBrain Business Plan

> Consolidated numbers and plan for CoBrain, the self-improving company OS for SMB owner-operators. As of May 2026.
>
> This doc owns the revenue model, unit economics, market reasoning, cost structure, and break-even sketch. It deliberately does NOT re-argue which go-to-market angle to lead with, what stays open vs proprietary, or the license choice. That analysis lives in `BUSINESS_ANGLES.md` and is referenced here, not duplicated. Competitor pricing is sourced from `COMPETITIVE_LANDSCAPE.md`. The product thesis and moat are sourced from `SELF_IMPROVING_COMPANY_REFRAME.md`.
>
> All dollar figures in the unit-economics, cost-structure, and break-even sections are illustrative, not measured. They exist to show how the model behaves, not to assert real traction or real costs.

---

## 1. Executive summary

CoBrain is a managed company OS for small-business owner-operators: connect the tools you already use (Gmail, Slack, Granola, the CRM, the accounting tool, the DM inboxes), CoBrain ingests them into a derived company brain, and AI workers run Sales, Finance, Marketing, and Operations by proposing actions you approve with one tap. The defensible part is the learning loop: every time the owner edits a proposed action before approving it, the worker gets better at that specific business. The product is built for the non-technical owner-operator (the plumber, the salon owner, the three-person agency) who will never hire an engineer to wire up agents, never write a skill file, and should never have to manage another system.

Why now: the frontier models are finally good enough to operate a business loop end to end, the cost of inference is falling fast enough to make always-on ingestion economical, and the breadth competitors (Motion at a $29/mo seat price, Gooseworks at $99 to $299/mo) have shipped multi-function suites but none of them has a real self-improving brain that learns from the owner's edits. That intersection (non-technical owner + whole company + ingested brain + one-tap approve + learns from your edits) is the open white space documented in `COMPETITIVE_LANDSCAPE.md`. CoBrain is the bet that the company brain plus the edit-driven learning loop is the one asset a competitor cannot quickly copy, because it accrues per business over time.

---

## 2. Revenue model

The primary business is the hosted product (Angle 1 in `BUSINESS_ANGLES.md`). Revenue has three components, all on the same workspace.

| Component | What it is | Why it is structured this way |
|-----------|------------|-------------------------------|
| **Per-worker subscription** | Around $30/mo per active worker. A worker is a configured role (a Sales worker, a Finance worker, etc.). | The predictable base. It scales with how much of the company the owner has handed over, not with seats of human users. An owner-operator is one human but can run several workers. |
| **Inference pass-through at 120%** | The LLM inference each worker actually consumes, billed at 120% of CoBrain's metered cost. Inference is passed through with a 20% margin, never resold at a loss. | Makes inference margin-positive by construction. CoBrain never loses money when a worker thinks harder, so there is no incentive to ration tokens. We make slightly more as workers do more real work. |
| **Platform fee on GPV** | Around 0.5% of customer gross payment volume (GPV) routed through Stripe Connect (invoices collected, payments processed on the owner's behalf). | Ties CoBrain's upside to money actually moving through the business loop. The more of the business that runs through CoBrain, the more CoBrain earns. |

### Why this aligns incentives

A per-seat SaaS makes the same money whether the product is used heavily or sits idle, so its incentive is to sell seats and minimize cost-to-serve (including rationing the AI). CoBrain's three lines all move in the same direction as customer value: we earn more as more of the business runs through the loop. The per-worker base grows when the owner trusts CoBrain with another function. The inference line grows when workers do more real work (and it is margin-positive, so we want them to). The GPV fee grows when real revenue flows through the loop. This is the alignment named in `SELF_IMPROVING_COMPANY_REFRAME.md` section 5 ("burn tokens, not headcount"): for an SMB the headcount being displaced is the owner's own hours, so the north-star metric is owner-hours removed, and the pricing rewards pushing more of the business through the loop rather than rationing it.

---

## 3. Unit economics (illustrative)

A single workspace, walked through one month. Assumptions are stated explicitly and are illustrative, not measured.

**Assumptions (illustrative):**

- The owner runs **2 workers** (say, a Sales worker and an Operations worker).
- CoBrain's **metered inference cost** for that workspace is **$40/mo** (the raw cost CoBrain pays its inference provider).
- The business routes **$8,000/mo of GPV** through Stripe Connect (invoices and payments CoBrain collects on the owner's behalf).
- Stripe's own processing fees are paid by the owner to Stripe directly and are not part of CoBrain's revenue or cost here; the 0.5% platform fee is CoBrain's take on top.

**Monthly revenue for this workspace:**

| Revenue line | Calculation | Amount (illustrative) |
|--------------|-------------|-----------------------|
| Per-worker subscription | 2 workers x $30 | $60.00 |
| Inference pass-through (120%) | $40 metered cost x 1.20 | $48.00 |
| Platform fee on GPV | 0.5% x $8,000 | $40.00 |
| **Total monthly revenue** | | **$148.00** |

**Margin on the inference line specifically:**

| | Amount (illustrative) |
|---|---|
| Billed to customer (120%) | $48.00 |
| CoBrain's metered cost (100%) | $40.00 |
| **Margin on inference** | **$8.00 (positive by construction)** |

The inference line can never be a loss: it is billed at a fixed 1.20x markup over the metered cost, so it contributes $8 of gross margin in this example and contributes positive margin at any usage level. The subscription and GPV lines are gross margin against the cost structure in section 5 (hosting, browser infrastructure, team). Blended illustrative revenue here is roughly $148/mo for a 2-worker workspace; a heavier workspace (more workers, more GPV, more inference) scales all three lines up together.

---

## 4. Outcome-based pricing as an upside lever

Outcome-based pricing (pay per result: pay when the AI actually books the meeting, collects the invoice, or resolves the ticket) is the upside lever, not the launch model. It is Angle 4 in `BUSINESS_ANGLES.md`: a pricing wedge layered on the hosted product, not a separate product.

Sierra proved pay-per-resolution works at enterprise scale (see the enterprise context in `COMPETITIVE_LANDSCAPE.md`). Nobody has translated "pay when the result actually happens" down to the SMB owner-operator tier. It pairs naturally with the GPV platform fee already in the model, since both tie CoBrain's revenue to real outcomes rather than to seats or time. The plan is to prototype it as a pricing experiment inside the hosted product (for example, a per-collected-invoice or per-booked-appointment fee) where it can differentiate against the breadth competitors who price per seat (Motion at $29/mo) and structurally cannot match outcome pricing without rebuilding their economics. Treat it as a lever to pull once the core three-line model is validated, not a day-one commitment.

---

## 5. Market

Qualitative sizing only. Precise TAM figures are not fabricated here; the points below note where real sizing work is needed before any number is asserted.

- **US SMB owner-operators and very-small service businesses are a large, fragmented base.** The target is the plumber, the salon owner, the independent agency, the solo professional services firm: businesses with few or no employees where the owner personally runs Sales, Finance, Marketing, and Operations. This is precisely the population that will never hire an engineer to build a self-improving loop for themselves, which is the whole reason CoBrain exists (see `SELF_IMPROVING_COMPANY_REFRAME.md` section 1).
- **The segment is enormous in count and underserved in software depth.** The defining trait is not company size in revenue but the absence of staff to delegate to: the owner is the bottleneck. That bottleneck is the buying trigger.
- **Global expansion is plausible but gated on connectors and payments.** The same owner-operator profile exists worldwide; the constraint is supported tool connectors and Stripe Connect coverage per market, not demand.
- **Competitor traction is the only firm data point.** Motion reports 10k+ B2B customers and mid-eight-figure ARR at a $29/mo entry (per `COMPETITIVE_LANDSCAPE.md`), which confirms the SMB AI-suite segment is real and monetizing today. CoBrain's reachable share of that is **the number that needs real sizing**: a proper TAM/SAM/SOM pass using US Census / SBA small-business counts, segmented by the verticals where the connector set lands first, before any revenue projection is committed to.

**Bottom line:** the segment is large and clearly buying AI suites already; the honest gap is a real bottom-up sizing exercise, which this plan flags rather than guesses.

---

## 6. Cost structure

| Cost | Nature | Notes |
|------|--------|-------|
| **LLM inference** | Pass-through, not a cost center | Billed to the customer at 120% of metered cost. By construction it contributes positive margin, so it is not a cost center: it is a margin-positive revenue line (see section 3). |
| **Managed browser infrastructure** | Variable, per-session | For the browser-use connectors (tools with no clean API), each session on managed, anti-detection browser infrastructure carries a per-session cost. This scales with how many browser-driven actions workers take and is the main genuinely variable infrastructure cost. Candidate to meter into the inference pass-through model or the per-worker base as usage data comes in. |
| **Hosting** | Largely fixed, scales in steps | Multi-tenant cloud, the data lake (the durable derived-intelligence zone plus tightly governed raw ingestion per `SELF_IMPROVING_COMPANY_REFRAME.md` section 3), database, and the runtime. Grows in steps with tenant count, not linearly per request. |
| **Human cost of the team** | Fixed, the dominant cost early | A small founding team (engineering, plus go-to-market) is the largest cost line until scale. This is what break-even must cover (section 7). |

The key structural point: **inference is not a cost center.** The two costs that actually need watching are managed browser sessions (the only sharply variable infrastructure line) and the team (the dominant fixed line early on). Hosting sits in between, mostly fixed with step changes.

---

## 7. The open-source angle's role in the plan

Open source is a distribution and funnel play, not a revenue product, and it is sequenced after the hosted product is validated. The harness layer (the `Connector` contract, the loop scaffolding, the ingestion plumbing) would be released under a fair-source license (FSL) to win developer mindshare and pull in the long tail of connectors via community contribution, while the company brain, the learning loop, and the managed multi-tenant ingestion stay proprietary. That is the crown-jewel boundary: open the substrate, keep the asset that accrues per business.

The full analysis (why FSL over MIT/Apache or AGPL, the open-vs-proprietary layer table, the open-core monetization evidence from n8n / Supabase / Sentry, and the sequencing of all four angles) lives in `BUSINESS_ANGLES.md` and is not repeated here. For the purposes of this plan: open source is a customer-acquisition channel, the hosted product is the revenue, and the learning loop stays closed in every angle.

---

## 8. Key risks to the business model

- **Trust and privacy.** A company brain ingests a business's most sensitive systems (email, Slack, CRM). The model depends on owners trusting CoBrain with that. The mitigation is architectural: a derived-durable lake with ephemeral or tightly governed raw content (per `SELF_IMPROVING_COMPANY_REFRAME.md` section 3), learning from owner edits and outcomes rather than from stored customer messages, and FSL self-host as a trust option for the wary. Privacy is marketed as a feature, not apologized for as a constraint. If trust breaks, the revenue model breaks, because ingestion is the precondition for the brain.
- **Commoditization speed (stars are not ARR).** The frontier moves weekly and open-source entrants appear fast (Paperclip went 0 to 44k GitHub stars in three weeks with zero revenue and no moat, per `COMPETITIVE_LANDSCAPE.md`). Mindshare can be captured with no value captured. The funnel play in section 7 must not be mistaken for the business: the hosted product and the proprietary learning loop are where revenue lives.
- **Competitor (Motion) adding a learning layer.** Motion is the strongest threat on breadth, price, and distribution (10k+ customers, $29/mo entry). Today it has no self-improving brain, which is exactly the seam CoBrain attacks. If Motion ships a learning layer, it becomes the dominant threat because it already has the breadth and the customers. The defense is to build the edit-driven learning loop deep and fast enough that the per-business accrued brain is a real switching cost before a breadth player can bolt learning on.

---

## 8a. Other model risks worth naming

- **Low volume per business** can starve statistical learning; mitigated because the edit signal is high-value at any volume and cross-business structural meta-learning lifts the day-one baseline (see `SELF_IMPROVING_COMPANY_REFRAME.md` sections 4 and 6).
- **Inference price moves.** The 120% pass-through protects the margin on inference regardless of provider price changes, but a sharp drop in inference cost shrinks the absolute dollars on that line, nudging more of the revenue weight onto the subscription and GPV lines.

---

## 9. Break-even sketch (illustrative)

This is reasoned qualitatively and is illustrative, not a forecast. It exists to show the shape of the math, not to commit to a number.

**Assumptions (illustrative):**

- Blended revenue per paying workspace is roughly **$150/mo** (consistent with the $148 worked example in section 3, rounded).
- The team and fixed costs (section 6) for a small founding team total roughly **$150,000/mo** (illustrative: a handful of people plus hosting and tooling).
- Variable costs per workspace (managed browser sessions; inference is excluded because it is a margin-positive pass-through) are small relative to the $150 blended revenue, so for a sketch we treat the $150 as near-fully contributing to fixed-cost coverage.

**Sketch:**

| | Amount (illustrative) |
|---|---|
| Fixed monthly burn (small team + hosting) | $150,000 |
| Blended revenue per workspace | $150/mo |
| **Paying workspaces to break even** | **$150,000 / $150 = ~1,000 workspaces** |

So roughly **on the order of 1,000 paying workspaces** at the illustrative blended monthly revenue would cover a small team. The sensitivities are obvious from the arithmetic: heavier workspaces (more workers, more GPV) raise the blended revenue and lower the count needed; a larger team raises it. Two of the three revenue lines (inference pass-through and GPV fee) grow with usage rather than seat count, so blended revenue per workspace should rise as customers hand more of the business to the loop, which improves break-even over time. Treat the ~1,000 figure as a directional sketch to be replaced once real blended revenue and real cost data exist.

---

## 10. Cross-references

- **Which angle to lead with, open vs proprietary boundary, license choice, OSS monetization evidence:** `BUSINESS_ANGLES.md` (not duplicated here).
- **Competitor pricing and positioning (Motion $29/mo, Gooseworks $99 to $299/mo, the white-space intersection):** `COMPETITIVE_LANDSCAPE.md`.
- **The product thesis, the five-layer loop, the company brain, the moat:** `SELF_IMPROVING_COMPANY_REFRAME.md`.
- **The pivot scope and build sequence:** `SELF_IMPROVING_COMPANY_PIVOT.md`.
