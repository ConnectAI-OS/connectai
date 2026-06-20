// Disconnect a source (M8-3, UI/agent parity). The SINGLE shared service the
// DELETE /connections/:provider route AND the disconnect_source tool-bus path
// both call, so there is no UI-only disconnect (PLAN.md section 2 parity).
//
// WHAT DISCONNECT DOES (the default, documented decision = KEEP the brain):
//   1. best-effort revoke the refresh token at Google (degrade honestly: a
//      failed / unreachable revoke is logged as a soft warning and does NOT
//      block the disconnect, since step 2 removes our copy regardless). This
//      runs FIRST because it needs the refresh token, which lives in the vault;
//   2. DROP the vault credential (cred_<id> secret + the Credential row).
//      MANDATORY (privacy, .claude/rules/database.md section 5): a disconnect
//      MUST NOT leave an orphaned OAuth token in the vault. ORDER MATTERS: the
//      vault secret is deleted FIRST, then (only if every secret deletion
//      succeeded) the Credential row deletes + the NOT_CONNECTED status flip
//      commit together in a SINGLE transaction. Deleting the vault secret before
//      the DB row means a later DB failure leaves at worst a dangling row
//      pointer (harmless, retriable), NEVER an orphaned live token;
//   3. flip ProviderConnection + ProviderAccount(s) + the brain Connection to
//      NOT_CONNECTED and detach the credential pointer (credentialId -> null),
//      inside the same transaction as the Credential row deletes so the status
//      flip does NOT commit unless the row deletes commit. The brain row is kept
//      but marked NOT_CONNECTED so sync.tick no longer schedules ingestion;
//   4. KEEP the derived brain (the brain Connection + its facts / chunks /
//      episodes). The durable knowledge is derived-only and breadcrumb-grounded
//      (database.md sections 2, 3, 6); a "remove and forget" purge is a separate,
//      explicit future action, not part of disconnect.
//
// PARTIAL-FAILURE SEMANTICS (privacy-binding): if ANY vault deleteSecret throws
// (or a Credential row delete throws), disconnect does NOT flip the connection to
// NOT_CONNECTED and does NOT return success. It returns CREDENTIAL_DROP_INCOMPLETE
// (statusHint 502) so the orphaned state is VISIBLE and the caller/agent can
// retry, never silently reported as "disconnected" while a live token survives.
//
// The brain Connection row is intentionally KEPT but flipped to NOT_CONNECTED:
// this stops future ingestion while preserving previously derived rows for a
// future purge/forget action. Reconnect paths set the same row back to READY.
//
// TENANCY (SR-1 / SR-2): the workspaceId is the session-bound tenant (never an
// argument); every read/write carries it explicitly and runs under
// runWithWorkspace so the $extends backstop sees the context. A workspace can
// only disconnect ITS OWN connection: a provider with no ProviderConnection in
// the active workspace returns CONNECTION_NOT_FOUND (a cross-workspace attempt
// finds nothing in scope and is denied).
//
// PRIVACY: no body / address / token is read or logged. The vault refresh token
// is read transiently ONLY to hand to the revoke call, never logged, never
// returned.
//
// No em dashes (CLAUDE.md).

import { ok, err, type AppResult } from "@connectai/result";
import {
  ConnectionStatus as DbConnectionStatus,
  type ExternalProvider,
  type PrismaClient,
  runWithWorkspace,
} from "@connectai/database";
import { readSecret, deleteSecret } from "@connectai/vault";
import { revokeGoogleToken, revokeZoomToken, revokeHubSpotToken } from "@connectai/connections";

const CONNECTOR_KEY_BY_PROVIDER: Partial<Record<string, string>> = {
  GMAIL: "gmail",
  GOOGLE_CALENDAR: "google_calendar",
  GRANOLA: "granola",
  SLACK: "slack",
  NOTION: "notion",
  CALENDLY: "calendly",
  LINEAR: "linear",
  GITHUB: "github",
  INTERCOM: "intercom",
  QUICKBOOKS_ONLINE: "quickbooks_online",
  JIRA: "jira",
  ZOOM: "zoom",
  STRIPE: "stripe",
  ATTIO: "attio",
  HUBSPOT: "hubspot",
  DISCORD: "discord",
  MICROSOFT_365: "microsoft_365",
  PAPERCLIP: "paperclip",
};

