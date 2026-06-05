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

  // (onboarding is reached via React Router navigate from signup; it is not
  // capturable through a hard reload here, which would race the session restore.)

  // feed (take-action)
  await page.getByTestId("feed-stream").waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(800);
  await shoot(page, "feed");

  // brain -> the Query segment is now the canonical ask surface (/ask retired, D1).
  await page.getByRole("link", { name: "Brain" }).click();
  await page.waitForURL(`${WEB_BASE}/brain`, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(800);
  await shoot(page, "brain");

  // ask on the Brain Query -> a grounded/declined answer (real ollama synthesis).
  await page.getByTestId("brain-seg-query").click();
  await page.getByTestId("brain-ask-input").fill("What do you know about the board prep?");
  await page.getByTestId("brain-ask-submit").click();
  await page
    .getByTestId("answer-grounded")
    .or(page.getByTestId("answer-declined"))
    .first()
    .waitFor({ state: "visible", timeout: 45_000 })
    .catch(() => {});
  await page.waitForTimeout(500);
  await shoot(page, "brain-query-answer");

  // connections
  await page.getByRole("link", { name: "Connections" }).click();
  await page.waitForURL(`${WEB_BASE}/connections`, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await shoot(page, "connections");
});
