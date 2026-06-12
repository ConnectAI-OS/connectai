// Unit: the ED-10 status threading + the PROPOSED-vs-APPROVED deference rule in
// supersedeFact (pure logic, injected in-memory store, no DB). Proves:
//   - a PROPOSED input is written with status PROPOSED (threaded through to insert),
//   - a freshly-MINED PROPOSED fact DEFERS to an owner-APPROVED open row of the same
//     key (never demotes a confirmed preference back to proposed),
//   - a PROPOSED re-mine still supersedes a PRIOR PROPOSED open row (mining keeps the
//     latest proposed version),
//   - an APPROVED input never defers (the general extractor + every prior caller are
//     unchanged).
//
// No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";
import {
  supersedeFact,
  type SupersedeFactEffects,
  type OpenFactRow,
  type FactInsert,
  type BrainFactStatus,
} from "../../src/application/services/ingest/fact-supersession.js";

interface Row extends FactInsert {
  id: string;
}

// A store whose findOpenFact carries the open row's STATUS (the ED-10 addition),
// so the deference branch can see whether the current open row is owner-approved.
function makeStore() {
  const rows: Row[] = [];
  let seq = 0;
  const effects: SupersedeFactEffects = {
    findOpenFact: async (ws, factKey): Promise<OpenFactRow | null> => {
      const open = rows
        .filter((r) => r.workspaceId === ws && r.factKey === factKey && r.validTo === null)
        .sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime())[0];
      return open
        ? {
            id: open.id,
            validFrom: open.validFrom,
            statement: open.statement,
            status: (open.status ?? "APPROVED") as BrainFactStatus,
          }
        : null;
    },
    findNextValidFromAfter: async (ws, factKey, after): Promise<Date | null> => {
      const next = rows
        .filter(
          (r) => r.workspaceId === ws && r.factKey === factKey && r.validFrom.getTime() > after.getTime(),
        )
        .sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime())[0];
      return next ? next.validFrom : null;
    },
    findCoveringClosedInterval: async (ws, factKey, at) => {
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

function input(statement: string, validFrom: Date, status: BrainFactStatus | undefined) {
  return {
    workspaceId: "ws",
    factKey: "gmail:preference:k1",
    statement,
    kind: "PREFERENCE" as const,
    confidence: 0.8,
    validFrom,
    breadcrumb: BREADCRUMB,
    ...(status ? { status } : {}),
  };
}

describe("supersedeFact status threading + ED-10 deference", () => {
  it("writes a PROPOSED input with status PROPOSED (threaded to insert)", async () => {
    const { rows, effects } = makeStore();
    const out = await supersedeFact(input("short replies", new Date("2026-01-01"), "PROPOSED"), effects);
    expect(out.kind).toBe("INSERTED_OPEN");
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("PROPOSED");
  });

  it("a mined PROPOSED fact DEFERS to an owner-APPROVED open row (no demote, no write)", async () => {
    const { rows, effects } = makeStore();
    // Owner-confirmed (APPROVED) version is the current open row.
    await supersedeFact(input("owner prefers formal tone", new Date("2026-01-01"), "APPROVED"), effects);
    expect(rows).toHaveLength(1);
    // A later comm re-mines the same topic as PROPOSED.
    const out = await supersedeFact(
      input("owner prefers casual tone", new Date("2026-02-01"), "PROPOSED"),
      effects,
    );
    expect(out.kind).toBe("DEFERRED_TO_APPROVED");
    // Nothing changed: the APPROVED row stays open and singular, no PROPOSED row added.
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("APPROVED");
    expect(rows[0].statement).toBe("owner prefers formal tone");
    expect(rows[0].validTo).toBeNull();
  });

  it("a PROPOSED re-mine supersedes a prior PROPOSED open row (keeps the latest proposed)", async () => {
    const { rows, effects } = makeStore();
    await supersedeFact(input("v1 proposed", new Date("2026-01-01"), "PROPOSED"), effects);
    const out = await supersedeFact(input("v2 proposed", new Date("2026-02-01"), "PROPOSED"), effects);
    expect(out.kind).toBe("SUPERSEDED");
    expect(rows).toHaveLength(2);
    const open = rows.filter((r) => r.validTo === null);
    expect(open).toHaveLength(1);
    expect(open[0].statement).toBe("v2 proposed");
    expect(open[0].status).toBe("PROPOSED");
  });

  it("an APPROVED input never defers (existing general-extractor behavior unchanged)", async () => {
    const { rows, effects } = makeStore();
    await supersedeFact(input("v1", new Date("2026-01-01"), "APPROVED"), effects);
    const out = await supersedeFact(input("v2", new Date("2026-02-01"), "APPROVED"), effects);
    expect(out.kind).toBe("SUPERSEDED");
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.validTo === null)).toHaveLength(1);
  });
});
