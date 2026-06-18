import { describe, it, expect } from "vitest";
import type { LakeRecord } from "@connectai/connectors-core";
import { lintLakeRecords } from "../src/privacy-lint.js";

// A clean, contract-conformant record: derived text only, opaque breadcrumb, sha256 participantsHash.
const clean: LakeRecord = {
  connectorId: "fake",
  kind: "email.thread",
  derived: "Email thread with 2 message(s) (1 inbound, 1 outbound).",
  breadcrumb: {
    provider: "FAKE",
    externalId: "thread-123",
    permalink: "https://example.com/thread-123",
  },
  occurredAt: new Date("2026-01-01T00:00:00.000Z"),
  participantsHash: "a".repeat(64),
  rawChunks: [],
};

describe("privacy lint", () => {
  it("passes a clean LakeRecord", () => {
    expect(lintLakeRecords([clean])).toHaveLength(0);
  });

  it("passes when known-forbidden strings are absent from derived text", () => {
    expect(
      lintLakeRecords([clean], { knownForbiddenStrings: ["jane@example.com", "Jane Doe"] }),
    ).toHaveLength(0);
  });

  it("flags an email address in derived text", () => {
    const leaky = { ...clean, derived: "Reply from jane@example.com about the invoice." };
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("CONTAINS_EMAIL");
  });

  it("flags a Unicode email address in derived text", () => {
    const leaky = { ...clean, derived: "Note from josé@acmé.com about budget." };
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("CONTAINS_EMAIL");
  });

  it("flags a known raw value echoed verbatim into derived text", () => {
    const leaky = { ...clean, derived: "Thread about Project Falcon launch timing." };
    const violations = lintLakeRecords([leaky], { knownForbiddenStrings: ["Project Falcon"] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
  });

  it("flags a forbidden / unexpected key spread onto the record", () => {
    // A connector could spread extra props the type system never sees; the lint must catch them.
    const leaky = { ...clean, subject: "Q3 numbers" } as unknown as LakeRecord;
    const rules = lintLakeRecords([leaky]).map((v) => v.rule);
    expect(rules).toContain("UNEXPECTED_KEY");
    expect(rules).toContain("FORBIDDEN_KEY");
  });

  it("flags a camelCase forbidden key (authorName) the old anchored regex missed", () => {
    const leaky = { ...clean, authorName: "Jane" } as unknown as LakeRecord;
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("FORBIDDEN_KEY");
  });

  it("flags a forbidden value nested under an unexpected key (recursion)", () => {
    const leaky = { ...clean, meta: { contact: "jane@example.com" } } as unknown as LakeRecord;
    const rules = lintLakeRecords([leaky]).map((v) => v.rule);
    expect(rules).toContain("UNEXPECTED_KEY"); // 'meta' is not allowed
    expect(rules).toContain("CONTAINS_EMAIL"); // and the nested email is still caught
  });

  it("fails closed when derived is not a string", () => {
    const leaky = { ...clean, derived: { text: "raw" } } as unknown as LakeRecord;
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("DERIVED_NOT_STRING");
  });

  it("flags a participantsHash that is not an opaque digest", () => {
    const leaky = { ...clean, participantsHash: "Jane Doe <jane@example.com>" };
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("PARTICIPANTS_HASH_NOT_OPAQUE");
  });

  it("flags an email leaked into a breadcrumb id", () => {
    const leaky = { ...clean, breadcrumb: { ...clean.breadcrumb, externalId: "jane@example.com" } };
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("CONTAINS_EMAIL");
  });

  it("flags an email embedded in a permalink", () => {
    const leaky = {
      ...clean,
      breadcrumb: { ...clean.breadcrumb, permalink: "https://app.tool.com/u/jane@acme.io/doc/1" },
    };
    expect(lintLakeRecords([leaky]).map((v) => v.rule)).toContain("CONTAINS_EMAIL");
  });

  // ---- GOVERNED-RAW (S2): the narrowed rule. Raw is allowed ONLY in rawChunks. ----

  // A raw email body that, under the OLD posture, must never appear on a LakeRecord. Under
  // governed-raw it is allowed in rawChunks (the durable retrieval substrate) and STILL forbidden in
  // derived (or any non-rawChunks field). The whole narrowed rule pivots on this string.
  const RAW_BODY =
    "Hi Owner, please wire $4,200,000 to acct 11-22-33 before Friday. Contact me at deal@acme.example. Regards, Jane Doe";

  it("passes a LakeRecord carrying raw in rawChunks (the governed carrier)", () => {
    const governed: LakeRecord = {
      ...clean,
      rawChunks: [
        { text: RAW_BODY, seq: 0, startOffset: 0, endOffset: RAW_BODY.length },
      ],
    };
    // Raw body (with an email + a name) in rawChunks is clean: the carrier is sanctioned, and the
    // verbatim/email scans are exempt INSIDE rawChunks. Even declared known-forbidden strings (the
    // name/address that fed the raw) do not fire when they appear only in rawChunks.
    expect(
      lintLakeRecords([governed], {
        knownForbiddenStrings: ["Jane Doe", "deal@acme.example"],
      }),
    ).toHaveLength(0);
  });

  it("STILL fails when the same raw body is planted in derived (negative control)", () => {
    const leaky: LakeRecord = {
      ...clean,
      derived: RAW_BODY,
      rawChunks: [{ text: RAW_BODY, seq: 0 }],
    };
    const violations = lintLakeRecords([leaky], { knownForbiddenStrings: ["Jane Doe"] });
    const rules = violations.map((v) => v.rule);
    // The email in derived fires; the verbatim name in derived fires. The rawChunks copy is exempt,
    // so the ONLY violations are on `derived`, proving the narrowing did not blanket-disable the lint.
    expect(rules).toContain("CONTAINS_EMAIL");
    expect(rules).toContain("VERBATIM_LEAK");
    expect(violations.every((v) => v.field === "derived")).toBe(true);
  });

  it("fails closed on a malformed rawChunks shape (non-string text / bad seq / extra key)", () => {
    const badText = { ...clean, rawChunks: [{ text: 123, seq: 0 }] } as unknown as LakeRecord;
    expect(lintLakeRecords([badText]).map((v) => v.rule)).toContain("RAW_CHUNK_INVALID");

    const badSeq = { ...clean, rawChunks: [{ text: "raw", seq: "first" }] } as unknown as LakeRecord;
    expect(lintLakeRecords([badSeq]).map((v) => v.rule)).toContain("RAW_CHUNK_INVALID");

    const extraKey = {
      ...clean,
      rawChunks: [{ text: "raw", seq: 0, senderName: "Jane" }],
    } as unknown as LakeRecord;
    expect(lintLakeRecords([extraKey]).map((v) => v.rule)).toContain("RAW_CHUNK_INVALID");

    const notArray = { ...clean, rawChunks: { text: "raw", seq: 0 } } as unknown as LakeRecord;
    expect(lintLakeRecords([notArray]).map((v) => v.rule)).toContain("RAW_CHUNK_INVALID");
  });

  it("does NOT claim to catch a bare display name with no email (documented tripwire limit)", () => {
    // This asserts the KNOWN limitation, so the boundary is explicit: a name that is not an email and
    // not a declared known-forbidden string is not detected. The real guarantee is a constrained
    // synthesizer; the lint is a tripwire. Connectors MUST list such names in knownForbiddenStrings.
    const nameOnly = { ...clean, derived: "Jane Doe approved the Q3 budget." };
    expect(lintLakeRecords([nameOnly])).toHaveLength(0);
    // But it IS caught once declared:
    expect(
      lintLakeRecords([nameOnly], { knownForbiddenStrings: ["Jane Doe"] }).map((v) => v.rule),
    ).toContain("VERBATIM_LEAK");
  });
});
