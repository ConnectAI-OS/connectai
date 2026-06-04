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
