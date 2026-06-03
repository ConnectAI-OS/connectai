// M5a connect click-through (Playwright).
//
// Acceptance slice for PR 1 (shell + auth + connect), no terminal:
//   1. The login page renders against the emulator.
//   2. Signing in as the seeded dev owner routes to the shell (the feed).
//   3. GET /connections returns 200 (not 401), proving the Bearer header is
//      attached on the fetch (the api auth hook accepted the credential).
//   4. The Connections page shows the Connect buttons whose hrefs target the
//      correct F4 authorize URLs (slugs gmail + google-calendar).
//   5. The ?oauth=success render path works (stubbed return: we navigate to
//      /connections?oauth=success directly; the full live Google consent round-
//      trip is the M5b end-to-end founder-loop.spec.ts).
//
// Prereqs (brought up out of band by the M5a validation): the Firebase Auth
// emulator (:9099) with the seeded owner, the api (:4000) against pgvector with
// the seeded workspace, and the SPA (:5173). See the milestone doc.
//
// No em dashes (CLAUDE.md).

import { test, expect } from "@playwright/test";

const API_BASE = process.env.E2E_API_BASE_URL ?? "http://localhost:4000";
const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";

test("login renders, sign-in routes to the shell, connect targets the F4 routes", async ({
  page,
}) => {
  // 1. Login renders.
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "ConnectAI" })).toBeVisible();

  // Capture the GET /connections response status to prove the Bearer header is
  // attached (200, not 401) after sign-in.
  const connectionsResponse = page.waitForResponse(
    (res) => res.url().endsWith("/connections") && res.request().method() === "GET",
  );

  // 2. Sign in as the seeded dev owner.
  await page.getByTestId("dev-owner-signin").click();

  // 3. The shell renders (the signed-in user pill + the nav). Routed to the feed.
  await expect(page).toHaveURL(`${WEB_BASE}/`);
  await expect(page.getByTestId("signed-in-user")).toBeVisible();

  // The shell's HealthPill fired GET /connections; assert it was 200, proving the
  // Bearer credential was accepted (the request was NOT a 401).
  const res = await connectionsResponse;
  expect(res.status()).toBe(200);

  // 4. Navigate to Connections; assert the Connect buttons' authorize-URL targets.
  await page.getByRole("link", { name: "Connections" }).click();
  await expect(page).toHaveURL(`${WEB_BASE}/connections`);

  // returnTo is a RELATIVE same-origin path (/connections), NOT an absolute URL: the
  // server's safeReturnTo guard accepts only a same-origin path (open-redirect defense),
  // and the api resolves it against the configured WEB origin for the final redirect so
  // the founder lands back on the SPA.
  const expectedReturnTo = encodeURIComponent("/connections");
  const gmailHref = await page.getByTestId("connect-gmail").getAttribute("href");
  const calendarHref = await page
    .getByTestId("connect-google-calendar")
    .getAttribute("href");

  expect(gmailHref).toBe(
    `${API_BASE}/oauth/gmail/authorize?returnTo=${expectedReturnTo}`,
  );
  expect(calendarHref).toBe(
    `${API_BASE}/oauth/google-calendar/authorize?returnTo=${expectedReturnTo}`,
  );

  // 5. The ?oauth=success render path (stubbed return).
  await page.goto("/connections?oauth=success");
  await expect(page.getByTestId("oauth-outcome")).toContainText("Connected");
  // The param is cleared from the URL after rendering.
  await expect(page).toHaveURL(`${WEB_BASE}/connections`);
});
