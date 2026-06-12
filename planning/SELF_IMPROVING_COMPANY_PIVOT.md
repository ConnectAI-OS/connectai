# Pivot to ConnectAI: The Connected, Self-Improving Company OS

> Build doc for the pivot. Date: 2026-05-28.
> Companion to `planning/SELF_IMPROVING_COMPANY_REFRAME.md` (the why). This doc is the what and the how: target architecture, what we keep from the current monorepo, what we rebuild, the browser-use connection model, and the work to be done in sequenced workstreams.
> Decision on record: this is a **greenfield MVP**, not an in-place retrofit. We lift the hardened connection and credential code; we rebuild the agent loop, because its core abstraction is the wrong shape (see § 3).

> **Positioning note (2026-06-12, board directive).** ConnectAI's current product direction is **self-hostable infrastructure**: the governed-raw company-brain **database** (`packages/database`) plus the **MCP server** (`apps/api/src/routes/mcp/`) that agents and apps build on. The continuous loop this pivot doc describes (sense, derive, reason, propose, act, learn: the Signals feed, one-tap propose-act, learning diffs) is now a **proof-of-concept reference app** running on that substrate, not the near-term product. Proactive insight and signal generation and "next action" prompting are deferred. The live hosted loop stays as a working PoC demo; it is not being removed. This note reframes the positioning only; the architecture and workstreams below are preserved as written and remain the reference for the substrate's data lake and connection model.

---

## 1. The pivot in three sentences

Stafr today is a task-dispatch runtime: a trigger creates a discrete Run, the Run executes one predefined skill spec, and it is graded against that spec's output contract. The vision is the opposite shape: a continuous loop that ingests everything a business already does across the tools it already uses, derives an understanding of that business, and proactively proposes "here is what I noticed, here is what I would do, tap to approve." The pivot is to stop building a better sidekick and build the commoditized self-improving company: the connection layer, a data lake, and a continuous agent loop on top of it, where the customer manages nothing and the owner's one-tap approvals are both the governor and the training signal.

---

## 2. Target architecture

```mermaid
flowchart TD
    subgraph Sources["Tools the business already uses"]
        Gmail[Gmail / Outlook]
        Comms[Slack / Granola / DMs]
        Biz[CRM / Accounting / Scheduling / long tail]
    end

    subgraph Connect["Connection layer (managed by us, not the customer)"]
        API[API connectors\nGmail done]
        Browser[Browser-use connectors\nlong tail, no API needed]
    end

    subgraph Lake["Data lake"]
        Raw[Raw zone\ndurable chunks, encrypted at rest]
        Derived[Derived zone\nthe Company Brain:\nvoice, policies, entities, history]
    end

    subgraph Loop["Continuous agent loop (the new runtime)"]
        Sense[Sense: new data lands]
        Reason[Reason over lake + action history]
        Propose[Generate insight + proposed action]
    end

    subgraph Edge["The human at the edge"]
        Card["Take this action" card\napprove / edit / reject]
    end

    subgraph Learn["Learning loop"]
        Capture[Capture approve / edit / reject + outcome]
        Improve[Propose brain + context updates]
    end

    Sources --> Connect
    API --> Raw
    Browser --> Raw
    Raw --> Derived
    Derived --> Sense
    Sense --> Reason --> Propose --> Card
    Card -->|approved| Act[Execute via connector]
    Act --> Capture
    Card --> Capture
    Capture --> Improve
    Improve -->|owner approves mutation| Derived
```

Five durable assets we own, and one thing we deliberately do not:

- **Own:** the connection sessions/credentials, the derived zone (Company Brain), the action ledger (what was done and how it turned out), the proposal/approval record, and the learning state.
- **Do not own:** a normalized per-vendor record mirror that the customer has to treat as a system of record. The source systems stay the systems of record. We read live or ingest-and-derive.

### 2.1 Service topology

