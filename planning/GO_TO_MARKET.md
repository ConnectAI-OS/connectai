# Go-To-Market

> How ConnectAI reaches its first paying customers, and the wedge it uses to get there. As of May 2026.
> Companion to `COMPETITIVE_LANDSCAPE.md` (where we sit), `SELF_IMPROVING_COMPANY_REFRAME.md` (the thesis), and `SELF_IMPROVING_COMPANY_PIVOT.md` (what we build first). This doc does not restate those. It assumes them.

> **Positioning note (2026-06-12, board directive).** ConnectAI's current product direction is **self-hostable infrastructure**: the governed-raw company-brain **database** (`packages/database`) plus the **MCP server** (`apps/api/src/routes/mcp/`) that agents and apps build on. The "self-improving company OS" loop, the Signals feed, one-tap propose-act, and the learning-diff cycle this GTM plan sells are now a **proof-of-concept reference app** running on that substrate, not the near-term product. Proactive insight and signal generation and "next action" prompting are deferred. The live hosted loop stays as a working PoC demo; it is not being removed. This note reframes the positioning only; the go-to-market reasoning below is preserved as written.

ConnectAI is the self-improving company OS. The loop: ingest the tools a business already uses, derive a company brain, propose actions, the owner approves with one tap, the system learns from the edits. The hosted product is the GTM surface. Everything below sequences how that product finds its first users and grows.

The first cohort is the AI-native founder (the YC-batch type) who already believes the self-improving-company thesis, having seen Tom Blomfield describe it. The owner-operator and the other small-business segments are the broad expansion market the same wedge generalizes to, sequenced after the first cohort proves the loop.

---

## 1. Who we sell to

The first buyer is the founder who already believes the thesis. After Blomfield's "self-improving company" talk, a cohort of AI-native founders (the YC-batch type) wants exactly the recursive, ingest-derive-propose-learn loop ConnectAI ships. They are the easiest first sale because we do not have to sell the *idea*, only the execution: the founder who could build the loop themselves but should not burn founder-time hand-building the plumbing. That is the hook. Not "for those who cannot build it," but "for the founder who could build it and should instead buy the AI-native building block and get back to the company."

The thesis then generalizes to the segment where the owner *is* the company. A solo operator has no IT department, no ops hire, no engineer to wire up integrations, and no slack in their week. They feel the busywork most directly because every unanswered email and every uninvoiced job is their own evening. They are also the user for whom "connect the tools you already use and watch it propose your first action" is least intimidating, because they already do all of this themselves by hand. That is the expansion market the wedge opens into, not the first buyer.

We lead with AI-native founders, then expand outward into solo and very-small (1 to 5 person) businesses as the connector breadth and the proof grow.

### Expansion segment profiles

These are the markets the wedge generalizes to once the AI-native founder cohort has proven the loop. They are not the first buyer.

