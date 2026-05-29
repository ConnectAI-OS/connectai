# Go-To-Market

> How CoBrain reaches its first paying owner-operators, and the wedge it uses to get there. As of May 2026.
> Companion to `COMPETITIVE_LANDSCAPE.md` (where we sit), `BUSINESS_ANGLES.md` (how we make money), `SELF_IMPROVING_COMPANY_REFRAME.md` (the thesis), and `SELF_IMPROVING_COMPANY_PIVOT.md` (what we build first). This doc does not restate those. It assumes them.

CoBrain is the self-improving company OS for SMB owner-operators. The loop: ingest the tools a business already uses, derive a company brain, propose actions, the owner approves with one tap, the system learns from the edits. The hosted vertical product (Angle 1 in `BUSINESS_ANGLES.md`) is the GTM surface. Everything below sequences how that product finds its first users and grows.

---

## 1. Who we sell to

The thesis is sharpest where the owner *is* the company. A solo operator has no IT department, no ops hire, no engineer to wire up integrations, and no slack in their week. They feel the busywork most directly because every unanswered email and every uninvoiced job is their own evening. They are also the user for whom "connect the tools you already use and watch it propose your first action" is least intimidating, because they already do all of this themselves by hand.

We lead with solo and very-small (1 to 5 person) service businesses, then expand outward from there as the connector breadth grows.

### Segment profiles

| Segment | Who they are | Tools they already live in | Why they fit the ingest-and-propose model | Pain the loop removes |
|---------|--------------|----------------------------|--------------------------------------------|------------------------|
| **Home services** (plumbers, electricians, HVAC, cleaners, landscapers) | Owner-operator plus maybe a couple of techs. On the tools all day, at a desk almost never. | Gmail, a scheduling tool (Jobber, Housecall Pro, ServiceTitan, or just calendar), texts, QuickBooks or a shoebox. | Inbound leads arrive by email and form and go cold while they are on a job. Invoices lag. The brain (rates, service area, "always offer a Tuesday slot") is entirely in the owner's head. | "Three leads went cold, I drafted re-engagement replies, approve to send." "This job is done and uninvoiced, here is the invoice." |
| **Solo professional practices** (independent lawyers, accountants, therapists, consultants, designers) | A licensed or credentialed individual whose time is the product. Billable hours are the constraint. | Gmail, calendar, a CRM or spreadsheet, an accounting/invoicing tool, document storage. | High-value, low-volume relationships where reply latency and follow-up discipline directly drive revenue. The voice matters, so edit-driven learning is exactly the signal. | "This prospect asked about availability twice, here is a reply in your voice and three open slots." "This client is 14 days overdue, here is a gentle nudge." |
| **Small agencies** (3 to 10 person marketing, creative, dev shops) | A founder who still sells and delivers, with a tiny team. Closest to "semi-technical" but still no one to build integrations. | Email, Slack, a CRM (HubSpot free tier, Pipedrive), project tools, invoicing. Meeting notes via Granola or similar. | Richest multi-tool signal of the four. The brain spans sales pipeline, delivery status, and client comms. Granola transcripts are the "office hours that regenerate the brain" from the reframe. | "This deal has gone quiet since the proposal, here is a follow-up." "This client raised scope creep on the call, here is a note and a suggested reply." |
| **E-commerce sole operators** (single-founder Shopify/Etsy stores, drop-shippers, makers) | One person doing sourcing, listings, support, and fulfilment. | Shopify/Etsy admin, Gmail, support inbox, social DMs, a spreadsheet. | Support volume and follow-up are relentless and repetitive, which is the highest-leverage place for proposed-action automation. Much of this lives behind web UIs with no clean API, the browser-use connector's home turf. | "Five support emails are unanswered over 24 hours, here are drafted replies." "This customer asked about a refund twice, here is a reply in your voice." |

### Recommended beachhead: home services

