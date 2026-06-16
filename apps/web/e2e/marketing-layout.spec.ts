import { expect, test } from "@playwright/test";

async function getRect(page: import("@playwright/test").Page, selector: string) {
  const rect = await page.locator(selector).boundingBox();
  expect(rect, `missing element for selector ${selector}`).not.toBeNull();
  return rect!;
}

test.describe("marketing landing layout", () => {
  test("keeps the mobile nav on one row and wraps the tool strip without clipping", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const nav = await getRect(page, ".query-marketing-nav");
    const brand = await getRect(page, ".query-marketing-brand");
    const links = await getRect(page, ".query-marketing-links");
    const toolTrack = await getRect(page, ".query-tool-track");
    const firstPill = await getRect(page, ".query-tool-track li:first-child");

    const metrics = await page.evaluate(() => ({
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      toolTrackWrap: getComputedStyle(document.querySelector(".query-tool-track")!).flexWrap,
    }));

    expect(nav.height).toBeLessThan(72);
    expect(links.y).toBeLessThan(brand.y + brand.height);
    expect(links.y + links.height).toBeGreaterThan(brand.y);
    expect(metrics.bodyScrollWidth).toBe(metrics.innerWidth);

    expect(metrics.toolTrackWrap).toBe("wrap");
    expect(toolTrack.height).toBeGreaterThan(firstPill.height * 2);
    expect(firstPill.x).toBeGreaterThanOrEqual(toolTrack.x);
    expect(firstPill.x + firstPill.width).toBeLessThanOrEqual(toolTrack.x + toolTrack.width);
  });

  test("keeps the desktop tool strip fully inside the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const toolTrack = await getRect(page, ".query-tool-track");
    const firstPill = await getRect(page, ".query-tool-track li:first-child");
    const metrics = await page.evaluate(() => ({
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
    }));

    expect(metrics.bodyScrollWidth).toBe(metrics.innerWidth);
    expect(firstPill.x).toBeGreaterThanOrEqual(toolTrack.x);
    expect(firstPill.x + firstPill.width).toBeLessThanOrEqual(toolTrack.x + toolTrack.width);
  });
});
