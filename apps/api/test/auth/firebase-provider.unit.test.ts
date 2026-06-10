// Unit: FirebaseIdentityProvider.verify is the existing verifyToUid Firebase branch, moved
// verbatim. Hermetic: getFirebaseAuth() is stubbed (no firebase-admin init, no network). Proves
// the branch matrix:
//   - bearer -> verifyIdToken, returns { ok:true, subject:uid }.
//   - cookie + NOT emulator -> verifySessionCookie(cookie, true), returns subject.
//   - cookie + emulator (FIREBASE_AUTH_EMULATOR_HOST set) -> verifyIdToken (the emulator stores
//     the raw id token in the cookie), returns subject.
//   - a thrown verify -> { ok:false, error } (never thrown to the client).
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Per-test controllable fake Auth. Each method records its arg and returns/throws as configured.
const calls: { verifyIdToken: string[]; verifySessionCookie: Array<[string, boolean]> } = {
  verifyIdToken: [],
  verifySessionCookie: [],
};
let idTokenResult: { uid: string } | Error = { uid: "uid-bearer" };
let sessionCookieResult: { uid: string } | Error = { uid: "uid-cookie" };

vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      calls.verifyIdToken.push(token);
      if (idTokenResult instanceof Error) throw idTokenResult;
      return idTokenResult;
    },
    verifySessionCookie: async (cookie: string, checkRevoked: boolean) => {
      calls.verifySessionCookie.push([cookie, checkRevoked]);
      if (sessionCookieResult instanceof Error) throw sessionCookieResult;
      return sessionCookieResult;
    },
  }),
}));

const { FirebaseIdentityProvider } = await import("../../src/auth/firebase-provider.js");

const EMU = "FIREBASE_AUTH_EMULATOR_HOST";

beforeEach(() => {
  calls.verifyIdToken = [];
  calls.verifySessionCookie = [];
  idTokenResult = { uid: "uid-bearer" };
  sessionCookieResult = { uid: "uid-cookie" };
});

const prevEmu = process.env[EMU];
afterEach(() => {
  if (prevEmu === undefined) delete process.env[EMU];
  else process.env[EMU] = prevEmu;
});

describe("FirebaseIdentityProvider", () => {
  it("has mode 'firebase'", () => {
    expect(new FirebaseIdentityProvider().mode).toBe("firebase");
  });

  it("verify(token,'bearer') calls verifyIdToken and returns the uid as subject", async () => {
    delete process.env[EMU];
    const res = await new FirebaseIdentityProvider().verify("the-id-token", "bearer");
    expect(res).toEqual({ ok: true, subject: "uid-bearer" });
    expect(calls.verifyIdToken).toEqual(["the-id-token"]);
    expect(calls.verifySessionCookie).toEqual([]);
  });

  it("verify(cookie,'cookie') in non-emulator calls verifySessionCookie(cookie,true)", async () => {
    delete process.env[EMU];
    const res = await new FirebaseIdentityProvider().verify("the-cookie", "cookie");
    expect(res).toEqual({ ok: true, subject: "uid-cookie" });
    expect(calls.verifySessionCookie).toEqual([["the-cookie", true]]);
    expect(calls.verifyIdToken).toEqual([]);
  });

  it("verify(cookie,'cookie') with the emulator set calls verifyIdToken (raw id token in cookie)", async () => {
    process.env[EMU] = "localhost:9099";
    const res = await new FirebaseIdentityProvider().verify("emu-id-token", "cookie");
    expect(res).toEqual({ ok: true, subject: "uid-bearer" });
    expect(calls.verifyIdToken).toEqual(["emu-id-token"]);
    expect(calls.verifySessionCookie).toEqual([]);
  });

  it("returns { ok:false, error } when verify throws (never throws to the client)", async () => {
    delete process.env[EMU];
    idTokenResult = new Error("token expired");
    const res = await new FirebaseIdentityProvider().verify("bad", "bearer");
    expect(res).toEqual({ ok: false, error: "token expired" });
  });

  it("returns { ok:false, error } when the session cookie verify throws", async () => {
    delete process.env[EMU];
    sessionCookieResult = new Error("cookie revoked");
    const res = await new FirebaseIdentityProvider().verify("bad-cookie", "cookie");
    expect(res).toEqual({ ok: false, error: "cookie revoked" });
  });
});