| Segment | Who they are | Tools they already live in | Why they fit the ingest-and-propose model | Pain the loop removes |
|---------|--------------|----------------------------|--------------------------------------------|------------------------|
| **Home services** (plumbers, electricians, HVAC, cleaners, landscapers) | Owner-operator plus maybe a couple of techs. On the tools all day, at a desk almost never. | Gmail, a scheduling tool (Jobber, Housecall Pro, ServiceTitan, or just calendar), texts, QuickBooks or a shoebox. | Inbound leads arrive by email and form and go cold while they are on a job. Invoices lag. The brain (rates, service area, "always offer a Tuesday slot") is entirely in the owner's head. | "Three leads went cold, I drafted re-engagement replies, approve to send." "This job is done and uninvoiced, here is the invoice." |
| **Solo professional practices** (independent lawyers, accountants, therapists, consultants, designers) | A licensed or credentialed individual whose time is the product. Billable hours are the constraint. | Gmail, calendar, a CRM or spreadsheet, an accounting/invoicing tool, document storage. | High-value, low-volume relationships where reply latency and follow-up discipline directly drive revenue. The voice matters, so edit-driven learning is exactly the signal. | "This prospect asked about availability twice, here is a reply in your voice and three open slots." "This client is 14 days overdue, here is a gentle nudge." |
| **Small agencies** (3 to 10 person marketing, creative, dev shops) | A founder who still sells and delivers, with a tiny team. Closest to "semi-technical" but still no one to build integrations. | Email, Slack, a CRM (HubSpot free tier, Pipedrive), project tools, invoicing. Meeting notes via Granola or similar. | Richest multi-tool signal of the four. The brain spans sales pipeline, delivery status, and client comms. Granola transcripts are the "office hours that regenerate the brain" from the reframe. | "This deal has gone quiet since the proposal, here is a follow-up." "This client raised scope creep on the call, here is a note and a suggested reply." |
| **E-commerce sole operators** (single-founder Shopify/Etsy stores, drop-shippers, makers) | One person doing sourcing, listings, support, and fulfilment. | Shopify/Etsy admin, Gmail, support inbox, social DMs, a spreadsheet. | Support volume and follow-up are relentless and repetitive, which is the highest-leverage place for proposed-action automation. Much of this lives behind web UIs with no clean API, the browser-use connector's home turf. | "Five support emails are unanswered over 24 hours, here are drafted replies." "This customer asked about a refund twice, here is a reply in your voice." |

### Recommended first cohort: AI-native founders

We recommend the **AI-native founder** (the YC-batch type, post-Blomfield) as the first cohort, with the owner-operator segments above as the expansion market the wedge generalizes to.

The reasons:

- **The idea is already sold, so we only have to prove execution.** This founder watched the "self-improving company" talk and wants the loop now. We skip the hardest part of an early sale, convincing someone the category should exist, and go straight to "here it is, working." That is a far shorter path to a first paying user than evangelizing the thesis cold.
- **The hook is buy-versus-build, and build is the wrong use of founder-time.** This founder *could* wire up the connectors, stand up a lake, and write the monitoring agent, exactly as YC did with an engineering team. But every hour spent hand-building the plumbing is an hour not spent on the company. ConnectAI is the AI-native building block they buy instead of building, so the recursive loop is running on day one rather than quarter three.
- **The tool surface is modern and ingestible.** These founders already live in Gmail, Google Calendar, Slack, a CRM, Granola, and the usual API-friendly SaaS. That maps cleanly onto the MVP-0 ingest surface (Gmail-first, per `SELF_IMPROVING_COMPANY_PIVOT.md` § 9), with Calendar both a query source and the proof source for the calendar action, without leaning on the long-tail browser-use connectors first.
- **They are articulate, high-signal beta users.** A founder who understands the five-layer loop gives precise feedback on where the learning layer is thin, which is exactly the part of the moat we most need to validate. They edit deliberately, so the edit-driven training signal is clean.
- **They cluster in dense, referral-driven communities.** YC batch channels, founder Slacks and Discords, and AI-builder communities move word fast, and a founder trusts another founder far more than an ad. That feeds the launch sequence in § 5.

The owner-operator segments (home services first, then solo professional practices, then e-commerce sole operators) are the expansion market the wedge opens into once the loop is proven. The value driver generalizes directly: the pain is acute and structural rather than a skills gap (a plumber cannot answer a lead at 2pm because their hands are in a wall), the tool surface is shallow and ingestible, and the brain (rates, service area, availability rules, tone) is real and lives only in the owner's head. The relationship-augmentation framing (from the reframe's "humans at the edge") lands cleanly there too. These segments come after the first cohort because they require the long-tail connectors and a beachhead's worth of proof before the trust bar for ingesting sensitive comms is cleared.

---

## 2. Positioning and the wedge

### Positioning statement

For the AI-native founder who already believes the self-improving-company thesis and could build the loop themselves but should not burn founder-time on the plumbing, ConnectAI is the self-improving company OS that connects the tools you already use, learns how your business actually runs, and each day proposes the work it would do for you, one tap to approve. Unlike AI assistant suites that you have to direct and that never get better at *your* business, ConnectAI derives a company brain from your real tools and gets measurably better every week from the edits you would make anyway. It is the AI-native building block you buy instead of building, and the same loop generalizes down to the owner-operator who *is* the whole company.

