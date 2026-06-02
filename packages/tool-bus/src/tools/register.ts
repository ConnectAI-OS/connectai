// registerAllTools: the MVP-0 boot helper.
//
// Idempotent (via registerToolIfAbsent) so a second boot / hot reload / test
// setup does not crash. Registers the 8 read-side query tools + the 2 write
// actions.

import { registerToolIfAbsent } from "../registry.js";
import { QUERY_TOOLS } from "./queries.js";
import { ACTION_TOOLS } from "./actions.js";

export function registerAllTools(): void {
  for (const meta of QUERY_TOOLS) registerToolIfAbsent(meta);
  for (const meta of ACTION_TOOLS) registerToolIfAbsent(meta);
}

/**
 * M2: register ONLY the 2 write ACTIONS. The boot path calls this (plus
 * apps/api's `registerQueryToolBodies()`) so the registered `semantic_search`
 * (etc.) is the REAL apps/api body, not the `queries.ts` `stubQueryExecute`
 * stub. Splitting the registration is the clean way to avoid registering the
 * stub query tools at all (the alternative, relying on
 * `registerToolIfAbsent` ordering, is fragile). The 2 actions are F5/F7's
 * surface, unchanged by M2. Idempotent.
 */
export function registerActionTools(): void {
  for (const meta of ACTION_TOOLS) registerToolIfAbsent(meta);
}
