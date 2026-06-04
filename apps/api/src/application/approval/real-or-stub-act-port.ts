// Real-vs-stub ConnectorActPort routing (gmail-live).
//
// PROBLEM this solves: the queryable-demo seed writes a PLACEHOLDER gmail
// credential (refreshToken === 'demo-refresh-token-not-real') and arms
// COBRAIN_DEV_STUB_ACT=1, so resolveConnectorActPort() (dev-stub-act-port.ts)
// returns the DRY-RUN stub for EVERY act. That is correct for the demo, but once
// a developer connects a REAL Gmail (scripts/dev/connect-gmail.ts writes a real
// refresh token), an approve should drive a REAL send, not the stub.
//
// This module makes the choice PER ACT instead of once at boot:
//   - If the workspace has a REAL, READY gmail credential (a refresh token that
//     is not the demo placeholder), route to the LIVE connector act port
//     (createConnectorActPort) -> real Gmail send.
//   - Otherwise, if the hard-gated dev stub is enabled (isDevStubActEnabled),
//     route to the dry-run stub (no network).
//   - Otherwise, route to the live port (which will surface ACT_NOT_WIRED if no
//     account resolves). The live port is always the production default.
//
// The dev stub stays HARD-GATED FAIL-CLOSED via isDevStubActEnabled(): a real
// send in production is unaffected, and the stub can never arm outside an
// explicitly recognized dev/test env (see dev-stub-act-port.ts).
//
// The "real credential" probe is injected (hasRealGmailCredential) so the
// routing logic is unit-testable without the live vault.

import type { AppResult } from "@connectai/result";
import type { PrismaClient } from "@connectai/database";
import { readSecret } from "@connectai/vault";
import { createConnectorActPort } from "./connector-act-port.js";
import {
  createDevStubActPort,
  isDevStubActEnabled,
} from "./dev-stub-act-port.js";
import type { ActResult, ConnectorActPort } from "./resume.js";

// The placeholder refresh token the queryable-demo seed writes. A credential
// carrying exactly this value is NOT a real Google connection.
export const DEMO_PLACEHOLDER_REFRESH_TOKEN = "demo-refresh-token-not-real";

/**
 * Probe whether `workspaceId` has a REAL, READY gmail credential: a READY GMAIL
 * ProviderAccount whose vault credential parses to a refreshToken that is not
 * empty and not the demo placeholder. Best-effort: any read/parse failure (vault
 * down, malformed secret) returns false (treat as "no real cred"), so a missing
 * vault in dev falls back to the stub rather than throwing.
 */
export async function hasRealGmailCredential(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<boolean> {
  const account = await prisma.providerAccount.findFirst({
    where: {
      workspaceId,
      provider: "GMAIL",
      kind: "GMAIL_MAILBOX",
      status: "READY",
    },
    select: { credentialId: true, connection: { select: { credentialId: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (!account) return false;
  const credentialId = account.credentialId ?? account.connection?.credentialId;
  if (!credentialId) return false;

  try {
    const raw = await readSecret(`cred_${credentialId}`);
    const parsed = JSON.parse(raw) as { refreshToken?: unknown };
    const refreshToken =
      typeof parsed.refreshToken === "string" ? parsed.refreshToken : "";
    return (
      refreshToken.length > 0 &&
      refreshToken !== DEMO_PLACEHOLDER_REFRESH_TOKEN
    );
  } catch {
    return false;
  }
}

/**
 * The act-time probe seam. Production binds it to hasRealGmailCredential; tests
 * inject a canned predicate so the routing is provable without the vault.
 */
export type RealCredentialProbe = (
  workspaceId: string,
) => Promise<boolean>;

/**
 * Build a ConnectorActPort that routes per-act between the live connector port
 * and the dev stub. The decision is documented above. The two underlying ports
 * and the probe are injectable so the routing logic is unit-testable.
 */
export function createRealOrStubActPort(args: {
  livePort: ConnectorActPort;
  stubPort: ConnectorActPort;
  hasRealCredential: RealCredentialProbe;
  /** Whether the hard-gated dev stub is enabled (isDevStubActEnabled by default). */
  devStubEnabled: boolean;
}): ConnectorActPort {
  return {
    async act(input): Promise<AppResult<ActResult>> {
      const real = await args.hasRealCredential(input.workspaceId);
      // A real credential always wins: drive the live connector act (a real send),
      // even when the dev stub is armed. Only fall back to the stub when there is
      // NO real credential AND the stub is explicitly enabled.
      if (real) return args.livePort.act(input);
      if (args.devStubEnabled) return args.stubPort.act(input);
      return args.livePort.act(input);
    },
  };
}

/**
 * Boot resolver: returns a per-act real-vs-stub routing port. When the dev stub
 * is NOT enabled (the production default), this is behaviorally identical to the
 * plain live port. When the dev stub IS enabled (local dev), a real connected
 * Gmail still drives a real send; only a workspace with no real credential uses
 * the dry-run stub.
 */
export function resolveRealOrStubActPort(
  prisma: PrismaClient,
): ConnectorActPort {
  const devStubEnabled = isDevStubActEnabled();
  if (devStubEnabled) {
    console.warn(
      "[approval] COBRAIN_DEV_STUB_ACT=1: using the REAL-OR-STUB act router. " +
        "A workspace with a real connected Gmail drives a REAL send; a workspace " +
        "with only the demo placeholder credential uses the dry-run stub. " +
        "This is impossible in production.",
    );
  }
  return createRealOrStubActPort({
    livePort: createConnectorActPort(prisma),
    stubPort: createDevStubActPort(),
    hasRealCredential: (workspaceId) =>
      hasRealGmailCredential(prisma, workspaceId),
    devStubEnabled,
  });
}
