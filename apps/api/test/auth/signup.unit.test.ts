// Unit: POST /auth/signup provisions a Workspace + OWNER User from a verified Firebase
// identity. Hermetic: firebase-admin verifyIdToken is mocked (so "token:<uid>" maps to a
// uid, optionally carrying an email), prisma is an in-memory fake, no network, no DB. A bare
// Fastify instance registers only the signup route. Proves: happy-path single-row create,
// idempotent re-signup, email-collision 409, bad-token 401, and workspace-name derivation.
// No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// AUTH_MODE defaults to firebase (unset) for the existing suite. The disablement block below
// flips it to local and asserts the route 404s. Restore it after the file so no later file leaks.
const prevAuthMode = process.env["AUTH_MODE"];
afterAll(() => {
  if (prevAuthMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevAuthMode;
});

// "token:<uid>" -> { uid }. "token:<uid>:<email>" -> { uid, email }. Anything else throws.
vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token !== "string" || !token.startsWith("token:")) {
        throw new Error("invalid token");
      }
      const [uid, email] = token.slice("token:".length).split(":");
      return email ? { uid, email } : { uid };
    },
  }),
}));

const { registerSignupRoute } = await import("../../src/routes/auth/signup.js");

// Minimal in-memory prisma fake covering the subset signup touches: user.findUnique (by
// authSubjectId), user.findFirst (by email), and a $transaction that runs the callback
// against the same fake (workspace.create + user.create). Mirrors the checkout.unit fake.
interface WorkspaceRow {
  id: string;
  name: string;
}
interface UserRow {
  id: string;
  workspaceId: string;
  authSubjectId: string;
  email: string;
  role: string;
}

function makePrisma() {
  const workspaces: WorkspaceRow[] = [];
  const users: UserRow[] = [];
  let seq = 0;

  const client = {
    workspace: {
      create: async ({ data }: { data: { name: string } }) => {
        const row: WorkspaceRow = { id: `wsp-${++seq}`, name: data.name };
        workspaces.push(row);
        return row;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { authSubjectId: string } }) =>
        users.find((u) => u.authSubjectId === where.authSubjectId) ?? null,
      findFirst: async ({ where }: { where: { email: string } }) =>
        users.find((u) => u.email === where.email) ?? null,
      create: async ({
        data,
      }: {
        data: { workspaceId: string; authSubjectId: string; email: string; role: string };
      }) => {
        const row: UserRow = { id: `usr-${++seq}`, ...data };
        users.push(row);
        return row;
      },
    },
    // The route runs create inside $transaction(async (tx) => ...). The fake passes itself
    // as the tx client so the nested create calls hit the same arrays.
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(client),
  };

  return { client: client as unknown as PrismaClient, workspaces, users };
}

let app: FastifyInstance;
let store: ReturnType<typeof makePrisma>;

