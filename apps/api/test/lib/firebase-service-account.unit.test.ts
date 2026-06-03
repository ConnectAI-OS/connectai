// Unit: parseServiceAccount tolerates the env-storage formats that survive a hosting platform's
// editor (single-line JSON, base64) and fails with a CLEAR, actionable message on the mangled
// multi-line case that previously produced an opaque 401 in prod. No network, no firebase-admin
// app init (the helper is pure). No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import { parseServiceAccount } from "../../src/lib/firebase-admin.js";

// A representative (fake) service account. The private_key carries ESCAPED \n exactly as a real
// one does; JSON.stringify keeps them escaped so the single-line string stays valid JSON.
const SERVICE_ACCOUNT = {
  type: "service_account",
  project_id: "connectai-prod",
  private_key_id: "abc123",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIBVAIB\n-----END PRIVATE KEY-----\n",
  client_email: "sa@connectai-prod.iam.gserviceaccount.com",
};

describe("parseServiceAccount", () => {
  it("parses a single-line JSON string", () => {
    const raw = JSON.stringify(SERVICE_ACCOUNT);
    expect(parseServiceAccount(raw)).toEqual(SERVICE_ACCOUNT);
  });

  it("parses a pretty-printed object whose private_key newlines stay escaped", () => {
    // 2-space pretty JSON is still valid: the private_key's \n remain ESCAPED inside the string.
    const raw = JSON.stringify(SERVICE_ACCOUNT, null, 2);
    expect(parseServiceAccount(raw).project_id).toBe("connectai-prod");
  });

  it("parses a base64-encoded JSON blob (the newline-proof storage format)", () => {
    const raw = Buffer.from(JSON.stringify(SERVICE_ACCOUNT), "utf8").toString("base64");
    expect(parseServiceAccount(raw)).toEqual(SERVICE_ACCOUNT);
  });

  it("tolerates surrounding whitespace", () => {
    const raw = `  ${JSON.stringify(SERVICE_ACCOUNT)}\n`;
    expect(parseServiceAccount(raw).project_id).toBe("connectai-prod");
  });

  it("throws a CLEAR error when real newlines break the JSON (the prod footgun)", () => {
    // Simulate the env editor turning the private_key's escaped \n into REAL line breaks: a literal
    // newline inside a JSON string is invalid JSON.
    const mangled =
      '{"type":"service_account","private_key":"-----BEGIN PRIVATE KEY-----\n' +
      'MIIBVAIB\n-----END PRIVATE KEY-----\n"}';
    expect(() => parseServiceAccount(mangled)).toThrow(/single-line JSON string|base64/i);
  });

  it("throws when set but empty", () => {
    expect(() => parseServiceAccount("   ")).toThrow(/empty/i);
  });

  it("throws when it parses to a non-object", () => {
    const raw = Buffer.from('"just-a-string"', "utf8").toString("base64");
    expect(() => parseServiceAccount(raw)).toThrow(/JSON object/i);
  });
});
