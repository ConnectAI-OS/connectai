// Unit: bi-temporal fact supersession interval-splitting (M1; ADR-3 / TR-3).
// Pure logic with injected effects (an in-memory fact store), no DB. Proves:
//   - first fact -> open row,
//   - a newer fact closes the prior open row and opens a new one (not a dup),
//   - an identical re-ingest is a no-op (one open row),
//   - an OUT-OF-ORDER older backfill inserts a CLOSED interval and leaves the
//     latest open row OPEN (never blindly closes it).

import { describe, expect, it } from "vitest";
import {
  supersedeFact,
  type SupersedeFactEffects,
  type OpenFactRow,
  type FactInsert,
} from "../../src/application/services/ingest/fact-supersession.js";

interface Row extends FactInsert {
  id: string;
}

function makeStore() {
  const rows: Row[] = [];
  let seq = 0;
  const effects: SupersedeFactEffects = {
    findOpenFact: async (ws, factKey): Promise<OpenFactRow | null> => {
      const open = rows
        .filter((r) => r.workspaceId === ws && r.factKey === factKey && r.validTo === null)
        .sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime())[0];
      return open ? { id: open.id, validFrom: open.validFrom, statement: open.statement } : null;
    },
    findNextValidFromAfter: async (ws, factKey, after): Promise<Date | null> => {
      // Smallest validFrom strictly greater than `after`, across closed AND open rows.
      const next = rows
        .filter(
          (r) => r.workspaceId === ws && r.factKey === factKey && r.validFrom.getTime() > after.getTime(),
        )
        .sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime())[0];
      return next ? next.validFrom : null;
    },
    findCoveringClosedInterval: async (ws, factKey, at) => {
      // The closed interval with validFrom <= at < validTo (open row has null validTo).
      const covering = rows
        .filter(
          (r) =>
            r.workspaceId === ws &&
            r.factKey === factKey &&
            r.validTo !== null &&
            r.validFrom.getTime() <= at.getTime() &&
            (r.validTo as Date).getTime() > at.getTime(),
        )
        .sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime())[0];
      return covering && covering.validTo
        ? { id: covering.id, validFrom: covering.validFrom, validTo: covering.validTo }
        : null;
    },
    setFactValidTo: async (factId, validTo) => {
      const row = rows.find((r) => r.id === factId);
      if (row) (row as { validTo: Date | null }).validTo = validTo;
    },
    insertFact: async (insert) => {
      const id = `f${seq++}`;
      rows.push({ ...insert, id });
      return id;
    },
  };
  return { rows, effects };
}

const BREADCRUMB = { provider: "GMAIL", externalId: "t1" };

function input(statement: string, validFrom: Date) {
  return {
    workspaceId: "ws",
    factKey: "gmail:t1:k1",
    statement,
    kind: "DECISION" as const,
    confidence: 0.9,
    validFrom,
    breadcrumb: BREADCRUMB,
  };
}

function openRows(rows: Row[]): Row[] {
  return rows.filter((r) => r.validTo === null);
}

