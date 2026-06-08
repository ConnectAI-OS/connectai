// RunContext + tenancy primitives for the tool bus (lifted from predecessor's
// dispatch/run-context.ts, re-pointed to connectai).
//
// Every dispatch carries an immutable RunContext: the F1 session-derived
// workspace, the initiator, and the caller's permission snapshot. The
// context is recursively deep-frozen before the envelope is built so a
// middleware cannot mutate a downstream stage's view of the caller.
//
// connectai has no predecessor `Pillar` / `ModuleKind` / per-worker scoping. The
// permission surface here is a flat, capability-style access map keyed by a
// string capability name (for example "brain.read", "action.write"); a tool
// declares the capability + minimum level it needs in its `requirements`.
// `assertSameWorkspace` is the mandatory cross-workspace boundary assertion
// (lifted verbatim) that F1's tenancy posture requires on every dispatch.

/** Who initiated the call. The owner (USER) or the autonomous brain loop. */
export const InitiatorType = {
  USER: "USER",
  LOOP: "LOOP",
} as const;
export type InitiatorType = (typeof InitiatorType)[keyof typeof InitiatorType];

/**
 * Capability access levels, numerically ordered. A tool's `requirements`
 * declares the minimum level it needs for a named capability; the caller's
 * permission snapshot is checked against it via {@link meetsAccess}.
 */
export const AccessLevel = {
  NONE: "NONE",
  READ: "READ",
  WRITE: "WRITE",
  ADMIN: "ADMIN",
} as const;
export type AccessLevel = (typeof AccessLevel)[keyof typeof AccessLevel];

const ACCESS_RANK: Record<AccessLevel, number> = {
  [AccessLevel.NONE]: 0,
  [AccessLevel.READ]: 1,
  [AccessLevel.WRITE]: 2,
  [AccessLevel.ADMIN]: 3,
};

export interface MutableRunContext {
  /** F1 session-derived workspace. Never model-settable. */
  workspaceId: string;
  initiator: {
    type: InitiatorType;
    /** Set when the initiator is the owner. */
    userId?: string;
  };
  permissions: {
    /** Per-capability access level the caller holds. */
    capabilities: Partial<Record<string, AccessLevel>>;
  };
}

type DeepReadonly<T> = T extends (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

export type RunContext = DeepReadonly<MutableRunContext>;

/**
 * Recursive deep-freeze (cycle-safe via a WeakSet). Walks every object
 * reachable through the context and freezes it in place so no dispatch stage
 * can mutate the caller's view.
 */
export function deepFreeze<T>(o: T, seen: WeakSet<object> = new WeakSet()): T {
  if (o === null || typeof o !== "object") return o;
  if (seen.has(o as object)) return o;
  if (Object.isFrozen(o)) return o;
  seen.add(o as object);
  for (const v of Object.values(o as Record<string, unknown>)) {
    deepFreeze(v, seen);
  }
  return Object.freeze(o);
}

/** Boundary helper: freeze a mutable context into a RunContext. */
export function freezeRunContext(ctx: MutableRunContext): RunContext {
  return deepFreeze(ctx) as RunContext;
}

/**
 * Mandatory cross-workspace boundary assertion (lifted from predecessor rev6 /
 * Q31). The runtime never structurally assumes ctx.workspaceId equals an
 * envelope's workspaceId: every dispatch validates equivalence here, and a
 * mismatch throws synchronously before any tenant state is touched.
 */
export class CrossWorkspaceError extends Error {
  override readonly name = "CrossWorkspaceError";
  constructor(expected: string, actual: string) {
    super(
      `cross-workspace boundary violation: expected workspaceId=${expected}, got ${actual}`,
    );
  }
}

export function assertSameWorkspace(expected: string, actual: string): void {
  if (expected !== actual) throw new CrossWorkspaceError(expected, actual);
}

/** Numeric capability gate (no string disjunctions). */
export function meetsAccess(
  permissions: RunContext["permissions"],
  capability: string,
  required: AccessLevel,
): boolean {
  const have = permissions.capabilities[capability] ?? AccessLevel.NONE;
  return ACCESS_RANK[have] >= ACCESS_RANK[required];
}
