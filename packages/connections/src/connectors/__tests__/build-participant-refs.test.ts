import { describe, it, expect } from "vitest";
import {
  buildParticipantRefs,
  buildCalendarParticipantRefs,
} from "../connector-helpers.js";
import { hashParticipant } from "../privacy.js";

// Raw identities that MUST NOT survive onto a ParticipantRef (only opaque handles + role do).
const OWNER = "me@co.com";
const JANE = "jane@acme.com";
const BOB = "bob@x.com";

type MsgLike = {
  transientFrom: string | null;
  transientTo: string[];
  transientCc: string[];
};

describe("buildParticipantRefs", () => {
  it("maps From -> ORIGINATOR, To -> RECIPIENT, Cc -> RECIPIENT(cc) with owner-side flag", () => {
    const messages: MsgLike[] = [
      { transientFrom: OWNER, transientTo: [JANE], transientCc: [BOB] },
    ];
    const refs = buildParticipantRefs(messages, OWNER);
    expect(refs).toHaveLength(3);

    const byRoleTag = (predicate: (r: (typeof refs)[number]) => boolean) =>
      refs.find(predicate)!;

    // me -> ORIGINATOR, owner-side true.
    const me = byRoleTag((r) => r.role === "ORIGINATOR");
    expect(me.role).toBe("ORIGINATOR");
    expect(me.isOwnerSide).toBe(true);
    expect(me.rawRoleTag).toBeUndefined();

    // The cc recipient carries rawRoleTag "cc".
    const cc = byRoleTag((r) => r.rawRoleTag === "cc");
    expect(cc.role).toBe("RECIPIENT");
    expect(cc.rawRoleTag).toBe("cc");
    expect(cc.isOwnerSide).toBe(false);

    // The plain To recipient is a RECIPIENT with no rawRoleTag.
    const to = byRoleTag((r) => r.role === "RECIPIENT" && r.rawRoleTag === undefined);
    expect(to.role).toBe("RECIPIENT");
    expect(to.isOwnerSide).toBe(false);

    // Every handle is a 64-char hex digest and none leaks the raw identity.
    const serialized = JSON.stringify(refs);
    for (const ref of refs) {
      expect(ref.handle).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(serialized).not.toContain("jane");
    expect(serialized).not.toContain("bob");
    expect(serialized).not.toContain("me@");
  });

  it("keeps the highest-precedence role per handle when precedence and message-order diverge", () => {
    // Precedence must win over message order, in BOTH directions. We map each known
    // address to its handle via hashParticipant so we can assert per-person, not just
    // the multiset of roles.
    //
    //   personA (JANE): RECIPIENT in msg1's To, then ORIGINATOR as msg2's From.
    //                   later message is HIGHER precedence -> ORIGINATOR overrides.
    //   personB (BOB) : ORIGINATOR as msg1's From, then RECIPIENT in msg2's To.
    //                   later message is LOWER precedence -> must NOT clobber ORIGINATOR.
    const messages: MsgLike[] = [
      { transientFrom: BOB, transientTo: [JANE], transientCc: [] },
      { transientFrom: JANE, transientTo: [BOB], transientCc: [] },
    ];
    const refs = buildParticipantRefs(messages, undefined);
    expect(refs).toHaveLength(2);

    const janeHandle = hashParticipant(JANE)!;
    const bobHandle = hashParticipant(BOB)!;
    const jane = refs.find((r) => r.handle === janeHandle)!;
    const bob = refs.find((r) => r.handle === bobHandle)!;

    // personA: later higher precedence overrides earlier lower.
    expect(jane.role).toBe("ORIGINATOR");
    // personB: later lower precedence does NOT clobber earlier higher.
    expect(bob.role).toBe("ORIGINATOR");
  });

  it("breaks a same-precedence tie by first-seen order (plain To beats a later cc)", () => {
    // The SAME person is a plain To in msg1 and a cc in msg2. Both map to RECIPIENT
    // (a precedence tie). The `>=` tie rule keeps the FIRST-seen ref, so the plain To
    // wins and rawRoleTag stays undefined (NOT "cc"). This pins the order-dependent
    // tie contract: a later equal-precedence sighting never overwrites the first.
    const messages: MsgLike[] = [
      { transientFrom: BOB, transientTo: [JANE], transientCc: [] },
      { transientFrom: BOB, transientTo: [], transientCc: [JANE] },
    ];
    const refs = buildParticipantRefs(messages, undefined);
    const jane = refs.find((r) => r.handle === hashParticipant(JANE)!)!;
    expect(jane.role).toBe("RECIPIENT");
    expect(jane.rawRoleTag).toBeUndefined();
  });

  it("only ever yields ORIGINATOR or RECIPIENT for gmail-style input (producer contract)", () => {
    // Gmail's From/To/Cc decomposition never emits MENTIONED or REACTOR; those roles are
    // reserved for other connectors (Slack / Notion). This documents the current producer
    // contract for the Gmail path.
    const messages: MsgLike[] = [
      { transientFrom: OWNER, transientTo: [JANE], transientCc: [BOB] },
      { transientFrom: JANE, transientTo: [OWNER, BOB], transientCc: [] },
    ];
    const refs = buildParticipantRefs(messages, OWNER);
    for (const ref of refs) {
      expect(["ORIGINATOR", "RECIPIENT"]).toContain(ref.role);
    }
  });

  it("keeps ORIGINATOR over a cc RECIPIENT and drops the cc rawRoleTag in that case", () => {
    const messages: MsgLike[] = [
      { transientFrom: JANE, transientTo: [], transientCc: [] },
      { transientFrom: BOB, transientTo: [], transientCc: [JANE] },
    ];
    const refs = buildParticipantRefs(messages, undefined);
    const jane = refs.find((r) => r.role === "ORIGINATOR")!;
    expect(jane).toBeDefined();
    // rawRoleTag is only preserved when the KEPT role came from a cc; here ORIGINATOR won.
    expect(jane.rawRoleTag).toBeUndefined();
  });

  it("sets isOwnerSide false for everyone when ownerIdentity is undefined", () => {
    const messages: MsgLike[] = [
      { transientFrom: OWNER, transientTo: [JANE], transientCc: [BOB] },
    ];
    const refs = buildParticipantRefs(messages, undefined);
    expect(refs.every((r) => r.isOwnerSide === false)).toBe(true);
  });

  it("produces deterministic order across runs", () => {
    const messages: MsgLike[] = [
      { transientFrom: OWNER, transientTo: [JANE, BOB], transientCc: [] },
    ];
    const a = buildParticipantRefs(messages, OWNER).map((r) => r.handle);
    const b = buildParticipantRefs(messages, OWNER).map((r) => r.handle);
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual(a);
  });

  it("skips identifiers that hash to undefined (blank / whitespace)", () => {
    const messages: MsgLike[] = [
      { transientFrom: "   ", transientTo: [JANE, ""], transientCc: [] },
    ];
    const refs = buildParticipantRefs(messages, undefined);
    expect(refs).toHaveLength(1);
    expect(refs[0]!.role).toBe("RECIPIENT");
  });
});

describe("buildCalendarParticipantRefs", () => {
  it("maps organizer -> ORIGINATOR and each attendee -> PARTICIPANT with owner-side flag", () => {
    const refs = buildCalendarParticipantRefs(OWNER, [JANE, BOB], OWNER);
    expect(refs).toHaveLength(3);

    const owner = refs.find((r) => r.role === "ORIGINATOR")!;
    expect(owner.role).toBe("ORIGINATOR");
    expect(owner.isOwnerSide).toBe(true);

    const jane = refs.find((r) => r.handle === hashParticipant(JANE)!)!;
    expect(jane.role).toBe("PARTICIPANT");
    expect(jane.isOwnerSide).toBe(false);

    const bob = refs.find((r) => r.handle === hashParticipant(BOB)!)!;
    expect(bob.role).toBe("PARTICIPANT");
    expect(bob.isOwnerSide).toBe(false);

    // Every handle is a 64-char hex digest and none leaks the raw identity.
    for (const ref of refs) {
      expect(ref.handle).toMatch(/^[a-f0-9]{64}$/);
    }
    const serialized = JSON.stringify(refs);
    expect(serialized).not.toContain("jane");
    expect(serialized).not.toContain("bob");
    expect(serialized).not.toContain("owner@");
  });

  it("dedupes an attendee who is also the organizer, keeping ORIGINATOR", () => {
    // OWNER is BOTH the organizer AND listed as an attendee. The higher-precedence
    // ORIGINATOR role must win, and the person must appear exactly once.
    const refs = buildCalendarParticipantRefs(OWNER, [OWNER, JANE], OWNER);
    const ownerHandle = hashParticipant(OWNER)!;
    const ownerRefs = refs.filter((r) => r.handle === ownerHandle);
    expect(ownerRefs).toHaveLength(1);
    expect(ownerRefs[0]!.role).toBe("ORIGINATOR");
    expect(ownerRefs[0]!.isOwnerSide).toBe(true);
    // jane is still a PARTICIPANT.
    expect(refs.find((r) => r.handle === hashParticipant(JANE)!)!.role).toBe(
      "PARTICIPANT",
    );
  });

  it("sets isOwnerSide false for everyone when ownerIdentity is undefined", () => {
    const refs = buildCalendarParticipantRefs(OWNER, [JANE, BOB], undefined);
    expect(refs.every((r) => r.isOwnerSide === false)).toBe(true);
  });

  it("skips a null organizer and blank attendees, and produces deterministic sorted order", () => {
    const refs = buildCalendarParticipantRefs(null, [JANE, "", "   ", BOB]);
    expect(refs).toHaveLength(2);
    expect(refs.every((r) => r.role === "PARTICIPANT")).toBe(true);
    const handles = refs.map((r) => r.handle);
    expect([...handles].sort()).toEqual(handles);
  });
});
