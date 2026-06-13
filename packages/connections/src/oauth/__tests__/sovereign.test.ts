// Sovereign token-mint tests (CON-32, Option E). Covers both providers, success + failure:
//   - Google DWD: the assertion is a real RS256 JWT signed with a generated SA key; the mock token
//     endpoint VERIFIES the signature and asserts the impersonation claims, so a regression in the JWT
//     construction (wrong sub/scope/aud, broken signing) fails loudly here.
//   - Microsoft app-only: the mock token endpoint asserts the client-credentials grant + `.default`
//     scope; failure and malformed-response paths are exercised.

import { describe, it, expect } from "vitest";
import {
  createVerify,
  generateKeyPairSync,
} from "node:crypto";
import {
  mintGoogleImpersonatedToken,
  mintMicrosoftAppOnlyToken,
  listMicrosoftTenantUsers,
  type GoogleServiceAccountKey,
} from "../sovereign.js";

function makeServiceAccountKey(): {
  key: GoogleServiceAccountKey;
  publicKey: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    publicKey,
    key: {
      type: "service_account",
      client_email: "brain-reader@customer-project.iam.gserviceaccount.com",
      private_key: privateKey,
      token_uri: "https://oauth2.googleapis.com/token",
      project_id: "customer-project",
    },
  };
}

function decodeJwtSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