beforeEach(async () => {
  // The existing happy/idempotent/collision assertions run in firebase mode (the default).
  delete process.env["AUTH_MODE"];
  store = makePrisma();
  app = Fastify();
  registerSignupRoute(app, store.client);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

async function signup(payload: unknown) {
  return app.inject({ method: "POST", url: "/auth/signup", payload });
}

describe("POST /auth/signup", () => {
  it("provisions exactly one Workspace and one OWNER User on the happy path (firebase mode)", async () => {
    // S1 Task 9: explicit assertion that firebase mode (the default) is byte-identical to today.
    expect(process.env["AUTH_MODE"]).toBeUndefined();
    const res = await signup({ idToken: "token:uid-1:jane@acme.com", workspaceName: "Acme" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { ok: true } });

    expect(store.workspaces).toHaveLength(1);
    expect(store.workspaces[0]?.name).toBe("Acme");
    expect(store.users).toHaveLength(1);
    expect(store.users[0]).toMatchObject({
      authSubjectId: "uid-1",
      email: "jane@acme.com",
      role: "OWNER",
      workspaceId: store.workspaces[0]?.id,
    });
  });

  it("is idempotent: a second call with the same uid creates no new rows", async () => {
    const first = await signup({ idToken: "token:uid-1:jane@acme.com", workspaceName: "Acme" });
    expect(first.statusCode).toBe(200);

    const second = await signup({ idToken: "token:uid-1:jane@acme.com", workspaceName: "Acme Two" });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ ok: true, data: { ok: true } });

    expect(store.workspaces).toHaveLength(1);
    expect(store.users).toHaveLength(1);
  });

  it("returns 409 when the email is already held by a different uid", async () => {
    const first = await signup({ idToken: "token:uid-1:shared@acme.com", workspaceName: "Acme" });
    expect(first.statusCode).toBe(200);

    const collide = await signup({ idToken: "token:uid-2:shared@acme.com", workspaceName: "Other" });
    expect(collide.statusCode).toBe(409);
    const body = collide.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("conflict");
    // No new rows from the rejected call.
    expect(store.workspaces).toHaveLength(1);
    expect(store.users).toHaveLength(1);
  });

  it("returns 401 with the no-leak envelope when the token is invalid", async () => {
    const res = await signup({ idToken: "garbage" });
    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("unauthorized");
    expect(store.workspaces).toHaveLength(0);
    expect(store.users).toHaveLength(0);
  });

  it("returns 400 on an empty / invalid body", async () => {
    const res = await signup({});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("validation_failed");
  });

  it("derives the workspace name from the email local-part when none is given", async () => {
    const res = await signup({ idToken: "token:uid-1:jane@acme.com" });
    expect(res.statusCode).toBe(200);
    expect(store.workspaces[0]?.name).toBe("Jane");
  });

  it("derives from the local-part when workspaceName is blank whitespace", async () => {
    const res = await signup({ idToken: "token:uid-1:sam@acme.com", workspaceName: "   " });
    expect(res.statusCode).toBe(200);
    expect(store.workspaces[0]?.name).toBe("Sam");
  });

  it("falls back to \"My workspace\" when there is no name and no email", async () => {
    const res = await signup({ idToken: "token:uid-1" });
    expect(res.statusCode).toBe(200);
    expect(store.workspaces[0]?.name).toBe("My workspace");
    expect(store.users[0]?.email).toBe("");
  });

  it("clamps a derived workspace name from a >120-char local-part to 120", async () => {
    const localPart = "a".repeat(200);
    const res = await signup({ idToken: `token:uid-1:${localPart}@acme.com` });
    expect(res.statusCode).toBe(200);
    expect(store.workspaces[0]?.name).toHaveLength(120);
  });

  // P2002 race: the idempotency findUnique runs OUTSIDE the create transaction, so a
  // concurrent same-uid double-submit can both pass it and reach create. The unique
  // constraint on authSubjectId makes the loser throw P2002. The route recovers by
  // re-reading: if the winning row now exists it returns the idempotent 200 (not a 500).
  it("returns the idempotent 200 (not 500) when create throws P2002 for a racing uid", async () => {
    // Patch create so the FIRST call commits the row (winner) AND throws P2002 (loser view).
    const fake = store.client as unknown as {
      user: {
        create: (args: { data: UserRow }) => Promise<unknown>;
        findUnique: (args: { where: { authSubjectId: string } }) => Promise<unknown>;
      };
    };
    fake.user.create = async ({ data }) => {
      // The winning concurrent request already inserted this row.
      store.users.push({ id: "usr-race", ...data });
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    };

    const res = await signup({ idToken: "token:uid-2:bob@acme.com" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { ok: true } });
  });

  it("returns 409 when create throws P2002 and the re-read finds no matching uid (email collision)", async () => {
    // create throws P2002 but inserts NOTHING under this uid (the collision was on a unique
    // email held by another identity). The re-read by authSubjectId misses, so the route 409s.
    const fake = store.client as unknown as {
      user: { create: (args: unknown) => Promise<unknown> };
    };
    fake.user.create = async () => {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    };

    const res = await signup({ idToken: "token:uid-3:carol@acme.com" });
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("conflict");
  });
});

// S1 Task 9: public Firebase signup is disabled outside firebase mode (self-host provisioning is
// the S2-gated createLocalAdmin path). The guard runs before any token verify, so a valid-looking
// token still 404s and NO rows are written.
describe("POST /auth/signup is disabled outside firebase mode", () => {
  it("returns 404 not_found in AUTH_MODE=local (no provisioning)", async () => {
    process.env["AUTH_MODE"] = "local";
    const res = await signup({ idToken: "token:uid-1:jane@acme.com", workspaceName: "Acme" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("not_found");
    expect(store.workspaces).toHaveLength(0);
    expect(store.users).toHaveLength(0);
  });
});
