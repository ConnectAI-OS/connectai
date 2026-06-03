# Insights and Queries: ConnectAI MVP-0

_Owner: Product Team. Companion to `product.md`, `design-brief.md`, `engineering.md`, and the sibling `retrieval-tools-and-eval.md`._

This doc deepens three buildable surfaces for MVP-0: the read-only proffered-insight catalog (a minimal scheduled pass, not the full loop, and at MVP-0 cut to the 1-2 deterministic cards per D-A2), the canonical query and reflection intents (the source for the engineering golden eval set, and the MVP-0 headline), and the founder-facing query and take-action surface behavior. It is the bridge between the product requirements in `product.md` and the typed retrieval tools in `engineering.md` (ADR-4) and `retrieval-tools-and-eval.md`.

Scope reminders that constrain everything below:
- Single privileged user per workspace (REQ-S5). No source-ACL filtering yet, so insights and answers can draw on every connected source freely.
- Launch ingestion is Granola plus Slack plus Gmail, with Google Calendar as the second connector and the cheap action-proof target (REQ-U1, Q-3). Drive and SharePoint are on deck via browser agents, out of MVP-0.
- The action surface is a thin two-action proof: send an email via Gmail, create or update a Google Calendar event, each approval-gated and ledgered (REQ-U6, ADR-8). Everything else is read-only or declines.
- Every surfaced thing carries grounding and freshness, or it declines (REQ-W1, REQ-S4, design-brief C-2/C-3).

---

## MVP-0 proffered-insight catalog

The proffered-insight feed is what ConnectAI surfaces without being asked. In MVP-0 it is produced by a minimal scheduled pass (REQ-E4, ADR-5): a simple cron pass over the derived brain that runs each scheduled sync cycle, not the durable LoopOrchestrator. Each pass scans the brain for the conditions below, dedupes against already-surfaced cards, and emits read-only cards.

**MVP-0 proactive scope (D-A2, aligned with product.md): the shipped catalog is cut to the 1-2 deterministic cards.** Only Insight 1 (unanswered email) and Insight 2 (quiet thread) ship in the MVP-0 proactive feed. They are deterministic (a thread direction plus a time threshold), and they are the two action-capable types that carry the action proof. The reasoning-heavy insights (Insight 3 open commitment, Insight 5 recurring question, Insight 6 policy drift) are DEFERRED to MVP-1 along with their mining and aggregation logic. Insight 4 (unprepped meeting) is the Calendar half of the action proof and is documented here for completeness; the deterministic 1-2-card promise is the headline, and pull-query is what carries MVP-0. The full six-type catalog below specifies the eventual feed; each type is annotated with its gate (MVP-0 vs MVP-1).

Across the two MVP-0 cards, the two action-capable insight types can additionally offer an approval-gated action (the action proof, ADR-8); the deferred types are observe-and-flag only when they arrive in MVP-1.

Every card carries the same skeleton, which the surface section formalizes:
- **Observation** in plain English, the thing ConnectAI noticed.
- **Why** (grounding): the source signals and citations the observation rests on (TR-2, TR-5).
- **Freshness**: the "as of" timestamp / last sync the card was computed against, plus a coverage note if the backfill is still filling in (ADR-7).
- For the two action-capable types only, a **proposed action** drafted from the brain, never executed until the founder approves (ADR-8, SR-4).

Many of these conditions are also **pull-discoverable**: the founder can ask the same question and get the same grounded answer through a retrieval tool. The catalog notes which. Pull-discoverable conditions reuse the same underlying retrieval primitives the scheduled pass uses, so the proffered card and the asked answer are the same shape and cite the same sources. Two conditions are NOT pull-answerable at the MVP-0 gate: the recurring-question cluster (Insight 5) and the policy-drift conflict (Insight 6) depend on aggregation tools (`find_recurring_topic`, `find_conflicts`) deferred to MVP-1, so they have no pull path until those tools land.

A note on confidence and noise: the scheduled pass is deliberately conservative for MVP-0. Each insight type has a tunable threshold (the N hours / N days / recurrence count below). The pass prefers to under-surface than to spam: a founder who trusts ten quiet days of accurate cards is the win condition, a founder who mutes the feed in week one is the failure mode. Thresholds ship as workspace-level config defaults, not per-card tuning.

