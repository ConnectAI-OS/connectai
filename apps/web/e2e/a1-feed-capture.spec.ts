// A1 visual capture (feed only, no ollama): sign in as the seeded dev owner and
// screenshot the take-action feed so the new two-axis insight card (the calendar
// event editor with its CREATE banner + derived fields) can be eyeballed against
// the handoff. Also captures the Edit state of the actionable card.
//
// Deliberately avoids the /ask query path so it does not load the ollama model
// (keeps the memory window small). Prereqs: dev:stack up + COBRAIN_SEED_DEMO=1.
//
// Screens land in REDESIGN_SCREENS_DIR (default apps/web/e2e/.screens).
//
// No em dashes (CLAUDE.md).

import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const SCREENS_DIR = process.env.REDESIGN_SCREENS_DIR ?? join(process.cwd(), "e2e", ".screens");

test("capture the A1 take-action feed", async ({ page }) => {
  test.setTimeout(60_000);
  mkdirSync(SCREENS_DIR, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto("/login");
  await page.getByTestId("dev-owner-signin").click();
  await page.waitForURL(/\/dashboard\b/, { timeout: 20_000 });

  await page.getByTestId("feed-stream").waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SCREENS_DIR, "a1-feed.png"), fullPage: true });

  // Open the Edit state of the first actionable proposal (the calendar event
  // editor switches its derived fields to inputs).
  const edit = page.locator('[data-testid^="proposal-edit-"]').first();
  if (await edit.count()) {
    await edit.click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SCREENS_DIR, "a1-feed-editing.png"), fullPage: true });
  }
});
