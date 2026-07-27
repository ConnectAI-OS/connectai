// Brain graph e2e (Playwright).
//
// Acceptance slice for the /graph surface:
//   1. Sign in as the seeded dev owner (same auth pattern as connect.spec.ts).
//   2. Navigate to /graph via the sidebar; the canvas container renders with
//      the mode pill, the four group toggles, and the timeline scrubber.
//   3. Group toggle round-trips aria-pressed; the mode pill flips full/embed.
//   4. Search "gmail" surfaces the match-list dropdown (the DOM-reachable
//      affordance; canvas nodes are not DOM); clicking a match opens the
//      selection panel with its kind chip and breadcrumbs.
//   5. "Expand connections" runs the seed fetch without surfacing an error.
//   6. Privacy sweep: the graph surface renders no email address. (The sweep
//      is scoped to the page root because the shell footer legitimately shows
//      the signed-in owner's OWN email.)
//
// Prereqs (brought up out of band, same stack as connect.spec.ts): the
// Firebase Auth emulator (:9099) with the seeded owner, the api (:4000) with a
// seeded workspace (npm run demo:seed gives the graph real substance), and the
// SPA (:5173).
//
// No em dashes (CLAUDE.md).

import { test, expect } from "@playwright/test";

const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";

test("brain graph: canvas, toggles, timeline, search-to-detail, expand, privacy", async ({
  page,
}) => {
  // 1. Sign in (the connect.spec.ts auth pattern).
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Connect your tools, ask your company anything." }),
  ).toBeVisible();
  await page.getByTestId("dev-owner-signin").click();
  await expect(page.getByTestId("signed-in-user")).toBeVisible();

  // 2. Sidebar -> /graph.
  await page.getByRole("link", { name: "Graph" }).click();
  await expect(page).toHaveURL(`${WEB_BASE}/graph`);
  await expect(page.getByTestId("graph-page")).toBeVisible();
  await expect(page.getByTestId("graph-canvas")).toBeVisible();
  await expect(page.getByTestId("graph-mode-full")).toHaveAttribute("aria-pressed", "true");
  for (const group of ["source", "doc", "entity", "fact"]) {
    await expect(page.getByTestId(`graph-group-${group}`)).toBeVisible();
  }
  await expect(page.getByTestId("graph-timeline")).toBeVisible();
  await expect(page.getByTestId("graph-play")).toBeVisible();

  // 3a. Group toggle aria-pressed round-trip (Brain facts off -> on).
  const factToggle = page.getByTestId("graph-group-fact");
  await factToggle.click();
  await expect(factToggle).toHaveAttribute("aria-pressed", "false");
  await factToggle.click();
  await expect(factToggle).toHaveAttribute("aria-pressed", "true");

  // 3b. Mode pill: embed then back to full.
  await page.getByTestId("graph-mode-embed").click();
  await expect(page.getByTestId("graph-mode-embed")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("graph-embed")).toBeVisible();
  await page.getByTestId("graph-mode-full").click();
  await expect(page.getByTestId("graph-mode-full")).toHaveAttribute("aria-pressed", "true");

  // 4. Search -> match list -> selection panel with kind + breadcrumbs.
  await page.getByTestId("graph-search-input").fill("gmail");
  const matchList = page.getByTestId("graph-match-list");
  await expect(matchList).toBeVisible();
  await matchList.locator("button").first().click();
  await expect(page.getByTestId("graph-detail")).toBeVisible();
  await expect(page.getByTestId("graph-detail-kind")).not.toBeEmpty();
  await expect(page.getByTestId("graph-detail-title")).not.toBeEmpty();
  await expect(page.getByText("Breadcrumbs")).toBeVisible();

  // 5. Expand connections: the seed fetch completes without an error state.
  await page.getByTestId("graph-detail-expand").click();
  await expect(page.getByTestId("graph-detail")).toBeVisible();
  await expect(page.getByTestId("graph-detail-error")).toHaveCount(0);
  await expect(page.getByTestId("graph-error")).toHaveCount(0);

  // 6. Privacy sweep: no email address anywhere on the graph surface.
  const text = (await page.getByTestId("graph-page").textContent()) ?? "";
  expect(text).not.toMatch(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/);
});