### Insight 1: Unanswered customer email (action-capable) [MVP-0, live at the Gmail+Calendar gate]

- **Short name:** Unanswered email.
- **Observation:** "A customer emailed you N hours ago and there's no reply yet." Names the customer and the subject line in the founder's own inbox terms.
- **Trigger:** An inbound Gmail thread whose most recent message is inbound (from an external/customer address), older than the unanswered-email threshold (default ~24h, configurable), with no outbound message after it. Source signal: Gmail thread state in the episode log plus the derived contact/thread facts.
- **Data it draws on:** Gmail episodes (thread direction, timestamps), the derived contact entity (is this a customer vs a vendor vs internal), and the derived thread summary for the card's one-line context.
- **Card shows:** Observation (who, what, how long), why (the inbound message citation with its Gmail permalink and the absence-of-reply grounding), freshness (as of last Gmail sync). **Proposed action:** a drafted reply in the founder's voice, composed from the brain (the thread history plus any relevant policy or prior-thread context), presented for approve / edit / reject. On approve, sends via the Gmail connector and writes the action ledger (TR-9).
- **Pull-discoverable:** Yes. "What customer emails am I behind on?" / "Who's waiting on a reply from me?"

### Insight 2: Quiet lead or thread (action-capable) [MVP-0; Gmail-only at the gate, fuller once Slack lands]

- **Short name:** Went quiet.
- **Observation:** "Your thread with X has gone quiet, no reply in N days." Distinguished from Insight 1 by direction: here the founder (or the customer) sent the last message and the conversation stalled, rather than an inbound message sitting unanswered.
- **Trigger:** A thread (Gmail or Slack DM/channel thread) with no new message in either direction for longer than the quiet threshold (default ~5 days, configurable), where the thread was previously active (more than one message) and is tied to a lead or customer entity. Source signals: Gmail and Slack episodes (last-activity timestamp per thread), derived entity classification.
- **Data it draws on:** Gmail and Slack thread episodes, the derived entity (lead/customer), the thread summary, and any linked Granola meeting that referenced the same entity (for richer re-engagement context).
- **Card shows:** Observation (who, how long quiet, last thing said), why (last-message citation plus the quiet-duration grounding), freshness (as of last sync across the contributing sources). **Proposed action:** a drafted re-engagement message in the founder's voice, drawing on the last exchange and any related context, presented for approve / edit / reject. On approve, sends via Gmail (the MVP-0 send connector; Slack send is not an MVP-0 action target, so a quiet Slack thread offers a Gmail re-engagement draft only when an email address is known for the entity, otherwise it stays observe-only) and writes the ledger.
- **Pull-discoverable:** Yes. "Which leads have gone cold?" / "What deals or threads have stalled?"

### Insight 3: Open commitment with no follow-up (flag only) [DEFERRED to MVP-1: commitment-mining]

- **Short name:** Open commitment.
- **Observation:** "You said you'd send the proposal to X by Friday, in your Tuesday call, and there's no record you did." Surfaces a promise made in a meeting or email that has no recorded follow-through.
- **Trigger:** A derived commitment fact (extracted during synthesis from a Granola transcript or a Gmail message: "I'll send...", "we'll get you...", "I'll follow up by...") whose stated or implied due window has passed or is near, with no matching outbound action found (no email send, no calendar event, no later message) referencing the commitment's subject or counterparty. Source signals: Granola transcript episodes and Gmail episodes feeding a `commitment` fact type; absence-of-follow-up checked against Gmail outbound and Calendar episodes.
- **Data it draws on:** Granola and Gmail episodes, the derived `commitment` fact (who promised what, to whom, by when), and the outbound Gmail / Calendar episodes used to check for follow-through.
- **Card shows:** Observation (the promise, restated, with the meeting or message it came from), why (the source citation for the commitment plus the grounding for "no follow-up found"), freshness (as of last sync). No action in MVP-0: this is flag-only. The founder can act manually, and Insight 1/2 may separately offer a draft if the commitment also manifests as an unanswered or quiet thread.
- **Pull-discoverable:** Yes. "What did I promise in my meetings this week?" / "What follow-ups do I owe?"
- **Note on precision:** commitment extraction is the highest-recall, lowest-precision insight type. MVP-0 leans conservative: only commitments with a clear counterparty and a clear deliverable are surfaced, and the card frames it as "looks like you may owe" rather than asserting a missed obligation.

