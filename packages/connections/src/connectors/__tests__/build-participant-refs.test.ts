import { describe, it, expect } from "vitest";
import { buildParticipantRefs } from "../connector-helpers.js";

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

  it("dedupes by handle keeping the highest-precedence role (ORIGINATOR > RECIPIENT)", () => {
    // jane is From in one message and To in another: must keep ORIGINATOR.
    const messages: MsgLike[] = [
      { transientFrom: JANE, transientTo: [BOB], transientCc: [] },
      { transientFrom: BOB, transientTo: [JANE], transientCc: [] },
    ];
    const refs = buildParticipantRefs(messages, undefined);
    expect(refs).toHaveLength(2);

    // Resolve which handle is jane by hashing path-independently: both appear, each once.
    // jane was ORIGINATOR in msg1 + RECIPIENT in msg2 -> ORIGINATOR wins.
    // bob was RECIPIENT in msg1 + ORIGINATOR in msg2 -> ORIGINATOR wins.
    const roles = refs.map((r) => r.role).sort();
    expect(roles).toEqual(["ORIGINATOR", "ORIGINATOR"]);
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