A greenfield Turborepo (consistent with the team's current tooling), split into services that scale and fail independently. The browser-worker is its own service because browser sessions are heavy, stateful, and a security boundary.

```mermaid
flowchart LR
    Owner((Owner)) --> App
    subgraph Repo["Greenfield monorepo"]
        App[app\nNext.js\ntake-action feed, onboarding, connections]
        Ingest[ingestion svc\nFastify\nconnector registry + API connectors + schedules]
        Browser[browser-worker svc\nPlaywright pool\nsandboxed sessions, one context per workspace]
        LoopSvc[loop svc\ndurable per-workspace orchestrator]
        subgraph Pkgs["Shared packages"]
            Vault[vault\nlifted]
            ConnCore[connectors-core\nConnector interface]
            Infer[inference\nchokepoint]
            DB[db\nPrisma schema]
        end
    end
    subgraph Data["Data tier"]
        PG[(Postgres + pgvector\nderived zone + state)]
        S3[(Durable raw zone\nencrypted, key-separated)]
        Vlt[(Infisical\nsecrets + sessions)]
    end
    Sources[(External tools)]

    App --> Ingest & LoopSvc
    Ingest --> ConnCore --> Browser
    Ingest --> PG & S3
    LoopSvc --> PG
    LoopSvc --> Infer
    Browser --> Sources
    Ingest -->|API| Sources
    Vault --> Vlt
    LoopSvc --> ConnCore
```

### 2.2 Data lake architecture

Schema-on-read over a source-agnostic store. Pragmatic MVP choice that matches the existing stack rather than introducing a warehouse:

- **Derived zone (durable): Postgres + pgvector.** Entities, `BrainFact` rows, the rolling business state, and embeddings for semantic retrieval. Versioned by append-and-supersede (never destructive overwrite), so every brain change is diffable and reversible. This is the asset.
- **Raw zone (governed, durable): chunked raw provider content held durably in the encrypted-at-rest, key-separated zone,** with Postgres FTS and pgvector both running natively over the raw text. This is the recall substrate (maximum lexical and semantic recall), not an ingestion buffer. Every chunk and derived fact still keeps a **breadcrumb** (provider + external id + permalink), used for upstream navigation and to detect upstream-deleted sources, not as the storage strategy (we now hold the raw; the live re-fetch is a best-effort navigation aid).
- **Retrieval for the reason stage: hybrid** (vector similarity + keyword + recency weighting). The reasoning agent pulls relevant brain context per pass rather than loading the whole lake (Blomfield's "diarize down and give breadcrumbs").

### 2.3 The loop runtime (durable continuous execution)

The hardest rebuild. It replaces discrete trigger-to-Run dispatch with a per-workspace continuous loop that must survive crashes and pause for human approval mid-flight.

- **Trigger model is hybrid:** event-driven (a new-data event from ingestion wakes the loop) plus a periodic tick (catches time-based signals like "this invoice is now overdue" that no inbound event announces).
- **Durable steps.** A reason-propose pass can call tools, pause for approval, and resume hours later when the owner taps. That demands durable execution. Build-vs-buy: a managed step-durable engine (Inngest, or Temporal for heavier needs) gives retries, replay, and pause/resume for free; the build-light alternative is a Postgres-backed queue (pg-boss) plus an explicit proposal state machine. Recommendation: **Inngest for the MVP** (managed, good DX, step durability matches the pause-for-approval shape), revisit if scale or control demands Temporal.
- **Isolation and fairness.** Each workspace loop is independent; state-mutating passes are serialized per workspace; a scheduler enforces fair share so one heavy workspace (a long browser-use ingest) cannot starve others. This is the lesson from the current per-replica cron-claim executor, carried forward in a cleaner form.

### 2.4 Connector architecture (the unifying contract)

One interface, two implementations, so the runtime never knows which mechanism backs a connection.

```
interface Connector {
  capabilities(): CapabilityDescriptor      // what it can read / act on
  read(query): Promise<LakeRecord[]>         // ingest or live-fetch
  act(action): Promise<ActionOutcome>        // approved mutations only
  healthCheck(): Promise<ConnectionStatus>   // drift / expiry detection
}
```

- `ApiConnector` (Gmail today) and `BrowserConnector` (long tail) both satisfy it.
- A per-workspace **connection registry** row binds a workspace to a connector type plus a credential/session reference in the vault.
- The loop calls `read`/`act` against the registry. Adding a tool is a registry entry plus a one-time login, not a code change in the loop.

### 2.5 Browser-use execution architecture

- **Remote browser infra (build vs buy).** A managed remote-browser provider (Browserbase, Steel.dev, Anchor) gives sandboxing, horizontal scaling, session persistence, and anti-detection out of the box; self-hosting Playwright on workers gives more control at a real ops cost. Recommendation: **buy for MVP-2**, keep the `BrowserConnector` interface provider-agnostic so we can self-host later.
- **Session capture flow.** Stream an interactive remote browser to the owner, they log in and clear their own 2FA, we snapshot `storageState` (cookies + local storage) and encrypt it into the vault under `cred_<id>`. No raw passwords stored.
- **The agent loop.** A computer-use (vision) plus DOM-hybrid agent with a bounded action budget. Every mutating action routes through the approval gate; every action (and a screenshot) lands in the action ledger for audit.
- **Resilience.** A per-connector layout smoke-check detects "this page no longer looks like what we expect" and flips the connection to `ACTION_REQUIRED` rather than acting blindly. Backoff and retry on transients. Periodic cadence only, never high-frequency.

### 2.6 Inference architecture

- A single inference chokepoint package (the one good rule worth keeping from the current design): all model calls go through it, enforced by lint, so model routing and cost controls live in one place.
- **Model routing by task:** a cheap fast model (Haiku-class) for high-volume derive/classify on ingest; a strong model (Opus/Sonnet-class) only for proposal drafting and reasoning; the computer-use model for browser sessions.
- **Cost governance:** per-workspace token budgets and the cheap-model-on-ingest split keep the "burn tokens, not headcount" economics from becoming "burn tokens indiscriminately." This matters because inference is a real, usage-driven cost that has to be governed rather than left to run unbounded.

### 2.7 Multi-tenancy, isolation, and security

- Per-workspace row-level scoping on every query (carry forward the existing discipline that is already strong in the codebase).
- One sandboxed browser context per workspace; sessions never shared across tenants.
- All credentials and captured sessions in the vault; DB holds only metadata.
- The **action ledger is the audit surface**: every act (API or browser), with actor, input, outcome, and (for browser) a screenshot. Approval gate mandatory before any mutation. The ledger is per-row hash-chained and integrity-checkable (prevHash plus integrityHash) in MVP-0; only the heavier SOC2-grade two-phase machinery is reintroduced later, when compliance requires it.

### 2.8 Tech stack and build-vs-buy at a glance

| Concern | Recommendation (MVP) | Alternative | Why |
|---------|----------------------|-------------|-----|
| Repo | Turborepo | single app | Matches team tooling; clean service split |
| App / owner UI | Next.js | n/a | Lift config-service patterns + SideBySide |
| Services | Node + Fastify | n/a | Matches current runtime |
| Derived lake | Postgres + pgvector | dedicated vector DB / lakehouse | One store, retrieval built in, no new infra |
| Raw zone | Durable encrypted raw chunks (Postgres, key-separated zone, FTS + pgvector over raw) | object store + TTL | Governed-raw default: maximum recall, direct grounding |
| Durable loop | Inngest | pg-boss + state machine / Temporal | Step durability matches pause-for-approval |
| Browser infra | Managed (Browserbase/Steel) | self-host Playwright | Sandboxing + scale + stealth out of the box |
| Secrets/sessions | Infisical (lifted vault) | n/a | Already built, near-trivial to lift |
| Inference | Vercel AI SDK + gateway, Claude | direct SDK | Chokepoint + model routing |
| Hosting | Railway | n/a | Matches current deploy |

### 2.9 Two key sequences

Ingest to proposal:

```mermaid
sequenceDiagram
    participant Src as External tool
    participant Conn as Connector
    participant Lake as Lake (derived)
    participant Loop as Loop runtime
    participant Feed as Take-action feed
    Src->>Conn: new data (webhook / poll / browser read)
    Conn->>Lake: write raw, then derive (synthesize + breadcrumb)
    Lake-->>Loop: new-data event
    Loop->>Lake: retrieve relevant brain context (hybrid)
    Loop->>Loop: reason, form observation
    Loop->>Feed: Insight + proposed action (drafted in owner voice)
```

Approve to learn:

```mermaid
sequenceDiagram
    participant Owner
    participant Feed as Take-action feed
    participant Gate as Approval gate
    participant Conn as Connector
    participant Ledger as Action ledger
    participant Learn as Learning pass
    participant Brain as Derived zone
    Owner->>Feed: edit + approve (or reject)
    Feed->>Gate: approved action (+ the edit diff)
    Gate->>Conn: act()
    Conn-->>Ledger: outcome (+ screenshot if browser)
    Feed->>Learn: edit diff + decision
    Ledger->>Learn: outcome
    Learn->>Brain: propose mutation (voice / policy / context)
    Owner->>Brain: approve mutation (versioned, reversible)
```

---

## 3. What we keep vs rebuild

Grounded in the actual current codebase. The line is between *infrastructure primitives* (hardened, reusable, and the new system needs them anyway) and the *loop abstraction* (wrong shape).

| Component | Verdict | Grounding |
|-----------|---------|-----------|
| **Credential vault** (`lib/vault/*`: `vault.ts`, `infisical-client.ts`, `index.ts`) | **Lift wholesale** | Near self-contained. Infisical in prod, AES-256-GCM dev fallback, `cred_<id>` key convention. Only dependency is a `Credential` metadata table. ~30 min to lift. |
| **Gmail connector** (`lib/communication/providers/gmail/*` + `lib/email/oauth/*`) | **Lift** | Full OAuth (scopes `gmail.modify`, `gmail.send`, `openid`, `email`; env `GOOGLE_OAUTH_CLIENT_ID/SECRET`), token refresh, read (search/thread), send, and realtime watch + webhook. This is our first API connector, already done. |
| **ProviderConnection / ProviderAccount model + OAuth callback pattern** | **Lift the pattern, simplify** | Connection-to-credential linking, status lifecycle (NOT_CONNECTED/PENDING/READY/ACTION_REQUIRED), HMAC-signed OAuth state. Reuse the shape; drop the per-module `ModuleConnection` adapter-resolver coupling. |
| **Meta/Instagram connector** | **Lift if needed later** | Implemented (adapter + polling + webhook). Not in the MVP path; available when DMs become a source. |
| **LLM chokepoint pattern** (single legal entry point for inference) | **Reuse the design** | Good rule, cheap to recreate. New loop keeps one inference chokepoint. |
| **Approval gate pattern** (`dispatch/approval.ts`) | **Reuse the design, reimplement** | This is the backend of the "take this action" button. The pattern (pause, create review item, resume idempotently) is exactly right; the implementation is coupled to `Run`/`RunStep`, so rebuild it leaner against the new proposal model. |
| **Audit log + hash chain** (`dispatch/audit.ts`) | **Reimplement, lean** | We need an action ledger (it is the learning signal). The per-row hash-chained, integrity-checkable ledger (prevHash plus integrityHash) ships in MVP-0 as the auditable action and learning trail (founder decision D-A4, engineering.md SR-9, ERD section 4.16, TASK-4). Only the heavier SOC2-grade two-phase extras stay deferred until compliance requires them. |
| **Skill-spec catalog** (`@stafr/skill-catalog`: recipe + entity-ref + output contract + `verifyCompletion`) | **Drop** | This is the abstraction that is the wrong shape. The loop should reason openly over the lake, not resolve a static spec and grade against a fixed contract. Self-improvement *generates* knowledge; a static catalog points the dependency arrow backwards. |
| **Per-system normalized Prisma mirrors** (`HubSpotContact`, `SalesforceContact`, etc.) | **Drop** | Replaced by the lake. These were the "too much ownership at the record level" burden: a migration + sync worker + reconciliation per integration. |
| **`Run` / trigger / `compile.ts` execution loop** | **Rebuild** | The continuous sense-derive-propose-act-learn loop is a different engine from discrete trigger-to-Run dispatch. |
| **Privacy schema rules** (`.claude/rules/database.md`) | **Rewritten (resolved 2026-06-05)** | Posture flipped to governed-raw default: durable chunked raw, encrypted at rest, key-separated zone, retention + purge. `database.md` is rewritten and binding (see § 5 and `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`). |

---

## 4. Connection layer: hybrid API + browser-use (Piece 1)

The integration burden is the thing that kills breadth. Each API connector is weeks of work: an OAuth app and its review, an API client, rate-limit handling, webhooks, token refresh. Gmail is done, but the long tail of SMB tools (Granola, niche CRMs, schedulers, industry SaaS, many with no usable API at all) will never be worth a hand-built integration each.

**The design: one connection interface, two mechanisms behind it.**

### 4a. API connectors (the few high-value, high-volume, well-API'd sources)

Where a good API and OAuth exist and volume is high, use them. Gmail is the reference implementation and is already built. This path stays for email and the small set of tools that deserve first-class, fast, reliable integration. The GTM ingestion goal is to have Granola plus Slack plus Gmail connected as first-class API connectors by go-to-market: these are the high-signal sources, so they earn hand-built integrations. (Build sequence: Gmail first as the cheapest first proof plus Google Calendar as the cheap action-proof target, then Slack and Granola to reach the GTM ingestion goal.) Do not browser-drive Gmail; it has a great API and aggressive anti-automation.

### 4b. Browser-use connectors (the long tail, "less managed")

For everything else, an agent operates the tool through its web UI the way a person would. This is what makes connections "less managed": onboarding a new tool stops being an engineering project and becomes configuration plus a one-time login.

**Credential / session model (the crux).** Do not store raw username/password and have the agent type them (2FA breaks it, and it is a security liability). Instead:

1. The owner logs in **once**, in a hosted/controlled browser session, handling their own 2FA.
2. We capture the **authenticated session** (cookies / local storage / tokens) and store it in the vault under the existing `cred_<id>` convention.
3. The browser-use agent reuses that session to read and act. When it expires, we prompt the owner to re-auth (the `ACTION_REQUIRED` status the connection model already has).

**What the agent does.** A computer-use / vision-capable browser agent navigates, reads, and (when approved) acts. Prefer vision-based interaction over brittle CSS selectors so UI changes degrade gracefully. Each browser action is logged to the action ledger.

**Honest constraints (design around these, do not pretend they are not real):**

- **Brittleness.** UIs change. Mitigate with vision-based agents and per-connector smoke checks that detect "the page no longer looks like what we expect" and flip the connection to `ACTION_REQUIRED`.
- **Terms of service / anti-bot.** Many tools prohibit automation; some (Google) actively block it. Browser-use is for the long tail where the owner is operating their own account in their own tool. Never browser-drive a source that has a sanctioned API (use the API). Track per-connector ToS risk explicitly.
- **Speed and cost.** Browser-use is slow and token-heavy. Use it for periodic ingestion and approved one-off actions, not high-frequency loops.
- **Blast radius.** An authenticated session is powerful. Sandbox each session (isolated browser context per workspace), scope what the agent may do, and route every mutating action through the approval gate.

Google Drive and SharePoint are the on-deck document stores this model covers: rather than building a custom API integration for each store, browser agents (browser-use connectors) read them through their web UI under a one-time login. This is the concrete payoff of the browser-use thesis: cover the document stores without building each integration.

**Net:** one `Connector` abstraction exposes `read()` and `act()`; the runtime does not know or care whether a given connection is API-backed or browser-backed. Adding a long-tail tool is: define the connector config, have the owner log in once, done. This is greenfield (no existing browser-use infra in the repo) and is the second MVP workstream, after the loop is proven on Gmail.

---

## 5. Data lake (Piece 2)

> **Superseded posture (2026-06-05).** This section now reflects the GOVERNED-RAW DEFAULT resolution, superseding the earlier derived-durable recommendation. The blocking week-one decision is RESOLVED: ConnectAI durably stores chunked raw provider content per-workspace, encrypted at rest in a key-separated zone, with FTS and pgvector over raw, as the default for all tenants. Authoritative rule: `.claude/rules/database.md`. Full plan: `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`.

Source-agnostic, schema-on-read. Connectors land data; the agents structure it at read time; adding an integration is "wire up ingestion," not "model another vendor's schema." Two zones:

- **Derived zone (durable) = the Company Brain.** Diarized, synthesized knowledge: the business's voice, policies ("never discount over 10%," "always offer a Tuesday slot"), entities, relationships, decisions, and a history of what happened, with breadcrumbs back to the source. Under governed-raw this is enrichment over the durable raw substrate (a derived cache the loop runs on), not the retrieval source of truth. Seeded at onboarding, regenerated continuously, owner-approved mutations only.
- **Raw zone (governed, durable) = the recall substrate.** Chunked raw provider content held durably in the encrypted-at-rest, key-separated zone, with embeddings and FTS over the raw text. It is retained on a configurable retention policy (not dropped), giving maximum lexical and semantic recall and linking. Breadcrumbs are kept for upstream navigation and to detect upstream-deleted sources; the live re-fetch is a best-effort navigation aid, no longer the storage strategy.

**The resolved decision (2026-06-05).** A durable lake of raw comms was previously gated by `.claude/rules/database.md`, which forbade persisting provider message bodies. The founder reversed that posture: governed-raw was always scoped in the rule as "a deliberate, separately-approved privacy-rule change," and this is that change. The rule is rewritten to governed-raw default and is the binding source of truth.

- **Resolved default: GOVERNED-RAW** (durable chunked raw, encrypted at rest, key-separated zone, retention + one-tap purge), founder decision 2026-06-05. The platform default for every tenant. Maximum recall, direct chunk grounding, and the prism recall algorithms (spreading activation, ACT-R re-rank) over the full substrate.
- **Custodian obligations (now load-bearing, not optional):** encryption at rest with key separation, configurable retention with a hard purge path (right-to-delete), a never-trained-on guarantee, strict per-workspace RLS isolation, and a DPA/subprocessor posture. See REFACTOR_PLAN_v3.md sections 6-7.

The earlier derived-durable / raw-ephemeral default is retired. The trust story shifts from "we never hold your raw" to "encrypted, workspace-isolated, never trained on, retention you control, one-tap purgeable."

---

## 6. The continuous agent loop (the new runtime)

This replaces the `Run` / skill-spec engine. It is not triggered-task dispatch; it is a perpetual loop per workspace.

**Stages:**

1. **Sense.** Connectors ingest on their own cadence (Gmail watch/webhook, browser-use polling, scheduled pulls). New data landing in the lake is an event.
2. **Derive.** Synthesize raw into the derived zone: update entities, extract decisions and preferences, maintain the rolling state of the business.
3. **Reason.** Periodically (and on significant new data) an agent reviews the derived zone plus the action ledger and forms candidate observations: "this lead went cold," "this invoice is 14 days overdue," "this customer asked twice and got no reply."
4. **Propose.** Each observation becomes an **insight + proposed action + rationale + confidence**, drafted in the owner's voice from the brain. It lands in the proposal queue.
5. **Act.** On approval, execute via the connector (API or browser-use), through the approval gate. Record the action and its outcome in the ledger.
6. **Learn.** A learning pass consumes approvals, edits, rejections, and outcomes, and proposes updates to the brain and to the per-worker reasoning context (see § 8).

**New core abstractions** (replacing skill spec / recipe / output contract / RunArtifact / verifyCompletion):

- `Connector` (API or browser-use; uniform `read` / `act`)
- `LakeRecord` (raw, now persisted as durable encrypted chunks) and `BrainFact` / derived entity (durable, versioned)
- `Insight` / `Proposal` (generated action + rationale + confidence + state: pending/approved/edited/rejected/executed)
- `ActionLedgerEntry` (what was done, by which connector, with what outcome)
- `LoopOrchestrator` (schedules ingestion, reasoning, and learning passes per workspace)

---

## 7. The insight + take-action surface (Piece 3)

The daily product. The owner opens ConnectAI to a feed of cards: a plain-English observation, a proposed action drafted in their voice, and one tap to approve. Edit before approving, or reject.

This surface does double duty:

- **Governor.** It is the human at the edge. High-stakes, novel, or emotional moments stay with the owner. Nothing mutating happens without a tap. This is non-negotiable for someone's livelihood.
- **Training signal.** Every approve/edit/reject is supervision. An edit before approval teaches the worker the owner's voice. This works at any volume and sidesteps the privacy wall, because the owner is editing their own outbound draft, not stored inbound content.

Reuse the existing SideBySide discipline (source read-only, editable output, three interactions max to approve). It was built for exactly this capture.

---

## 8. The learning loop (Layer 5)

Consumes: proposal outcomes, approve/edit/reject decisions, action-ledger results, and the diff between what the agent proposed and what the owner sent.

Proposes:

1. **Brain updates** (new facts, preferences, policies inferred from edits and outcomes).
2. **Reasoning-context updates** (how the per-workspace agent frames its observations and drafts).
3. **A connection-gap signal** ("replies about invoices keep failing because no tool here can see invoices; connect your accounting tool"). This is where breadth growth gets *pulled* by real need, and where the browser-use connector model pays off: the gap can be filled without an engineering project.

Every mutation passes an owner approval gate, is versioned, and is reversible. "Improves while you sleep" with a governor. Full automatic tool synthesis is out of scope; detecting and surfacing the gap is in scope and cheap.

---

## 9. MVP: the thinnest slice that proves the thesis

The first release proves the brain is grounded and queryable, with a small proof of action. The full action-and-learning loop is the slice after, and connection scaling is the slice after that.

**MVP-0 (Connected + Queryable, plus a small proof of action):**
1. New greenfield repo/package. Lift the vault (`lib/vault/*`) and the Gmail connector (`lib/communication/providers/gmail/*`, `lib/email/oauth/*`); add Google Calendar as the second core API connector.
2. Minimal lake: derived zone only (skip a heavy raw store; synthesize on ingest, keep breadcrumbs).
3. A durable grounded company brain that supports semantic, cross-source, and temporal/reflective queries (the owner can ask the brain questions and get grounded answers across sources and across time).
4. Procedural / policy queries **in scope**: an authoritative-version store plus a `lookup_policy` tool that returns the current authoritative version by exact lookup, not top-k similarity.
5. Read-only proffered insights via a **minimal scheduled pass** (not the full durable loop runtime): the system surfaces useful observations as read-only cards.
6. A **small proof of action (thin slice only)**: send an email via Gmail, and create or update a Google Calendar event. Each is approval-gated and logged to the action ledger.
7. Cold start: the first grounded answer runs against a bounded recent window within minutes of connecting; full history backfills asynchronously; freshness and coverage are surfaced.
8. Cross-workspace leak is treated as top severity: tenancy is enforced inside the retrieval primitive itself (the workspace filter is applied at the index query, not only in the tool wrappers) and tested directly.

Deferred to MVP-1: general actioning across tools, the edit-driven learning loop, and the browser-use connectors.

Success test: a founder connects Gmail and Google Calendar, and within minutes gets a grounded answer (or a useful read-only proffered insight) against a bounded recent window, with freshness/coverage shown; semantic, cross-source, temporal/reflective, and procedural/policy queries all return grounded answers; and the founder can approve a small action (send a Gmail or create/update a Calendar event) that executes through the approval gate and lands in the ledger.

**MVP-1 (the action and learning loop, API connector):**
1. `LoopOrchestrator` + the reason/propose stages over the derived zone, replacing MVP-0's light scheduled pass.
2. One insight type end to end (e.g. "unanswered customer email older than N hours" → drafted reply in the owner's voice).
3. The full take-action card UI: approve / edit / reject.
4. Capture the approve/edit as the learning signal; write the inferred preference back to the brain on owner approval.

Success test: an unanswered email produces a card, the owner edits the draft and approves, the reply sends, and the edit measurably shifts the next draft. If that feels good, the thesis is real.

**MVP-2 (prove the connection-scaling thesis, browser-use connector):**
1. Build the `Connector` abstraction so API and browser-use sit behind one interface.
2. Build the browser-use session capture (owner logs in once, session to vault) + a vision-driven read/act agent + per-session sandboxing.
3. Onboard one long-tail, web-based, owner-operated tool with no first-class API as the proof. Pick by: web UI (not native-only), owner operates their own account, low anti-bot risk. (Granola is a candidate as a *source* but is native-app-first, so validate it is web-driveable before committing; otherwise choose another long-tail tool for the browser-use proof and keep Granola on the API/export path.)

Success test: a tool we wrote zero API code for becomes a working source and action target, onboarded by a one-time login.

---

## 10. Workstreams and sequencing

Independent enough to parallelize after the foundation lands.

**Phase 0: Decisions (week 1, blocking).**
- The § 5 privacy posture is RESOLVED (2026-06-05) to governed-raw default: durable encrypted raw chunks, key-separated zone, retention + purge. See `.claude/rules/database.md` and `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`. The raw zone is now the recall substrate, not a deferred decision.
- Confirm greenfield repo location and the new data store choice for the lake.
- Confirm the MVP-0 core tools (Gmail plus Google Calendar) and the small action types. Pick the MVP-1 insight type and the MVP-2 browser-use proof tool.

**Phase 1: Foundation.**
- Stand up the greenfield repo. Lift the vault. Lift the Gmail connector. Recreate the inference chokepoint and a lean approval-gate + action-ledger.
- Define the `Connector`, `Insight`/`Proposal`, and `BrainFact` abstractions and the lake schema.

**Phase 2: Connected + Queryable (MVP-0).**
- Connect Gmail plus Google Calendar. Build the durable grounded company brain (derive into entities/facts/summaries). Stand up semantic, cross-source, temporal/reflective, and procedural/policy queries (authoritative-version store + `lookup_policy`). Read-only proffered insights via a minimal scheduled pass. The thin action slice: send a Gmail and create/update a Calendar event, each approval-gated and ledgered. Cold start against a bounded recent window with async backfill. Tenancy enforced inside the retrieval primitive.

**Phase 3: The action and learning loop (MVP-1).**
- `LoopOrchestrator` replacing the light scheduled pass + derive + reason + propose. One insight type. The full take-action card UI. Edit-driven learning capture. Close the loop on Gmail.

**Phase 4: Connection scaling (MVP-2).**
- `Connector` abstraction generalized. Browser-use session capture + agent + sandboxing. One long-tail tool onboarded by login.

**Phase 5: Breadth + depth.**
- More insight types. More sources (driven by the connection-gap signal from § 8). Harden the learning loop. Reintroduce the heavier audit machinery only when compliance demands it.

---

## 11. Open decisions and risks

- **Privacy posture (§ 5).** RESOLVED (2026-06-05) to governed-raw default: durable chunked raw, encrypted at rest in a key-separated zone, retention you control, one-tap purge, never trained on. Per `.claude/rules/database.md` and `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`. The residual work is custodian-grade (encryption/key-separation, retention/purge, DPA), not a pending fork.
- **Browser-use ToS / anti-bot risk.** Real. Constrain browser-use to the long tail and to the owner's own accounts; never browser-drive a sanctioned API; track per-connector risk.
- **Browser-use brittleness and cost.** Vision-based agents, smoke checks that flip to `ACTION_REQUIRED`, periodic (not high-frequency) cadence.
- **Drift in a self-improving system on someone's livelihood.** Every brain and context mutation is owner-approved, versioned, reversible.
- **Volume per business.** Mitigated by ingesting *all* their tools (rich signal even for a solo operator), the high-signal edit channel, and privacy-first cross-business structural meta-learning that lifts the baseline.
- **Over-automation of relationships.** For most SMBs the relationship is the business. ConnectAI augments the owner's relationships; it does not impersonate the owner's face. This is positioning as much as design.
- **Greenfield drift from the existing monorepo.** Lift code deliberately and minimally; do not maintain two copies of everything. Decide early what stays in the old services (billing, existing dashboards) versus what the new repo owns.
