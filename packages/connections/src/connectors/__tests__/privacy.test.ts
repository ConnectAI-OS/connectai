import { describe, it, expect } from "vitest";
import {
  deriveMergeKey,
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

// The participant display-LABEL carve-out (database rules section 2, founder decision 2026-06-04):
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

// deriveMergeKey is the person-merge key for the activity-graph edge (IDENTITY_LABELS_FOLLOWUP.md
// Phase 2). It is address-anchored, bulk-excluded, and CONSERVATIVE: two addresses merge ONLY when
// they share a clean display name and neither is a bulk/role sender; otherwise each stays its own
// handle-keyed bucket. These are the hostile-panel's exact cases, asserted so the behavior (the
// merges AND the deliberate non-merges) is intentional, not accidental.
describe("deriveMergeKey (address-anchored person merge)", () => {
  it("merges two addresses that share a clean display name (SAME personKey, not bulk)", () => {
    // Jane uses two different addresses but the same name: ONE ranked person.
    const work = deriveMergeKey("Jane Doe <jane@work.com>", hashParticipant("jane@work.com")!);
    const home = deriveMergeKey("Jane Doe <jane@home.com>", hashParticipant("jane@home.com")!);
    expect(work.isBulk).toBe(false);
    expect(home.isBulk).toBe(false);
    expect(work.personKey).toBe(home.personKey);
    expect(work.personKey).toBe("name:jane doe");
  });

  it("flags bulk/role senders as isBulk with a handle-keyed personKey (never merges)", () => {
    // A GitHub notification sender and a generic noreply are bulk: each keyed on its OWN opaque
    // handle, so they can NEVER collapse into one fabricated notification super-contact, and they
    // are excluded from the human ranking.
    const gh = deriveMergeKey(
      "GitHub <notifications@github.com>",
      hashParticipant("notifications@github.com")!,
    );
    const noreply = deriveMergeKey("noreply@x.com", hashParticipant("noreply@x.com")!);
    expect(gh.isBulk).toBe(true);
    expect(noreply.isBulk).toBe(true);
    // Each bulk personKey is its own opaque handle (NOT a shared name bucket), so they never merge.
    expect(gh.personKey).toBe(hashParticipant("notifications@github.com"));
    expect(noreply.personKey).toBe(hashParticipant("noreply@x.com"));
    expect(gh.personKey).not.toBe(noreply.personKey);
    // A bulk sender keyed on a name MUST NOT collide with a real person named "GitHub".
    const githubPerson = deriveMergeKey("GitHub <hi@github-the-human.com>", hashParticipant("hi@github-the-human.com")!);
    expect(githubPerson.personKey).not.toBe(gh.personKey);
  });

  it("MERGES two distinct same-name people (documented, accepted demo-segment limit)", () => {
    // The address-anchored design accepts that two DIFFERENT humans who share a name collapse into
    // one ranked person. This is asserted so the merge is an INTENTIONAL trade-off, not an accident:
    // a small founder inbox rarely has two same-name humans, and a fabricated notification
    // super-contact (prevented by the bulk case) is the worse error.
    const a = deriveMergeKey("John Smith <john@companya.com>", hashParticipant("john@companya.com")!);
    const b = deriveMergeKey("John Smith <john@companyb.com>", hashParticipant("john@companyb.com")!);
    expect(a.personKey).toBe(b.personKey);
    expect(a.personKey).toBe("name:john smith");
    expect(a.isBulk).toBe(false);
  });

  it("splits a named occurrence from a bare-address occurrence (intentional non-merge)", () => {
    // Some of a person's mail carries a name; some addresses arrive bare (no name). The NAMED ones
    // share a personKey; the bare one keys on its OWN handle (no corroborating name signal -> do NOT
    // merge). Under-merge is the smaller, conservative error.
    const named1 = deriveMergeKey("Jane Doe <jane@work.com>", hashParticipant("jane@work.com")!);
    const named2 = deriveMergeKey("Jane Doe <jane@home.com>", hashParticipant("jane@home.com")!);
    const bare = deriveMergeKey("jane@other.com", hashParticipant("jane@other.com")!);
    // The two NAMED addresses merge.
    expect(named1.personKey).toBe(named2.personKey);
    // The bare address does NOT join them: it keys on its own handle.
    expect(bare.personKey).not.toBe(named1.personKey);
    expect(bare.personKey).toBe(`handle:${hashParticipant("jane@other.com")}`);
    expect(bare.isBulk).toBe(false);
  });

  it("keys a bare email / null label on 'handle:' + the opaque handle", () => {
    const handle = hashParticipant("bob@acme.com")!;
    expect(deriveMergeKey("bob@acme.com", handle).personKey).toBe(`handle:${handle}`);
    // A null/blank raw still yields a handle-keyed bucket (no name signal).
    const h2 = hashParticipant("x@y.com")!;
    expect(deriveMergeKey(null, h2).personKey).toBe(`handle:${h2}`);
    expect(deriveMergeKey(null, h2).isBulk).toBe(false);
  });

  it("normalizes the name (whitespace, case, surrounding punctuation) so name-forms merge", () => {
    const a = deriveMergeKey('"Doe, Jane" <jane@work.com>', hashParticipant("jane@work.com")!);
    const b = deriveMergeKey("  doe, jane   <jane@home.com>", hashParticipant("jane@home.com")!);
    expect(a.personKey).toBe(b.personKey);
  });

  it("treats a '+'-tagged list address and 'via' relay as bulk", () => {
    const plus = deriveMergeKey("List <bounce+123@lists.example.com>", hashParticipant("bounce+123@lists.example.com")!);
    expect(plus.isBulk).toBe(true);
    const via = deriveMergeKey("GitHub via <relay@sendgrid.net>", hashParticipant("relay@sendgrid.net")!);
    expect(via.isBulk).toBe(true);
  });
});
