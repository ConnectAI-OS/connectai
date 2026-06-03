import { describe, it, expect } from "vitest";
import { ConnectorRegistry } from "@connectai/connectors-core";
import { GmailConnector } from "../gmail-connector.js";
import { CalendarConnector } from "../calendar-connector.js";

// Acceptance: the registry resolves both wired connector instances by id, and list() enumerates
// both. This is the seam the loop uses (it knows only the id).
describe("connector registry resolution", () => {
  it("resolves gmail and google-calendar connectors by id", () => {
    const registry = new ConnectorRegistry();
    const gmail = new GmailConnector();
    const calendar = new CalendarConnector();
    registry.register("gmail", gmail);
    registry.register("google-calendar", calendar);

    expect(registry.get("gmail")).toBe(gmail);
    expect(registry.get("google-calendar")).toBe(calendar);

    const ids = registry.list().map((entry) => entry.id);
    expect(ids).toEqual(expect.arrayContaining(["gmail", "google-calendar"]));
    expect(registry.list()).toHaveLength(2);
  });
});
