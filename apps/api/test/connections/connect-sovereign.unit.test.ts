// Unit: the sovereign connect service (CON-32, Option E). HERMETIC: a fake PrismaClient + a stub
// saveCredential + a URL-routing fetcher; no DB, no vault, no network.
//
// The token-mint crypto is covered in packages/connections sovereign.test.ts; this exercises the
// HTTP-facing service layer:
//   - validate-LIVE-before-write: a failed mint vaults NOTHING and writes NOTHING.
//   - Google fan-out: one credential drives Gmail + Calendar, one account per selected mailbox.
//   - Microsoft: one credential, one account per selected user.
//   - the vault payload is the sovereign credential SHAPE the sync resolution path safeParses.
//   - input guards (malformed key, empty selection, missing tenant fields) short-circuit before I/O.
// No em dashes (CLAUDE.md).
import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import type { PrismaClient } from "@connectai/database";
import {
  connectSovereignGoogle,
  connectSovereignMicrosoft,
  enumerateSovereignMicrosoftUsers,
} from "../../src/application/services/connections/connect-sovereign.js";

// A minimal valid SA key (real RSA key so mintGoogleImpersonatedToken can sign the assertion).
function makeServiceAccountKey() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    type: "service_account",
    client_email: "sa@proj.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    token_uri: "https://oauth2.googleapis.com/token",
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// A fake PrismaClient that records the connection/account writes the provisioning makes. The
// connectorType + connection branches satisfy ensureBrainConnection (catalog seeded, none existing).
function makeFakePrisma() {
  const accountCreates: Array<{ provider: string; kind: string; externalAccountId: string }> = [];
  const connectionUpserts: string[] = [];
  let brainSeq = 0;
  const prisma = {
    providerConnection: {
      upsert: vi.fn(async (args: any) => {
        connectionUpserts.push(args.where.workspaceId_provider.provider);
        return { id: `pc_${args.where.workspaceId_provider.provider}` };
      }),
    },
    providerAccount: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async (args: any) => {
        accountCreates.push({
          provider: args.data.provider,
          kind: args.data.kind,
          externalAccountId: args.data.externalAccountId,
        });
        return { id: `pa_${accountCreates.length}` };
      }),
      update: vi.fn(async () => ({ id: "pa_upd" })),
    },
    connectorType: { findUnique: vi.fn(async () => ({ id: "ct_x" })) },
    connection: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: `brain_${++brainSeq}` })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return { prisma: prisma as unknown as PrismaClient, accountCreates, connectionUpserts };
}

