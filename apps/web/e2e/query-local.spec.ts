// Local query smoke for the seeded dev stack.
//
// This is intentionally a browser test, not a direct API test: it proves the
// founder can sign in, reach /ask, submit real questions, and see a first-class
// grounded answer or typed decline. The harness that starts this spec
// (scripts/dev/query-local-e2e.ts) is responsible for preflighting Docker,
// Java/Firebase Auth emulator, Ollama, and the Playwright browser executable.
//
// Default questions target the demo seed. Connector PRs can pass a JSON array
// via QUERY_E2E_QUESTIONS_JSON to test their mock-data questions without
// changing this spec.

import { test, expect } from "@playwright/test";

const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";

const DEFAULT_QUESTIONS = [
  "What do you know about the board prep?",
] as const;

function questionsFromEnv(): string[] {
  const raw = process.env.QUERY_E2E_QUESTIONS_JSON;
  if (!raw) return [...DEFAULT_QUESTIONS];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("QUERY_E2E_QUESTIONS_JSON must be a JSON array of strings.");
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.some((q) => typeof q !== "string" || q.trim().length === 0)
  ) {
    throw new Error("QUERY_E2E_QUESTIONS_JSON must be a non-empty JSON array of strings.");
  }

  return parsed.map((q) => q.trim());
}

test("local /ask submits seeded questions without blank or error states", async ({ page }) => {
  test.setTimeout(180_000);
  const questions = questionsFromEnv();

  await page.goto("/login");
  await expect(page.getByTestId("dev-owner-signin")).toBeVisible();
  await page.getByTestId("dev-owner-signin").click();
  await expect(page).toHaveURL(`${WEB_BASE}/dashboard`, { timeout: 30_000 });

  await page.goto("/ask");
  await expect(page).toHaveURL(`${WEB_BASE}/ask`);
  await expect(page.getByTestId("ask-input")).toBeVisible();

  for (let i = 0; i < questions.length; i += 1) {
    const question = questions[i]!;
    await page.getByTestId("ask-input").fill(question);
    await page.getByTestId("ask-submit").click();

    await expect(page.getByTestId(`turn-question-${i}`)).toContainText(question);
    await expect(page.getByTestId(`turn-pending-${i}`)).toHaveCount(0, { timeout: 90_000 });

    const turn = page.getByTestId(`turn-question-${i}`).locator("xpath=..");
    const answerOrDecline = turn.getByTestId("answer-grounded").or(turn.getByTestId("answer-declined"));
    await expect(answerOrDecline).toBeVisible();
    await expect(page.getByTestId("freshness-stamp").nth(i)).toBeVisible();
    await expect(page.getByTestId("ask-error-toast")).toHaveCount(0);
  }
});
