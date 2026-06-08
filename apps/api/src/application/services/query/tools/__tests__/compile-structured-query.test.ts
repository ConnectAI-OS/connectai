// RED-first tests for the structured_query DSL -> SQL compiler.
//
// This compiler is the pure, security-critical core of the structured_query
// tool: the agent emits a typed spec, the server compiles it to PARAMETERIZED
// SQL over the curated read-only q_* views. The compiler must make SQL
// injection and forbidden-column access STRUCTURALLY impossible: identifiers
// come only from hardcoded allowlists, values are always bound params.
//
// No DB here; these tests assert on the produced { sql, params } / { error }.

import { describe, expect, it } from "vitest";
import {
  compileStructuredQuery,
  COLUMNS,
  JOINS,
  SOURCE_VIEW,
  type SqSpec,
} from "../compile-structured-query.js";

/** Narrowing helpers so each test reads cleanly. */
function ok(result: ReturnType<typeof compileStructuredQuery>): {
  sql: string;
  params: unknown[];
} {
  expect("error" in result).toBe(false);
  if ("error" in result) {
    throw new Error(`expected success, got error: ${result.error}`);
  }
  return result;
}

function rejected(result: ReturnType<typeof compileStructuredQuery>): string {
  expect("error" in result).toBe(true);
  if (!("error" in result)) {
    throw new Error("expected rejection, got a compiled query");
  }
  // A rejection must carry NO sql / params.
  const asRecord = result as unknown as Record<string, unknown>;
  expect(asRecord.sql).toBeUndefined();
  expect(asRecord.params).toBeUndefined();
  return result.error;
}