describe("connectSovereignGoogle", () => {
  it("validates live, vaults the SA-key credential shape, and creates one account per mailbox across Gmail + Calendar", async () => {
    const { prisma, accountCreates, connectionUpserts } = makeFakePrisma();
    const saveCredentialFn = vi.fn(async () => ({
      id: "cred_g",
      label: "google:sovereign",
      type: "GMAIL_OAUTH",
      createdAt: new Date(),
    })) as any;

    // Route: Google token endpoint -> mint; Gmail profile -> read probe.
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return jsonResponse({ access_token: "ya29.mock", expires_in: 3600 });
      }
      if (u.includes("gmail.googleapis.com")) {
        return jsonResponse({ emailAddress: "ceo@customer.com" });
      }
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const result = await connectSovereignGoogle(prisma, {
      workspaceId: "wsp_1",
      serviceAccountKey: makeServiceAccountKey(),
      subjects: ["ceo@customer.com", "ops@customer.com"],
      fetcher,
      saveCredentialFn,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 2 mailboxes x (Gmail + Calendar) = 4 accounts, 2 provider connections, 2 brain connections.
    expect(result.data.accountsCreated).toBe(4);
    expect(result.data.providerConnectionIds).toHaveLength(2);
    expect(result.data.brainConnectionIds).toHaveLength(2);
    expect(result.data.provider).toBe("GMAIL,GOOGLE_CALENDAR");
    expect(accountCreates).toHaveLength(4);
    expect(connectionUpserts.sort()).toEqual(["GMAIL", "GOOGLE_CALENDAR"]);

    // The vaulted payload is the sovereign-Google shape the sync resolution path safeParses first.
    expect(saveCredentialFn).toHaveBeenCalledOnce();
    const payload = saveCredentialFn.mock.calls[0]![3];
    expect(payload).toMatchObject({
      kind: "google-service-account",
      subjects: ["ceo@customer.com", "ops@customer.com"],
    });
    expect(payload.serviceAccountKey.client_email).toBe("sa@proj.iam.gserviceaccount.com");
  });

  it("rejects a failed mint WITHOUT vaulting or writing anything (validate-before-write)", async () => {
    const { prisma } = makeFakePrisma();
    const saveCredentialFn = vi.fn() as any;
    const fetcher = vi.fn(async () =>
      jsonResponse({ error: "unauthorized_client" }, 401),
    ) as unknown as typeof fetch;

    const result = await connectSovereignGoogle(prisma, {
      workspaceId: "wsp_1",
      serviceAccountKey: makeServiceAccountKey(),
      subjects: ["ceo@customer.com"],
      fetcher,
      saveCredentialFn,
    });

    expect(result.ok).toBe(false);
    expect(saveCredentialFn).not.toHaveBeenCalled();
  });

  it("rejects a malformed service-account key before any network call", async () => {
    const { prisma } = makeFakePrisma();
    const fetcher = vi.fn() as unknown as typeof fetch;
    const result = await connectSovereignGoogle(prisma, {
      workspaceId: "wsp_1",
      serviceAccountKey: { not: "a key" },
      subjects: ["ceo@customer.com"],
      fetcher,
      saveCredentialFn: vi.fn() as any,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SOVEREIGN_GOOGLE_KEY_MALFORMED");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires at least one mailbox", async () => {
    const { prisma } = makeFakePrisma();
    const result = await connectSovereignGoogle(prisma, {
      workspaceId: "wsp_1",
      serviceAccountKey: makeServiceAccountKey(),
      subjects: [],
      fetcher: vi.fn() as unknown as typeof fetch,
      saveCredentialFn: vi.fn() as any,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SOVEREIGN_GOOGLE_SUBJECTS_REQUIRED");
  });
});

describe("connectSovereignMicrosoft", () => {
  it("validates live, vaults the tenant-app credential shape, and creates one account per user", async () => {
    const { prisma, accountCreates, connectionUpserts } = makeFakePrisma();
    const saveCredentialFn = vi.fn(async () => ({
      id: "cred_m",
      label: "microsoft-365:sovereign",
      type: "MICROSOFT_365_OAUTH",
      createdAt: new Date(),
    })) as any;

    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) {
        return jsonResponse({ access_token: "ms.mock", expires_in: 3600 });
      }
      if (u.includes("graph.microsoft.com")) {
        return jsonResponse({ value: [{ id: "u1", userPrincipalName: "a@c.com", mail: "a@c.com" }] });
      }
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const result = await connectSovereignMicrosoft(prisma, {
      workspaceId: "wsp_1",
      tenantId: "tenant-123",
      clientId: "client-abc",
      clientSecret: "secret-xyz",
      userIds: ["u1@c.com", "u2@c.com"],
      fetcher,
      saveCredentialFn,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.accountsCreated).toBe(2);
    expect(result.data.provider).toBe("MICROSOFT_365");
    expect(result.data.brainConnectionIds).toHaveLength(1);
    expect(accountCreates).toHaveLength(2);
    expect(connectionUpserts).toEqual(["MICROSOFT_365"]);

    const payload = saveCredentialFn.mock.calls[0]![3];
    expect(payload).toMatchObject({
      kind: "microsoft-365-app",
      tenantId: "tenant-123",
      clientId: "client-abc",
      clientSecret: "secret-xyz",
      userIds: ["u1@c.com", "u2@c.com"],
    });
  });

  it("rejects a failed mint WITHOUT vaulting or writing anything", async () => {
    const { prisma } = makeFakePrisma();
    const saveCredentialFn = vi.fn() as any;
    const fetcher = vi.fn(async () => jsonResponse({ error: "invalid_client" }, 401)) as unknown as typeof fetch;

    const result = await connectSovereignMicrosoft(prisma, {
      workspaceId: "wsp_1",
      tenantId: "tenant-123",
      clientId: "client-abc",
      clientSecret: "bad",
      userIds: ["u1@c.com"],
      fetcher,
      saveCredentialFn,
    });

    expect(result.ok).toBe(false);
    expect(saveCredentialFn).not.toHaveBeenCalled();
  });

  it("requires tenant fields", async () => {
    const { prisma } = makeFakePrisma();
    const result = await connectSovereignMicrosoft(prisma, {
      workspaceId: "wsp_1",
      tenantId: "",
      clientId: "client-abc",
      clientSecret: "secret",
      userIds: ["u1@c.com"],
      fetcher: vi.fn() as unknown as typeof fetch,
      saveCredentialFn: vi.fn() as any,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SOVEREIGN_MS_CONFIG_REQUIRED");
  });
});

describe("enumerateSovereignMicrosoftUsers", () => {
  it("mints an app-only token and returns the tenant user list", async () => {
    const fetcher = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("login.microsoftonline.com")) {
        return jsonResponse({ access_token: "ms.mock", expires_in: 3600 });
      }
      if (u.includes("graph.microsoft.com")) {
        return jsonResponse({
          value: [
            { id: "u1", userPrincipalName: "a@c.com", mail: "a@c.com", displayName: "Alice" },
            { id: "u2", userPrincipalName: "b@c.com", mail: null },
          ],
        });
      }
      throw new Error(`unexpected url ${u}`);
    }) as unknown as typeof fetch;

    const result = await enumerateSovereignMicrosoftUsers({
      tenantId: "tenant-123",
      clientId: "client-abc",
      clientSecret: "secret-xyz",
      fetcher,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual([
      { id: "u1", email: "a@c.com", displayName: "Alice" },
      { id: "u2", email: "b@c.com" },
    ]);
  });

  it("surfaces a mint failure", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ error: "invalid_client" }, 401)) as unknown as typeof fetch;
    const result = await enumerateSovereignMicrosoftUsers({
      tenantId: "t",
      clientId: "c",
      clientSecret: "s",
      fetcher,
    });
    expect(result.ok).toBe(false);
  });
});
