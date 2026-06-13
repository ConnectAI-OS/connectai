// CON-34 PR2 (CON-51) deliverable 5: the END-TO-END integration test over
// import -> persist -> re-verify-on-read -> degradation enforcement, against a real
// throwaway Postgres with the additive SelfHostLicense migration applied.
//
// It drives the full state machine (active -> grace -> degraded) with INJECTED nowMs /
// highWaterMark (no wall-clock sleeps), and proves every binding guarantee:
//   - valid license            -> writes ALLOW
//   - expired within grace     -> writes ALLOW + a grace banner
//   - grace elapsed            -> writes BLOCK, but reads STILL allow (read-only brain)
//   - tampered token           -> never persisted (verify-gated import)
//   - rotated/untrusted key    -> stored row re-verifies as UNLICENSED, reads STILL allow
//   - clock rollback           -> defeated by the monotonic high-water-mark
//   - air-gap                  -> the whole path runs with the network stubbed to throw
//
// The issuer keypair is generated per-run via the test kit (issuer.testkit.ts is NOT
// shipped in the bundle); the production trust bundle ships no test key.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { startThrowawayPg, stopThrowawayPg, type PgHarness } from "./helpers/pg.js";
import { createPrismaClient, type PrismaClient } from "../src/index.js";
import {
  importSelfHostLicense,
  loadSelfHostLicenseState,
  bumpClockHighWaterMark,
} from "../src/self-host-license.js";
// Relative import of the issuer-side test kit (NOT a public export, NOT shipped):
// it mints real, verifiable v4.public tokens so the seam is exercised end-to-end.
import {
  generateIssuerKeypair,
  mintLicense,
  baseClaims,
  iso,
  type IssuerKeypair,
} from "../../license/src/issuer.testkit.js";
import type { TrustBundle } from "../../license/src/trust-bundle.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

// Fixed epoch (matches baseClaims' internal `now`) so every time-driven assertion is deterministic.
const NOW0 = 1_700_000_000_000;
const DAY = 86_400_000;
const EXP = NOW0 + 365 * DAY; // baseClaims default expiry
const KID = "prod-2026";

let issuer: IssuerKeypair;
let bundle: TrustBundle;

beforeAll(async () => {
  harness = await startThrowawayPg();
  prisma = createPrismaClient(harness.databaseUrl);
  issuer = generateIssuerKeypair();
  bundle = Object.freeze({ [KID]: issuer.publicKeyRaw });
});

afterAll(async () => {
  await prisma?.$disconnect();
  stopThrowawayPg(harness);
});

/** Remove any persisted license so each test starts from a clean instance. */
async function clearLicenses() {
  await prisma.selfHostLicense.deleteMany({});
}

function mint(claimsOverride = {}, kid = KID): string {
  return mintLicense(baseClaims(claimsOverride), issuer.privateKey, kid);
}

