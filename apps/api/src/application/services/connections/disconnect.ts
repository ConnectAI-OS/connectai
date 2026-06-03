// Disconnect a source (M8-3, UI/agent parity). The SINGLE shared service the
// DELETE /connections/:provider route AND the disconnect_source tool-bus path
// both call, so there is no UI-only disconnect (PLAN.md section 2 parity).
//
// WHAT DISCONNECT DOES (the default, documented decision = KEEP the brain):
//   1. flip ProviderConnection + ProviderAccount(s) to NOT_CONNECTED and detach
//      the credential pointer (credentialId -> null);
//   2. DROP the vault credential (cred_<id> secret + the Credential row).
//      MANDATORY (privacy, .claude/rules/database.md section 5): a disconnect
//      MUST NOT leave an orphaned OAuth token in the vault;
//   3. best-effort revoke the refresh token at Google (degrade honestly: a
//      failed / unreachable revoke is logged as a soft warning and does NOT
//      block the disconnect, since step 2 already removed our copy);
//   4. KEEP the derived brain (the brain Connection + its facts / chunks /
//      episodes). The durable knowledge is derived-only and breadcrumb-grounded
//      (database.md sections 2, 3, 6); a "remove and forget" purge is a separate,
//      explicit future action, not part of disconnect.
//
// The brain Connection is intentionally NOT flipped to NOT_CONNECTED here: the
// freshness reader surfaces it as pending/stale until a reconnect, and the
// derived answers stay grounded via breadcrumbs. (A future purge action would
// own removing the brain.)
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

import { ok, err, type AppResult } from "@cobrain/result";
import {
  ConnectionStatus as DbConnectionStatus,
  type ExternalProvider,
  type PrismaClient,
  runWithWorkspace,
} from "@cobrain/database";
import { readSecret, deleteSecret } from "@cobrain/vault";
import { revokeGoogleToken } from "@cobrain/connections";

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
  },
): Promise<AppResult<DisconnectResult>> {
  const { workspaceId, provider } = args;
  const onWarn = args.onWarn ?? (() => {});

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

  // Best-effort revoke at Google BEFORE dropping the vault secret (we need the
  // refresh token, which lives in the vault). Read transiently, never log it.
  let tokenRevoked = false;
  for (const credId of credentialIds) {
    let refreshToken = "";
    try {
      const raw = await readSecret(`cred_${credId}`);
      const parsed = JSON.parse(raw) as { refreshToken?: unknown };
      if (typeof parsed.refreshToken === "string") refreshToken = parsed.refreshToken;
    } catch {
      // No secret / unreadable: nothing to revoke for this credential. The
      // mandatory drop below still runs.
    }
    if (refreshToken) {
      const revoked = await revokeGoogleToken({ token: refreshToken });
      if (revoked.ok) {
        tokenRevoked = tokenRevoked || revoked.data.acknowledged;
      } else {
        // Degrade honestly: log a soft warning (code + status only) and proceed.
        onWarn(`disconnect: best-effort token revoke failed for ${provider} (${revoked.error.code})`);
      }
    }
  }

  // MANDATORY (privacy): flip statuses + detach pointers + DROP every vault
  // credential. All under the workspace ALS context.
  let credentialDropped = false;
  await runWithWorkspace(workspaceId, async () => {
    // Detach the credential pointers FIRST (the Credential delete sets them null
    // via onDelete: SetNull anyway, but flip status here in the same transaction
    // scope so the row is NOT_CONNECTED regardless of the delete outcome).
    await prisma.providerConnection.updateMany({
      where: { id: pc.id, workspaceId },
      data: { status: DbConnectionStatus.NOT_CONNECTED, credentialId: null },
    });
    await prisma.providerAccount.updateMany({
      where: { workspaceId, connectionId: pc.id },
      data: { status: DbConnectionStatus.NOT_CONNECTED, credentialId: null, lastError: null },
    });

    // Drop every vault credential (the Credential DB row + the cred_<id> secret).
    // No orphaned token. Use the injected `prisma` (workspace-scoped delete) so a
    // test factory client and the runtime singleton behave identically; the
    // Credential delete sets the pointer columns null via onDelete: SetNull.
    for (const credId of credentialIds) {
      try {
        const deleted = await prisma.credential.deleteMany({ where: { id: credId, workspaceId } });
        if (deleted.count > 0) credentialDropped = true;
      } catch (cause) {
        onWarn(
          `disconnect: deleting Credential row ${credId} reported: ${
            cause instanceof Error ? cause.message : "unknown"
          }`,
        );
      }
      try {
        await deleteSecret(`cred_${credId}`);
      } catch (cause) {
        // A missing secret is a no-op (already gone). Log the message only.
        onWarn(
          `disconnect: dropping vault secret cred_${credId} reported: ${
            cause instanceof Error ? cause.message : "unknown"
          }`,
        );
      }
    }
  });

  return ok({
    provider,
    status: "NOT_CONNECTED",
    credentialDropped,
    tokenRevoked,
    brainKept: true,
  });
}
