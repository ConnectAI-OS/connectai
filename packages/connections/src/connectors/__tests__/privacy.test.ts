import { describe, it, expect } from "vitest";
import { hashParticipants } from "../privacy.js";

// pv-2: the participants hash must be stable across the "Name <email>" and bare-"email" forms of the
// same person, so entity resolution does not split one participant into two. The hash stays one-way.
describe("hashParticipants (entity-resolution stability)", () => {
  it("hashes 'Name <a@b>' and 'a@b' to the same digest", () => {
    const withName = hashParticipants(["Alice Insider <alice@acme.example>"]);
    const bare = hashParticipants(["alice@acme.example"]);
    expect(withName).toBeDefined();
    expect(withName).toBe(bare);
  });

  it("is case-insensitive on the email substring", () => {
    const lower = hashParticipants(["alice@acme.example"]);
    const mixed = hashParticipants(["Alice <ALICE@Acme.Example>"]);
    expect(lower).toBe(mixed);
  });

  it("collapses the same participant set regardless of identifier form / order", () => {
    const a = hashParticipants([
      "Bob <bob@x.example>",
      "alice@acme.example",
    ]);
    const b = hashParticipants([
      "Alice Insider <alice@acme.example>",
      "bob@x.example",
    ]);
    expect(a).toBe(b);
  });

  it("keeps a display-name-only identifier (no email) as-is", () => {
    const a = hashParticipants(["Conference Room A"]);
    const b = hashParticipants(["conference room a"]);
    expect(a).toBe(b);
    // Different display-name-only labels stay distinct.
    expect(hashParticipants(["Room A"])).not.toBe(hashParticipants(["Room B"]));
  });

  it("remains a one-way SHA-256 hex digest that never echoes the raw identifier", () => {
    const digest = hashParticipants(["Alice <alice@acme.example>"]);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toContain("alice@acme.example");
    expect(digest).not.toContain("Alice");
  });

  it("returns undefined for an empty participant set", () => {
    expect(hashParticipants([])).toBeUndefined();
    expect(hashParticipants([null, undefined, "  "])).toBeUndefined();
  });
});
