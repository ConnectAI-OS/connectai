import { expect, test } from "@playwright/test";

async function getRect(page: import("@playwright/test").Page, selector: string) {
  const rect = await page.locator(selector).boundingBox();
  expect(rect, `missing element for selector ${selector}`).not.toBeNull();
  return rect!;
}

test.describe("marketing landing layout", () => {
  test("keeps the mobile nav on one row and exposes a full-bleed horizontal tool strip", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const nav = await getRect(page, ".query-marketing-nav");
    const brand = await getRect(page, ".query-marketing-brand");
    const links = await getRect(page, ".query-marketing-links");
    const toolStrip = await getRect(page, ".query-tool-strip");
    const toolTrack = await getRect(page, ".query-tool-track");
    const firstPill = await getRect(page, ".query-tool-track li:first-child");

    const metrics = await page.evaluate(() => ({
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      hasEmptyBrand: Boolean(document.querySelector(".query-empty-brand")),
      hasSuggestions: Boolean(document.querySelector(".query-suggestions")),
      toolTrackWrap: getComputedStyle(document.querySelector(".query-tool-track")!).flexWrap,
      selfHostLabel: (() => {
        const node = document.querySelector(".query-selfhost-cta p");
        if (!node) return null;
        const styles = getComputedStyle(node);
        return {
          color: styles.color,
          fontFamily: styles.fontFamily,
          fontWeight: styles.fontWeight,
        };
      })(),
    }));

    expect(nav.height).toBeLessThan(72);
    expect(links.y).toBeLessThan(brand.y + brand.height);
    expect(links.y + links.height).toBeGreaterThan(brand.y);
    expect(metrics.bodyScrollWidth).toBe(metrics.innerWidth);
    expect(metrics.hasEmptyBrand).toBe(false);
    expect(metrics.hasSuggestions).toBe(false);
    expect(metrics.toolTrackWrap).toBe("nowrap");
    expect(toolStrip.x).toBeLessThanOrEqual(1);
    expect(toolStrip.x + toolStrip.width).toBeGreaterThanOrEqual(metrics.innerWidth - 1);
    expect(firstPill.x).toBeGreaterThanOrEqual(toolTrack.x);
    expect(metrics.selfHostLabel).toMatchObject({
      color: "rgb(97, 112, 104)",
      fontWeight: "600",
    });
    expect(metrics.selfHostLabel?.fontFamily.toLowerCase()).toContain("geist");
  });

  test("keeps the desktop tool strip fully inside the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    const toolStrip = await getRect(page, ".query-tool-strip");
    const toolTrack = await getRect(page, ".query-tool-track");
    const firstPill = await getRect(page, ".query-tool-track li:first-child");
    const metrics = await page.evaluate(() => ({
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      toolTrackWrap: getComputedStyle(document.querySelector(".query-tool-track")!).flexWrap,
    }));

    expect(metrics.bodyScrollWidth).toBe(metrics.innerWidth);
    expect(metrics.toolTrackWrap).toBe("nowrap");
    expect(toolStrip.x).toBeLessThanOrEqual(1);
    expect(toolStrip.x + toolStrip.width).toBeGreaterThanOrEqual(metrics.innerWidth - 1);
    expect(firstPill.x).toBeGreaterThanOrEqual(toolTrack.x);
    expect(firstPill.x + firstPill.width).toBeLessThanOrEqual(toolTrack.x + toolTrack.width);
  });
});
