// M5b headline acceptance: the founder loop in the browser, NO terminal.
//
//   login (emulator) -> the feed (a read-only insight + a PENDING proposal) ->
//   ask a question (a cited, freshness-stamped answer; an unanswerable question
//   -> the declined texture) -> approve the proposal with one tap (the success
//   state + a ledger confirmation).
//
// THE LIVE GOOGLE CONSENT FLOOR (documented decision, M5 doc "Risks / open
// questions" -> "The OAuth round-trip in CI"): a real interactive Google consent
// is the DOCUMENTED MANUAL FLOOR; this spec does NOT fake a pass for it. The
// connect round-trip is asserted by the M5a connect.spec.ts (the authorize-URL
// targets + the ?oauth=success render). This spec runs against a PRE-SEEDED READY
// connection + a seeded brain + a PENDING proposal (the db:seed:demo fixture),
// which is exactly the "pre-seeded READY connection" the doc sanctions.
//
// Prereqs (brought up out of band by the M5b validation): the Firebase Auth
// emulator (:9099) with the seeded owner, the api (:4000) against pgvector with
// the demo-seeded brain + a PENDING proposal, a local Ollama (for /query), and
// the SPA (:5173). With COBRAIN_DEV_STUB_ACT=1 the demo-placeholder credential
// approve drives the dry-run stub (no real send), so the loop is hermetic.
//
// ONE-SHOT PROPOSAL: the proposal state machine is one-shot (approve flips it to
// EXECUTED, terminal). So this acceptance test runs against a FRESHLY seeded
// proposal: run `npm run db:seed:demo -w @connectai/database` (which upserts
// pra_demo_board_prep back to PENDING) before this spec. The companion
// connect.spec.ts does NOT consume the proposal, so the canonical CI order is:
// (re-seed) -> founder-loop.spec.ts.
//
// No em dashes (CLAUDE.md).

import { test, expect } from "@playwright/test";

const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";

test("the founder loop: login -> feed -> ask -> approve, no terminal", async ({ page }) => {
  // 1. Login (emulator) as the seeded dev owner; routed to the feed.
  // Assert the login surface via the dev sign-in control (the #81 editorial login
  // card's wordmark is a styled span, not a role=heading, so the old heading
  // assertion drifted; D1 will fully migrate this spec to the Brain Query).
  await page.goto("/login");
  await expect(page.getByTestId("dev-owner-signin")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("dev-owner-signin").click();
  await expect(page).toHaveURL(`${WEB_BASE}/dashboard`);

  // 2. The feed renders a stream (a read-only insight and/or a PENDING proposal).
  // The demo seed creates one Insight + one PENDING ProposedAction.
  await expect(page.getByTestId("feed-stream")).toBeVisible({ timeout: 15_000 });
  const approveButtons = page.locator('[data-testid^="proposal-approve-"]');
  await expect(approveButtons.first()).toBeVisible();

  // 3. Ask a question -> a grounded, cited, freshness-stamped answer.
  await page.goto("/ask");
  await expect(page).toHaveURL(`${WEB_BASE}/ask`);
  await page.getByTestId("ask-input").fill("What do you know about the board prep?");
  await page.getByTestId("ask-submit").click();
  // Either a grounded answer or a typed decline renders (both are first-class,
  // never a blank, never a thrown error). The freshness stamp is ALWAYS present.
  const grounded = page.getByTestId("answer-grounded");
  const declined = page.getByTestId("answer-declined");
  await expect(grounded.or(declined).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("freshness-stamp").first()).toBeVisible();

  // 3b. An unanswerable question -> the declined texture (not a blank, not an error).
  await page.getByTestId("ask-input").fill("What is the airspeed of an unladen swallow?");
  await page.getByTestId("ask-submit").click();
  // The newest turn renders a first-class answer-or-decline; we assert a decline
  // texture surfaces for a question the brain cannot ground.
  await expect(page.getByTestId("answer-declined").last()).toBeVisible({ timeout: 30_000 });

  // 4. Approve the proposal with one tap -> success state + ledger confirmation.
  await page.getByRole("link", { name: "Take-action feed" }).click();
  await expect(page).toHaveURL(`${WEB_BASE}/dashboard`);
  const firstApprove = page.locator('[data-testid^="proposal-approve-"]').first();
  await expect(firstApprove).toBeVisible({ timeout: 15_000 });
  const proposalCard = page.locator('[data-testid^="proposal-"]').first();
  await firstApprove.click();
  // The returned state + the ledger confirmation render in-place.
  await expect(proposalCard.locator('[data-testid^="proposal-result-"]')).toBeVisible({
    timeout: 20_000,
  });
  await expect(proposalCard.locator('[data-testid^="proposal-ledger-"]')).toContainText(
    /ledger|ale_/i,
  );
});
