// LocalCredential model integration test (S1 Task 5). Against a throwaway pgvector + the
// applied migrations (which now carry the additive LocalCredential table), it round-trips a
// User + LocalCredential and asserts the unique-on-email constraint. This proves the
// self-host first-party credential table exists, relates 1:1 to User, cascades on user
// delete, and rejects a duplicate login email. No em dashes (CLAUDE.md).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startThrowawayPg, stopThrowawayPg, type PgHarness } from "./helpers/pg.js";
import { createPrismaClient, type PrismaClient } from "../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

beforeAll(async () => {
  harness = await startThrowawayPg();
  prisma = createPrismaClient(harness.databaseUrl);
});

afterAll(async () => {
  await prisma?.$disconnect();
  stopThrowawayPg(harness);
});

describe("LocalCredential", () => {
  it("round-trips a User + LocalCredential and reads it back by user relation", async () => {
    const ws = await prisma.workspace.create({ data: { name: "Local WS" } });
    const user = await prisma.user.create({
      data: {
        workspaceId: ws.id,
        authSubjectId: "local:00000000-0000-0000-0000-000000000001",
        email: "admin@example.com",
        role: "OWNER",
      },
    });

    const cred = await prisma.localCredential.create({
      data: {
        userId: user.id,
        email: "admin@example.com",
        passwordHash: "$argon2id$v=19$m=19456,t=2,p=1$abc$def",
      },
    });

    const readBack = await prisma.user.findUnique({
      where: { id: user.id },
      include: { localCredential: true },
    });

    expect(readBack?.localCredential?.id).toBe(cred.id);
    expect(readBack?.localCredential?.email).toBe("admin@example.com");
    expect(readBack?.localCredential?.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it("enforces a unique login email across LocalCredential rows", async () => {
    const ws = await prisma.workspace.create({ data: { name: "Dup WS" } });
    const userA = await prisma.user.create({
      data: {
        workspaceId: ws.id,
        authSubjectId: "local:00000000-0000-0000-0000-000000000002",
        email: "dup@example.com",
        role: "OWNER",
      },
    });
    const userB = await prisma.user.create({
      data: {
        workspaceId: ws.id,
        authSubjectId: "local:00000000-0000-0000-0000-000000000003",
        email: "dup-other@example.com",
        role: "MEMBER",
      },
    });

    await prisma.localCredential.create({
      data: { userId: userA.id, email: "dup@example.com", passwordHash: "$argon2id$h1" },
    });

    // A second LocalCredential claiming the same login email must violate the unique index.
    await expect(
      prisma.localCredential.create({
        data: { userId: userB.id, email: "dup@example.com", passwordHash: "$argon2id$h2" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("enforces one LocalCredential per user (unique userId)", async () => {
    const ws = await prisma.workspace.create({ data: { name: "OnePerUser WS" } });
    const user = await prisma.user.create({
      data: {
        workspaceId: ws.id,
        authSubjectId: "local:00000000-0000-0000-0000-000000000004",
        email: "single@example.com",
        role: "OWNER",
      },
    });

    await prisma.localCredential.create({
      data: { userId: user.id, email: "single@example.com", passwordHash: "$argon2id$h1" },
    });

    await expect(
      prisma.localCredential.create({
        data: { userId: user.id, email: "single-2@example.com", passwordHash: "$argon2id$h2" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("cascades the LocalCredential delete when the User is deleted", async () => {
    const ws = await prisma.workspace.create({ data: { name: "Cascade WS" } });
    const user = await prisma.user.create({
      data: {
        workspaceId: ws.id,
        authSubjectId: "local:00000000-0000-0000-0000-000000000005",
        email: "cascade@example.com",
        role: "OWNER",
      },
    });
    const cred = await prisma.localCredential.create({
      data: { userId: user.id, email: "cascade@example.com", passwordHash: "$argon2id$h1" },
    });

    await prisma.user.delete({ where: { id: user.id } });

    const orphan = await prisma.localCredential.findUnique({ where: { id: cred.id } });
    expect(orphan).toBeNull();
  });
});