### The wedge: the unoccupied intersection

Per `COMPETITIVE_LANDSCAPE.md`, no verified competitor occupies the full intersection:

**whole-company (all pillars) + ingests the tools you already use + derives a durable company brain + proposes actions you approve with one tap + learns from your edits.** The first buyer is the AI-native founder; the same intersection generalizes to the non-technical owner-operator.

The wedge is the *combination*, and specifically the learn-from-the-owner's-edits loop on top of an ingested brain. That is also the part we keep proprietary.

### Crisp contrasts

| Competitor | What they are | Where they stop | ConnectAI's line |
|------------|---------------|-----------------|-----------------|
| **Motion** (~$29/mo, 10k+ customers) | The "Microsoft Office of AI agents," broad suite, non-technical SMB, real distribution. | No self-improving / company-brain layer. You direct it, it does not learn your business. | "Motion gives you breadth on day one. ConnectAI gives you a company that gets better at *your* business every week. Breadth without a brain is a faster sidekick, not a self-improving company." |
| **Gooseworks** (~$99 to $299/mo) | Autonomous coworkers that "learn and get better," at SMB price. The closest on message. | Scoped to GTM/growth, and starts from agents *you direct* rather than a brain *derived from your existing tools*. | "Gooseworks learns within sales. ConnectAI learns across your whole company, and starts by ingesting the tools you already use instead of asking you to direct an agent." |
| **Ema** (enterprise, custom pricing) | "Universal AI employee," learns/adapts/evolves, 200+ connectors, enterprise trust. | Enterprise and RAG-flavored, not "learns from a founder's one-tap edits." | We do *not* position as a downmarket Ema. We never lead with "universal AI employee." We lead with the AI-native founder and the edit-driven learning (and, in expansion, the owner-operator who runs the whole business themselves). ConnectAI is for the person who runs the whole company, which Ema is structurally not built for. |

The standing risk to watch (also in `COMPETITIVE_LANDSCAPE.md`): if Motion adds a learning brain, it becomes the dominant threat because it already has the breadth and the customers. The defensive move is speed on the moat (the brain and the edit-driven loop), not breadth racing.

---

## 3. The onboarding wedge

This is the sharpest single differentiator in the funnel, and it deserves to be the demo, the landing page, and the first-run experience.

**Competitors onboard greenfield: "describe your business" or "tell the agent what to do."** That puts the burden on the user to articulate, configure, and direct before they see any value. It is a blank page, and a blank page is where users churn, even technical founders who have better things to do than fill one in.

**ConnectAI onboards by ingestion: "connect your tools, get a queryable brain and a first insight, with a small proof of action."** The founder authorizes the launch ingestion set, Granola plus Slack plus Gmail plus Google Calendar (the high-signal first-class connectors we have ready by go-to-market, Calendar both feeding the brain and grounding the calendar action), and within minutes ConnectAI has derived enough of a brain that they can *query* it ("what's slipping this week?") and it surfaces a first insight, paired with a small proof of action: an actual unanswered email with a drafted reply in their voice, or a meeting to set on the calendar, one tap to send. The first interaction is *getting a real answer about their real business and approving a real action*, not configuring a tool or directing an agent. The document stores on deck, Google Drive and SharePoint, are covered by browser agents (the browser-use one-time login from `SELF_IMPROVING_COMPANY_PIVOT.md` § 4b) with no integration to build, which is the proof of the "connect anything, no treadmill" wedge: we add coverage by login, not by shipping a new integration each time. For expansion owner-operators the same flow holds, with the long-tail scheduling tools arriving via the same browser-use one-time login.

Why this wins:

- **Time to first value is measured in minutes, against real data, with zero authoring.** No skill files, no prompts, no workflow builder. This is the whole point of commoditizing the engineer-who-improves-the-system, per the reframe.
- **It demonstrates the brain instead of describing it.** The first card *is* the proof that ConnectAI understood the business. Showing beats telling.
- **It is the hardest thing for the breadth players to copy quickly,** because it requires the ingestion-and-derive spine, not just more agent templates.