### Insight 4: Upcoming event with no prep (action-capable via Calendar) [MVP-0, live at the Gmail+Calendar gate]

- **Short name:** Unprepped meeting.
- **Observation:** "You have a call with X tomorrow, here's what the brain knows about them, and you don't have prep pulled together." Brings the relevant context forward before a calendar event the founder hasn't visibly prepared for.
- **Trigger:** A Google Calendar event within the prep horizon (default next ~48h, configurable) whose attendees or title resolve to a known entity in the brain (a customer, lead, or recurring contact), where no prep artifact exists (no recent prep-note email, no linked prep event/block). Source signals: Calendar episodes (upcoming events, attendees), entity resolution from attendee emails to brain entities.
- **Data it draws on:** Calendar episodes, the resolved attendee entity and its history (recent threads, last meeting, open commitments, relevant policy), assembled into a prep brief.
- **Card shows:** Observation (the event, the counterparty, "no prep found"), why (the event citation plus the assembled context citations, the threads and meetings it pulled), freshness (as of last sync), and the assembled prep brief itself as the card body. **Proposed action:** create or update a Google Calendar event, a short prep block before the meeting carrying the brief in its description, or an update to the existing event's description with the brief, presented for approve / edit / reject. On approve, writes via the Calendar connector and writes the ledger (TR-9). This is the Calendar half of the action proof.
- **Pull-discoverable:** Yes. "What do I have coming up that I should prep for?" / "Get me ready for my meeting with X."

### Insight 5: Recurring customer question (flag only) [DEFERRED to MVP-1: scheduled-pass-only, not pull-answerable at MVP-0]

- **Short name:** Recurring question.
- **Observation:** "Three different customers asked about your refund timeline this month." Surfaces a question or topic that keeps coming up across customers and sources, the signal that something is missing from the product, docs, or onboarding.
- **Trigger:** A topic/question cluster (semantic grouping over inbound customer messages and meeting moments) recurring at or above the recurrence threshold (default 3 distinct counterparties within the lookback window, configurable) across sources. Source signals: Gmail inbound, Slack inbound, and Granola transcript moments, clustered semantically.
- **Data it draws on:** Inbound Gmail/Slack episodes and Granola moments, semantic clustering over them, the distinct-counterparty count, and (if one exists) the matching procedural/policy record, so the card can note whether an authoritative answer already exists or is missing.
- **Card shows:** Observation (the recurring topic, how many distinct customers, over what window), why (citations to a representative sample of the instances plus the distinct-counterparty grounding), freshness (as of last sync). Flag-only in MVP-0. Where a policy already exists, the card notes "you have a policy for this" with the `lookup_policy` source; where none does, it notes the gap, a natural lead-in to the founder authoring one. No automated action.
- **Pull-discoverable:** No, not at the MVP-0 gate. This insight needs the `find_recurring_topic` aggregation tool (semantic clustering plus distinct-counterparty counting), which is DEFERRED to MVP-1. With that tool absent in MVP-0, there is no pull path that reproduces the recurrence cluster, so this is scheduled-pass-only at MVP-0 and becomes pull-answerable once `find_recurring_topic` lands in MVP-1.

### Insight 6: Policy or decision drift (flag only) [DEFERRED to MVP-1: scheduled-pass-only, not pull-answerable at MVP-0]

