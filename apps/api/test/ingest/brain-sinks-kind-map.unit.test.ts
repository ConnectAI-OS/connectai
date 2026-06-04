import { EpisodeKind } from "@connectai/database";
import { describe, expect, it } from "vitest";
import { episodeKindForReadKind } from "../../src/application/services/ingest/brain-sinks.js";

describe("episodeKindForReadKind", () => {
  it.each([
    ["email.thread", EpisodeKind.EMAIL_THREAD],
    ["calendar.event", EpisodeKind.CALENDAR_EVENT],
    ["meeting.transcript", EpisodeKind.MEETING_TRANSCRIPT],
    ["chat.thread", EpisodeKind.CHAT_THREAD],
    ["document", EpisodeKind.DOCUMENT],
    ["issue.item", EpisodeKind.ISSUE_TRACKER_ITEM],
    ["crm.record", EpisodeKind.CRM_RECORD],
    ["payment", EpisodeKind.PAYMENT],
    ["support.ticket", EpisodeKind.SUPPORT_TICKET],
  ] as const)("maps %s to %s", (readKind, expected) => {
    expect(episodeKindForReadKind(readKind)).toBe(expected);
  });
});
