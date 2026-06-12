// Integration (CON-4): the DURABLE learning round-trip. Proves the owner's edit
// becomes durable PREFERENCE BrainFacts, those facts read back as structured
// preferences, the next composed draft shifts, and re-learning supersedes rather
// than duplicating. Throwaway pgvector container with migrations applied.
//
// This is the DB half of the CON-4 success test; the pure mechanism (edit ->
// signals -> shifted draft) is proven stack-free in shift.unit.test.ts.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@connectai/database';
import { commitEditLearning } from '../../src/application/learning/commit-learning.js';
import { loadDraftPreferences } from '../../src/application/learning/read-preferences.js';
import { inferDraftPreferences } from '../../src/application/learning/infer-preferences.js';
import { applyDraftPreferences } from '../../src/application/learning/apply-preferences.js';
import {
  ATTRIBUTION_PREFIX,
  baseDraftReplyBody,
} from '../../src/application/learning/draft-template.js';

const CONTAINER_NAME = `connectai-con4-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 59900 + Math.floor(Math.random() * 80);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: PrismaClient;
let runWithWorkspace: typeof import('@connectai/database').runWithWorkspace;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ['ignore', 'pipe', 'pipe'] })
    .toString()
    .trim();
}

/** Seed a workspace + user + insight + a PENDING-ish proposed action (FK roots). */
async function seedAll(name: string): Promise<{
  workspaceId: string;
  userId: string;
  insightId: string;
  proposedActionId: string;
}> {
  const ct = await prisma.connectorType.upsert({
    where: { key: `gmail-${name}` },
    update: {},
    create: {
      key: `gmail-${name}`,
      mechanism: 'API',
      capabilities: {},
      tosRisk: 'LOW',
      displayName: 'Gmail',
    },
  });
  const ws = await prisma.workspace.create({ data: { name } });
  const user = await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: `auth-${name}`, email: `${name}@example.test` },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: 'READY', config: {} },
  });
  const insight = await prisma.insight.create({
    data: {
      workspaceId: ws.id,
      observation: 'An inbound email thread has had no reply for 30h.',
      rationale: 'The most recent message is inbound and predates the reply window.',
      confidence: 0.9,
      insightType: 'unanswered_email',
      dedupeKey: `unanswered_email:${name}`,
    },
  });
  const action = await prisma.proposedAction.create({
    data: {
      insightId: insight.id,
      workspaceId: ws.id,
      connectionId: conn.id,
      actionType: 'draft_and_send_email',
      draftPayload: { to: ['owner@example.test'], subject: 'Following up', body: 'x' },
    },
  });
  return {
    workspaceId: ws.id,
    userId: user.id,
    insightId: insight.id,
    proposedActionId: action.id,
  };
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error('Postgres not ready in 60s');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  process.env['DATABASE_URL'] = DB_URL;
  process.env['NODE_ENV'] = 'test';
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );
  const db = await import('@connectai/database');
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
}, 180_000);

afterAll(async () => {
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

describe('CON-4 durable learning round-trip', () => {
  it('an edit writes PREFERENCE facts that shift the next composed draft', async () => {
    const seed = await seedAll('learn-shift');

    // The owner edited the composed draft: dropped the attribution, added a sign-off.
    const baseBody = baseDraftReplyBody(
      'the most recent message is inbound and awaiting a response',
    );
    const editedBody = 'Thanks for reaching out, I will get back to you shortly.\n\nBest,\nAlex';
    const signals = inferDraftPreferences({ baseBody, editedBody });

    const written = await runWithWorkspace(seed.workspaceId, () =>
      commitEditLearning(prisma, {
        workspaceId: seed.workspaceId,
        insightId: seed.insightId,
        proposedActionId: seed.proposedActionId,
        decidedByUserId: seed.userId,
        actionLedgerEntryId: null,
        signals,
        baseLength: baseBody.trim().length,
        editedLength: editedBody.trim().length,
      }),
    );
    expect(written).toBeGreaterThanOrEqual(2); // omit_attribution + signature (+ brevity)

    // The audit signal was recorded.
    const signalCount = await prisma.learningSignal.count({
      where: { workspaceId: seed.workspaceId },
    });
    expect(signalCount).toBe(1);

    // The preferences read back structured.
    const prefs = await runWithWorkspace(seed.workspaceId, () =>
      loadDraftPreferences(prisma, seed.workspaceId),
    );
    expect(prefs.omitAttribution).toBe(true);
    expect(prefs.signature).toBe('Best,\nAlex');

    // The NEXT draft (a different thread) measurably shifts.
    const nextBase = baseDraftReplyBody('a different thread is awaiting a response');
    const shifted = applyDraftPreferences(nextBase, prefs);
    expect(shifted).not.toBe(nextBase);
    expect(nextBase).toContain(ATTRIBUTION_PREFIX);
    expect(shifted).not.toContain(ATTRIBUTION_PREFIX);
    expect(shifted.endsWith('Best,\nAlex')).toBe(true);
  });

  it('re-learning a changed signature supersedes (one open interval per key)', async () => {
    const seed = await seedAll('learn-supersede');
    const sigFactKey = 'draft_pref:email_reply:signature';

    await runWithWorkspace(seed.workspaceId, () =>
      commitEditLearning(prisma, {
        workspaceId: seed.workspaceId,
        insightId: seed.insightId,
        proposedActionId: seed.proposedActionId,
        decidedByUserId: seed.userId,
        actionLedgerEntryId: null,
        signals: [
          { key: 'signature', statement: 'Owner ends replies with a sign-off.', value: '— Sam' },
        ],
        baseLength: 100,
        editedLength: 40,
      }),
    );

    // A later edit changes the sign-off.
    await runWithWorkspace(seed.workspaceId, () =>
      commitEditLearning(prisma, {
        workspaceId: seed.workspaceId,
        insightId: seed.insightId,
        proposedActionId: seed.proposedActionId,
        decidedByUserId: seed.userId,
        actionLedgerEntryId: null,
        signals: [
          {
            key: 'signature',
            statement: 'Owner ends replies with a sign-off.',
            value: 'Best,\nSam',
          },
        ],
        baseLength: 100,
        editedLength: 45,
      }),
    );

    // Exactly one OPEN signature interval, carrying the new value.
    const open = await prisma.brainFact.count({
      where: { workspaceId: seed.workspaceId, factKey: sigFactKey, validTo: null, expiredAt: null },
    });
    expect(open).toBe(1);
    const total = await prisma.brainFact.count({
      where: { workspaceId: seed.workspaceId, factKey: sigFactKey },
    });
    expect(total).toBe(2); // the prior (closed) + the new (open)

    const prefs = await runWithWorkspace(seed.workspaceId, () =>
      loadDraftPreferences(prisma, seed.workspaceId),
    );
    expect(prefs.signature).toBe('Best,\nSam');
  });

  it('re-learning the SAME preference is an idempotent no-op (no duplicate facts)', async () => {
    const seed = await seedAll('learn-idem');
    const args = {
      workspaceId: seed.workspaceId,
      insightId: seed.insightId,
      proposedActionId: seed.proposedActionId,
      decidedByUserId: seed.userId,
      actionLedgerEntryId: null,
      signals: [{ key: 'omit_attribution' as const, statement: 'Owner drops attribution.' }],
      baseLength: 100,
      editedLength: 80,
    };
    const first = await runWithWorkspace(seed.workspaceId, () => commitEditLearning(prisma, args));
    const second = await runWithWorkspace(seed.workspaceId, () => commitEditLearning(prisma, args));
    expect(first).toBe(1);
    expect(second).toBe(0); // no new fact written the second time

    const facts = await prisma.brainFact.count({
      where: {
        workspaceId: seed.workspaceId,
        factKey: 'draft_pref:email_reply:omit_attribution',
      },
    });
    expect(facts).toBe(1);
  });
});
