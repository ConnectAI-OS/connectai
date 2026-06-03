// Unit: the real-vs-stub ConnectorActPort routing (gmail-live).
//
// Asserts the per-act routing in createRealOrStubActPort WITHOUT a DB or vault
// (the real-credential probe and both ports are injected):
//   - a workspace with a REAL gmail credential always routes to the LIVE port,
//     even when the dev stub is enabled (a real send wins),
//   - a workspace with NO real credential routes to the STUB when the stub is
//     enabled,
//   - a workspace with NO real credential routes to the LIVE port when the stub
//     is NOT enabled (the production default; live surfaces ACT_NOT_WIRED).

import { describe, expect, it, vi } from "vitest";
import { ok, type AppResult } from "@connectai/result";
import { createRealOrStubActPort } from "../../src/application/approval/real-or-stub-act-port.js";
import type { ActResult, ConnectorActPort } from "../../src/application/approval/resume.js";

function tagPort(tag: string): ConnectorActPort {
  return {
    act: vi.fn(
      async (): Promise<AppResult<ActResult>> =>
        ok({ outcome: "SUCCESS", externalEntityId: tag }),
    ),
  };
}

const actInput = {
  workspaceId: "wsp_seed_default",
  connectionId: "con_x",
  actionType: "draft_and_send_email",
  payload: { to: ["owner@example.com"], subject: "s", body: "b" },
};

describe("createRealOrStubActPort", () => {
  it("routes to LIVE when a real credential exists, even with the stub enabled", async () => {
    const live = tagPort("live");
    const stub = tagPort("stub");
    const port = createRealOrStubActPort({
      livePort: live,
      stubPort: stub,
      hasRealCredential: async () => true,
      devStubEnabled: true,
    });

    const result = await port.act(actInput);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.externalEntityId).toBe("live");
    expect(live.act).toHaveBeenCalledTimes(1);
    expect(stub.act).not.toHaveBeenCalled();
  });

  it("routes to STUB when no real credential and the stub is enabled", async () => {
    const live = tagPort("live");
    const stub = tagPort("stub");
    const port = createRealOrStubActPort({
      livePort: live,
      stubPort: stub,
      hasRealCredential: async () => false,
      devStubEnabled: true,
    });

    const result = await port.act(actInput);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.externalEntityId).toBe("stub");
    expect(stub.act).toHaveBeenCalledTimes(1);
    expect(live.act).not.toHaveBeenCalled();
  });

  it("routes to LIVE when no real credential and the stub is NOT enabled", async () => {
    const live = tagPort("live");
    const stub = tagPort("stub");
    const port = createRealOrStubActPort({
      livePort: live,
      stubPort: stub,
      hasRealCredential: async () => false,
      devStubEnabled: false,
    });

    const result = await port.act(actInput);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.externalEntityId).toBe("live");
    expect(live.act).toHaveBeenCalledTimes(1);
    expect(stub.act).not.toHaveBeenCalled();
  });

  it("passes the act input through to the chosen port unchanged", async () => {
    const live = tagPort("live");
    const stub = tagPort("stub");
    const port = createRealOrStubActPort({
      livePort: live,
      stubPort: stub,
      hasRealCredential: async () => true,
      devStubEnabled: false,
    });
    await port.act(actInput);
    expect(live.act).toHaveBeenCalledWith(actInput);
  });
});
