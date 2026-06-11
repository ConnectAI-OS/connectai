// S12 (TASK): the self-host origins guard. check-origins.sh is advisory output that
// `make selfhost` prints so an operator does not silently deploy a console whose
// baked VITE_API_BASE_URL points at localhost (the #1 self-host cliff). This execs
// the real bash script with env permutations and asserts the LOCALHOST-MODE notice,
// the inconsistency WARNINGs, and the clean remote case. No Docker. No em dashes.

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/test/selfhost -> repo root -> scripts/selfhost/check-origins.sh
const SCRIPT = resolve(here, "../../../../scripts/selfhost/check-origins.sh");

function run(env: Record<string, string>): string {
  return execFileSync("bash", [SCRIPT], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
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

  it("https PUBLIC_BASE_URL with http console URL: warns about the scheme mismatch", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://ops.example.com",
      WEB_ORIGIN: "http://ops.example.com",
      VITE_API_BASE_URL: "https://ops.example.com",
    });
    expect(out).toMatch(/WARNING:/);
    expect(out).toMatch(/scheme|https|Secure/i);
  });

  it("consistent remote https: clean, no WARNING", () => {
    const out = run({
      PUBLIC_BASE_URL: "https://api.example.com",
      WEB_ORIGIN: "https://console.example.com",
      VITE_API_BASE_URL: "https://api.example.com",
    });
    expect(out).not.toMatch(/WARNING:/);
    expect(out).not.toMatch(/LOCALHOST MODE/i);
  });
});
