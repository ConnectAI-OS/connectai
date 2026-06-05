// M5b read-route + draft-route integration tests.
//
// Stands up a throwaway pgvector container, applies migrations, seeds ONE
// workspace + owner + a small brain (an Insight, a DerivedEntity + BrainFact, a
// Summary, a brain Connection with a lastSyncAt, a ProviderConnection, a READY
// ProviderAccount), then drives the new authed read routes via app.inject with a
// stubbed Firebase token:
//   - GET /insights (derived rows only; status filter),
//   - POST /insights/:id/dismiss (the UI flag),
//   - POST /insights/:id/draft (the pending-proposal source: creates a PENDING
//     ProposedAction paired to an unanswered_email insight; idempotent),
//   - GET /proposals?status=PENDING (the feed list; redacted summaries),
//   - GET /brain/entities + /brain/entities/:id (routed through get_entity) +
//     /brain/summaries,
//   - GET /connections deepened with lastSyncedAt + freshness.
//
// PRIVACY: asserts no raw subject / body / display name / email address appears
// in any response payload (the SPA renders derived text + breadcrumbs only).
//
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Stub Firebase token verification: "token:<authSubjectId>" -> { uid }.
vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token === "string" && token.startsWith("token:")) {
        return { uid: token.slice("token:".length) };
      }
      throw new Error("invalid token");
    },
  }),
}));

const CONTAINER_NAME = `connectai-m5b-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55470;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_m5b?schema=public`;
const SUBJECT = "dev-owner-subject";

// A forbidden raw subject / name / address that MUST NOT appear in any payload.
const RAW_SUBJECT = "Re: Q3 board deck please review";
const RAW_NAME = "Jane Doe";
const RAW_ADDRESS = "jane.doe@acme.example";

let prisma: PrismaClient;
let app: FastifyInstance;
let workspaceId: string;
let unansweredInsightId: string;
let quietInsightId: string;
let entityId: string;
let providerAccountAddress: string;
let brainConnId: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function authed(method: "GET" | "POST", url: string) {
  return app.inject({ method, url, headers: { authorization: `Bearer token:${SUBJECT}` } });
}

/** Assert no forbidden raw field is anywhere in a JSON payload string. */
function assertNoRawFields(payload: string): void {
  for (const forbidden of [RAW_SUBJECT, RAW_NAME, RAW_ADDRESS]) {
    expect(payload).not.toContain(forbidden);
  }
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_m5b ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  // Point the query-tool bodies (get_entity) at this throwaway DB.
  const runtimeDeps = await import(
    "../../src/application/services/query/tools/runtime-deps.js"
  );
  runtimeDeps.__setQueryPrismaForTests(prisma);

  // Seed (pre-auth writes run with no ALS context; the $extends backstop exempts them).
  const ws = await prisma.workspace.create({ data: { name: "M5b WS" } });
  workspaceId = ws.id;
  await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: SUBJECT, email: "owner@example.com" },
  });

  // Brain Connection (gmail) with a lastSyncAt so freshness resolves "fresh".
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const brainConn = await prisma.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: ct.id,
      status: "READY",
      config: {},
      lastSyncAt: new Date("2026-06-01T12:00:00.000Z"),
    },
  });

  // OAuth-side ProviderConnection (READY) + a READY ProviderAccount (the owner's
  // own mailbox; externalAccountId is the connection key, NOT a participant addr).
  providerAccountAddress = "owner@example.com";
  const pcn = await prisma.providerConnection.create({
    data: { workspaceId: ws.id, provider: "GMAIL", status: "READY", accountLabel: `Gmail - ${RAW_ADDRESS}` },
  });
  await prisma.providerAccount.create({
    data: {
      workspaceId: ws.id,
      connectionId: pcn.id,
      provider: "GMAIL",
      kind: "GMAIL_MAILBOX",
      status: "READY",
      externalAccountId: providerAccountAddress,
    },
  });

  // A derived entity + a current fact (the get_entity path). entityKey is an
  // opaque/derived handle, never a raw display name.
  const entity = await prisma.derivedEntity.create({
    data: {
      workspaceId: ws.id,
      entityKey: "acme",
      kind: "CUSTOMER",
      attributes: {},
      breadcrumb: { provider: "gmail", externalId: "t1", permalink: "https://mail.example/t1" },
    },
  });
  entityId = entity.id;
  await prisma.brainFact.create({
    data: {
      workspaceId: ws.id,
      factKey: "acme.renewal",
      kind: "CONTEXT",
      statement: "Acme renews in Q4.",
      confidence: 0.9,
      validFrom: new Date("2026-05-01T00:00:00.000Z"),
      derivedEntityId: entity.id,
      breadcrumb: { provider: "gmail", externalId: "t1", permalink: "https://mail.example/t1" },
    },
  });

  // A summary (derived text + breadcrumbs).
  await prisma.summary.create({
    data: {
      workspaceId: ws.id,
      granularity: "EPISODE",
      summaryText: "A thread about the Q4 renewal, awaiting a reply.",
      breadcrumbs: [{ provider: "gmail", externalId: "t1", permalink: "https://mail.example/t1" }],
    },
  });

  // Two insights: an ACTIONABLE unanswered_email + a read-only quiet_thread. The
  // observation/rationale are derived templates (no raw subject/name/address).
  const unanswered = await prisma.insight.create({
    data: {
      workspaceId: ws.id,
      insightType: "unanswered_email",
      observation: "An inbound email thread has had no reply for 36h.",
      rationale: "The most recent message is inbound and past the reply window. Open the original via its breadcrumb.",
      confidence: 0.9,
      dedupeKey: "k-unanswered-1",
    },
  });
  unansweredInsightId = unanswered.id;
  const quiet = await prisma.insight.create({
    data: {
      workspaceId: ws.id,
      insightType: "quiet_thread",
      observation: "A previously active thread has gone quiet.",
      rationale: "No activity in 14 days on a thread that was active.",
      confidence: 0.7,
      dedupeKey: "k-quiet-1",
    },
  });
  quietInsightId = quiet.id;

  // Sanity: the brain connection id is bound so the draft route can target it.
  brainConnId = brainConn.id;

  const serverModule = await import("../../src/index.js");
  app = serverModule.buildServer(prisma);
  await app.ready();
});

