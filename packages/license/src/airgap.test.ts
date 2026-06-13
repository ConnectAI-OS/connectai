import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { verifyLicenseToken } from "./verify.js";
import { evaluateLicenseState } from "./state.js";
import type { TrustBundle } from "./trust-bundle.js";
import { generateIssuerKeypair, mintLicense, baseClaims, iso } from "./issuer.testkit.js";

// Air-gap proof (CON-34 design §9): the zero-phone-home guarantee must be
// STRUCTURAL, not a config toggle. We prove it two ways:
//
//  1. Static: the verify/state core imports ONLY `node:crypto` and local
//     modules. There is no network-capable import (http/https/net/dns/fetch
//     wrapper), so no code path could phone home even in principle.
//  2. Runtime: verify + evaluate a license with `fetch` replaced by a tripwire
//     that throws — a belt-and-suspenders check that the happy path is network-free.

const SRC_DIR = dirname(fileURLToPath(import.meta.url));

// The modules that make up the offline-validatable core. Anything an air-gapped
// box runs to decide enforcement must live here and stay network-free.
const CORE_FILES = ["paseto-v4.ts", "verify.ts", "state.ts", "trust-bundle.ts", "counters.ts"];

const ALLOWED_IMPORTS = new Set(["node:crypto"]);
const NETWORK_HINTS = ["node:http", "node:https", "node:net", "node:dns", "node:dgram", "node:tls", "fetch", "axios", "undici", "node-fetch"];

function importSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const re = /\bfrom\s+["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) specs.push(m[1]);
  return specs;
}

describe("air-gap: zero phone home (static)", () => {
  it.each(CORE_FILES)("%s imports only node:crypto and local modules", (file) => {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    const specs = importSpecifiers(source);
    for (const spec of specs) {
      const isLocal = spec.startsWith("./") || spec.startsWith("../");
      expect(isLocal || ALLOWED_IMPORTS.has(spec), `${file} imports disallowed module "${spec}"`).toBe(true);
    }
  });

  it.each(CORE_FILES)("%s mentions no network primitive", (file) => {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    for (const hint of NETWORK_HINTS) {
      expect(source.includes(hint), `${file} references network primitive "${hint}"`).toBe(false);
    }
  });
});

describe("air-gap: zero phone home (runtime tripwire)", () => {
  afterEach(() => vi.restoreAllMocks());

  const issuer = generateIssuerKeypair();
  const bundle: TrustBundle = { k1: issuer.publicKeyRaw };
  const T0 = 1_700_000_000_000;

  function armFetchTripwire() {
    if (typeof (globalThis as { fetch?: unknown }).fetch === "function") {
      vi.spyOn(globalThis, "fetch").mockImplementation((() => {
        throw new Error("fetch attempted — air-gap violation");
      }) as never);
    }
  }

  it("verifies and evaluates an active license with fetch disabled", () => {
    armFetchTripwire();
    const token = mintLicense(
      baseClaims({ tier: "sovereign_airgap", exp: iso(T0 + 10 * 86_400_000) }),
      issuer.privateKey,
      "k1",
    );
    const verified = verifyLicenseToken(token, bundle);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(evaluateLicenseState({ claims: verified.claims, nowMs: T0 }).status).toBe("active");
    }
  });

  it("evaluates a lapsed license to read-only with fetch disabled", () => {
    armFetchTripwire();
    const token = mintLicense(
      baseClaims({ tier: "sovereign_airgap", exp: iso(T0), grace_days: 30 }),
      issuer.privateKey,
      "k1",
    );
    const verified = verifyLicenseToken(token, bundle);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      const state = evaluateLicenseState({ claims: verified.claims, nowMs: T0 + 60 * 86_400_000 });
      expect(state.status).toBe("degraded");
      expect(state.reads).toBe("allow");
    }
  });
});