export function connectorKeyForDisconnectProvider(provider: string): string | undefined {
  return CONNECTOR_KEY_BY_PROVIDER[provider];
}

export interface DisconnectResult {
  readonly provider: ExternalProvider;
  /** The lifecycle status after disconnect (always NOT_CONNECTED on success). */
  readonly status: "NOT_CONNECTED";
  /** True when a vault credential was dropped (false when there was none to drop). */
  readonly credentialDropped: boolean;
  /** True when Google acknowledged the token revoke (best-effort; false on a soft failure). */
  readonly tokenRevoked: boolean;
  /** True (default): the derived brain was kept. */
  readonly brainKept: true;
}

/**
 * Disconnect `provider` for the (session-bound) workspace. Idempotent-ish: a
 * second disconnect of an already-NOT_CONNECTED provider still succeeds (it
 * re-asserts NOT_CONNECTED and finds no credential to drop). Returns
 * CONNECTION_NOT_FOUND when the workspace has no ProviderConnection for the
 * provider (also the cross-workspace denial path).
 */
export async function disconnectProvider(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    provider: ExternalProvider;
    onWarn?: (message: string) => void;
    /**
     * The vault secret-drop function. Defaults to the real `deleteSecret`. A
     * test injects a throwing stub here to exercise the partial-failure path
     * (a failed secret drop must NOT report a false "disconnected").
     */
    deleteSecretFn?: (key: string) => Promise<void>;
  },
): Promise<AppResult<DisconnectResult>> {
  const { workspaceId, provider } = args;
  const onWarn = args.onWarn ?? (() => {});
  const dropSecret = args.deleteSecretFn ?? deleteSecret;

  // Resolve the workspace's ProviderConnection for this provider. A cross-
  // workspace attempt resolves to nothing in scope -> CONNECTION_NOT_FOUND.
  const pc = await runWithWorkspace(workspaceId, () =>
    prisma.providerConnection.findFirst({
      where: { workspaceId, provider },
      select: { id: true, credentialId: true },
    }),
  );
  if (!pc) {
    return err({
      code: "CONNECTION_NOT_FOUND",
      message: `No ${provider} connection in this workspace.`,
      statusHint: 404,
    });
  }

  // Gather every credentialId attached to this provider (the ProviderConnection
  // pointer + any ProviderAccount pointers), so no token is orphaned.
  const accounts = await runWithWorkspace(workspaceId, () =>
    prisma.providerAccount.findMany({
      where: { workspaceId, connectionId: pc.id },
      select: { id: true, credentialId: true },
    }),
  );
  const credentialIds = new Set<string>();
  if (pc.credentialId) credentialIds.add(pc.credentialId);
  for (const a of accounts) if (a.credentialId) credentialIds.add(a.credentialId);

  // Best-effort provider revoke BEFORE dropping the vault secret (we need the
  // refresh token, which lives in the vault). Read transiently, never log it.
  // Non-Google providers can also carry refreshToken fields; do not send those to
  // Google's revoke endpoint.
  // Best-effort revoke at Google BEFORE dropping the vault secret for Google providers only (we need
  // the refresh token, which lives in the vault). Non-Google OAuth providers are disconnected by
  // dropping vault custody; provider-specific revoke endpoints can be added later per provider.
  let tokenRevoked = false;
  for (const credId of credentialIds) {
    let refreshToken = "";
    let secretProvider = "";
    try {
      const raw = await readSecret(`cred_${credId}`);
      const parsed = JSON.parse(raw) as { provider?: unknown; refreshToken?: unknown };
      if (typeof parsed.refreshToken === "string") refreshToken = parsed.refreshToken;
      if (typeof parsed.provider === "string") secretProvider = parsed.provider;
    } catch {
      // No secret / unreadable: nothing to revoke for this credential. The
      // mandatory drop below still runs.
    }
    if (refreshToken) {
      const revoked =
        secretProvider === "zoom"
          ? await revokeZoomToken({ token: refreshToken })
          : provider === "HUBSPOT"
            ? await revokeHubSpotToken({ token: refreshToken })
            : provider === "GMAIL" || provider === "GOOGLE_CALENDAR"
              ? await revokeGoogleToken({ token: refreshToken })
              : ok({ acknowledged: false, httpStatus: 0 });
      if (revoked.ok) {
        tokenRevoked = tokenRevoked || revoked.data.acknowledged;
      } else {
        // Degrade honestly: log a soft warning (code + status only) and proceed.
        onWarn(`disconnect: best-effort token revoke failed for ${provider} (${revoked.error.code})`);
      }
    }
  }

  // MANDATORY (privacy, database.md section 5): DROP every vault credential, then
  // (only if every secret was dropped) commit the Credential row deletes + the
  // NOT_CONNECTED status flip TOGETHER. The drop is split into two phases so a
  // failure can never leave an orphaned live token while the connection reads
  // NOT_CONNECTED.

  // Phase A: delete the cred_<id> vault secret FIRST, before touching any DB row.
  // A throw here means the live OAuth token may still be in the vault: do NOT
  // flip the connection, do NOT report success. Log ONLY the non-sensitive
  // Credential row id + a generic message (never the cred_<id> key name nor the
  // raw vault cause.message, per the posture's spirit: vault key names + verbose
  // vault errors do not belong in logs).
  for (const credId of credentialIds) {
    try {
      await dropSecret(`cred_${credId}`);
    } catch {
      onWarn(`disconnect: vault secret drop failed for Credential ${credId}`);
      return err({
        code: "CREDENTIAL_DROP_INCOMPLETE",
        message:
          "Could not drop a stored credential; the connection was NOT disconnected. Retry to complete.",
        statusHint: 502,
      });
    }
  }

  // Phase B: with every secret gone, commit the Credential row deletes + the
  // status flip in a SINGLE transaction (under the workspace ALS context). The
  // flip does NOT commit unless the row deletes commit. A delete throw here
  // leaves at worst a dangling row pointer (harmless, retriable), never an
  // orphaned token. A re-disconnect of an already-NOT_CONNECTED provider has no
  // remaining credentialIds: the loop is empty and this succeeds cleanly
  // (idempotent).
  let credentialDropped = false;
  try {
    await runWithWorkspace(workspaceId, () =>
      prisma.$transaction(async (tx) => {
        for (const credId of credentialIds) {
          const deleted = await tx.credential.deleteMany({ where: { id: credId, workspaceId } });
          if (deleted.count > 0) credentialDropped = true;
        }
        // Flip statuses + detach pointers in the SAME transaction (the Credential
        // delete also sets pointers null via onDelete: SetNull; the explicit
        // updateMany also covers the case of no credential rows to delete).
        await tx.providerConnection.updateMany({
          where: { id: pc.id, workspaceId },
          data: { status: DbConnectionStatus.NOT_CONNECTED, credentialId: null },
        });
        await tx.providerAccount.updateMany({
          where: { workspaceId, connectionId: pc.id },
          data: { status: DbConnectionStatus.NOT_CONNECTED, credentialId: null, lastError: null },
        });
        const connectorKey = connectorKeyForDisconnectProvider(provider);
        if (connectorKey) {
          await tx.connection.updateMany({
            where: {
              workspaceId,
              connectorType: { key: connectorKey },
            },
            data: { status: DbConnectionStatus.NOT_CONNECTED },
          });
        }
      }),
    );
  } catch {
    // A DB failure AFTER the secret(s) were dropped: the token is already gone
    // (no orphan), but the row pointers + status may be inconsistent. Surface it
    // (do NOT report a false "disconnected") so a retry can finish the flip.
    onWarn(`disconnect: credential row delete / status flip failed for ${provider}`);
    return err({
      code: "CREDENTIAL_DROP_INCOMPLETE",
      message:
        "The stored credential was dropped but the connection state did not finalize. Retry to complete.",
      statusHint: 502,
    });
  }

  return ok({
    provider,
    status: "NOT_CONNECTED",
    credentialDropped,
    tokenRevoked,
    brainKept: true,
  });
}
