import { expect, test } from "@playwright/test";

// The marketing landing page was rebuilt from the Marketing.dc.html design
// handoff (sticky header, hero with a tab-switching agent demo, "Built for",
// pricing, comparison, FAQ, footer). These checks guard the layout invariants
// that matter most across viewports: no horizontal page overflow, a single-row
// header, the hero headline, and a working editor tab switcher. Wide demo
// surfaces (the agent window, the dashboard, the comparison table) scroll
// inside their own containers and must never push the page wider than the
// viewport.

async function pageMetrics(page: import("@playwright/test").Page) {
  return page.evaluate(() => ({
    bodyScrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
    navLinksDisplay: (() => {
      const el = document.querySelector(".mkt-nav-links");
      return el ? getComputedStyle(el).display : null;
    })(),
  }));
}

test.describe("marketing landing layout", () => {
  test("does not overflow horizontally on mobile and keeps the header on one row", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const nav = await page.locator(".mkt-nav").boundingBox();
    expect(nav, "missing .mkt-nav header").not.toBeNull();
    expect(nav!.height).toBeLessThan(80);

    await expect(page.getByRole("heading", { level: 1 })).toContainText("queryable");

    const metrics = await pageMetrics(page);
    expect(metrics.bodyScrollWidth).toBe(metrics.innerWidth);
    // The full nav link row collapses on mobile.
    expect(metrics.navLinksDisplay).toBe("none");
  });

  test("does not overflow horizontally on desktop and switches editor tabs", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const metrics = await pageMetrics(page);
    expect(metrics.bodyScrollWidth).toBe(metrics.innerWidth);
    expect(metrics.navLinksDisplay).not.toBe("none");

    // Cursor is the default editor; switching tabs swaps the agent window.
    await expect(page.getByText("EXPLORER")).toBeVisible();
    await page.getByRole("button", { name: "Claude" }).click();
    await expect(page.getByText("Claude Sonnet 4.5")).toBeVisible();
    await expect(page.getByText("EXPLORER")).toHaveCount(0);
  });
});