describe("supersedeFact (interval-splitting)", () => {
  it("inserts the first fact as the open interval", async () => {
    const { rows, effects } = makeStore();
    const outcome = await supersedeFact(input("v1", new Date("2026-01-01")), effects);
    expect(outcome.kind).toBe("INSERTED_OPEN");
    expect(rows).toHaveLength(1);
    expect(openRows(rows)).toHaveLength(1);
  });

  it("a newer fact closes the prior open row and opens a new one (no duplicate open)", async () => {
    const { rows, effects } = makeStore();
    await supersedeFact(input("v1", new Date("2026-01-01")), effects);
    const outcome = await supersedeFact(input("v2", new Date("2026-02-01")), effects);
    expect(outcome.kind).toBe("SUPERSEDED");
    expect(rows).toHaveLength(2);
    // Exactly one open interval.
    const open = openRows(rows);
    expect(open).toHaveLength(1);
    expect(open[0].statement).toBe("v2");
    // The prior row was closed at the new validFrom and linked.
    const closed = rows.find((r) => r.statement === "v1");
    expect(closed?.validTo?.toISOString()).toBe(new Date("2026-02-01").toISOString());
    expect(open[0].supersedesId).toBe(closed?.id);
  });

  it("an identical re-ingest at the same validFrom is a no-op (one open row)", async () => {
    const { rows, effects } = makeStore();
    const vf = new Date("2026-01-01");
    await supersedeFact(input("v1", vf), effects);
    const outcome = await supersedeFact(input("v1", vf), effects);
    expect(outcome.kind).toBe("NOOP_DUPLICATE");
    expect(rows).toHaveLength(1);
    expect(openRows(rows)).toHaveLength(1);
  });

  it("an OUT-OF-ORDER older backfill inserts a CLOSED interval and leaves the latest open row open", async () => {
    const { rows, effects } = makeStore();
    // Newer fact arrives first.
    await supersedeFact(input("v2", new Date("2026-02-01")), effects);
    // An OLDER fact backfills late.
    const outcome = await supersedeFact(input("v1", new Date("2026-01-01")), effects);
    expect(outcome.kind).toBe("BACKFILLED_CLOSED");
    expect(rows).toHaveLength(2);

    // The latest (v2) row is STILL open; the backfilled v1 is CLOSED ending at v2's start.
    const open = openRows(rows);
    expect(open).toHaveLength(1);
    expect(open[0].statement).toBe("v2");
    const backfilled = rows.find((r) => r.statement === "v1");
    expect(backfilled?.validTo?.toISOString()).toBe(new Date("2026-02-01").toISOString());
  });

  it("two out-of-order backfills produce NON-overlapping closed intervals (FIX-5)", async () => {
    // Insert order: open@100, backfill@10, backfill@50. Expected NON-overlapping
    // intervals (validFrom, validTo):
    //   [10, 50)   closed  (the @50 backfill SPLIT the [10,100) interval)
    //   [50, 100)  closed  (bounded by the open @100's start)
    //   [100, null) open
    // The old behavior produced the OVERLAPPING [10,100) and [50,100).
    const { rows, effects } = makeStore();
    const at10 = new Date("2026-01-10T00:00:00Z");
    const at50 = new Date("2026-01-20T00:00:00Z");
    const at100 = new Date("2026-02-01T00:00:00Z");

    const o = await supersedeFact(input("open@100", at100), effects); // INSERTED_OPEN
    const b1 = await supersedeFact(input("backfill@10", at10), effects); // BACKFILLED_CLOSED -> [10,100)
    const b2 = await supersedeFact(input("backfill@50", at50), effects); // BACKFILLED_CLOSED -> splits [10,100)

    expect(o.kind).toBe("INSERTED_OPEN");
    expect(b1.kind).toBe("BACKFILLED_CLOSED");
    expect(b2.kind).toBe("BACKFILLED_CLOSED");
    expect(rows).toHaveLength(3);

    // Exactly one open interval: the @100 row.
    expect(openRows(rows)).toHaveLength(1);
    expect(openRows(rows)[0].statement).toBe("open@100");

    const r10 = rows.find((r) => r.statement === "backfill@10")!;
    const r50 = rows.find((r) => r.statement === "backfill@50")!;
    const r100 = rows.find((r) => r.statement === "open@100")!;

    // @10 was inserted into a gap (only [100,null) existed) -> [10,100). When @50
    // landed INSIDE [10,100), it SPLIT it: @10 trimmed to end at 50, @50 = [50,100).
    expect(r10.validFrom.toISOString()).toBe(at10.toISOString());
    expect(r10.validTo?.toISOString()).toBe(at50.toISOString());
    expect(r50.validFrom.toISOString()).toBe(at50.toISOString());
    expect(r50.validTo?.toISOString()).toBe(at100.toISOString());
    expect(r100.validTo).toBeNull();

    // NON-OVERLAP invariant: sort closed intervals by validFrom; each ends at or
    // before the next one's start.
    const closed = rows
      .filter((r) => r.validTo !== null)
      .sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime());
    for (let i = 0; i < closed.length - 1; i++) {
      expect((closed[i].validTo as Date).getTime()).toBeLessThanOrEqual(closed[i + 1].validFrom.getTime());
    }
  });
});