We recommend **home services** as the launch beachhead, with **solo professional practices** as the fast-follow.

The reasons:

- **The pain is acute and the cause is structural, not a skills gap.** A plumber is physically unable to answer a lead at 2pm because their hands are in a wall. The lost lead is not laziness, it is the shape of the job. CoBrain's "I noticed, I drafted, tap to approve" loop maps onto that gap exactly. This is a sharper wedge than the agencies, who *could* in theory hire an ops person.
- **The tool surface is shallow and ingestible.** Most of these owners run on Gmail plus calendar plus one scheduling tool plus QuickBooks. That is close to the MVP-1 surface (Gmail-first, per `SELF_IMPROVING_COMPANY_PIVOT.md` § 9), and the long-tail scheduling tools are exactly the browser-use connector's MVP-2 case.
- **The brain is real and missing.** Rates, service area, availability rules, and tone are all in the owner's head, never written down. CoBrain making that legible and acting on it is immediately valuable, and it is the "if it was not recorded, it did not happen to the AI" point from the reframe made concrete.
- **Dense, referral-driven communities exist.** Trade associations, local contractor groups, supplier networks, and trade-specific forums and Facebook groups are real and word-of-mouth travels fast inside them. That feeds the launch sequence in § 4.
- **Relationship augmentation, not replacement, is an easy sell here.** The owner keeps the phone call and the handshake. CoBrain removes the after-hours admin. That framing (from the reframe's "humans at the edge") lands cleanly with a trade owner who is proud of their craft and wary of "AI pretending to be me."

Solo professional practices are the fast-follow because the value driver is the same (reply latency and follow-up discipline on high-value relationships) while the voice-sensitivity makes the edit-driven learning loop shine, but the trust bar for ingesting client comms is higher, so it benefits from a beachhead's worth of proof first.

E-commerce sole operators are the natural third wave: highest repetitive-support volume and the best showcase for browser-use breadth, deferred only because their tool surface leans more on no-API web UIs that land in MVP-2.

---

## 2. Positioning and the wedge

### Positioning statement

For the solo and very-small service business owner who *is* the whole company, CoBrain is the self-improving company OS that connects the tools you already use, learns how your business actually runs, and each day proposes the work it would do for you, one tap to approve. Unlike AI assistant suites that you have to direct and that never get better at *your* business, CoBrain derives a company brain from your real tools and gets measurably better every week from the edits you would make anyway.

### The wedge: the unoccupied intersection

Per `COMPETITIVE_LANDSCAPE.md`, no verified competitor occupies the full intersection:

**non-technical owner-operator + whole-company (all pillars) + ingests the tools you already use + derives a durable company brain + proposes actions you approve with one tap + learns from your edits.**

The wedge is the *combination*, and specifically the learn-from-the-owner's-edits loop on top of an ingested brain. That is also the part we keep proprietary.

### Crisp contrasts

| Competitor | What they are | Where they stop | CoBrain's line |
|------------|---------------|-----------------|-----------------|
| **Motion** (~$29/mo, 10k+ customers) | The "Microsoft Office of AI agents," broad suite, non-technical SMB, real distribution. | No self-improving / company-brain layer. You direct it, it does not learn your business. | "Motion gives you breadth on day one. CoBrain gives you a company that gets better at *your* business every week. Breadth without a brain is a faster sidekick, not a self-improving company." |
| **Gooseworks** (~$99 to $299/mo) | Autonomous coworkers that "learn and get better," at SMB price. The closest on message. | Scoped to GTM/growth, and starts from agents *you direct* rather than a brain *derived from your existing tools*. | "Gooseworks learns within sales. CoBrain learns across your whole company, and starts by ingesting the tools you already use instead of asking you to direct an agent." |
| **Ema** (enterprise, custom pricing) | "Universal AI employee," learns/adapts/evolves, 200+ connectors, enterprise trust. | Enterprise and RAG-flavored, not "learns from a solo owner's one-tap edits." | We do *not* position as a downmarket Ema. We never lead with "universal AI employee." We lead with the owner-operator and the edit-driven learning. CoBrain is for the person who runs the whole business themselves, which Ema is structurally not built for. |

The standing risk to watch (also in `COMPETITIVE_LANDSCAPE.md`): if Motion adds a learning brain, it becomes the dominant threat because it already has the breadth and the customers. The defensive move is speed on the moat (the brain and the edit-driven loop), not breadth racing.

---

## 3. The onboarding wedge

This is the sharpest single differentiator in the funnel, and it deserves to be the demo, the landing page, and the first-run experience.

**Competitors onboard greenfield: "describe your business" or "tell the agent what to do."** That puts the burden on the owner to articulate, configure, and direct before they see any value. It is a blank page, and a blank page is where SMB owners churn.

**CoBrain onboards by ingestion: "connect the tools you already use and watch it propose your first action."** The owner authorizes Gmail (and, later, a scheduling tool via the browser-use one-time login from `SELF_IMPROVING_COMPANY_PIVOT.md` § 4b). Within minutes CoBrain has derived enough of a brain to surface a real first card: an actual unanswered customer email, with a drafted reply in the owner's voice, one tap to send. The owner's first interaction is *approving real work on their real business*, not configuring a tool.

Why this wins:

- **Time to first value is measured in minutes, against real data, with zero authoring.** No skill files, no prompts, no workflow builder. This is the whole point of commoditizing the engineer-who-improves-the-system, per the reframe.
- **It demonstrates the brain instead of describing it.** The first card *is* the proof that CoBrain understood the business. Showing beats telling.
- **It is the hardest thing for the breadth players to copy quickly,** because it requires the ingestion-and-derive spine, not just more agent templates.

The first-run north star: an owner connects one tool and approves a genuinely useful action within the first session. That single moment is the activation event the entire funnel optimizes toward.

---

## 4. Pricing presentation

The model (from `BUSINESS_ANGLES.md` Angle 1, aligned with the reframe's "burn tokens, not headcount") has three components:

| Component | Amount | What the owner is paying for |
|-----------|--------|------------------------------|
| Per-worker subscription | ~$30/mo per worker | The always-on worker: ingestion, the derived brain, the daily proposals. |
| Inference pass-through | 120% of LLM inference cost | The actual reasoning and drafting the worker does. We make money when the worker does real work, not when it sits idle. |
| Platform fee on GPV | ~0.5% on customer payments routed through Stripe Connect | Money the worker actually moves (invoices collected, payments taken). |

How to present it to an owner-operator (not as three line items in a pitch, but as one honest story):

- **Lead with the alignment, not the arithmetic.** "We charge a flat $30 a month per worker, and we only make more when the worker actually does more work for you. We are not a per-seat tax that bills you the same whether it helps or not." This is a genuinely healthier alignment than per-seat SaaS, and it is worth saying out loud (it is the reframe's "burn tokens, not headcount" point translated to the owner: the thing being replaced is *your own hours*).
- **Frame the inference pass-through as transparency, not a markup.** "You pay the cost of the AI's thinking plus a small margin, itemized. When a worker is doing more for you, you see exactly why the bill moved." Pair this with the per-workspace token budgets and cheap-model-on-ingest split from `SELF_IMPROVING_COMPANY_PIVOT.md` § 2.6 so the number never surprises anyone.
- **Frame the GPV fee as shared upside.** "When the worker collects an invoice you would otherwise have chased, we take half a percent. If it moves no money, we charge nothing on that line."

### The outcome-based pricing experiment (the differentiator)

Per `BUSINESS_ANGLES.md` Angle 4: Sierra proved outcome-based pricing at enterprise scale (pay per resolution), but **nobody has translated "pay when the AI actually books the meeting or collects the invoice" to the SMB owner-operator tier.**

We present this as an *experiment offered inside* the hosted product, not as the whole pricing model:

- **The pitch:** "Don't pay for the AI's effort. Pay when it gets you the result. You pay when it books the meeting. You pay when it collects the invoice. No result, no charge on that action."
- **Why it is a moat in the GTM, not just a price:** it is something the breadth competitors structurally cannot match. Motion's $29/mo seat price is a flat tax on access; it has no notion of paying for a booked meeting. An outcome line is a different *shape* of relationship with the customer, and it pairs naturally with the GPV platform fee already in the model (both are "we win when you win").
- **How to roll it out:** prototype it as an opt-in pricing track for one or two high-signal outcomes (a booked meeting, a collected invoice) inside the beta, measure whether owners prefer it and whether it converts better, and only then decide whether it becomes a headline or stays a niche track. Treat it as a learning experiment, not a launch commitment.

---

## 5. Launch sequence

A staged sequence that protects the trust posture and proves the loop before chasing scale.

### Stage 1: Private beta with hand-picked owner-operators

- **Who:** a small cohort (target on the order of 10 to 30) of home-services owners and a few solo professionals, hand-selected so we can sit with each one through onboarding.
- **Goal:** validate the MVP-1 loop on real businesses (`SELF_IMPROVING_COMPANY_PIVOT.md` § 9): an unanswered email produces a card, the owner edits and approves, the reply sends, and the edit measurably shifts the next draft. The success test is qualitative first: does the loop *feel* good, and does the owner trust the card enough to tap it.
- **Why hand-picked and small:** the moat is the brain and the edit-driven loop, and both need real owner behavior to validate. A small cohort lets us watch every edit, debug trust failures in person, and avoid a public stumble while ingestion of sensitive tools is still hardening. This is also where we run the outcome-based pricing experiment from § 4.
- **What we instrument:** activation (connected a tool and approved a real action in session one), the edit signal (are owners editing before approving, and does the next draft improve), and retention (do they come back to the feed daily).

### Stage 2: Referral and word-of-mouth in vertical communities

- **Mechanism:** the beachhead verticals have dense, trust-based communities (trade associations, local contractor groups, supplier networks, profession-specific forums and groups). Word travels fast inside them, and a trade owner trusts another trade owner far more than an ad.
- **Move:** turn satisfied beta owners into referrers with a simple, honest referral incentive, and seed the loop-in-action content from § 6 into the communities where these owners already gather. Grow within a vertical before jumping to the next, because the brain, the connectors, and the proof points all compound within a vertical.
- **Sequencing of verticals:** home services first (the beachhead), then solo professional practices, then e-commerce sole operators as browser-use breadth lands. Each new vertical reuses the connector and content investment of the prior one.

### Stage 3 (later): the open-source harness as a developer-distribution channel

- **What:** per `BUSINESS_ANGLES.md` Angle 2, once the hosted product works, open-source the connection-and-harness substrate (the `Connector` contract, the loop scaffolding, the ingestion plumbing) under FSL to win developer mindshare and pull in the long tail of connectors via community contribution.
- **Kept strictly distinct from the hosted product.** The derived company brain, the learning loop, and the managed multi-tenant ingestion stay proprietary. The open harness is a distribution and connector-contribution channel, not the revenue product, and not a thing we point owner-operators at. This is the n8n/Sentry shape adapted to keep the crown jewels in.
- **Why later, not now:** stars are not ARR (Paperclip went 0 to 44k stars with zero revenue and no moat). Open-sourcing before the hosted loop is proven would accelerate commoditization of the category without capturing value. This stage is gated on Stage 1 succeeding.

---

## 6. Channels

| Channel | What it is | Why it fits CoBrain |
|---------|------------|----------------------|
| **Vertical communities** | Trade associations, local contractor and trade groups, supplier networks, profession-specific forums and Facebook/Discord groups, e-commerce maker communities. | Where the beachhead owners already gather and trust peers over ads. Word-of-mouth is the primary growth engine in these communities, and it compounds within a vertical. The natural home for Stage 2. |
| **Accountants, bookkeepers, and ops consultants as partners** | The trusted advisors SMB owners *already* let into their sensitive systems (books, invoices, operations). | They are a pre-built trust bridge for the single hardest objection (ingesting sensitive tools). A bookkeeper who already has the owner's QuickBooks access is the ideal party to vouch for and help set up CoBrain. Build a partner/referral track for them, where they look good by bringing their clients a tool that removes admin without touching the relationship. They also map directly onto the Finance pillar of the brain. |
| **Content showing the loop working** | Short, concrete demonstrations of the actual loop: a real unanswered email becoming a drafted card becoming a sent reply, and the next draft visibly improving after an edit. Before/after on "leads that went cold." | The product's single best asset is the loop in motion, because the onboarding wedge (§ 3) is "watch it propose your first action." Showing the brain act beats describing it. This content seeds the vertical communities and gives partners something to share. Avoid abstract "AI employee" messaging, which is exactly where we do not want to sound like a downmarket Ema. |

---

## 7. Risks

The three GTM risks that most threaten the plan, with how we hold each.

| Risk | Why it bites in GTM | How we hold it |
|------|---------------------|----------------|
| **Trust: ingesting sensitive tools** | The wedge requires connecting Gmail, books, CRM, and comms, an owner's most sensitive systems, before they have any reason to trust us. This is the single biggest adoption objection, and it is sharpest in exactly the high-value segments (solo professionals) we want next. | Lead with the privacy posture as a *marketed feature*, not an apology (from the reframe): derived-durable storage, the brain learns from your edits and outcomes, never from stored customer messages. Use the accountant/bookkeeper partner channel as a trust bridge. Hand-hold the private-beta cohort through connection in person. Make the action ledger and reversibility visible so the owner sees exactly what was done. |
| **Over-automation of relationships** | For most SMBs the relationship *is* the business. An owner who feels CoBrain is impersonating them, or who gets burned by one bad autonomous send, churns and warns their whole community. The word-of-mouth that powers Stage 2 cuts both ways. | Be opinionated in both product and positioning that CoBrain augments the owner's relationships and never impersonates the owner's face (the reframe's "humans at the edge"). High-stakes, novel, or emotional moments always stay with the owner. Nothing mutating happens without a tap. Position explicitly as "we remove the busywork, you keep the relationships," which is also the strongest answer to the "AI replaces you" fear. |
| **Commoditization speed** | The frontier moves weekly (Paperclip-style entrants appear constantly). The specific danger: Motion adds a learning brain and out-distributes us, or the category commoditizes before we capture the beachhead. | Compete on the moat, not on breadth: per-business brain accrual and the edit-driven learning loop are what a fast follower cannot copy quickly, because they accrue per business over time. Win a vertical deeply (dense proof, dense referral) rather than racing breadth thinly. Hold the open-source harness for Stage 3 precisely so we do not accelerate the category's commoditization before the hosted moat is real. |

---

## 8. The GTM in one paragraph

CoBrain reaches its first owner-operators by being the only AI company OS that earns trust by *showing*, not describing: a home-services owner connects the Gmail and scheduling tool they already use, and within minutes CoBrain proposes a real reply to a real lead that went cold while they were on a job, one tap to send. That onboarding wedge (ingest your tools, watch it propose your first action) is the funnel, the demo, and the activation event, and it is the hardest thing for the breadth players to copy. We win a vertical deeply through hand-picked beta, peer referral, and content showing the loop in motion, bridged by the accountants and bookkeepers who already hold the owner's trust. We price as a partner, not a tax: flat per-worker, transparent inference pass-through, a small fee only on money actually moved, and an outcome-based track no SMB competitor offers. And we defend the one thing a fork cannot take, the per-business brain and the edit-driven learning loop, holding the open-source harness as a later distribution channel rather than a starting line.
