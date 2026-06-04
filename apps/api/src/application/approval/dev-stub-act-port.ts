// Dev-stub ConnectorActPort selector (stage/queryable-demo).
//
// The live ConnectorActPort (connector-act-port.ts) dials the real Gmail /
// Calendar API through a connected provider account. The demo has NO real Google
// account (the seeded credential is a dummy refresh token), so the live act
// would fail at the provider call. To let the approve -> EXECUTED -> ledger e2e
// path complete WITHOUT a real send, this module provides a DEV-STUB act port
// that returns SUCCESS with a fake external entity id and performs NO network
// call.
//
// HARD-GATED (fail-closed): the stub is used ONLY when BOTH:
//   - isNonProdEnv() (NODE_ENV is EXACTLY 'development' or 'test'), AND
//   - COBRAIN_DEV_STUB_ACT === '1' (explicit opt-in).
// In production, in any unknown/unset NODE_ENV, or without the explicit flag,
// the LIVE act port is always used. This makes a silent no-op send impossible
// in production.
//
// DOCUMENTED: when the stub runs, the action is NOT really performed. The ledger
// row is real and hash-chained (the redaction + append path is fully exercised),
// but outcomeDetail carries a synthetic externalEntityId prefixed `dev-stub-` so
// it is obvious the send was a dry run.

import { ok, type AppResult } from "@connectai/result";
import type { PrismaClient } from "@connectai/database";
import { createConnectorActPort } from "./connector-act-port.js";
import { isNonProdEnv } from "../../lib/env-mode.js";
import type { ActResult, ConnectorActPort } from "./resume.js";

/**
 * True iff the hard-gated dev-stub act path is enabled. Fail-closed: isNonProdEnv()
 * is true ONLY when NODE_ENV is exactly 'development'/'test'; any other value
 * (undefined, '', 'production', 'staging', typos) is treated as production and the
 * stub stays off. buildServer additionally THROWS at boot if COBRAIN_DEV_STUB_ACT
 * is set outside a dev environment, so this backdoor env can never silently ship.
 */
export function isDevStubActEnabled(): boolean {
  return isNonProdEnv() && process.env["COBRAIN_DEV_STUB_ACT"] === "1";
}

/**
 * A dry-run ConnectorActPort: returns SUCCESS without any network call. Used in
 * local dev so the approval -> ledger path completes with no real Google
 * account. NEVER reachable in production (see isDevStubActEnabled).
 */
export function createDevStubActPort(): ConnectorActPort {
  return {
    async act(input): Promise<AppResult<ActResult>> {
      const externalEntityId = `dev-stub-${input.actionType}-${Date.now()}`;
      return ok({
        outcome: "SUCCESS",
        externalEntityId,
      });
    },
  };
}

/**
 * Resolve the ConnectorActPort for boot: the hard-gated dev stub in local dev
 * (when explicitly opted in), otherwise the live connector act port.
 */
export function resolveConnectorActPort(
  prisma: PrismaClient,
): ConnectorActPort {
  if (isDevStubActEnabled()) {
    console.warn(
      "[approval] COBRAIN_DEV_STUB_ACT=1: using the DEV-STUB act port (no real sends). " +
        "This is impossible in production.",
    );
    return createDevStubActPort();
  }
  return createConnectorActPort(prisma);
}
