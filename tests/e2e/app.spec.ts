import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const routes = [
  { path: "/connect", heading: "Founder Setup" },
  { path: "/", heading: "Command Center" },
  { path: "/brain", heading: "Company Brain" },
  { path: "/connections", heading: "Connection Health" },
  { path: "/ledger", heading: "Action Trace" }
] as const;

const privacyCanaries = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /\bSubject:/i,
  /\bSnippet:/i,
  /\bBearer\s+[A-Za-z0-9._-]+/i,
  /\baccess_token\b/i,
  /\brefresh_token\b/i,
  /\bclient_secret\b/i,
  /\bpassword\b/i
];

test.describe("route smoke and accessibility", () => {
  for (const route of routes) {
    test(`${route.heading} renders and passes axe`, async ({ page }) => {
      await page.goto(route.path);
      await expect(page.getByRole("heading", { level: 1, name: route.heading })).toBeVisible();
      await expect(page.locator("header").getByText("Derived durable, raw ephemeral")).toBeVisible();

      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    });
  }
});

test("keyboard navigation reaches the ledger drawer stack", async ({ page }) => {
  await page.goto("/ledger");

  await page.getByRole("button", { name: "approved" }).click();
  await expect(page.getByText("Owner approved a redacted calendar draft")).toBeVisible();
  await expect(page.getByText("Owner rejected a proposed outbound action")).toHaveCount(0);

  const details = page.getByRole("button", { name: "Details" }).first();
  await details.focus();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("dialog", { name: "Ledger Detail" })).toBeVisible();
  await expect(page.getByLabel("Redacted source placeholder")).toBeVisible();

  await page.getByRole("button", { name: "Inspect source breadcrumb" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Source Breadcrumb" })).toBeVisible();
  await expect(page.getByText("Stack 2")).toBeVisible();

  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("dialog", { name: "Ledger Detail" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("command palette supports keyboard ask, action, source, metrics, and queue commands", async ({ page }) => {
  await page.goto("/");

  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Ask CoBrain or search commands" })).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Ask CoBrain" })).toBeVisible();
  await page.keyboard.press("Escape");

  await openPaletteCommand(page, "Start manual action draft");
  await expect(page.getByRole("dialog", { name: "Manual Action Draft" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Owner approval service required" })).toBeDisabled();
  await page.keyboard.press("Escape");

  await openPaletteCommand(page, "Inspect source");
  await expect(page.getByRole("dialog", { name: "Source Breadcrumb" })).toBeVisible();
  await expect(page.getByLabel("Redacted source placeholder")).toBeVisible();
  await page.keyboard.press("Escape");

  await openPaletteCommand(page, "Inspect metrics/views");
  await expect(page.getByRole("dialog", { name: "Metrics and Views" })).toBeVisible();
  await expect(page.getByText("Ledger rows today")).toBeVisible();
  await page.keyboard.press("Escape");

  await openPaletteCommand(page, "Inspect live work queue");
  const liveWorkDialog = page.getByRole("dialog", { name: "Live Work Queue" });
  await expect(liveWorkDialog).toBeVisible();
  await expect(liveWorkDialog.getByText("Deriving recent Gmail and Calendar summaries")).toBeVisible();
});

test("responsive screenshots cover required widths without horizontal overflow", async ({ page }, testInfo) => {
  for (const width of [320, 375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/ledger");
    await expect(page.getByRole("heading", { level: 1, name: "Action Trace" })).toBeVisible();
    await page.screenshot({ fullPage: true, path: testInfo.outputPath(`ledger-${width}.png`) });

    const hasHorizontalOverflow = await page.evaluate(() => (
      document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    ));
    expect(hasHorizontalOverflow).toBe(false);
  }
});

test("privacy canary blocks raw content in rendered UI and browser storage", async ({ page }) => {
  const consoleMessages: string[] = [];
  page.on("console", (message) => {
    consoleMessages.push(message.text());
  });

  for (const route of routes) {
    await page.goto(route.path);
    const renderedText = await page.locator("body").innerText();
    assertNoPrivacyCanary(renderedText);
  }

  const storage = await page.evaluate(() => ({
    localStorage: { ...window.localStorage },
    sessionStorage: { ...window.sessionStorage }
  }));
  assertNoPrivacyCanary(JSON.stringify(storage));
  assertNoPrivacyCanary(consoleMessages.join("\n"));
  await expect(page.getByRole("button", { name: /export/i })).toHaveCount(0);
});

async function openPaletteCommand(page: Page, name: string) {
  await page.keyboard.press("Control+K");
  await page.getByRole("option", { name: new RegExp(name, "i") }).click();
}

function assertNoPrivacyCanary(value: string) {
  for (const canary of privacyCanaries) {
    expect(value).not.toMatch(canary);
  }
}
