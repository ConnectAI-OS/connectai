/*
 * Generate clean PNG baselines from the Claude Design handoff web-app prototype.
 *
 * The bundle ships low-res JPEGs (misnamed .png); this renders the actual kit
 * prototype (reference/web-app-kit/index.html, React+Babel via CDN) at the impl
 * capture viewport and screenshots each screen to
 * planning/specs/ui-redesign-handoff/reference/baselines/*.png so
 * verify-redesign.ts can pixel-diff against same-size, full-res baselines.
 *
 * Usage: node scripts/dev/gen-kit-baselines.cjs
 * Requires network (the kit loads React/Babel from unpkg).
 *
 * No em dashes (CLAUDE.md).
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const REPO = path.join(__dirname, "..", "..");
const KIT_DIR = path.join(REPO, "planning", "specs", "ui-redesign-handoff", "reference", "web-app-kit");
const OUT = path.join(REPO, "planning", "specs", "ui-redesign-handoff", "reference", "baselines");
const VIEWPORT = { width: 1280, height: 860 };
const MIME = { ".html": "text/html", ".css": "text/css", ".jsx": "text/babel", ".js": "text/javascript" };

function serve() {
  const server = http.createServer((req, res) => {
    const rel = req.url === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(KIT_DIR, rel);
    if (!file.startsWith(KIT_DIR) || !fs.existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

(async () => {
  const mod = require(require.resolve("@playwright/test", { paths: [path.join(REPO, "apps", "web")] }));
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const port = server.address().port;
  const base = `http://localhost:${port}/index.html`;

  const browser = await mod.chromium.launch();
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const shoot = async (name) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    console.log("baseline:", name);
  };

  await page.goto(base, { waitUntil: "networkidle" });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  // Onboarding renders first.
  await page.waitForSelector(".onb", { timeout: 15000 });
  await shoot("onboarding");

  // Enter the app -> feed. The "Enter CoBrain" CTA is disabled until a tool is
  // connected; "Skip for now" also calls onDone, so use it to reach the app.
  await page.getByText("Skip for now", { exact: false }).first().click();
  await page.waitForSelector(".app .feed", { timeout: 10000 });
  await shoot("feed");

  // Brain (knowledge bank default).
  await page.locator(".nav-item", { hasText: "Brain" }).click();
  await page.waitForSelector(".brain-grid, .ask-hero", { timeout: 10000 });
  await shoot("brain");

  // Brain -> Query segment.
  await page.locator(".seg-btn", { hasText: "Query" }).click();
  await page.waitForSelector(".ask-hero", { timeout: 10000 });
  await shoot("brain-query");

  // Connections.
  await page.locator(".nav-item", { hasText: "Connections" }).click();
  await page.waitForSelector(".conn-list", { timeout: 10000 });
  await shoot("connections");

  await browser.close();
  server.close();
  console.log("done ->", OUT);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
