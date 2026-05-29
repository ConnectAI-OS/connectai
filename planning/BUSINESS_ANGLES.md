# Business Angles

> The business-model options for CoBrain, including the open-source agent-harness angle the founder raised. Sourced from live research on open-source monetization (n8n, Supabase, Sentry, Dify, Activepieces, Composio) plus the competitive landscape. As of May 2026.

## The angles on the table

There are four credible ways to take the self-improving-company concept to market. They are not mutually exclusive; the recommendation at the end sequences them.

### Angle 1: Hosted vertical product (the core bet)

CoBrain as a managed SaaS for SMB owner-operators: connect your tools, get a company brain, approve proposed actions. This is the main product and where the moat lives. Pricing should follow the model already established for Stafr: a per-worker subscription (around $30/mo per worker), plus 120% of LLM inference cost passed through, plus the platform fee (around 0.5%) on customer GPV routed through Stripe Connect. The learning loop and the managed always-on ingestion are the defensible parts and stay proprietary.

### Angle 2: Open-source agent harness + hosted cloud (open-core)

Open-source the connection-and-harness layer (the `Connector` contract, the loop scaffolding, the ingestion plumbing) to win developer mindshare and distribution, while keeping the company brain, the learning loop, and the managed multi-tenant cloud as the paid product. This is the featured angle, detailed below.

### Angle 3: Connector / ingestion infrastructure (the "Composio for company brains")

Sell the ingestion-and-connection layer itself as infrastructure other agent products build on: a unified way to connect a business's tools (API and browser-use) and get a derived, queryable company brain via API. Composio raised a $25M Series A doing the adjacent thing (the tool/connector layer for agents). This is a developer/platform play, a larger surface, and a slower path to SMB revenue. Plausible as a later expansion, not a starting point.

### Angle 4: Outcome-based pricing layer (a pricing wedge, not a separate product)

Sierra proved outcome-based pricing at enterprise scale (pay per resolution). Nobody has translated "pay when the AI actually books the meeting or collects the invoice" to the SMB owner-operator tier. This pairs naturally with the GPV platform fee already in the model and could be the pricing innovation that differentiates Angle 1. Worth prototyping as a pricing experiment inside the hosted product.

## The open-source angle, in detail

### What the research says about monetizing OSS

- **Pure hosting is not defensible.** PostHog's own write-up is blunt: hosting the OSS for customers invites hosting-provider competition. The durable winners pair free self-host with a managed cloud plus enterprise features: n8n (~$40M ARR, $2.5B valuation), Supabase (~$70M ARR), Sentry (~$100M ARR, approximate). The OSS is the adoption funnel, not the revenue product.
- **The credible model is open-core + hosted cloud + enterprise tier.** Open the substrate, charge for the always-on managed service and the proprietary differentiator.

### What stays open vs proprietary

| Layer | Open | Proprietary |
|-------|------|-------------|
| `Connector` contract + reference API connectors | Yes (funnel) | |
| Loop scaffolding / orchestration primitives | Yes (funnel) | |
| Browser-use session capture pattern | Partial | Managed browser infra, anti-detection |
| The derived **company brain** | | Yes (moat) |
| The **learning loop** (edit to brain mutation) | | Yes (moat) |
| Managed multi-tenant ingestion + hosting | | Yes (revenue) |

The rule from the research: the value is in the data and the trust boundary, not the code. Keep the learning loop and managed ingestion closed; open only what drives adoption.

### Recommended license: FSL (or BSL), not MIT/AGPL

This product is exactly the case the Functional Source License was built for: a SaaS-shaped harness a competitor could trivially fork into a hosted clone.
- **MIT/Apache** invites that fork. Correct only if OSS is pure ecosystem strategy with no direct revenue (the Goose/Paperclip choice).
- **AGPLv3** stops the SaaS clone but is banned by policy at many of the enterprises you want as buyers.
- **FSL** blocks competing commercial hosting, then converts to Apache/MIT after two years (preserving community goodwill) and dodges AGPL's corporate-policy problem. Sentry's design. **BSL/BUSL** is a heavier alternative with a longer fuse.

### Risks of going open-source for this product

- **The value isn't the code; it's the data and trust boundary.** Open-sourcing the harness hands a forker the substrate while you were counting on selling the hosted version. Mitigated by the license choice and by keeping the learning loop proprietary.
- **Trust tension.** A company brain ingests a business's most sensitive systems (email, Slack, CRM). Self-host helps trust, but a permissive license simultaneously arms competitors. FSL threads this.
- **Stars are not ARR.** Paperclip went 0 to 44k stars in three weeks with zero revenue and no moat; Goose is deliberately given away. An open-source company harness can win mindshare fast and capture no value.
- **Commoditization speed.** The frontier moves weekly. Open-sourcing accelerates the category's commoditization, which cuts both ways.

## Recommendation and sequencing

1. **Lead with Angle 1 (hosted product).** The moat is the brain and the learning loop, and both must be proprietary. Build and validate the loop on real SMBs first (the MVP in the pivot doc).
2. **Treat Angle 2 (open-core harness) as a distribution play, not the starting point.** Once the hosted product works, open-source the connection-and-harness substrate under FSL to win developer mindshare and pull in the long tail of connectors via community contribution, while the brain and learning loop stay closed. This is the n8n/Sentry shape adapted to keep the crown jewels in.
3. **Hold Angle 3 (connector infrastructure) as a later expansion** if the harness gains adoption and other builders want the ingestion layer as an API.
4. **Prototype Angle 4 (outcome-based pricing) inside Angle 1** as a differentiator that the breadth competitors (Motion at $29/mo seat pricing) cannot easily match.

The throughline: keep the self-improving company brain and the edit-driven learning loop proprietary in every angle. That is the one asset the research says nobody else has and the one a fork cannot take.