- **Short name:** Conflicting answer.
- **Observation:** "Your refund policy says 14 days, but you told a customer 30 days last week." Flags a stated decision or policy in one place that conflicts with another, the drift signal.
- **Trigger:** Two grounded statements about the same procedural subject that disagree: the current authoritative procedural record (from the procedural store, ADR-1/TR-7) versus a later or contradicting statement found in an episode (an email, a meeting moment, a Slack message), or two conflicting episode statements where no authoritative record yet exists. Source signals: the procedural store's current-version records cross-checked against recent Gmail/Slack/Granola episodes referencing the same subject.
- **Data it draws on:** The authoritative procedural record (and its source), the conflicting episode(s) and their sources, and the subject key that ties them together.
- **Card shows:** Observation (the two conflicting statements, side by side, each attributed), why (a citation for each side, the authoritative record and the conflicting episode), freshness (as of last sync, with each side's own timestamp so the founder sees which is newer). Flag-only in MVP-0, deliberately: resolving drift means changing what the brain treats as authoritative, which is a brain write, and brain-write learning is MVP-1 (REQ-U8). MVP-0 surfaces the conflict and lets the founder reconcile it manually; it does not auto-pick a winner or mutate the procedural store. This respects SR-5 (procedural facts require owner confirmation to be authoritative).
- **Pull-discoverable:** No, not at the MVP-0 gate. Detecting drift needs the `find_conflicts` aggregation tool (cross-checking authoritative records against contradicting episodes), which is DEFERRED to MVP-1. Without it there is no pull path that surfaces the conflict on demand, so this is scheduled-pass-only at MVP-0 and becomes pull-answerable once `find_conflicts` lands in MVP-1. Drift is also most valuable proffered, because the founder usually doesn't know to look.

### Catalog summary

| # | Insight | Sources | Action-capable | Pull-discoverable |
|---|---------|---------|----------------|-------------------|
| 1 | Unanswered email | Gmail | Yes (Gmail send draft) | Yes |
| 2 | Went quiet | Gmail, Slack | Yes (Gmail re-engage draft) | Yes |
| 3 | Open commitment | Granola, Gmail (check: Gmail, Calendar) | No (flag) | Yes |
| 4 | Unprepped meeting | Calendar, brain | Yes (Calendar create/update) | Yes |
| 5 | Recurring question | Gmail, Slack, Granola | No (flag) | No at MVP-0 (needs `find_recurring_topic`, MVP-1) |
| 6 | Conflicting answer | Procedural store vs episodes | No (flag) | No at MVP-0 (needs `find_conflicts`, MVP-1) |

The two action-capable types (1/2 via Gmail send, 4 via Calendar create/update) are exactly the two-action proof in ADR-8, reached through the proffered feed. Of these, Insights 1 and 2 are the 1-2 deterministic cards that constitute the MVP-0 proactive feed (D-A2); the three flag-only types (3, 5, 6) are deferred to MVP-1. When they arrive, the flag-only types prove the brain observes without overreaching, the read-only default that keeps the feed trustworthy before the full take-action loop. For MVP-0, that trust is carried by the two deterministic cards plus pull-query, and the headline is pull-query, not the proactive feed.

---

## Canonical query and reflection intents

This is the catalog of founder queries ConnectAI answers, grouped by intent. It is the source for the engineering golden eval set (`engineering.md` Q-2, `retrieval-tools-and-eval.md`): each group maps to one or more typed retrieval tools (ADR-4) and each example phrasing is a candidate eval row. Every group's expected answer shape obeys the same contract: grounded, cited to source, freshness/as-of stamped, and a graceful decline when the brain cannot ground it (REQ-W1, REQ-U3, TR-5).

For each group: the intent, 3 to 5 founder paraphrases (the phrasings real founders use, not canonical query strings), the typed retrieval tool(s) it routes to, and the expected answer shape.

### Group A: Cross-source lookup

**Intent:** A factual question whose answer lives across one or more connected sources, no time-travel, no policy authority. The everyday "what's the state of X" question.

**Paraphrases:**
- "What's the latest with the Acme deal?"
- "Did we ever hear back from the Figma folks?"
- "What's my relationship with Jordan, have we talked recently?"
- "Pull up everything happening with our biggest customer right now."
- "Where did we land on pricing with that enterprise lead?"

**Routes to:** `semantic_search` (there is no dedicated `query_sources` tool in MVP-0). Cross-source synthesis is PULL-answerable at the MVP-0 gate, but it is served by `semantic_search` retrieving cross-source derived facts and chunks plus the answer-generation compose step that synthesizes them. Both run over the DERIVED brain (the synthesized facts, entities, and chunks), never against the source systems live. The phrase "cross-source" describes where the derived evidence originated, not a fan-out query to Gmail, Slack, Granola, or Calendar at answer time.

**Expected answer shape:** A grounded synthesis across the relevant sources, with inline citations to each contributing episode (Gmail thread, Slack message, Granola meeting). Freshness stamped as-of the last sync of the contributing sources, with a coverage note if the backfill is incomplete (ADR-7). If nothing grounds the entity, it declines: "I don't have anything connected about Acme yet," rather than inventing a status.

### Group B: Entity history (everything about X, time-ordered)

**Intent:** The full timeline for one entity (a person, company, deal, or project), assembled across sources and ordered in time. The flagship "give me the whole story" query.

**Paraphrases:**
- "Give me the whole history with Acme, start to finish."
- "Walk me through everything that's happened with Jordan."
- "Show me the timeline of the Figma deal."
- "Everything we know about this customer, in order."
- "How did the relationship with X evolve over the last year?"

**Routes to:** `get_entity_history` (the entity-resolved, time-ordered traversal), drawing facts and episodes tied to the resolved entity across all sources.

**Expected answer shape:** A time-ordered narrative or list of events, each event cited to its source episode with its own timestamp, spanning every source the entity appears in. Freshness as-of last sync, coverage-aware (long-range history may still be backfilling, and the answer says so, ADR-7). Declines or scopes down if the entity can't be resolved or if history is thin: "I can resolve Acme but I only have data back to March, the rest is still backfilling," rather than presenting a partial timeline as complete.

### Group C: Policy / procedural ("what is our refund policy", "how do we usually handle X")

**Intent:** A question with one authoritative answer, resolved from the procedural store, not reconstructed from many contradicting recalls (REQ-U5, REQ-O4, ADR-1, TR-7).

**Paraphrases:**
- "What's our refund policy?"
- "How do we usually handle a customer asking for a discount?"
- "What's our standard turnaround time we promise?"
- "How do we onboard a new client, what's the process?"
- "What do we tell people who want to cancel?"

**Routes to:** `lookup_policy` (resolves to exactly one current authoritative version with its source breadcrumb).

**Expected answer shape:** The current authoritative version of the policy/procedure, clearly marked as the current one, with its source citation and the date it was set/last confirmed (the as-of for an authoritative record, design-brief moment 5). If no authoritative procedural record exists, it declines cleanly and may note related episode mentions exist but are not authoritative: "I don't have a confirmed refund policy on file, though it's come up in a few emails, want to set one?" It never promotes a raw episode mention to an authoritative answer (SR-5). If the conflicting-answer drift condition (Insight 6) applies, the answer flags it.

### Group D: Temporal as-of ("what did our pipeline look like 3 months ago")

**Intent:** Point-in-time reconstruction, what was true at a past moment, using the bi-temporal fact store (REQ-U4, REQ-O2, ADR-3). The flagship reflection capability (design-brief moment 3).

**Paraphrases:**
- "What did our pipeline look like three months ago?"
- "Back in January, where were we with Acme?"
- "What was our refund policy before we changed it?"
- "Who were our active leads at the start of the quarter?"
- "What did I think the priorities were a month ago?"

**Routes to:** `as_of` (point-in-time query over bi-temporal facts), composing with `lookup_policy`'s versioned history for the policy variant and `get_entity_history` for the entity variant.

**Expected answer shape:** The state of the relevant facts as they were valid at the requested past moment, reconstructed from valid-time, not the current state. Each fact cited to the episode that established it. The answer is explicit about its as-of: "As of January 1st, your pipeline had..." and notes if the requested period predates the backfilled coverage: "I only have data back to March, so I can't reconstruct January yet," rather than answering from today's state or fabricating. This decline-on-insufficient-coverage behavior is a deliberate eval case.

### Group E: What-changed ("what changed this week")

**Intent:** The delta over a period, what's new, moved, or reversed, using transaction-time and supersession (REQ-U4, REQ-O2, ADR-3). The push-companion to Group D's pull.

**Paraphrases:**
- "What changed this week?"
- "What's new since I last checked?"
- "What's moved on the Acme deal in the last two weeks?"
- "Did anything important happen while I was out?"
- "What's different about our pipeline since last month?"

**Routes to:** `whats_changed` (delta over a window using transaction-time and supersession edges), scoped to an entity when the phrasing names one.

**Expected answer shape:** A grounded changelog over the window, new facts, superseded facts (with old-then-new), and notable new episodes, each cited and timestamped. Freshness as-of last sync; the window is stated explicitly ("changes from May 22 to May 29"). If nothing material changed, it says so plainly rather than padding: "Nothing significant changed this week across your connected sources." Coverage-aware: a what-changed query can only report over the synced window.

### Group F: Open semantic ("threads where customers complained about delivery")

**Intent:** A fuzzy, content-matching search across episodes where the answer is a set of matching items, not a single fact. Relies on hybrid retrieval (ADR-6).

**Paraphrases:**
- "Find me threads where customers complained about delivery."
- "Any emails where someone sounded frustrated or about to churn?"
- "Where have people asked about our API?"
- "Show me conversations where pricing came up."
- "Which customers mentioned a competitor?"

**Routes to:** `semantic_search` (hybrid dense plus keyword, RRF-fused, ADR-6), filtered by source/recency where the phrasing implies it.

**Expected answer shape:** A ranked list of matching threads/messages/moments, each cited to its source with a one-line grounded snippet of why it matched, freshness-stamped as-of last sync. Honest about recall: it surfaces what it found, doesn't claim exhaustiveness, and declines cleanly on no matches: "I didn't find any threads matching that, though this only covers your synced window so far." No fabricated matches.

### Intent-to-tool map (for the eval set)

| Group | Intent | Primary tool(s) | Flagship per design-brief |
|-------|--------|-----------------|---------------------------|
| A | Cross-source lookup | `semantic_search` (over derived facts/chunks) + compose | Moment 1 |
| B | Entity history | `get_entity_history` | Moment 1 |
| C | Policy / procedural | `lookup_policy` | Moment 5 |
| D | Temporal as-of | `as_of` (+ `lookup_policy`, `get_entity_history`) | Moment 3 |
| E | What-changed | `whats_changed` | Moment 3 |
| F | Open semantic | `semantic_search` | Moment 2 (feeds proffered) |

Every row in every group is a candidate golden-eval case. The eval set must include, per group, at least one positive case (grounds and answers correctly), one decline case (insufficient coverage or no grounding, must decline not fabricate), and one paraphrase-robustness case (the same intent worded differently must route to the same tool). The cross-workspace hard gate (AC-3) runs the full paraphrase set against the retrieval primitive directly and must return zero cross-workspace rows (SR-2, TR-1).

The decline cases are first-class and are enforced by the **deterministic faithfulness gate** (D-C3, no LLM judge): the gate asserts that every mandated decline case actually declines, and that every load-bearing claim in a positive answer carries at least one citation id drawn from the tool result set. A build that answers a question it cannot ground fails the gate even if the wording is plausible (REQ-W1), and an answer that makes a claim with no backing citation id is a gate failure, not a style nit. RAGAS faithfulness is tracked alongside but the binary launch bar is this deterministic gate.

---

## Query and take-action surface behavior

This section is interaction-level, not visual design (design-brief owns visual). It specifies how the founder asks, what comes back, and how the small action proof is approved.

### The answer format

Every answer to a founder query returns the same four-part shape, regardless of which intent group it came from:

1. **The plain answer.** A direct, plain-language response to what was asked, in the register of a sharp colleague (design-brief UX principle: plain language in, plain language out). No hedging filler, no restating the question.
2. **Citations.** The sources the answer rests on, openable, each pointing back to its episode (Gmail thread, Slack message, Granola meeting, Calendar event) with a permalink/breadcrumb (TR-2, TR-5, design-brief C-2). Every load-bearing claim in the answer is traceable to at least one citation. An answer with claims but no citations is a bug.
3. **Freshness and coverage.** An "as of" indicator (the last sync the answer was computed against, REQ-S4, design-brief C-3) and, until the backfill completes, a coverage note (the window synthesized so far, ADR-7). A stale or action-required source contributing to the answer is visibly flagged with a reconnect prompt, never silently included as current (REQ-S2, REQ-W3, design-brief C-4).
4. **Graceful decline.** When the brain cannot ground the answer, it says so plainly and stops, rather than fabricating (REQ-W1, design-brief: decline over guess). Decline has texture: "I don't have anything on that" (no grounding) is different from "I can't reconstruct that far back yet, still backfilling" (coverage limit) is different from "that source is disconnected, reconnect to include it" (staleness). Each decline names the reason and, where one exists, the next step.

The format is identical whether the answer was pulled (the founder asked) or proffered (the scheduled pass surfaced it), so a card and an answer feel like the same object. This is deliberate: the proffered feed and the query surface share the answer contract.

### The proffered-insight feed

- The feed is a read-only stream of insight cards from the scheduled pass (the catalog above), newest and most actionable first. It is not a dashboard the founder maintains (design-brief anti-goal), it populates itself.
- Each card uses the same observation / why / freshness skeleton as an answer (above). A card the founder taps into can be expanded into its full grounding, the same citations a pulled answer would carry.
- Cards are dismissable. A dismissed card does not resurface for the same underlying condition unless the condition materially changes (the email gets older, the deal moves), so the feed doesn't nag. Dismissal is a UI state in MVP-0, not a brain-learning signal (learning is MVP-1, REQ-U8); ConnectAI does not yet infer "this founder doesn't care about quiet-thread cards" from dismissals.
- Most card conditions are also pull-discoverable (the catalog marks which), so a founder who prefers asking over scanning gets the same insights through the query surface.
- The two action-capable card types carry their proposed action inline (below); the four flag-only types carry no action affordance, only the observation and its grounding.

### The approve / edit / reject interaction (the action proof)

The action proof is the only place in MVP-0 where ConnectAI proposes something that leaves the workspace or changes external state. It applies to the two action-capable insight types (Gmail send for unanswered/quiet, Calendar create/update for unprepped) and to action-capable cards reached by pull. The interaction is the same in both entry points (ADR-8, REQ-U6, REQ-E5, REQ-O5, design-brief moment 6).

The founder is presented a fully drafted, reviewable proposed action, never a fait accompli:
- **Approve.** The founder approves the draft as-is. ConnectAI executes it via the connector (Gmail send or Calendar create/update) and writes the result to the action ledger (TR-9, SR-9). The ledger row is append-only and integrity-checkable, with the approval attributed to the founder. The approval gate is enforced server-side, never only in the UI (SR-4): the action boundary is the gate.
- **Edit.** The founder edits the draft (reword the reply, change the event time, tighten the prep note) before approving. On approve, ConnectAI executes the edited version, and the ledger records the edited content that was actually sent/written (with bodies handled per SR-9: action metadata and redacted references, never raw comms bodies in the log). **The edit is captured** as a signal, but acting on it (learning the founder's voice and preferences from edits, updating the brain) is explicitly deferred to MVP-1 (REQ-U8). In MVP-0 the captured edit changes only this one action's output, not the brain.
- **Reject.** The founder rejects the proposed action. Nothing executes, nothing leaves the workspace, nothing changes externally. The reject is recorded against the proposal (so the same card doesn't re-propose the identical action unprompted), but, like edits, reject-as-a-learning-signal is deferred to MVP-1. The underlying read-only observation can remain in the feed even after its proposed action is rejected, since the condition (the unanswered email) is still true.

Three guarantees hold across all three paths, drawn straight from the requirements:
- **Nothing mutating executes without explicit approval** (REQ-U6, REQ-O5, AC-6). There is no auto-send, no auto-schedule, no "we went ahead and..." The default state of every proposed action is not-yet-executed.
- **Every execution is ledgered**, append-only and attributable (TR-9, SR-9, AC-6).
- **The gate is server-side** (SR-4). A client that tried to skip the approval call cannot cause an external effect; the connector only acts on a server-verified approval.

This keeps the founder firmly in control while proving the full connect-derive-propose-approve-act-log path end to end, the bridge to the general take-action loop in MVP-1.

---

## Cross-References

- **Product Requirements:** `product.md` (REQ-E4 proffered pass, REQ-U3/U4/U5 query intents, REQ-U6 action proof, REQ-W1 decline, AC-3 cross-workspace gate)
- **Engineering Design:** `engineering.md` (ADR-1 procedural store, ADR-3 bi-temporal facts, ADR-4 typed retrieval tools, ADR-7 cold-start coverage, ADR-8 action proof, TR-9 action ledger, SR-4 server-side gate, Q-2 eval harness)
- **Retrieval tools and eval:** `retrieval-tools-and-eval.md` (the typed tool signatures behind each intent group, and the golden eval set this catalog seeds)
- **Design Brief:** `design-brief.md` (key moments 1 through 6, UX principles, freshness/citation constraints C-2/C-3/C-4)
- **Tasks:** `TASKS.md`