The first-run north star: a founder connects their tools, queries the brain and gets a useful answer, and approves a genuinely useful action within the first session. That single moment is the activation event the entire funnel optimizes toward.

---

## 4. Pricing (working assumption)

Monetization will be a hosted subscription. The exact pricing and packaging are deliberately deferred and will be decided later, once the loop is proven on real businesses. The only commitment at this stage is a principle: ConnectAI prices as a partner aligned with the value delivered to the owner (the hours saved, the outcomes produced), not a flat per-seat tax that bills the same whether it helps or not. How that principle resolves into specific numbers and tiers is an open question we will answer with evidence from the beta, not pre-commit here.

---

## 5. Launch sequence

A staged sequence that protects the trust posture and proves the loop before chasing scale.

### Stage 1: Private beta with hand-picked AI-native founders

- **Who:** a small cohort (target on the order of 10 to 30) of AI-native founders (the YC-batch type) who already believe the self-improving-company thesis, hand-selected so we can sit with each one through onboarding.
- **Goal (MVP-0/beta):** validate the MVP-0 slice on real companies (`SELF_IMPROVING_COMPANY_PIVOT.md` § 9): the founder connects their tools, queries the derived brain and gets a useful answer, an insight produces a card, they approve a real action and it lands, and the one MVP-0 learning thread, an owner-confirmed policy or preference fact, visibly improves the next draft of that same type. The success test is qualitative first: does the loop *feel* good, and does a founder who could build it themselves judge it worth buying instead.
- **Goal (MVP-1, validated next):** the general edit-driven learning loop, where any edit measurably shifts any next draft, not just the one bounded thread. MVP-0 proves connect-query-approve plus a single learning thread; MVP-1 proves the loop generalizes across edit types. We do not claim the general loop is validated in the beta Stage 1.
- **Why hand-picked and small:** the moat is the brain and the edit-driven loop, and both need real user behavior to validate. A founder cohort gives the sharpest read on the learning layer, lets us watch every edit, debug trust failures in person, and avoid a public stumble while ingestion is still hardening.
- **What we instrument:** activation (connected tools, queried the brain, and approved a real action in session one), the one-thread learning signal (does a confirmed policy or preference fact visibly improve the next draft of that same type), the broader edit signal as an MVP-1 leading indicator (are founders editing before approving), and retention (do they come back to the feed daily).

### Stage 2: Referral and word-of-mouth in founder communities

- **Mechanism:** AI-native founders cluster in dense, trust-based communities (YC batch channels, founder Slacks and Discords, AI-builder communities). Word travels fast inside them, and a founder trusts another founder far more than an ad.
- **Move:** turn satisfied beta founders into referrers with a simple, honest referral incentive, and seed the loop-in-action content from § 6 into the communities where these founders already gather. Prove the loop deeply in the founder cohort before broadening, because the brain, the connectors, and the proof points all compound.
- **Sequencing into expansion:** AI-native founders first (the first cohort), then the owner-operator segments the wedge generalizes to (home services, then solo professional practices, then e-commerce sole operators as browser-use breadth lands). Each expansion segment reuses the connector and content investment of the founder cohort.

---

## 6. Channels

