import { describe, it, expect } from "vitest";
import {
  buildGmailConversationSearchQuery,
  parseGmailConversationSummary,
} from "../src/gmail/search.js";

describe("buildGmailConversationSearchQuery", () => {
  it("builds a from/to/cc/bcc query normalized to lowercase", () => {
    expect(buildGmailConversationSearchQuery("  Owner@Example.com ")).toBe(
      "{from:owner@example.com to:owner@example.com cc:owner@example.com bcc:owner@example.com}",
    );
  });
});

describe("parseGmailConversationSummary", () => {
  const internalDateOld = String(Date.UTC(2024, 0, 1));
  const internalDateNew = String(Date.UTC(2024, 0, 5));

  it("parses a synthetic thread that mentions the mailbox into a summary", () => {
    const data = {
      messages: [
        {
          internalDate: internalDateOld,
          labelIds: ["INBOX"],
          payload: {
            headers: [
              { name: "Subject", value: "Project kickoff" },
              { name: "From", value: "Alice <alice@example.com>" },
              { name: "To", value: "owner@example.com" },
            ],
          },
        },
        {
          internalDate: internalDateNew,
          labelIds: ["INBOX", "UNREAD"],
          payload: {
            headers: [
              { name: "Subject", value: "Re: Project kickoff" },
              { name: "From", value: "owner@example.com" },
              { name: "To", value: "alice@example.com" },
            ],
          },
        },
      ],
    };

    const summary = parseGmailConversationSummary({
      providerAccountId: "pa_1",
      externalConversationId: "thread_1",
      emailAddress: "owner@example.com",
      data,
    });

    expect(summary).not.toBeNull();
    expect(summary?.externalConversationId).toBe("thread_1");
    expect(summary?.providerAccountId).toBe("pa_1");
    expect(summary?.channel).toBe("EMAIL");
    expect(summary?.unread).toBe(true);
    expect(summary?.transientTitle).toBe("Project kickoff");
    expect(summary?.lastMessageAt?.getTime()).toBe(Number(internalDateNew));
    expect(summary?.transientParticipantLabels?.length).toBeGreaterThan(0);
  });

  it("returns null when no message mentions the mailbox", () => {
    const data = {
      messages: [
        {
          internalDate: internalDateOld,
          labelIds: ["INBOX"],
          payload: {
            headers: [
              { name: "From", value: "alice@example.com" },
              { name: "To", value: "bob@example.com" },
            ],
          },
        },
      ],
    };
    const summary = parseGmailConversationSummary({
      providerAccountId: "pa_1",
      externalConversationId: "thread_1",
      emailAddress: "owner@example.com",
      data,
    });
    expect(summary).toBeNull();
  });

  it("returns null for non-object data", () => {
    expect(
      parseGmailConversationSummary({
        providerAccountId: "pa_1",
        externalConversationId: "thread_1",
        emailAddress: "owner@example.com",
        data: null,
      }),
    ).toBeNull();
  });
});
