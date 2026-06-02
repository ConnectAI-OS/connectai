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
    closeOpenFact: async (factId, validTo) => {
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
});
