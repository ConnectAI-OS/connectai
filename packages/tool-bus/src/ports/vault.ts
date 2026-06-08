// CredentialPort: a thin port over @connectai/vault for the 2 write actions.
//
// This replaces predecessor's `withCredentialMiddleware` (the Infisical
// Buffer-decrypt + heap-zeroing teardown stage). connectai has no heap-zeroing
// requirement at this layer and resolves credentials on demand inside the
// action body, NOT in a dispatch middleware. No credential ever enters the
// envelope or extras (spec constraint; .claude/rules/database.md section 5).
//
// The action body calls `resolve(workspaceId, connectionRef)` at the point
// of use. `workspaceId` is the session-bound workspace off the
// ToolExecuteContext, never a model argument, so a model cannot select
// another workspace's connection. @connectai/vault applies the `cred_<id>`
// convention and key separation internally.

import { getCredential } from "@connectai/vault";
import { err, ok, type AppResult } from "@connectai/result";

export const CREDENTIAL_NOT_CONFIGURED = "CREDENTIAL_NOT_CONFIGURED";

/** A resolved credential payload (opaque key/value bag from the vault). */
export type ResolvedCredential = Record<string, unknown>;

export interface CredentialPort {
  /**
   * Resolve a credential for the runtime-bound workspace + connection ref.
   * Returns CREDENTIAL_NOT_CONFIGURED when the workspace has no such
   * credential rather than throwing across the dispatch boundary.
   */
  resolve(
    workspaceId: string,
    connectionRef: string,
  ): Promise<AppResult<ResolvedCredential>>;
}

/** Default CredentialPort backed by @connectai/vault's getCredential. */
export class VaultCredentialPort implements CredentialPort {
  async resolve(
    workspaceId: string,
    connectionRef: string,
  ): Promise<AppResult<ResolvedCredential>> {
    let payload: Record<string, unknown> | null;
    try {
      payload = await getCredential(workspaceId, connectionRef);
    } catch (e) {
      return err({
        code: CREDENTIAL_NOT_CONFIGURED,
        message: `failed to resolve credential ${connectionRef} for workspace: ${
          e instanceof Error ? e.message : String(e)
        }`,
        statusHint: 503,
      });
    }
    if (!payload) {
      return err({
        code: CREDENTIAL_NOT_CONFIGURED,
        message: `no credential ${connectionRef} configured for the workspace`,
        statusHint: 422,
      });
    }
    return ok(payload);
  }
}

/** The process-wide default credential port. */
export const defaultCredentialPort: CredentialPort = new VaultCredentialPort();