describe("self-host license: import -> persist -> enforce", () => {
  it("valid license: import persists it and ACTIVE allows writes", async () => {
    await clearLicenses();
    const token = mint();

    const imported = await importSelfHostLicense(prisma, token, { nowMs: NOW0, bundle });
    expect(imported.ok).toBe(true);

    const rows = await prisma.selfHostLicense.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.rawToken).toBe(token); // raw token persisted for re-verification on read
    expect(rows[0]?.licenseId).toBe("11111111-1111-1111-1111-111111111111");

    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0 + 10 * DAY, bundle });
    expect(loaded.state.status).toBe("active");
    expect(loaded.state.writes).toBe("allow");
    expect(loaded.state.reads).toBe("allow");
    expect(loaded.state.banner).toBeNull();
  });

  it("expired within grace: writes still ALLOW with a grace banner", async () => {
    await clearLicenses();
    await importSelfHostLicense(prisma, mint(), { nowMs: NOW0, bundle });

    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: EXP + 10 * DAY, bundle });
    expect(loaded.state.status).toBe("grace");
    expect(loaded.state.writes).toBe("allow"); // renewal-in-flight customer is not punished
    expect(loaded.state.reads).toBe("allow");
    expect(loaded.state.banner).toMatch(/grace/i);
    expect(loaded.state.graceDaysRemaining).toBeGreaterThan(0);
  });

  it("grace elapsed: writes BLOCK but reads STILL allow (read-only brain)", async () => {
    await clearLicenses();
    await importSelfHostLicense(prisma, mint(), { nowMs: NOW0, bundle });

    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: EXP + 40 * DAY, bundle });
    expect(loaded.state.status).toBe("degraded");
    expect(loaded.state.writes).toBe("block");
    expect(loaded.state.reads).toBe("allow"); // THE load-bearing guarantee: reads never gated
    expect(loaded.state.banner).toMatch(/read-only/i);
  });

  it("tampered token is NEVER persisted (verify-gated import)", async () => {
    await clearLicenses();
    const token = mint();
    // Corrupt the payload segment (index 2 of `v4.public.<payload>.<footer>`).
    const parts = token.split(".");
    parts[2] = parts[2].slice(0, -3) + (parts[2].endsWith("A") ? "BBB" : "AAA");
    const tampered = parts.join(".");

    const imported = await importSelfHostLicense(prisma, tampered, { nowMs: NOW0, bundle });
    expect(imported.ok).toBe(false);
    expect(await prisma.selfHostLicense.count()).toBe(0); // nothing stored

    // With no license, the instance is UNLICENSED and reads still allow.
    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0, bundle });
    expect(loaded.state.status).toBe("unlicensed");
    expect(loaded.state.writes).toBe("block");
    expect(loaded.state.reads).toBe("allow");
  });

  it("wrong/untrusted signing key is rejected at import", async () => {
    await clearLicenses();
    const otherIssuer = generateIssuerKeypair();
    const foreignToken = mintLicense(baseClaims(), otherIssuer.privateKey, KID);

    const imported = await importSelfHostLicense(prisma, foreignToken, { nowMs: NOW0, bundle });
    expect(imported.ok).toBe(false); // bundle does not trust otherIssuer's key
    expect(await prisma.selfHostLicense.count()).toBe(0);
  });

  it("key rotated OUT after import: stored row re-verifies as UNLICENSED, reads still allow", async () => {
    await clearLicenses();
    // Import under a bundle that trusts the key.
    await importSelfHostLicense(prisma, mint(), { nowMs: NOW0, bundle });
    expect(await prisma.selfHostLicense.count()).toBe(1);

    // Now evaluate under a bundle that NO LONGER trusts that kid (rotation / tamper).
    const rotatedBundle: TrustBundle = Object.freeze({ "some-other-kid": generateIssuerKeypair().publicKeyRaw });
    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0 + DAY, bundle: rotatedBundle });
    expect(loaded.hasRow).toBe(true);
    expect(loaded.claims).toBeNull(); // stored claims are NEVER trusted unchecked
    expect(loaded.state.status).toBe("unlicensed");
    expect(loaded.state.writes).toBe("block");
    expect(loaded.state.reads).toBe("allow");
  });

  it("clock rollback is defeated by the monotonic high-water-mark", async () => {
    await clearLicenses();
    await importSelfHostLicense(prisma, mint(), { nowMs: NOW0, bundle });

    // The instance has observed a time well past grace (persisted high-water-mark).
    await bumpClockHighWaterMark(prisma, EXP + 40 * DAY);

    // Operator rolls the wall clock back to before expiry. effectiveNow = max(now, hwm),
    // so the state stays DEGRADED rather than falsely re-activating.
    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0 + DAY, bundle });
    expect(loaded.state.status).toBe("degraded");
    expect(loaded.state.writes).toBe("block");
  });

  it("no license at all: UNLICENSED, reads still allow", async () => {
    await clearLicenses();
    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0, bundle });
    expect(loaded.hasRow).toBe(false);
    expect(loaded.state.status).toBe("unlicensed");
    expect(loaded.state.reads).toBe("allow");
  });

  it("air-gap: import + verify + evaluate run with the network stubbed to throw", async () => {
    await clearLicenses();
    // Any network egress during the entitlement path is a contract violation (CON-28
    // constraint 2). Stub fetch to throw; the whole path must still succeed offline.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => {
        throw new Error("network call attempted during offline license path");
      });
    try {
      const imported = await importSelfHostLicense(prisma, mint(), { nowMs: NOW0, bundle });
      expect(imported.ok).toBe(true);
      const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0 + DAY, bundle });
      expect(loaded.state.status).toBe("active");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("re-import supersedes: the latest imported license is the active one", async () => {
    await clearLicenses();
    // First a short-lived license, then a renewal with a later expiry.
    await importSelfHostLicense(prisma, mint({ exp: iso(NOW0 + 10 * DAY) }), { nowMs: NOW0, bundle });
    await importSelfHostLicense(prisma, mint({ exp: iso(NOW0 + 800 * DAY) }), { nowMs: NOW0 + DAY, bundle });

    expect(await prisma.selfHostLicense.count()).toBe(2); // both retained as an import audit trail
    // At a time past the FIRST expiry but within the renewal, the renewal governs (active).
    const loaded = await loadSelfHostLicenseState(prisma, { nowMs: NOW0 + 100 * DAY, bundle });
    expect(loaded.state.status).toBe("active");
  });
});
