// Redesign verification capture: sign in as the seeded dev owner and screenshot
// each authed surface with REAL data (demo seed + ollama), so the screens can be
// diffed against the Claude Design handoff baselines (scripts/dev/verify-redesign.ts
// runs the design-comparison MCP over these).
//
// Prereqs (same as founder-loop.spec.ts): dev:stack up, COBRAIN_SEED_DEMO=1
// seeded, the Firebase Auth emulator running, and a local Ollama for /query.
//
// Screens land in REDESIGN_SCREENS_DIR (default apps/web/e2e/.screens). This is
// a capture harness, not an assertion suite: it tolerates a surface having no
// data and still shoots it.
//
// No em dashes (CLAUDE.md).

import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";
const SCREENS_DIR = process.env.REDESIGN_SCREENS_DIR ?? join(process.cwd(), "e2e", ".screens");

const VIEWPORT = { width: 1280, height: 860 };

async function shoot(page: import("@playwright/test").Page, name: string) {
  await page.screenshot({ path: join(SCREENS_DIR, `${name}.png`) });
}

test("capture authed surfaces with real data", async ({ page }) => {
  test.setTimeout(150_000); // the ask query runs through real ollama synthesis
  mkdirSync(SCREENS_DIR, { recursive: true });
  await page.setViewportSize(VIEWPORT);

  // login (public surface)
  await page.goto("/login");
  await page.waitForTimeout(500);
  await shoot(page, "login");

  // sign in as the seeded owner -> routed to the feed (/dashboard)
  await page.getByTestId("dev-owner-signin").click();
  await page.waitForURL(/\/dashboard\b/, { timeout: 20_000 });

  // onboarding (full-screen connect screen, reached directly)
  await page.goto("/onboarding");
  await page.getByTestId("onboarding-enter").waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(600);
  await shoot(page, "onboarding");
  await page.goto("/dashboard");
  await page.waitForURL(/\/dashboard\b/, { timeout: 10_000 }).catch(() => {});

  // feed (take-action)
  await page.getByTestId("feed-stream").waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(800);
  await shoot(page, "feed");

  // ask -> a grounded/declined answer (real ollama synthesis over seeded facts).
  // Ask is reached by URL until it merges into Brain as a Query segment.
  await page.goto("/ask");
  await page.waitForURL(`${WEB_BASE}/ask`, { timeout: 10_000 }).catch(() => {});
  await page.getByTestId("ask-input").fill("What do you know about the board prep?");
  await page.getByTestId("ask-submit").click();
  await page
    .getByTestId("answer-grounded")
    .or(page.getByTestId("answer-declined"))
    .first()
    .waitFor({ state: "visible", timeout: 45_000 })
    .catch(() => {});
  await page.waitForTimeout(500);
  await shoot(page, "ask-answer");

  // brain
  await page.getByRole("link", { name: "Brain" }).click();
  await page.waitForURL(`${WEB_BASE}/brain`, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await shoot(page, "brain");

  // connections
  await page.getByRole("link", { name: "Connections" }).click();
  await page.waitForURL(`${WEB_BASE}/connections`, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await shoot(page, "connections");
});