afterAll(async () => {
  try {
    const runtimeDeps = await import(
      "../../src/application/services/query/tools/runtime-deps.js"
    );
    runtimeDeps.__setQueryPrismaForTests(null);
  } catch {
    /* ignore */
  }
  try {
    if (app) await app.close();
  } catch {
    /* ignore */
  }
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("M5b read routes (integration)", () => {
  it("GET /insights returns derived rows only, with actionable + hasPendingProposal flags", async () => {
    const res = await authed("GET", "/insights?status=open");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    const insights = body.data.insights as Array<Record<string, unknown>>;
    expect(insights.length).toBe(2);
    const unanswered = insights.find((i) => i["id"] === unansweredInsightId)!;
    expect(unanswered["actionable"]).toBe(true);
    expect(unanswered["hasPendingProposal"]).toBe(false);
    const quiet = insights.find((i) => i["id"] === quietInsightId)!;
    expect(quiet["actionable"]).toBe(false);
    assertNoRawFields(res.payload);
  });

  it("POST /insights/:id/draft creates a PENDING proposal paired to the insight (idempotent)", async () => {
    // POST success is 201 (created) in the typed-router adapter.
    const first = await authed("POST", `/insights/${unansweredInsightId}/draft`);
    expect(first.statusCode).toBe(201);
    const firstBody = first.json();
    expect(firstBody.ok).toBe(true);
    expect(firstBody.data.state).toBe("PENDING");
    expect(firstBody.data.created).toBe(true);
    expect(firstBody.data.insightId).toBe(unansweredInsightId);
    const proposalId = firstBody.data.proposedActionId;
    // The draftSummary is derived (no raw body).
    assertNoRawFields(first.payload);

    // Idempotent: a second call returns the SAME proposal (created:false), no
    // unique-constraint failure.
    const second = await authed("POST", `/insights/${unansweredInsightId}/draft`);
    expect(second.statusCode).toBe(201);
    const secondBody = second.json();
    expect(secondBody.data.created).toBe(false);
    expect(secondBody.data.proposedActionId).toBe(proposalId);

    // The proposal targets the owner's OWN mailbox (recipient resolved server-side,
    // NEVER returned to the SPA). Assert the to-address is not in the payload.
    expect(second.payload).not.toContain(providerAccountAddress);
  });

  it("POST /insights/:id/draft 404s on a non-actionable insight", async () => {
    const res = await authed("POST", `/insights/${quietInsightId}/draft`);
    expect(res.statusCode).toBe(404);
  });

  it("GET /insights now reports hasPendingProposal:true for the drafted insight", async () => {
    const res = await authed("GET", "/insights?status=open");
    const insights = res.json().data.insights as Array<Record<string, unknown>>;
    const unanswered = insights.find((i) => i["id"] === unansweredInsightId)!;
    expect(unanswered["hasPendingProposal"]).toBe(true);
  });

  it("GET /proposals?status=PENDING lists the drafted action with a redacted summary + editable derived fields", async () => {
    const res = await authed("GET", "/proposals?status=PENDING");
    expect(res.statusCode).toBe(200);
    const proposals = res.json().data.proposals as Array<Record<string, unknown>>;
    expect(proposals.length).toBe(1);
    expect(proposals[0]!["actionType"]).toBe("draft_and_send_email");
    expect(proposals[0]!["insightId"]).toBe(unansweredInsightId);
    expect(typeof proposals[0]!["draftSummary"]).toBe("string");
    const editable = proposals[0]!["editableDraft"] as Record<string, unknown>;
    expect(typeof editable["subject"]).toBe("string");
    expect(typeof editable["body"]).toBe("string");
    // The editable draft must NOT carry a recipient `to` (no arbitrary-recipient send).
    expect(editable["to"]).toBeUndefined();
    // A1: the static editable SHAPE travels alongside the values so the FE
    // renderer registry can render generically. Email => {subject, body}.
    const schema = proposals[0]!["editableSchema"] as Array<Record<string, unknown>>;
    expect(schema.map((f) => f["key"])).toEqual(["subject", "body"]);
    expect(schema.find((f) => f["key"] === "body")?.["control"]).toBe("textarea");
  });

  it("POST /insights/:id/dismiss flags the card; status=open then hides it", async () => {
    const res = await authed("POST", `/insights/${quietInsightId}/dismiss`);
    expect(res.statusCode).toBe(201);
    expect(res.json().data.dismissedAt).toBeTruthy();

    const open = await authed("GET", "/insights?status=open");
    const ids = (open.json().data.insights as Array<{ id: string }>).map((i) => i.id);
    expect(ids).not.toContain(quietInsightId);

    const all = await authed("GET", "/insights?status=all");
    const allIds = (all.json().data.insights as Array<{ id: string }>).map((i) => i.id);
    expect(allIds).toContain(quietInsightId);
  });

  it("GET /brain/entities returns derived labels (no raw name)", async () => {
    const res = await authed("GET", "/brain/entities");
    expect(res.statusCode).toBe(200);
    const entities = res.json().data.entities as Array<Record<string, unknown>>;
    const acme = entities.find((e) => e["id"] === entityId);
    expect(acme?.["label"]).toBe("acme");
    // B4: the derived descriptor is the entity's top current fact statement.
    expect(acme?.["descriptor"]).toBe("Acme renews in Q4.");
    assertNoRawFields(res.payload);
  });

  it("GET /brain/suggestions returns derived + evergreen questions (B6)", async () => {
    const res = await authed("GET", "/brain/suggestions");
    expect(res.statusCode).toBe(200);
    const suggestions = res.json().data.suggestions as string[];
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.length).toBeLessThanOrEqual(4);
    // The top entity (acme) seeds a derived suggestion.
    expect(suggestions.some((s) => s.includes("acme"))).toBe(true);
    assertNoRawFields(res.payload);
  });

  it("GET /brain/entities: an entity with no current fact has a null descriptor (B4)", async () => {
    // B4 folds the entity's top current fact statement as its descriptor; an entity
    // with no fact must degrade to null (not blank others, not error). Untested arm.
    const noFact = await prisma.derivedEntity.create({
      data: {
        workspaceId,
        entityKey: "initech",
        kind: "CUSTOMER",
        attributes: {},
        breadcrumb: { provider: "gmail", externalId: "t-nf", permalink: "https://mail.example/t-nf" },
      },
    });
    const res = await authed("GET", "/brain/entities");
    expect(res.statusCode).toBe(200);
    const entities = res.json().data.entities as Array<Record<string, unknown>>;
    const row = entities.find((e) => e["id"] === noFact.id);
    expect(row).toBeTruthy();
    expect(row?.["descriptor"]).toBeNull();
    // The fact-bearing acme still carries its derived descriptor (null does not bleed).
    const acme = entities.find((e) => e["id"] === entityId);
    expect(acme?.["descriptor"]).toBe("Acme renews in Q4.");
    assertNoRawFields(res.payload);
  });

  it("GET /brain/suggestions: with >=2 entities the derived questions dedupe and cap at four (B6)", async () => {
    // Two fresh entities (pinned as the most recent via createdAt) yield two DISTINCT
    // derived questions, so the Set-dedupe + slice(0,4) cap is exercised NON-vacuously
    // (the single-entity seed already yields exactly four, which proves neither).
    await prisma.derivedEntity.create({
      data: {
        workspaceId,
        entityKey: "globex",
        kind: "CUSTOMER",
        attributes: {},
        createdAt: new Date("2027-01-01T00:00:00.000Z"),
        breadcrumb: { provider: "gmail", externalId: "t-gx", permalink: "https://mail.example/t-gx" },
      },
    });
    await prisma.derivedEntity.create({
      data: {
        workspaceId,
        entityKey: "umbrella",
        kind: "CUSTOMER",
        attributes: {},
        createdAt: new Date("2027-01-02T00:00:00.000Z"),
        breadcrumb: { provider: "gmail", externalId: "t-um", permalink: "https://mail.example/t-um" },
      },
    });
    const res = await authed("GET", "/brain/suggestions");
    expect(res.statusCode).toBe(200);
    const suggestions = res.json().data.suggestions as string[];
    // Capped at four, and the Set dedupe left no duplicates.
    expect(suggestions.length).toBe(4);
    expect(new Set(suggestions).size).toBe(suggestions.length);
    // The two most-recent entities each seed a DISTINCT derived question (the top-2).
    expect(suggestions).toContain("What do we know about umbrella?");
    expect(suggestions).toContain("What do we know about globex?");
    assertNoRawFields(res.payload);
  });

  it("GET /brain/entities/:id (routed through get_entity) returns the entity + its current facts", async () => {
    const res = await authed("GET", `/brain/entities/${entityId}`);
    expect(res.statusCode).toBe(200);
    const body = res.json().data;
    expect(body.notFound).toBe(false);
    expect(body.entity.label).toBe("acme");
    const statements = (body.facts as Array<{ statement: string }>).map((f) => f.statement);
    expect(statements).toContain("Acme renews in Q4.");
    assertNoRawFields(res.payload);
  });

  it("GET /brain/summaries returns derived summary text", async () => {
    const res = await authed("GET", "/brain/summaries");
    expect(res.statusCode).toBe(200);
    const summaries = res.json().data.summaries as Array<{ summaryText: string }>;
    expect(summaries.some((s) => s.summaryText.includes("Q4 renewal"))).toBe(true);
    assertNoRawFields(res.payload);
  });

  it("GET /connections is deepened with lastSyncedAt + freshness (no mailbox address)", async () => {
    const res = await authed("GET", "/connections");
    expect(res.statusCode).toBe(200);
    const conns = res.json().data.connections as Array<Record<string, unknown>>;
    const gmail = conns.find((c) => c["provider"] === "GMAIL")!;
    expect(gmail["status"]).toBe("READY");
    expect(gmail["lastSyncedAt"]).toBe("2026-06-01T12:00:00.000Z");
    expect(gmail["freshness"]).toBe("fresh");
    // Privacy: the accountLabel embeds the mailbox; it must never be in the payload.
    expect(res.payload).not.toContain(RAW_ADDRESS);
  });

  it("GET /connections SUMS episodeCount across multiple connections of one provider (B2)", async () => {
    // Two gmail brain Connections (same connectorType), 3 episodes on the first and
    // 2 on a second, prove the per-provider fold ACCUMULATES (5) rather than picking
    // a single connection. A count of synthesized units, never raw content.
    const gmailCt = await prisma.connectorType.findFirstOrThrow({ where: { key: "gmail" } });
    const secondGmailConn = await prisma.connection.create({
      data: { workspaceId, connectorTypeId: gmailCt.id, status: "READY", config: {} },
    });
    const seedEpisodes = async (connectionId: string, ids: string[]) => {
      for (const externalId of ids) {
        await prisma.episode.create({
          data: {
            workspaceId,
            connectionId,
            provider: "GMAIL",
            externalId,
            kind: "EMAIL_THREAD",
            occurredAt: new Date("2026-05-30T00:00:00.000Z"),
            breadcrumb: { provider: "gmail", externalId, permalink: `https://mail.example/${externalId}` },
          },
        });
      }
    };
    await seedEpisodes(brainConnId, ["ep-a", "ep-b", "ep-c"]);
    await seedEpisodes(secondGmailConn.id, ["ep-d", "ep-e"]);

    const res = await authed("GET", "/connections");
    expect(res.statusCode).toBe(200);
    const conns = res.json().data.connections as Array<Record<string, unknown>>;
    const gmail = conns.find((c) => c["provider"] === "GMAIL")!;
    // 3 + 2 across the two gmail connections: the fold sums, it does not pick one.
    expect(gmail["episodeCount"]).toBe(5);
    // A provider with no brain connection / no episodes folds to 0.
    const calendar = conns.find((c) => c["provider"] === "GOOGLE_CALENDAR");
    if (calendar) expect(calendar["episodeCount"]).toBe(0);
  });

  it("all read routes 401 with no Bearer token", async () => {
    for (const url of ["/insights", "/proposals", "/brain/entities", "/brain/summaries"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(401);
    }
  });

  // FIX-2 (CSRF gate, sec-2): a state-changing method requires a Bearer token and
  // does NOT accept cookie-only auth. The OAuth authorize GET stays cookie-allowed.
  describe("FIX-2: Bearer-for-mutations CSRF gate", () => {
    it("a mutating route with ONLY the __session cookie (no Bearer) is REJECTED (401)", async () => {
      const res = await app.inject({
        method: "POST",
        url: `/insights/${unansweredInsightId}/dismiss`,
        cookies: { __session: `token:${SUBJECT}` },
      });
      // Cookie-only mutation: the cookie is not an accepted credential here, so
      // auth resolves to null -> 401 (never reaches the handler).
      expect(res.statusCode).toBe(401);
    });

    it("the SAME mutating route WITH the Bearer token succeeds", async () => {
      const res = await app.inject({
        method: "POST",
        url: `/insights/${unansweredInsightId}/dismiss`,
        headers: { authorization: `Bearer token:${SUBJECT}` },
      });
      // POST success is 201 in the typed-router adapter.
      expect(res.statusCode).toBe(201);
    });

    it("a cookie-only GET still authenticates (the OAuth authorize navigation)", async () => {
      // No OAuth env is configured in this harness, so the authed handler runs and
      // redirects (302) to the missing_config bounce. The point is it is NOT a 401:
      // the cookie authenticated the GET. (A 401 would mean the gate wrongly
      // rejected a cookie-borne GET.)
      const res = await app.inject({
        method: "GET",
        url: "/oauth/google/authorize",
        cookies: { __session: `token:${SUBJECT}` },
      });
      expect(res.statusCode).not.toBe(401);
      expect([301, 302, 307, 308]).toContain(res.statusCode);
    });
  });

  // FIX-4: the draft route is idempotent under CONCURRENCY. The findFirst-then-create
  // is a TOCTOU window; two concurrent calls both pass the guard and the second hits
  // the unique `insightId` constraint. The controller catches P2002, re-reads, and
  // returns the existing proposal with created:false (no unhandled 500).
  describe("FIX-4: concurrent draft is idempotent (no 500)", () => {
    it("two concurrent /draft calls -> ONE proposal, the loser collapses to created:false", async () => {
      // A FRESH actionable insight with no proposal yet (the earlier
      // unansweredInsightId already has one).
      const fresh = await prisma.insight.create({
        data: {
          workspaceId,
          insightType: "unanswered_email",
          observation: "Another inbound thread has had no reply for 36h.",
          rationale: "Most recent message is inbound and past the reply window.",
          confidence: 0.88,
          dedupeKey: "k-unanswered-concurrent",
        },
      });

      const call = () =>
        authed("POST", `/insights/${fresh.id}/draft`);

      const [a, b] = await Promise.all([call(), call()]);

      // Neither call 500s; both are 201 (created) in the typed-router adapter.
      expect(a.statusCode).toBe(201);
      expect(b.statusCode).toBe(201);

      const bodies = [a.json().data, b.json().data] as Array<{
        proposedActionId: string;
        created: boolean;
      }>;
      // Exactly one created:true and one created:false (the idempotent collapse),
      // OR both reference the same proposal (race resolved before either created).
      const ids = new Set(bodies.map((x) => x.proposedActionId));
      expect(ids.size).toBe(1);
      const createdFlags = bodies.map((x) => x.created).sort();
      expect(createdFlags).toEqual([false, true]);

      // Exactly ONE ProposedAction row is paired to the insight.
      const rows = await prisma.proposedAction.findMany({
        where: { insightId: fresh.id, workspaceId },
        select: { id: true },
      });
      expect(rows).toHaveLength(1);
    });
  });
});
