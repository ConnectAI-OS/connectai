// CON-52: the offline issuer ceremony tool (scripts/issuer/connectai-issuer.mjs)
// is a STANDALONE, dependency-free mirror of paseto-v4.ts. This test is the
// load-bearing proof that a token minted by that separate tool verifies against
// the SHIPPED verifier (verify.ts) with zero shared runtime, and that the bundle
// it emits arms enforcement. It uses a THROWAWAY key generated per-run in a temp
// dir, never the production key (which is born only in the air-gap ceremony).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyLicenseToken } from "./verify.js";
import type { TrustBundle } from "./trust-bundle.js";

const SCRIPT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../scripts/issuer/connectai-issuer.mjs");
const KID = "prod-2026";

function run(args: string[], input?: string): string {
  return execFileSync("node", [SCRIPT, ...args], { input, encoding: "utf8" });
}

describe("offline issuer ceremony tool -> shipped verifier", () => {
  let dir: string;
  let bundle: TrustBundle;
  let token: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "connectai-issuer-"));
    // 1. keygen (throwaway key, temp custody)
    run(["keygen", "--kid", KID, "--out", dir]);
    // 2. bundle the public half
    bundle = JSON.parse(run(["bundle", join(dir, `issuer-${KID}.public.json`)])) as TrustBundle;
    // 3. sign a license with the private custody file
    const claims = {
      lic: "11111111-1111-1111-1111-111111111111",
      tier: "connected_selfhost",
      iat: "2026-01-01T00:00:00.000Z",
      exp: "2027-01-01T00:00:00.000Z",
      grace_days: 30,
      limits: { max_workspaces: 5, max_seats: 25, max_connectors: 10 },
    };
    const claimsPath = join(dir, "claims.json");
    writeFileSync(claimsPath, JSON.stringify(claims));
    token = run(["sign", "--key", join(dir, `issuer-${KID}.private.json`), "--claims", claimsPath]).trim();
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("emits a single-key { kid -> base64url } bundle following the kid convention", () => {
    expect(Object.keys(bundle)).toEqual([KID]);
    expect(bundle[KID]).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32-byte ed25519 key, base64url, no pad
  });

  it("mints a v4.public token that the SHIPPED verifier accepts under the bundled key", () => {
    const res = verifyLicenseToken(token, bundle);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.kid).toBe(KID);
      expect(res.claims.tier).toBe("connected_selfhost");
      expect(res.claims.lic).toBe("11111111-1111-1111-1111-111111111111");
    }
  });

  it("does NOT verify against an empty bundle (fail-closed: arming requires the real key)", () => {
    const res = verifyLicenseToken(token, {});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("untrusted_kid");
  });

  it("does NOT verify if the bundled key is swapped for a different issuer key", () => {
    const otherDir = mkdtempSync(join(tmpdir(), "connectai-issuer-other-"));
    try {
      run(["keygen", "--kid", KID, "--out", otherDir]);
      const otherPub = JSON.parse(readFileSync(join(otherDir, `issuer-${KID}.public.json`), "utf8")) as {
        public_b64url: string;
      };
      const res = verifyLicenseToken(token, { [KID]: otherPub.public_b64url });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("bad_signature");
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it("the tool's own offline `verify` agrees with the shipped verifier", () => {
    const bundlePath = join(dir, "bundle.json");
    writeFileSync(bundlePath, JSON.stringify(bundle));
    const out = run(["verify", "--bundle", bundlePath, "--token", token]);
    expect(out).toContain(`OK  kid=${KID}`);
  });
});
