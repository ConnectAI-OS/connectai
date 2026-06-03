// Playwright config for the M5a connect click-through.
//
// This drives the running SPA (default :5173) against the running api (:4000)
// and the Firebase Auth emulator (:9099). It does NOT spin those up: the M5a
// validation brings up the stack (emulator + pgvector + api + the seeded
// owner/workspace) out of band (see the milestone doc), then runs this spec. Set
// PLAYWRIGHT_BASE_URL to point at the SPA if it is not on :5173.
//
// The full live Google OAuth round-trip is the M5b end-to-end (founder-loop.spec.ts);
// M5a asserts login -> shell -> the Connect buttons' authorize-URL targets and the
// ?oauth=success render path with a stubbed return.
//
// No em dashes (CLAUDE.md).

import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
