// S12 (TASK): the self-host origins guard. check-origins.sh is advisory output that
// `make selfhost` prints so an operator does not silently deploy a console whose
// baked VITE_API_BASE_URL points at localhost (the #1 self-host cliff). This execs
// the real bash script with env permutations and asserts the LOCALHOST-MODE notice,
// the inconsistency WARNINGs, value normalization (quotes/whitespace), exact-host
// loopback matching, and the clean remote case. No Docker. No em dashes.

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/test/selfhost -> repo root -> scripts/selfhost/check-origins.sh
const SCRIPT = resolve(here, "../../../../scripts/selfhost/check-origins.sh");
const ORIGIN_KEYS = ["PUBLIC_BASE_URL", "WEB_ORIGIN", "VITE_API_BASE_URL"];

// Start from a clean env (the three origin keys removed) so an "unset" case is real
// even if the host shell happens to export one of them.
function run(env: Record<string, string>): string {
  const base = { ...process.env };
  for (const k of ORIGIN_KEYS) delete base[k];
  return execFileSync("bash", [SCRIPT], { env: { ...base, ...env }, encoding: "utf8" });
}

describe("check-origins.sh", () => {
  it("prints the resolved three origins", () => {
    const out = run({
      PUBLIC_BASE_URL: "http://localhost:4000",
      WEB_ORIGIN: "http://localhost:5273",
      VITE_API_BASE_URL: "http://localhost:4000",
    });
    expect(out).toContain("PUBLIC_BASE_URL");
    expect(out).toContain("http://localhost:5273");
  });

  it("all-localhost: prints the LOCALHOST MODE notice and no WARNING", () => {
    const out = run({
      PUBLIC_BASE_URL: "http://localhost:4000",
      WEB_ORIGIN: "http://localhost:5273",
      VITE_API_BASE_URL: "http://localhost:4000",
    });
    expect(out).toMatch(/LOCALHOST MODE/i);
    expect(out).not.toMatch(/WARNING:/);
  });

  it("remote PUBLIC_BASE_URL but localhost VITE_API_BASE_URL: warns the console will call localhost", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://ops.example.com",
      WEB_ORIGIN: "https://ops.example.com",
      VITE_API_BASE_URL: "http://localhost:4000",
    });
    expect(out).toMatch(/WARNING:/);
    expect(out).toMatch(/VITE_API_BASE_URL/);
    expect(out).toMatch(/localhost/);
    expect(out).toMatch(/for the full remote setup/); // the distinctive warned-footer line
  });

  it("remote deploy but localhost WEB_ORIGIN: warns CORS/redirect will break", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://api.example.com",
      WEB_ORIGIN: "http://localhost:5273",
      VITE_API_BASE_URL: "https://api.example.com",
    });
    expect(out).toMatch(/WARNING:/);
    expect(out).toMatch(/WEB_ORIGIN/);
  });

  it("warns on a scheme mismatch in EITHER direction (https API + http console, and the inverse)", () => {
    const httpsApi = run({
      PUBLIC_BASE_URL: "https://ops.example.com",
      WEB_ORIGIN: "http://ops.example.com",
      VITE_API_BASE_URL: "https://ops.example.com",
    });
    expect(httpsApi).toMatch(/WARNING:.*scheme mismatch/i);

    // Inverse: http API origin while the console is served over https (mixed content).
    const httpApi = run({
      PUBLIC_BASE_URL: "http://api.example.com",
      WEB_ORIGIN: "https://console.example.com",
      VITE_API_BASE_URL: "http://api.example.com",
    });
    expect(httpApi).toMatch(/WARNING:.*scheme mismatch/i);
  });

  it("consistent remote https (split console/API subdomains): clean, no WARNING", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://api.example.com",
      WEB_ORIGIN: "https://console.example.com",
      VITE_API_BASE_URL: "https://api.example.com",
    });
    expect(out).not.toMatch(/WARNING:/);
    expect(out).not.toMatch(/LOCALHOST MODE/i);
    expect(out).not.toMatch(/for the full remote setup/); // warned-footer suppressed when clean
  });

  it("normalizes surrounding quotes and whitespace before matching (so scheme detection still fires)", () => {
    // A quoted https value would defeat a naive prefix check; the guard must strip it.
    const out = run({
      PUBLIC_BASE_URL: '"https://ops.example.com"',
      WEB_ORIGIN: "  http://ops.example.com  ",
      VITE_API_BASE_URL: '"https://ops.example.com"',
    });
    expect(out).toMatch(/WARNING:.*scheme mismatch/i);
  });

  it("treats a real remote host that merely contains 'localhost' as REMOTE (exact-host match)", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://localhost.example.com",
      WEB_ORIGIN: "https://localhost.example.com",
      VITE_API_BASE_URL: "https://localhost.example.com",
    });
    // localhost.example.com is a real remote host: not LOCALHOST MODE, and a fully
    // consistent https config, so no warning either.
    expect(out).not.toMatch(/LOCALHOST MODE/i);
    expect(out).not.toMatch(/WARNING:/);
  });

  it("a partial config (only PUBLIC_BASE_URL set) flags the unset console origins", () => {
    const out = run({ PUBLIC_BASE_URL: "https://api.example.com" });
    expect(out).toContain("<unset>");
    expect(out).toMatch(/WARNING:.*VITE_API_BASE_URL/);
    expect(out).toMatch(/WARNING:.*WEB_ORIGIN/);
  });

  it("recognizes an IPv6 loopback ([::1]) eval as LOCALHOST MODE (port-strip keeps the bracket)", () => {
    const out = run({
      PUBLIC_BASE_URL: "http://[::1]:4000",
      WEB_ORIGIN: "http://[::1]:5273",
      VITE_API_BASE_URL: "http://[::1]:4000",
    });
    expect(out).toMatch(/LOCALHOST MODE/i);
    expect(out).not.toMatch(/WARNING:/);
  });

  it("inspects every entry of a comma-separated WEB_ORIGIN allowlist (a stray localhost entry warns)", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://api.example.com",
      WEB_ORIGIN: "https://console.example.com,http://localhost:5273",
      VITE_API_BASE_URL: "https://api.example.com",
    });
    expect(out).toMatch(/WARNING:.*WEB_ORIGIN/); // the non-first localhost entry is caught
  });
});
