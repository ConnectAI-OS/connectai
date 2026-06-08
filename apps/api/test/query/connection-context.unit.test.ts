// Unit (S2): the connection catalog + context loader. Pure, no DB (a stub prisma client).
// No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import { EpisodeKind, ExternalProvider } from "@connectai/database";
import {
  CONNECTOR_CATALOG,
  CONNECTOR_ID_TO_PROVIDER,
  loadConnectionContext,
  providerDisplayNamesForKind,
  humanizeOptions,
  buildConnectionContextBlock,
} from "../../src/application/services/query/connection-context.js";

describe("connection catalog", () => {
  it("covers EVERY ExternalProvider (no provider missing a catalog entry)", () => {
    for (const p of Object.values(ExternalProvider)) {
      expect(CONNECTOR_CATALOG[p], `catalog missing provider ${p}`).toBeDefined();
      expect(CONNECTOR_CATALOG[p].displayName.length).toBeGreaterThan(0);
      expect(CONNECTOR_CATALOG[p].kinds.length).toBeGreaterThan(0);
    }
  });

  it("declares only real EpisodeKind values", () => {
    const valid = new Set<string>(Object.values(EpisodeKind));
    for (const entry of Object.values(CONNECTOR_CATALOG)) {
      for (const k of entry.kinds) {
        expect(valid.has(k), `catalog kind ${k} not in EpisodeKind`).toBe(true);
      }
    }
  });

  it("maps CALENDAR_EVENT to every connectable calendar provider (provider-agnostic connect options)", () => {
    const names = providerDisplayNamesForKind(EpisodeKind.CALENDAR_EVENT);
    expect(names).toEqual(
      expect.arrayContaining(["Google Calendar", "Calendly", "Microsoft 365"]),
    );
    // and not an email-only provider
    expect(names).not.toContain("Gmail");
  });

  it("humanizes connect options as a readable 'a, b, or c'", () => {
    expect(humanizeOptions(["Gmail"])).toBe("Gmail");
    expect(humanizeOptions(["Gmail", "Microsoft 365"])).toBe("Gmail or Microsoft 365");
    expect(humanizeOptions(["Google Calendar", "Calendly", "Microsoft 365"])).toBe(
      "Google Calendar, Calendly, or Microsoft 365",
    );
  });

  it("maps every connectorId to a real ExternalProvider (no drift)", () => {
    const valid = new Set<string>(Object.values(ExternalProvider));
    for (const [key, provider] of Object.entries(CONNECTOR_ID_TO_PROVIDER)) {
      expect(valid.has(provider), `connectorId ${key} maps to non-provider ${provider}`).toBe(true);
    }
  });

  it("covers EVERY ExternalProvider on the brain-key side too (no provider unreachable via a brain Connection)", () => {
    const mapped = new Set(Object.values(CONNECTOR_ID_TO_PROVIDER));
    for (const p of Object.values(ExternalProvider)) {
      expect(mapped.has(p), `no connectorId maps to provider ${p}`).toBe(true);
    }
  });

  it("keys follow the seeded ConnectorType.key convention (lowercase + underscore, never hyphen)", () => {
    // The seeded ConnectorType.key is lowercase with underscores (google_calendar), NOT the
    // hyphenated OAuth slug (google-calendar). A hyphen here silently false-gaps real data.
    for (const key of Object.keys(CONNECTOR_ID_TO_PROVIDER)) {
      expect(key, `connectorId "${key}" must be lowercase + underscore`).toMatch(/^[a-z0-9_]+$/);
    }
  });
});

describe("loadConnectionContext", () => {
  function stubClient(opts: {
    brain?: Array<{ status: string; connectorType: { key: string } }>;
    provider?: Array<{ provider: ExternalProvider; status: string }>;
  }) {
    return {
      connection: { findMany: async () => opts.brain ?? [] },
      providerConnection: { findMany: async () => opts.provider ?? [] },
    } as unknown as Parameters<typeof loadConnectionContext>[1];
  }

  it("returns present providers + the union of their kinds; excludes NOT_CONNECTED", async () => {
    const ctx = await loadConnectionContext(
      "wsp_test",
      stubClient({
        provider: [
          { provider: ExternalProvider.GMAIL, status: "READY" },
          { provider: ExternalProvider.SLACK, status: "ACTION_REQUIRED" },
          { provider: ExternalProvider.GOOGLE_CALENDAR, status: "NOT_CONNECTED" },
        ],
      }),
    );
    expect(ctx.connected.map((c) => c.provider).sort()).toEqual(
      [ExternalProvider.GMAIL, ExternalProvider.SLACK].sort(),
    );
    expect([...ctx.availableKinds].sort()).toEqual(
      [EpisodeKind.EMAIL_THREAD, EpisodeKind.CHAT_THREAD].sort(),
    );
    // CALENDAR_EVENT is NOT available (the only calendar row is NOT_CONNECTED).
    expect(ctx.availableKinds.has(EpisodeKind.CALENDAR_EVENT)).toBe(false);
  });

  it("treats a brain-side Connection (connectorType.key) as present even with no ProviderConnection", async () => {
    // The integration fixtures seed a brain Connection + episodes but no ProviderConnection; the
    // brain side must count, or the capability-gap check would falsely fire on real data.
    const ctx = await loadConnectionContext(
      "wsp_brainonly",
      stubClient({ brain: [{ status: "READY", connectorType: { key: "gmail" } }] }),
    );
    expect(ctx.connected.map((c) => c.provider)).toEqual([ExternalProvider.GMAIL]);
    expect(ctx.availableKinds.has(EpisodeKind.EMAIL_THREAD)).toBe(true);
  });

  it("unions brain + provider sources and dedupes by provider", async () => {
    const ctx = await loadConnectionContext(
      "wsp_both",
      stubClient({
        brain: [{ status: "READY", connectorType: { key: "gmail" } }],
        provider: [{ provider: ExternalProvider.GMAIL, status: "READY" }],
      }),
    );
    expect(ctx.connected).toHaveLength(1); // deduped
    expect(ctx.connected[0]!.provider).toBe(ExternalProvider.GMAIL);
  });

  it("empty workspace -> nothing connected, no available kinds", async () => {
    const ctx = await loadConnectionContext("wsp_empty", stubClient({}));
    expect(ctx.connected).toHaveLength(0);
    expect(ctx.availableKinds.size).toBe(0);
  });
});

describe("buildConnectionContextBlock", () => {
  it("names connected sources, available kinds, the catalog, and the meta-intents", () => {
    const block = buildConnectionContextBlock({
      connected: [
        {
          provider: ExternalProvider.GMAIL,
          displayName: "Gmail",
          kinds: [EpisodeKind.EMAIL_THREAD],
          status: "READY",
        },
      ],
      availableKinds: new Set([EpisodeKind.EMAIL_THREAD]),
    });
    expect(block).toContain("CONNECTED SOURCES: Gmail");
    expect(block).toContain("AVAILABLE KINDS (the only kinds with data): EMAIL_THREAD");
    expect(block).toContain("CONNECTABLE CATALOG");
    expect(block).toContain('{"intent":"list_connections"}');
    expect(block).toContain('{"intent":"capability_gap","neededKind"');
  });

  it("renders NONE when nothing is connected", () => {
    const block = buildConnectionContextBlock({ connected: [], availableKinds: new Set() });
    expect(block).toContain("CONNECTED SOURCES: NONE");
    expect(block).toContain("AVAILABLE KINDS (the only kinds with data): NONE");
  });
});