describe("compileStructuredQuery", () => {
  describe("aggregate count", () => {
    it("compiles a count with eq filter + timeRange from", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
        timeRange: { field: "occurredAt", from: "2026-01-01" },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(*) as "agg" FROM q_episodes WHERE "provider" = $1 AND "occurredAt" >= $2::timestamptz LIMIT 100',
      );
      expect(params).toEqual(["GMAIL", "2026-01-01"]);
    });

    it("compiles a from+to timeRange into two bound bounds", () => {
      const spec: SqSpec = {
        source: "facts",
        timeRange: { field: "ingestedAt", from: "2026-01-01", to: "2026-02-01" },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"ingestedAt" >= $1::timestamptz');
      expect(sql).toContain('"ingestedAt" <= $2::timestamptz');
      expect(params).toEqual(["2026-01-01", "2026-02-01"]);
    });
  });

  describe("groupBy + orderBy + limit ranking", () => {
    it("ranks participants by count desc, grouped by entity, limited", () => {
      const spec: SqSpec = {
        source: "participants",
        filters: [
          { field: "role", op: "eq", value: "ORIGINATOR" },
          { field: "isOwnerSide", op: "eq", value: false },
        ],
        groupBy: ["participantEntityId"],
        aggregate: { fn: "count" },
        orderBy: [{ key: "agg", dir: "desc" }],
        limit: 10,
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT "participantEntityId", count(*) as "agg" FROM q_participants ' +
          'WHERE "role" = $1::"EpisodeParticipantRole" AND "isOwnerSide" = $2 ' +
          'GROUP BY "participantEntityId" ORDER BY "agg" DESC LIMIT 10',
      );
      expect(params).toEqual(["ORIGINATOR", false]);
    });
  });

  describe("timeBucket", () => {
    it("buckets episodes by month with a count", () => {
      const spec: SqSpec = {
        source: "episodes",
        timeBucket: { field: "occurredAt", unit: "month" },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT date_trunc(\'month\', "occurredAt") as bucket, count(*) as "agg" ' +
          "FROM q_episodes GROUP BY bucket LIMIT 100",
      );
      expect(params).toEqual([]);
    });
  });

  describe("numeric aggregate guard", () => {
    it("sums a numeric column", () => {
      const spec: SqSpec = {
        source: "episodes",
        aggregate: { fn: "sum", field: "messageCount" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toBe('SELECT sum("messageCount") as "agg" FROM q_episodes LIMIT 100');
    });

    it("rejects sum over a non-numeric column", () => {
      const spec: SqSpec = {
        source: "episodes",
        aggregate: { fn: "sum", field: "provider" },
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.toLowerCase()).toContain("numeric");
    });
  });

  describe("in filter", () => {
    it("compiles an array value to = ANY($n)", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: ["GMAIL", "GCAL"] }],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(*) as "agg" FROM q_episodes WHERE "provider" = ANY($1) LIMIT 100',
      );
      expect(params).toEqual([["GMAIL", "GCAL"]]);
    });

    it("rejects an in filter with a scalar value", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: "GMAIL" }],
        aggregate: { fn: "count" },
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.toLowerCase()).toContain("array");
    });

    it("rejects an in filter with an empty array", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: [] }],
        aggregate: { fn: "count" },
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.toLowerCase()).toContain("array");
    });

    it("rejects an in filter whose element is an object", () => {
      const spec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: [{ a: 1 }] }],
        aggregate: { fn: "count" },
      } as unknown as SqSpec;
      const err = rejected(compileStructuredQuery(spec));
      expect(err.length).toBeGreaterThan(0);
    });

    it("rejects an in filter whose element is a nested array", () => {
      const spec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: [["x"]] }],
        aggregate: { fn: "count" },
      } as unknown as SqSpec;
      const err = rejected(compileStructuredQuery(spec));
      expect(err.length).toBeGreaterThan(0);
    });

    it("accepts an in filter of strings as = ANY($1)", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: ["GMAIL", "CALENDAR"] }],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(*) as "agg" FROM q_episodes WHERE "provider" = ANY($1) LIMIT 100',
      );
      expect(params).toEqual([["GMAIL", "CALENDAR"]]);
    });

    it("casts an in filter on a DATE column to = ANY($n::timestamptz[])", () => {
      // Regression: a date column (occurredAt) IN a list must bind the array as
      // timestamptz[] (else Postgres gets text[] and throws -> silent decline).
      const spec: SqSpec = {
        source: "episodes",
        filters: [
          { field: "occurredAt", op: "in", value: ["2026-01-01", "2026-02-01"] },
        ],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"occurredAt" = ANY($1::timestamptz[])');
      // The string-array param is pushed unchanged; the cast lives in SQL.
      expect(params).toEqual([["2026-01-01", "2026-02-01"]]);
    });

    it("does NOT cast an in filter on a TEXT column (provider stays = ANY($1))", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "in", value: ["GMAIL", "GCAL"] }],
        aggregate: { fn: "count" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"provider" = ANY($1)');
      expect(sql).not.toContain("::timestamptz[]");
    });
  });

  describe("orderBy under an aggregate", () => {
    it("rejects ordering by a non-grouped allowlisted column", () => {
      const spec: SqSpec = {
        source: "episodes",
        groupBy: ["provider"],
        aggregate: { fn: "count" },
        orderBy: [{ key: "kind", dir: "asc" }],
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.length).toBeGreaterThan(0);
    });

    it("accepts ordering by a grouped column", () => {
      const spec: SqSpec = {
        source: "episodes",
        groupBy: ["provider"],
        aggregate: { fn: "count" },
        orderBy: [{ key: "provider", dir: "asc" }],
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('GROUP BY "provider"');
      expect(sql).toContain('ORDER BY "provider" ASC');
    });

    it("accepts ordering by the aggregate alias", () => {
      const spec: SqSpec = {
        source: "episodes",
        groupBy: ["provider"],
        aggregate: { fn: "count" },
        orderBy: [{ key: "agg", dir: "desc" }],
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('ORDER BY "agg" DESC');
    });

    it("accepts ordering by the time bucket", () => {
      const spec: SqSpec = {
        source: "episodes",
        timeBucket: { field: "occurredAt", unit: "month" },
        aggregate: { fn: "count" },
        orderBy: [{ key: "bucket", dir: "asc" }],
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain("GROUP BY bucket");
      expect(sql).toContain("ORDER BY bucket ASC");
    });
  });

  describe("non-aggregate projection", () => {
    it("selects the full allowlisted column list (never *)", () => {
      const spec: SqSpec = {
        source: "entities",
        filters: [{ field: "kind", op: "eq", value: "PERSON" }],
        limit: 5,
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT "workspaceId", "id", "entityKey", "kind", "status", "createdAt" ' +
          'FROM q_entities WHERE "kind" = $1::"DerivedEntityKind" LIMIT 5',
      );
      expect(sql).not.toContain("*");
      expect(params).toEqual(["PERSON"]);
    });
  });

  describe("comparison operators", () => {
    it("maps gte over a numeric column to >=", () => {
      const spec: SqSpec = {
        source: "facts",
        filters: [{ field: "confidence", op: "gte", value: 0.8 }],
        limit: 3,
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"confidence" >= $1');
      expect(params).toEqual([0.8]);
    });

    it("rejects gt with a non-number, non-date value", () => {
      const spec: SqSpec = {
        source: "facts",
        filters: [{ field: "confidence", op: "gt", value: true }],
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.length).toBeGreaterThan(0);
    });

    it("casts a comparison on a DATE column to ::timestamptz", () => {
      const spec: SqSpec = {
        source: "facts",
        filters: [{ field: "ingestedAt", op: "gte", value: "2026-01-01" }],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"ingestedAt" >= $1::timestamptz');
      // The param is pushed unchanged (a string); the cast lives in SQL.
      expect(params).toEqual(["2026-01-01"]);
    });

    it("does NOT cast an eq on a TEXT column even with a date-shaped value", () => {
      // The regression: a date-shaped value on a TEXT column must stay text=text
      // (`$1`, no `::timestamptz`), else Postgres throws
      // `operator does not exist: text = timestamptz`.
      const spec: SqSpec = {
        source: "facts",
        filters: [{ field: "factKey", op: "eq", value: "2026-01-01" }],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(*) as "agg" FROM q_facts WHERE "factKey" = $1 LIMIT 100',
      );
      expect(sql).not.toContain("::timestamptz");
      expect(params).toEqual(["2026-01-01"]);
    });
  });

  describe("enum-column casting", () => {
    it("casts an eq on participants.role to ::\"EpisodeParticipantRole\"", () => {
      // Regression: a Postgres ENUM column needs `$n::\"EnumType\"`, else the
      // text bind param throws `operator does not exist: <enum> = text` and the
      // real query (role=ORIGINATOR, \"who emails me most\") silently declines.
      const spec: SqSpec = {
        source: "participants",
        filters: [{ field: "role", op: "eq", value: "ORIGINATOR" }],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"role" = $1::"EpisodeParticipantRole"');
      // The param is pushed unchanged (a string); the cast lives in SQL.
      expect(params).toEqual(["ORIGINATOR"]);
    });

    it("qualifies the enum cast l. when joined", () => {
      const spec: SqSpec = {
        source: "participants",
        filters: [{ field: "role", op: "eq", value: "ORIGINATOR" }],
        join: { on: "participants_also_in" },
        aggregate: { fn: "count" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('l."role" = $1::"EpisodeParticipantRole"');
    });

    it("casts an in filter on episodes.kind to = ANY($n::\"EpisodeKind\"[])", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [
          { field: "kind", op: "in", value: ["EMAIL_THREAD", "CALENDAR_EVENT"] },
        ],
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"kind" = ANY($1::"EpisodeKind"[])');
      expect(params).toEqual([["EMAIL_THREAD", "CALENDAR_EVENT"]]);
    });

    it("casts a RIGHT-side enum filter on episodes.kind (r. qualified)", () => {
      const spec: SqSpec = {
        source: "participants",
        join: {
          on: "participant_episode",
          filters: [{ field: "kind", op: "eq", value: "EMAIL_THREAD" }],
        },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('r."kind" = $1::"EpisodeKind"');
      expect(params).toEqual(["EMAIL_THREAD"]);
    });

    it("casts a RIGHT-side enum IN filter on episodes.kind to = ANY($n::\"EpisodeKind\"[]) (r. qualified)", () => {
      // The right-source `in` -> ANY enum-cast branch (mirror of the left-source
      // one): a right-side join.filter `in` on an ENUM column must emit the
      // array enum cast, r. qualified, else Postgres throws
      // `operator does not exist: <enum> = text[]` and the query silently declines.
      const spec: SqSpec = {
        source: "participants",
        join: {
          on: "participant_episode",
          filters: [
            { field: "kind", op: "in", value: ["EMAIL_THREAD", "CALENDAR_EVENT"] },
          ],
        },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('r."kind" = ANY($1::"EpisodeKind"[])');
      expect(params).toEqual([["EMAIL_THREAD", "CALENDAR_EVENT"]]);
    });

    it("does NOT cast a TEXT column (provider) even though kind is an enum", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
        aggregate: { fn: "count" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"provider" = $1');
      expect(sql).not.toContain('::"');
    });

    it("does NOT cast a TEXT column (insights.insightType is String, not an enum)", () => {
      const spec: SqSpec = {
        source: "insights",
        filters: [{ field: "insightType", op: "eq", value: "RELATIONSHIP" }],
        limit: 5,
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"insightType" = $1');
      expect(sql).not.toContain('::"');
    });

    it("keeps the date cast (a date col is never treated as an enum col)", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "occurredAt", op: "gte", value: "2026-01-01" }],
        aggregate: { fn: "count" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('"occurredAt" >= $1::timestamptz');
      expect(sql).not.toContain('::"');
    });
  });

  describe("REJECTION: security", () => {
    it("rejects an unknown source and leaks no view name", () => {
      const spec = { source: "users", aggregate: { fn: "count" } } as unknown as SqSpec;
      const err = rejected(compileStructuredQuery(spec));
      expect(err.toLowerCase()).toContain("source");
    });

    it("rejects an injection-shaped filter field; no string reaches sql", () => {
      const evil = "id; drop table";
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: evil, op: "eq", value: "x" }],
        aggregate: { fn: "count" },
      };
      const result = compileStructuredQuery(spec);
      const err = rejected(result);
      expect(err.length).toBeGreaterThan(0);
      // The model string must never appear verbatim anywhere (no sql exists, but assert anyway).
      expect(JSON.stringify(result)).not.toContain("drop table");
    });

    it("rejects a forbidden-column groupBy (passwordHash)", () => {
      const spec: SqSpec = {
        source: "facts",
        groupBy: ["passwordHash"],
        aggregate: { fn: "count" },
      };
      rejected(compileStructuredQuery(spec));
    });

    it("rejects a paren-comment injection in orderBy", () => {
      const spec: SqSpec = {
        source: "episodes",
        filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
        aggregate: { fn: "count" },
        orderBy: [{ key: "workspaceId)--", dir: "asc" }],
      };
      const result = compileStructuredQuery(spec);
      rejected(result);
      expect(JSON.stringify(result)).not.toContain(")--");
    });

    it("rejects a timeRange field that is not a date column", () => {
      const spec: SqSpec = {
        source: "facts",
        timeRange: { field: "statement", from: "2026-01-01" },
        aggregate: { fn: "count" },
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.toLowerCase()).toContain("date");
    });

    it("rejects a column that exists but is not a date for timeBucket", () => {
      const spec: SqSpec = {
        source: "facts",
        timeBucket: { field: "statement", unit: "day" },
        aggregate: { fn: "count" },
      };
      rejected(compileStructuredQuery(spec));
    });

    it("rejects groupBy without an aggregate", () => {
      const spec: SqSpec = {
        source: "episodes",
        groupBy: ["provider"],
      };
      const err = rejected(compileStructuredQuery(spec));
      expect(err.toLowerCase()).toContain("aggregate");
    });

    it("rejects timeBucket without an aggregate", () => {
      const spec: SqSpec = {
        source: "episodes",
        timeBucket: { field: "occurredAt", unit: "day" },
      };
      rejected(compileStructuredQuery(spec));
    });
  });

  describe("limit clamping", () => {
    it("clamps an oversized limit to 500", () => {
      const spec: SqSpec = {
        source: "episodes",
        limit: 99999,
        aggregate: { fn: "count" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql.endsWith("LIMIT 500")).toBe(true);
    });

    it("defaults to LIMIT 100 when no limit is given", () => {
      const spec: SqSpec = { source: "episodes", aggregate: { fn: "count" } };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql.endsWith("LIMIT 100")).toBe(true);
    });

    it("rejects a non-integer limit", () => {
      const spec: SqSpec = {
        source: "episodes",
        limit: 10.5,
        aggregate: { fn: "count" },
      };
      rejected(compileStructuredQuery(spec));
    });
  });

  describe("groupBy must cover non-aggregate selected columns", () => {
    it("emits GROUP BY for every grouped column plus the bucket", () => {
      const spec: SqSpec = {
        source: "episodes",
        groupBy: ["provider"],
        timeBucket: { field: "occurredAt", unit: "week" },
        aggregate: { fn: "count" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toContain(
        'SELECT "provider", date_trunc(\'week\', "occurredAt") as bucket, count(*) as "agg"',
      );
      expect(sql).toContain('GROUP BY "provider", bucket');
    });
  });

  // -------------------------------------------------------------------------
  // Pre-modeled cross-source JOINs (ED-18). When spec.join is PRESENT the
  // source view is aliased `l`, the right view `r`; left columns emit `l."col"`,
  // right-filter columns `r."col"`. The join keys are NEVER model text: the
  // compiler picks the right view + join columns from the JOINS constant by the
  // relationship NAME the model supplies. When spec.join is ABSENT behavior is
  // unchanged (no alias), which every existing test above asserts.
  // -------------------------------------------------------------------------
  describe("pre-modeled cross-source joins", () => {
    it("compiles a participants_also_in distinct-count join (cross-source)", () => {
      // "people who are GMAIL originators (not me) AND also appear in calendar"
      const spec: SqSpec = {
        source: "participants",
        filters: [
          { field: "provider", op: "eq", value: "GMAIL" },
          { field: "role", op: "eq", value: "ORIGINATOR" },
          { field: "isOwnerSide", op: "eq", value: false },
        ],
        join: {
          on: "participants_also_in",
          filters: [{ field: "provider", op: "eq", value: "GOOGLE_CALENDAR" }],
        },
        aggregate: { fn: "count", distinct: true, field: "participantHandle" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(DISTINCT l."participantHandle") as "agg" ' +
          "FROM q_participants l " +
          'JOIN q_participants r ON l."participantHandle" = r."participantHandle" ' +
          'WHERE l."provider" = $1 AND l."role" = $2::"EpisodeParticipantRole" AND l."isOwnerSide" = $3 ' +
          'AND r."provider" = $4 LIMIT 100',
      );
      // Left filters bound first ($1..$3), then the right filter ($4).
      expect(params).toEqual(["GMAIL", "ORIGINATOR", false, "GOOGLE_CALENDAR"]);
    });

    it("compiles a participant_episode join with a right filter on episodes.kind", () => {
      const spec: SqSpec = {
        source: "participants",
        filters: [{ field: "role", op: "eq", value: "ORIGINATOR" }],
        join: {
          on: "participant_episode",
          filters: [{ field: "kind", op: "eq", value: "EMAIL_THREAD" }],
        },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(*) as "agg" ' +
          "FROM q_participants l " +
          'JOIN q_episodes r ON l."episodeId" = r."id" ' +
          'WHERE l."role" = $1::"EpisodeParticipantRole" AND r."kind" = $2::"EpisodeKind" LIMIT 100',
      );
      expect(params).toEqual(["ORIGINATOR", "EMAIL_THREAD"]);
    });

    it("qualifies groupBy + orderBy + timeRange on the left (l.) under a join", () => {
      const spec: SqSpec = {
        source: "participants",
        filters: [{ field: "role", op: "eq", value: "ORIGINATOR" }],
        timeRange: { field: "occurredAt", from: "2026-01-01" },
        groupBy: ["participantEntityId"],
        join: { on: "participants_also_in" },
        aggregate: { fn: "count" },
        orderBy: [{ key: "agg", dir: "desc" }],
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT l."participantEntityId", count(*) as "agg" ' +
          "FROM q_participants l " +
          'JOIN q_participants r ON l."participantHandle" = r."participantHandle" ' +
          'WHERE l."role" = $1::"EpisodeParticipantRole" AND l."occurredAt" >= $2::timestamptz ' +
          'GROUP BY l."participantEntityId" ORDER BY "agg" DESC LIMIT 100',
      );
      expect(params).toEqual(["ORIGINATOR", "2026-01-01"]);
    });

    it("casts a right-side DATE filter via isDateColumn on the RIGHT source", () => {
      const spec: SqSpec = {
        source: "participants",
        join: {
          on: "participant_episode",
          filters: [{ field: "occurredAt", op: "gte", value: "2026-01-01" }],
        },
        aggregate: { fn: "count" },
      };
      const { sql, params } = ok(compileStructuredQuery(spec));
      expect(sql).toContain('r."occurredAt" >= $1::timestamptz');
      expect(params).toEqual(["2026-01-01"]);
    });

    describe("join REJECTION: security", () => {
      it("rejects a join.on that is not in the JOINS constant", () => {
        const spec = {
          source: "participants",
          join: { on: "evil_join" },
          aggregate: { fn: "count" },
        } as unknown as SqSpec;
        const result = compileStructuredQuery(spec);
        const err = rejected(result);
        expect(err.length).toBeGreaterThan(0);
        expect(JSON.stringify(result)).not.toContain("evil_join");
      });

      it("rejects a join whose left side != spec.source", () => {
        // participants_also_in has left=participants; using it from `facts` is a mismatch.
        const spec: SqSpec = {
          source: "facts",
          join: { on: "participants_also_in" },
          aggregate: { fn: "count" },
        };
        const err = rejected(compileStructuredQuery(spec));
        expect(err.toLowerCase()).toContain("join");
      });

      it("rejects a right-filter field not in the RIGHT source allowlist", () => {
        // participant_episode's right source is episodes; `participantHandle` is
        // a participants column, NOT an episodes column.
        const spec: SqSpec = {
          source: "participants",
          join: {
            on: "participant_episode",
            filters: [{ field: "participantHandle", op: "eq", value: "x" }],
          },
          aggregate: { fn: "count" },
        };
        const result = compileStructuredQuery(spec);
        const err = rejected(result);
        expect(err.length).toBeGreaterThan(0);
      });

      it("rejects an injection-shaped right-filter field; no string reaches sql", () => {
        const evil = "id; drop table";
        const spec: SqSpec = {
          source: "participants",
          join: {
            on: "participant_episode",
            filters: [{ field: evil, op: "eq", value: "x" }],
          },
          aggregate: { fn: "count" },
        };
        const result = compileStructuredQuery(spec);
        rejected(result);
        expect(JSON.stringify(result)).not.toContain("drop table");
      });

      it("rejects a distinct count WITHOUT an aggregate.field", () => {
        const spec = {
          source: "participants",
          join: { on: "participants_also_in" },
          aggregate: { fn: "count", distinct: true },
        } as unknown as SqSpec;
        const err = rejected(compileStructuredQuery(spec));
        expect(err.length).toBeGreaterThan(0);
      });

      it("rejects distinct on a NON-count aggregate", () => {
        const spec = {
          source: "episodes",
          aggregate: { fn: "sum", field: "messageCount", distinct: true },
        } as unknown as SqSpec;
        const err = rejected(compileStructuredQuery(spec));
        expect(err.length).toBeGreaterThan(0);
      });

      it("rejects a distinct count whose field is not in the LEFT allowlist", () => {
        const spec = {
          source: "participants",
          join: { on: "participants_also_in" },
          aggregate: { fn: "count", distinct: true, field: "not_a_real_column" },
        } as unknown as SqSpec;
        const result = compileStructuredQuery(spec);
        const err = rejected(result);
        expect(err.length).toBeGreaterThan(0);
        expect(JSON.stringify(result)).not.toContain("not_a_real_column");
      });
    });

    it("distinct count WITHOUT a join still qualifies nothing (single-source, unchanged shape)", () => {
      // distinct is independent of join; a single-source distinct count emits an
      // UNqualified count(DISTINCT "col") (no l/r alias), preserving the no-join shape.
      const spec: SqSpec = {
        source: "participants",
        aggregate: { fn: "count", distinct: true, field: "participantHandle" },
      };
      const { sql } = ok(compileStructuredQuery(spec));
      expect(sql).toBe(
        'SELECT count(DISTINCT "participantHandle") as "agg" FROM q_participants LIMIT 100',
      );
    });
  });

  // -------------------------------------------------------------------------
  // STRUCTURAL JOINS invariant. The join keys (participantHandle, episodeId, id,
  // derivedEntityId) are emitted into the ON clause DIRECTLY from JOINS, without
  // passing through resolveColumn, so nothing in the compile path mechanically
  // enforces they stay inside the COLUMNS allowlist. This block makes the
  // documented invariant load-bearing: for every JOINS entry, left/right must be
  // valid SqSource keys (present in both COLUMNS and SOURCE_VIEW), and leftCol /
  // rightCol must each be members of COLUMNS[left] / COLUMNS[right]. A future
  // JOINS edit referencing a renamed, typo'd, or forbidden column fails CI here.
  // -------------------------------------------------------------------------
  describe("structural JOINS invariant (leftCol/rightCol stay in the allowlist)", () => {
    for (const [key, join] of Object.entries(JOINS)) {
      describe(`JOINS["${key}"]`, () => {
        it("names left/right SOURCES that exist in COLUMNS and SOURCE_VIEW", () => {
          expect(Object.prototype.hasOwnProperty.call(COLUMNS, join.left)).toBe(
            true,
          );
          expect(
            Object.prototype.hasOwnProperty.call(SOURCE_VIEW, join.left),
          ).toBe(true);
          expect(Object.prototype.hasOwnProperty.call(COLUMNS, join.right)).toBe(
            true,
          );
          expect(
            Object.prototype.hasOwnProperty.call(SOURCE_VIEW, join.right),
          ).toBe(true);
        });

        it("leftCol is a member of COLUMNS[left]", () => {
          expect(COLUMNS[join.left]).toContain(join.leftCol);
        });

        it("rightCol is a member of COLUMNS[right]", () => {
          expect(COLUMNS[join.right]).toContain(join.rightCol);
        });
      });
    }

    it("would FAIL if a JOINS column were not in COLUMNS (negative control)", () => {
      // Proves the invariant is load-bearing: a column NOT in the right source's
      // allowlist must trip the same assertion the per-entry tests use, so a
      // typo'd / renamed / forbidden JOINS column cannot pass silently.
      const forbidden = { left: "participants", right: "episodes", rightCol: "passwordHash" } as const;
      expect(COLUMNS[forbidden.right]).not.toContain(forbidden.rightCol);
      expect(() => {
        expect(COLUMNS[forbidden.right]).toContain(forbidden.rightCol);
      }).toThrow();
    });
  });

  // S3 leak-safety invariant: the router feeds compiled.error back to the builder model
  // (retryFeedback). That is only safe because every compiler error is a STATIC schema string
  // (the sole interpolation is f.op, an operator enum), and NEVER echoes an owner filter VALUE.
  // This guard pins that invariant: a sensitive value placed in a spec that fails to compile must
  // not appear in the error text.
  describe("compile errors never echo an owner filter value (S3 retryFeedback leak-safety)", () => {
    const SECRET = "super-secret-owner-value-9f3a2b";
    const failingSpecs: SqSpec[] = [
      // field not in the allowlist
      { source: "episodes", filters: [{ field: "not_a_field", op: "eq", value: SECRET }] },
      // bad timeRange date value
      { source: "episodes", timeRange: { field: "occurredAt", from: SECRET } },
      // orderBy key not in the allowlist (value carried alongside)
      {
        source: "episodes",
        filters: [{ field: "provider", op: "eq", value: SECRET }],
        orderBy: [{ key: SECRET, dir: "asc" }],
      },
      // aggregate field not in the allowlist
      { source: "episodes", aggregate: { fn: "sum", field: SECRET } },
    ];
    for (const [i, spec] of failingSpecs.entries()) {
      it(`failing spec #${i} rejects without echoing the value`, () => {
        const error = rejected(compileStructuredQuery(spec));
        expect(error).not.toContain(SECRET);
      });
    }
  });
});
