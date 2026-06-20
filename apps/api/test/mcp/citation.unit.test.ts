// The unified MCP citation shape: one per-row { id, label, snippet, occurredAt,
// breadcrumb } emitted by every read-only tool, plus its resource_link rendering.

import { describe, expect, it } from "vitest";
import {
  displayProvider,
  citationLabel,
  toMcpCitation,
  citationResourceLink,
} from "../../src/routes/mcp/citation.js";

describe("displayProvider", () => {
  it("maps known provider codes to human-readable names", () => {
    expect(displayProvider("GMAIL")).toBe("Gmail");
    expect(displayProvider("CALENDAR")).toBe("Google Calendar");
    expect(displayProvider("SLACK")).toBe("Slack");
    expect(displayProvider("GRANOLA")).toBe("Granola");
  });
  it("falls back to a readable form for an unknown / missing provider", () => {
    expect(displayProvider("NOTION")).toBe("Notion");
    expect(displayProvider(undefined)).toBe("Source");
  });
});

describe("citationLabel", () => {
  it("composes provider + date + snippet (human-readable, renders as the link title)", () => {
    const label = citationLabel(
      { provider: "GMAIL" },
      "The parcel shipment is delayed in transit.",
      "2026-05-20",
    );
    expect(label).toBe("Gmail · 2026-05-20 · The parcel shipment is delayed in transit.");
  });
  it("omits the date when none is known", () => {
    expect(citationLabel({ provider: "SLACK" }, "hello there")).toBe("Slack · hello there");
  });
  it("truncates a long snippet in the label", () => {
    const long = "x".repeat(200);
    const label = citationLabel({ provider: "GMAIL" }, long, "2026-05-20");
    expect(label.length).toBeLessThan(120);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("toMcpCitation", () => {
  it("normalizes a tool citation to { id, label, snippet, occurredAt, breadcrumb }", () => {
    const c = toMcpCitation({
      id: "f1",
      statement: "Acme renews in Q4.",
      breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" },
      occurredAt: new Date("2026-05-20T10:00:00.000Z"),
    });
    expect(c.id).toBe("f1");
    expect(c.snippet).toBe("Acme renews in Q4.");
    expect(c.occurredAt).toBe("2026-05-20T10:00:00.000Z");
    expect(c.label).toBe("Gmail · 2026-05-20 · Acme renews in Q4.");
    expect(c.breadcrumb).toEqual({ provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" });
  });
  it("works with no occurredAt and no permalink (still attributes the source)", () => {
    const c = toMcpCitation({ id: "f2", statement: "no link", breadcrumb: { provider: "SLACK" } });
    expect(c.label).toBe("Slack · no link");
    expect(c.occurredAt).toBeUndefined();
    expect(c.breadcrumb).toEqual({ provider: "SLACK" });
  });

  it("with a timezone: the label date is LOCAL and occurredAtLocal is added (UTC occurredAt kept)", () => {
    // 02:00Z on the 20th is the 19th in New York.
    const c = toMcpCitation(
      {
        id: "f3",
        statement: "Late-night note.",
        breadcrumb: { provider: "GMAIL", permalink: "https://m/t3" },
        occurredAt: "2026-05-20T02:00:00.000Z",
      },
      "America/New_York",
    );
    expect(c.label).toBe("Gmail · 2026-05-19 · Late-night note.");
    expect(c.occurredAt).toBe("2026-05-20T02:00:00.000Z"); // UTC instant preserved
    expect(c.occurredAtLocal).toContain("2026-05-19"); // localized display added
  });

  it("with no timezone: no occurredAtLocal, UTC date in the label (byte-identical to pre-tz)", () => {
    const c = toMcpCitation({
      id: "f4",
      statement: "Note.",
      breadcrumb: { provider: "GMAIL" },
      occurredAt: "2026-05-20T02:00:00.000Z",
    });
    expect(c.label).toBe("Gmail · 2026-05-20 · Note.");
    expect(c.occurredAtLocal).toBeUndefined();
  });
});

describe("citationResourceLink", () => {
  it("renders a resource_link with the human-readable label as name + snippet as description", () => {
    const c = toMcpCitation({
      id: "f1",
      statement: "Acme renews in Q4.",
      breadcrumb: { provider: "GMAIL", externalId: "t1", permalink: "https://m/t1" },
      occurredAt: "2026-05-20T10:00:00.000Z",
    });
    const link = citationResourceLink(c)!;
    expect(link.type).toBe("resource_link");
    expect(link.uri).toBe("https://m/t1");
    expect(link.name).toBe("Gmail · 2026-05-20 · Acme renews in Q4.");
    expect(link.description).toBe("Acme renews in Q4.");
    expect(link.annotations.lastModified).toBe("2026-05-20T10:00:00.000Z");
  });
  it("returns null when there is no permalink to link to", () => {
    const c = toMcpCitation({ id: "f2", statement: "no link", breadcrumb: { provider: "SLACK" } });
    expect(citationResourceLink(c)).toBeNull();
  });
});