describe("mintGoogleImpersonatedToken", () => {
  it("signs a valid RS256 assertion impersonating the subject and returns the minted token", async () => {
    const { key, publicKey } = makeServiceAccountKey();
    let seenAssertion: string | null = null;

    const fetcher = (async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe(key.token_uri);
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe(
        "urn:ietf:params:oauth:grant-type:jwt-bearer",
      );
      seenAssertion = body.get("assertion");

      // Verify the JWT signature against the SA public key, then assert the impersonation claims.
      const [header, claims, signature] = seenAssertion!.split(".");
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`${header}.${claims}`);
      const valid = verifier.verify(
        publicKey,
        Buffer.from(signature, "base64url"),
      );
      expect(valid).toBe(true);

      const decodedHeader = decodeJwtSegment(header);
      expect(decodedHeader["alg"]).toBe("RS256");
      const decodedClaims = decodeJwtSegment(claims);
      expect(decodedClaims["iss"]).toBe(key.client_email);
      expect(decodedClaims["sub"]).toBe("ceo@customer.com");
      expect(decodedClaims["aud"]).toBe(key.token_uri);
      expect(decodedClaims["scope"]).toBe(
        "https://www.googleapis.com/auth/gmail.readonly",
      );

      return new Response(
        JSON.stringify({ access_token: "ya29.minted", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const result = await mintGoogleImpersonatedToken({
      serviceAccountKey: key,
      subject: "ceo@customer.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.accessToken).toBe("ya29.minted");
      expect(new Date(result.data.expiresAt).getTime()).toBeGreaterThan(Date.now());
    }
    expect(seenAssertion).not.toBeNull();
  });

  it("rejects when a subject is missing (no impersonation target)", async () => {
    const { key } = makeServiceAccountKey();
    const result = await mintGoogleImpersonatedToken({
      serviceAccountKey: key,
      subject: "",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher: (async () => {
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_GOOGLE_SUBJECT_MISSING");
  });

  it("surfaces a key-invalid error when the private key cannot sign", async () => {
    const { key } = makeServiceAccountKey();
    const result = await mintGoogleImpersonatedToken({
      serviceAccountKey: { ...key, private_key: "-----BEGIN PRIVATE KEY-----\nnotakey\n-----END PRIVATE KEY-----" },
      subject: "ceo@customer.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher: (async () => {
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_GOOGLE_KEY_INVALID");
  });

  it("maps a non-200 from the token endpoint to a mint-rejected error (DWD misconfig)", async () => {
    const { key } = makeServiceAccountKey();
    const fetcher = (async () =>
      new Response('{"error":"unauthorized_client"}', {
        status: 401,
      })) as unknown as typeof fetch;
    const result = await mintGoogleImpersonatedToken({
      serviceAccountKey: key,
      subject: "ceo@customer.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_GOOGLE_MINT_REJECTED");
  });

  it("maps a malformed success body to a response-malformed error", async () => {
    const { key } = makeServiceAccountKey();
    const fetcher = (async () =>
      new Response('{"no_token":true}', { status: 200 })) as unknown as typeof fetch;
    const result = await mintGoogleImpersonatedToken({
      serviceAccountKey: key,
      subject: "ceo@customer.com",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_GOOGLE_MINT_RESPONSE_MALFORMED");
  });
});

describe("mintMicrosoftAppOnlyToken", () => {
  it("performs the client-credentials grant against the tenant with the .default scope", async () => {
    let seenUrl = "";
    let seenBody: URLSearchParams | null = null;
    const fetcher = (async (url: string | URL, init?: RequestInit) => {
      seenUrl = String(url);
      seenBody = new URLSearchParams(String(init?.body));
      return new Response(
        JSON.stringify({ access_token: "eyJ.app.only", expires_in: 3599 }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await mintMicrosoftAppOnlyToken({
      tenantId: "tenant-abc",
      clientId: "client-123",
      clientSecret: "shh",
      fetcher,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.accessToken).toBe("eyJ.app.only");
    expect(seenUrl).toContain("/tenant-abc/oauth2/v2.0/token");
    expect(seenBody!.get("grant_type")).toBe("client_credentials");
    expect(seenBody!.get("client_id")).toBe("client-123");
    expect(seenBody!.get("scope")).toBe("https://graph.microsoft.com/.default");
  });

  it("rejects when tenant/client config is incomplete", async () => {
    const result = await mintMicrosoftAppOnlyToken({
      tenantId: "",
      clientId: "client-123",
      clientSecret: "shh",
      fetcher: (async () => {
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_MS_CONFIG_MISSING");
  });

  it("maps a non-200 (e.g. missing admin consent) to a mint-rejected error", async () => {
    const fetcher = (async () =>
      new Response('{"error":"invalid_client"}', {
        status: 401,
      })) as unknown as typeof fetch;
    const result = await mintMicrosoftAppOnlyToken({
      tenantId: "tenant-abc",
      clientId: "client-123",
      clientSecret: "wrong",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_MS_MINT_REJECTED");
  });

  it("maps a malformed success body to a response-malformed error", async () => {
    const fetcher = (async () =>
      new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const result = await mintMicrosoftAppOnlyToken({
      tenantId: "tenant-abc",
      clientId: "client-123",
      clientSecret: "shh",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_MS_MINT_RESPONSE_MALFORMED");
  });
});

describe("listMicrosoftTenantUsers", () => {
  it("maps Graph /users entries to selectable directory users", async () => {
    const fetcher = (async (url: string | URL) => {
      expect(String(url)).toContain("/users?");
      return new Response(
        JSON.stringify({
          value: [
            { id: "u1", displayName: "Ada", mail: "ada@customer.com" },
            { id: "u2", displayName: "Bo", userPrincipalName: "bo@customer.com" },
            { id: "", mail: "" }, // skipped: no usable id/email
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await listMicrosoftTenantUsers({
      accessToken: "tok",
      fetcher,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual([
        { id: "u1", email: "ada@customer.com", displayName: "Ada" },
        { id: "u2", email: "bo@customer.com", displayName: "Bo" },
      ]);
    }
  });

  it("maps a non-200 to a users-rejected error", async () => {
    const fetcher = (async () =>
      new Response("forbidden", { status: 403 })) as unknown as typeof fetch;
    const result = await listMicrosoftTenantUsers({ accessToken: "tok", fetcher });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SOVEREIGN_MS_USERS_REJECTED");
  });
});
