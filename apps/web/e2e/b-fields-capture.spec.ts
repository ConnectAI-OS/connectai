// B1/B2/B3 visual capture (no ollama): sign in as the seeded dev owner and
// screenshot the feed (B1 pillar badges), connections (B2 per-source thread
// counts), and brain knowledge bank (B3 category grouping). Also the topbar
// "N scanned" total (B2). Prereqs: dev:stack up + COBRAIN_SEED_DEMO=1.
//
// No em dashes (CLAUDE.md).
import { test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const SCREENS_DIR = process.env.REDESIGN_SCREENS_DIR ?? join(process.cwd(), "e2e", ".screens");

test("capture the B-field surfaces", async ({ page }) => {
  test.setTimeout(60_000);
  mkdirSync(SCREENS_DIR, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto("/login");
  await page.getByTestId("dev-owner-signin").click();
  await page.waitForURL(/\/dashboard\b/, { timeout: 20_000 });
  await page.getByTestId("feed-stream").waitFor({ state: "visible", timeout: 20_000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SCREENS_DIR, "b-feed.png"), fullPage: true });

  await page.goto("/connections");
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SCREENS_DIR, "b-connections.png"), fullPage: true });

  await page.goto("/brain");
  await page.getByTestId("brain-seg-knowledge").waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SCREENS_DIR, "b-brain.png"), fullPage: true });
});
