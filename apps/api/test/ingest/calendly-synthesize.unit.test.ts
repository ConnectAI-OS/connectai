// Unit: the Calendly raw->derived synthesizer. No DB, no Ollama.
//
// Proves the adapter sends Calendly event/invitee context to the local inference
// dispatch but returns only derived, email-stripped, non-verbatim text. A model
// failure falls back to a metadata-only line and never returns raw event names,
// invitee answers, addresses, or secrets.

import { describe, expect, it, vi } from "vitest";
import { ok, err, type AppResult } from "@connectai/result";
import { makeOllamaCalendlySynthesize } from "../../src/application/services/ingest/calendly-synthesize.js";

const RAW_EVENT_NAME = "Enterprise Pricing Review with Globex";
const RAW_ANSWER = "Discuss the $42,000 rollout budget and security exception.";
const RAW_EMAIL = "buyer@globex.example";

function calendlyInput() {
  return {
    event: {
      name: RAW_EVENT_NAME,
      status: "active",
      startTime: "2026-06-20T16:00:00Z",
      endTime: "2026-06-20T16:30:00Z",
      locationKind: "zoom_conference",
      inviteeCount: 1,
      activeInviteeCount: 1,
    },
    invitees: [
      {
        status: "active",
        timezone: "America/New_York",
        questionsAndAnswers: [
          {
            question: "What should be covered?",
            answer: `${RAW_ANSWER} Contact ${RAW_EMAIL}.`,
          },
        ],
      },
    ],
  };
}

describe("makeOllamaCalendlySynthesize", () => {
  it("sends raw Calendly context to dispatch but strips leaked addresses and raw snippets from output", async () => {
    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> =>
        ok({
          finalText:
            `The ${RAW_EVENT_NAME} is scheduled to discuss ${RAW_ANSWER}. ` +
            `Follow up with ${RAW_EMAIL}.`,
        }),
    );
    const synthesize = makeOllamaCalendlySynthesize({ workspaceId: "ws", dispatch });

    const derived = await synthesize(calendlyInput());

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(dispatch.mock.calls[0]![0]);
    expect(sent).toContain(RAW_EVENT_NAME);
    expect(sent).toContain(RAW_ANSWER);

    expect(derived).not.toContain(RAW_EVENT_NAME);
    expect(derived).not.toContain(RAW_ANSWER);
    expect(derived).not.toContain(RAW_EMAIL);
    expect(derived).not.toMatch(/@/);
    expect(derived).toContain("[contact]");
  });

  it("falls back to a body-free summary and logs no raw text when dispatch fails", async () => {
    const warnings: string[] = [];
    const synthesize = makeOllamaCalendlySynthesize({
      workspaceId: "ws",
      dispatch: async () =>
        err({ code: "LLM_PROVIDER_UNREACHABLE", message: `down near ${RAW_EVENT_NAME}` }),
      onWarn: (message) => warnings.push(message),
    });

    const derived = await synthesize(calendlyInput());

    expect(derived).toContain("Calendly scheduled event");
    expect(derived).toContain("1 active invitee");
    expect(derived).not.toContain(RAW_EVENT_NAME);
    expect(derived).not.toContain(RAW_ANSWER);
    expect(warnings).toEqual(["calendly synthesize failed: LLM_PROVIDER_UNREACHABLE"]);
  });
});