| Channel | What it is | Why it fits ConnectAI |
|---------|------------|----------------------|
| **Founder communities** | YC batch channels, founder Slacks and Discords, AI-builder communities, the spaces where the Blomfield talk circulated. Owner-operator vertical communities (trade associations, contractor groups, supplier networks, profession-specific and maker forums) come in the expansion phase. | Where the first-cohort founders already gather and trust peers over ads. Word-of-mouth is the primary growth engine here, and it compounds. The natural home for Stage 2, with vertical communities opening as expansion lands. |
| **Builders, fractional ops, and trusted advisors as partners** | For the founder cohort, the technical advisors and fractional operators founders already lean on; in expansion, the accountants, bookkeepers, and ops consultants owner-operators *already* let into their sensitive systems. | They are a pre-built trust bridge for the single hardest objection (ingesting sensitive tools). For founders, an advisor who already vouches on tooling is the ideal party to recommend and help wire up ConnectAI; for owner-operators in expansion, a bookkeeper who already holds QuickBooks access plays the same role. Build a partner/referral track where they look good by bringing ConnectAI to people they advise, and note that the bookkeeper case also maps directly onto the Finance pillar of the brain. |
| **Content showing the loop working** | Short, concrete demonstrations of the actual loop: connect tools, query the brain and get a real answer, a real unanswered email becoming a drafted card becoming a sent reply, and the one MVP-0 learning thread, an owner-confirmed policy or preference fact visibly improving the next draft of that same type. (The general loop, where any edit shifts any next draft, is MVP-1 and is shown as what comes next, not claimed as shipping.) | The product's single best asset is the loop in motion, because the onboarding wedge (§ 3) is "connect your tools, get a queryable brain and a first insight, with a small proof of action." Showing the brain act beats describing it, and a founder audience is the most discerning judge of whether the learning layer is real. This content seeds the founder communities and gives partners something to share. Avoid abstract "AI employee" messaging, which is exactly where we do not want to sound like a downmarket Ema. |

---

## 7. Risks

The three GTM risks that most threaten the plan, with how we hold each.

| Risk | Why it bites in GTM | How we hold it |
|------|---------------------|----------------|
| **Trust: ingesting sensitive tools** | The wedge requires connecting Gmail, books, CRM, and comms, a company's most sensitive systems, before the user has any reason to trust us. This is the single biggest adoption objection. It is somewhat softer in the founder cohort (technical, understands the architecture) but becomes sharpest in the high-value expansion segments (solo professionals) we open into next. | Lead with the privacy posture as a *marketed feature*, not an apology (from the reframe): derived-durable storage, the brain learns from your edits and outcomes, never from stored customer messages. A founder audience will scrutinize this and reward it. Use the advisor/partner channel as a trust bridge. Hand-hold the private-beta cohort through connection in person. Make the action ledger and reversibility visible so the user sees exactly what was done. |
| **Over-automation of relationships** | For most companies the relationship *is* part of the business. A user who feels ConnectAI is impersonating them, or who gets burned by one bad autonomous send, churns and warns their whole community. The word-of-mouth that powers Stage 2 cuts both ways. | Be opinionated in both product and positioning that ConnectAI augments the owner's relationships and never impersonates the owner's face (the reframe's "humans at the edge"). High-stakes, novel, or emotional moments always stay with the owner. Nothing mutating happens without a tap. Position explicitly as "we remove the busywork, you keep the relationships," which is also the strongest answer to the "AI replaces you" fear. |
| **Commoditization speed** | The frontier moves weekly (Paperclip-style entrants appear constantly). The specific danger: Motion adds a learning brain and out-distributes us, or the category commoditizes before we capture the beachhead. | Compete on the moat, not on breadth: per-business brain accrual and the edit-driven learning loop are what a fast follower cannot copy quickly, because they accrue per business over time. Win a vertical deeply (dense proof, dense referral) rather than racing breadth thinly. |

---

## 8. The GTM in one paragraph

ConnectAI reaches its first users by selling the AI-native founder a building block they already want: the founder who saw Blomfield's talk, believes the self-improving-company thesis, and could build the loop themselves but should not burn founder-time on the plumbing. They connect the tools they already use, query a brain that has read their company, and within minutes ConnectAI returns a real answer and a real action to approve, one tap to send. That onboarding wedge (connect your tools, get a queryable brain and a first insight, with a small proof of action) is the funnel, the demo, and the activation event, and it is the hardest thing for the breadth players to copy. We win the founder cohort deeply through hand-picked beta, peer referral in founder communities, and content showing the loop in motion, then generalize the same wedge down to the owner-operator who *is* the whole company. We price as a partner aligned with the value delivered rather than a per-seat tax, with the specifics still to be decided. And we defend the one thing a fork cannot take, the per-business brain and the edit-driven learning loop.
