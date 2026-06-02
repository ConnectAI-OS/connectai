// registerAllTools — the MVP-0 boot helper.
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
