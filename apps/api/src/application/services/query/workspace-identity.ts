// Workspace identity for the compose prompt. The ConnectAI workspace IS the company/owner, so every
// connected-tool chunk is implicitly the company's OWN data. Without telling the compose model whose
// workspace it is, a self-referential question ("what do you know about AsterOps") gets reasoned as
// "find chunks that literally name the token AsterOps" and declines INSUFFICIENT_EVIDENCE even though
// the whole substrate IS AsterOps's data. Injecting the workspace name reframes the same evidence as
// "summarize this workspace's own data" (proven: the identical evidence flips from a decline to a cited
// answer once the name is present). Sibling of connection-context.ts (the other compose/classifier
// context loader). No em dashes (CLAUDE.md).
import { type PrismaClient } from "@connectai/database";

export interface WorkspaceIdentity {
  /** The workspace's display name (the company/owner name the owner sees). */
  readonly name: string;
}

/**
 * Load the workspace's identity (its name) for the compose prompt. DEFENSIVE: returns null on any
 * failure or a missing/blank name (the workspace could be mid-delete, or a test harness may not stub
 * `workspace`). A null result means "no identity block" (see buildWorkspaceIdentityBlock), never a
 * crash and never a fabricated name. SR-1: workspaceId is server-bound, never a model arg.
 */
export async function loadWorkspaceIdentity(
  workspaceId: string,
  client: PrismaClient,
): Promise<WorkspaceIdentity | null> {
  try {
    // Optional chaining guards a partial test client that does not stub `workspace`.
    const ws = await client.workspace?.findUnique?.({
      where: { id: workspaceId },
      select: { name: true },
    });
    const name = ws?.name?.trim();
    return name ? { name } : null;
  } catch {
    return null;
  }
}

/**
 * The identity preamble appended to the compose system prompt. Empty string when identity is null, so
 * the compose prompt stays byte-identical to its pre-identity form for the no-name case (and the
 * primary COMPOSE_SYSTEM constant is never mutated). The name is wrapped in quotes and never trusted
 * as an instruction (it is owner-controlled metadata, not provider content).
 */
export function buildWorkspaceIdentityBlock(identity: WorkspaceIdentity | null): string {
  if (!identity) return "";
  return (
    ` CONTEXT: You are answering for the workspace named "${identity.name}". ` +
    `"${identity.name}" is the owner's own company/workspace, and every EVIDENCE item is data from ` +
    `"${identity.name}"'s OWN connected tools, so it all describes "${identity.name}" itself. A question ` +
    `about "${identity.name}" (or "us"/"our company"/"we") is asking you to summarize what is in this ` +
    `workspace's connected data; treat the evidence as "${identity.name}"'s own information and do NOT ` +
    `require the evidence to explicitly name "${identity.name}".`
  );
}
