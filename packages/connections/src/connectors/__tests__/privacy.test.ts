import { describe, it, expect } from "vitest";
import {
  extractParticipantLabel,
  hashParticipant,
  hashParticipants,
  matchesIdentity,
} from "../privacy.js";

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

describe("hashParticipant (per-person opaque handle)", () => {
  it("is stable across display-name vs bare-email forms of the same person", () => {
    expect(hashParticipant("Jane Doe <jane@acme.com>")).toBe(hashParticipant("jane@acme.com"));
  });
  it("differs for different people and is undefined for empty", () => {
    expect(hashParticipant("a@x.com")).not.toBe(hashParticipant("b@x.com"));
    expect(hashParticipant("   ")).toBeUndefined();
  });
  it("returns a 64-char hex digest (sha256), never the raw input", () => {
    const h = hashParticipant("jane@acme.com");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("jane");
    expect(hashParticipants(["jane@acme.com"])).toBeDefined();
  });
});

describe("matchesIdentity (owner-side compare)", () => {
  it("matches across forms, case, and angle brackets", () => {
    expect(matchesIdentity("Owner <me@co.com>", "me@co.com")).toBe(true);
    expect(matchesIdentity("ME@CO.COM", "me@co.com")).toBe(true);
  });
  it("does not match a different address, or when either side is empty", () => {
    expect(matchesIdentity("other@co.com", "me@co.com")).toBe(false);
    expect(matchesIdentity("", "me@co.com")).toBe(false);
  });
  it("normalizes a display-name-only identifier (no email) by trim + lowercase", () => {
    // No email substring is present, so the whole label is trim + lowercased as-is.
    expect(matchesIdentity("Jane Doe", "jane doe")).toBe(true);
    expect(matchesIdentity("Jane Doe", "John Doe")).toBe(false);
  });
});

describe("hashParticipant (display-name-only, no email)", () => {
  it("is a defined 64-hex digest and is case / space stable", () => {
    const h = hashParticipant("Jane Doe");
    expect(h).toMatch(/^[a-f0-9]{64}$/);
    expect(h).toBe(hashParticipant("  jane doe "));
  });
});

// The participant display-LABEL carve-out (database rules section 3, founder decision 2026-06-04):
// a person's display name and/or email may persist as a label on the participant edge. This pure
// helper extracts the label from the same raw "Name <email>" identifier the builders already
// consume. Scope is strict: it only ever returns the name token or the email token from the
// identifier, never a raw body / subject.
describe("extractParticipantLabel (display-label carve-out)", () => {
  it("returns the display-name token from 'Name <email>'", () => {
    expect(extractParticipantLabel("Jane Doe <jane@acme.com>")).toBe("Jane Doe");
  });

  it("preserves a quoted comma name and strips the surrounding quotes", () => {
    expect(extractParticipantLabel('"Doe, Jane" <jane@acme.com>')).toBe("Doe, Jane");
  });

  it("returns the bare address as the label (the email IS the label)", () => {
    expect(extractParticipantLabel("jane@acme.com")).toBe("jane@acme.com");
  });

  it("returns a single-token display name", () => {
    expect(extractParticipantLabel("Jane <jane@acme.com>")).toBe("Jane");
  });

  it("returns undefined for blank / whitespace / null / undefined", () => {
    expect(extractParticipantLabel("")).toBeUndefined();
    expect(extractParticipantLabel("   ")).toBeUndefined();
    expect(extractParticipantLabel(null)).toBeUndefined();
    expect(extractParticipantLabel(undefined)).toBeUndefined();
  });

  it("decodes an RFC-2047 encoded-word display name (or falls back to the email)", () => {
    const label = extractParticipantLabel("=?UTF-8?Q?Jane=20Doe?= <jane@acme.com>");
    // Either a clean decode to "Jane Doe", or an honest fallback to the email: never mojibake.
    expect([label]).not.toContain("=?UTF-8?Q?Jane=20Doe?=");
    expect(label === "Jane Doe" || label === "jane@acme.com").toBe(true);
    // Never surface the literal encoded-word marker.
    expect(label).not.toContain("=?");
  });

  it("does not double when the display name slot is itself the email", () => {
    expect(extractParticipantLabel("jane@acme.com <jane@acme.com>")).toBe("jane@acme.com");
  });

  it("never returns anything but the name or email token (privacy regression)", () => {
    // The carve-out is labels only. Given a raw identifier, the label is the name token or the
    // email token, never a raw body / subject smuggled alongside.
    expect(extractParticipantLabel("Jane Doe <jane@acme.com>")).toBe("Jane Doe");
    expect(extractParticipantLabel("jane@acme.com")).toBe("jane@acme.com");
  });
});
