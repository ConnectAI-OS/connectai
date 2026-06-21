// The MCP-edge timezone layer.
//
// Time-relevant MCP tools (search, whats_changed, structured_query) accept two
// OPTIONAL model-facing params: `timezone` (an IANA name) and `as_of_local` (the
// caller's current local instant as an offset-bearing ISO string). They exist only
// to (a) localize displayed timestamps and (b) anchor relative-date DEFAULTS to the
// caller's local "now". They are stripped at the MCP edge before the tool-bus
// dispatch, so the bus schemas (the SR-1 forbidden-field / drift-locked shapes) never
// see a clock field.
//
// SECURITY INVARIANT: this layer NEVER replaces the server-bound clock. ctx.now and
// ctx.actor stay server-true (freshness, entitlement, audit, and any security logic
// read ctx.now). `effectiveNow` here is a SEPARATE display/anchor clock, and the only
// capability it grants is a default the caller could equally have passed explicitly
// (dateFrom / since / until). No em dashes (CLAUDE.md).

import { z } from "zod";

/** The MCP-edge time params, spread into a time-relevant tool's registered schema. */
export const timeContextSchema = {
  timezone: z
    .string()
    .optional()
    .describe(
      "Your IANA timezone (e.g. America/New_York). Localizes the timestamps in the " +
        "result and anchors relative-date defaults to your local time. Omit to use UTC.",
    ),
  as_of_local: z
    .string()
    .optional()
    .describe(
      "Your current local datetime as an offset-bearing ISO-8601 string " +
        "(e.g. 2026-06-19T09:00:00-04:00). Anchors relative-date defaults (recent / " +
        "lookback) to your local now. Omit to use the server clock (UTC).",
    ),
} as const;

/** The resolved, validated time context threaded through a time-relevant tool. */
export interface TimeContext {
  /** A validated IANA timezone, or undefined (UTC display). */
  timezone?: string;
  /** The anchor clock: from as_of_local when valid, else the server clock. */
  effectiveNow: Date;
}

/** True when `tz` is a resolvable IANA timezone (Intl does not throw). */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** as_of_local must carry a UTC offset: a trailing Z or a +/-HH:MM (or +/-HHMM). */
const OFFSET_BEARING = /(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Resolve the model-supplied time params against the server clock. An invalid
 * timezone or as_of_local is dropped (never throws): the result then falls back to
 * UTC display and the server clock, byte-identical to the no-params behavior.
 */
export function resolveTimeContext(
  args: { timezone?: unknown; as_of_local?: unknown },
  serverNow: Date,
): TimeContext {
  let timezone: string | undefined;
  if (typeof args.timezone === "string" && isValidTimeZone(args.timezone)) {
    timezone = args.timezone;
  }
  let effectiveNow = serverNow;
  // as_of_local is contractually offset-bearing (a Z suffix or a +/-HH:MM offset). An
  // offset-less string is an ambiguous instant, so reject it and fall back to the server
  // clock rather than anchoring to the wrong moment (keeps the UTC fallback honest).
  if (typeof args.as_of_local === "string" && OFFSET_BEARING.test(args.as_of_local)) {
    const d = new Date(args.as_of_local);
    if (!Number.isNaN(d.getTime())) effectiveNow = d;
  }
  return { ...(timezone ? { timezone } : {}), effectiveNow };
}

/**
 * Remove the MCP-edge time params from an args object before the tool-bus dispatch, so
 * the bus tool never sees a clock field (SR-1 forbidden-field / drift-lock guards stay
 * valid). Returns a new object; the original (used by the audit redactor) is untouched.
 */
export function stripTimeParams(args: Record<string, unknown>): Record<string, unknown> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructure-to-omit
  const { timezone: _tz, as_of_local: _asOf, ...rest } = args;
  return rest;
}

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/** The LOCAL calendar date (YYYY-MM-DD) of an instant in `tz`, else the UTC date. */
export function localDate(value: string | Date, tz?: string): string {
  const d = toDate(value);
  if (Number.isNaN(d.getTime())) return typeof value === "string" ? value.slice(0, 10) : "";
  if (!tz) return d.toISOString().slice(0, 10);
  // en-CA renders YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * A localized display string ("YYYY-MM-DD HH:mm ZZZ") for an instant in `tz`, or the
 * UTC ISO string passed through when no tz is supplied. This is a DISPLAY value shown
 * alongside the UTC ISO, never a replacement for it.
 */
export function localizeIso(value: string | Date, tz?: string): string {
  const d = toDate(value);
  if (Number.isNaN(d.getTime())) return typeof value === "string" ? value : "";
  if (!tz) return d.toISOString();
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    // hourCycle h23 (00-23): hour12:false renders midnight as "24" on some ICU builds.
    hourCycle: "h23",
    timeZoneName: "short",
  }).formatToParts(d);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
}
