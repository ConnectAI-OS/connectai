// EpisodeRaw synthesize-and-discard buffer (M1; INGESTION section 2 steps 2-4;
// .claude/rules/database.md section 2). EpisodeRaw is the EPHEMERAL ingestion
// buffer: written transiently with a hard TTL, used during synthesis, then
// DELETED. It is never durable, never a system of record, never queried by the
// loop after synthesis. The durable Episode keeps only the breadcrumb.
//
// For MVP-0 dev the raw payload is in-process (the connector already dropped raw
// bodies at the read boundary), so EpisodeRaw.objectRef is a lifecycle marker
// (a ref string, NOT a raw body) proving the buffer is bounded and dropped. A
// raw body is NEVER written into any durable column.
//
// withEpisodeRawBuffer wraps the per-episode derive: write the EpisodeRaw row,
// run the caller's synthesize fn, mark synthesizedAt, then DELETE the row. The
// privacy assertion (durable-write-assertion.ts) verifies no EpisodeRaw survives.

// The narrow Prisma surface this buffer needs. update/delete use the *Many
// variants with a (workspaceId, episodeId) where: episodeId is @unique so this
// targets exactly one row, and carrying workspaceId satisfies the tenancy
// $extends backstop (which requires a workspace-scoped where on tenant models;
// see packages/database/src/index.ts). A unique `delete({ where: { episodeId } })`
// would be DENIED by the backstop because it is not workspace-scoped.
export interface EpisodeRawStore {
  episodeRaw: {
    create: (args: {
      data: {
        workspaceId: string;
        episodeId: string;
        objectRef: string;
        ttlExpiresAt: Date;
      };
    }) => Promise<{ id: string }>;
    updateMany: (args: {
      where: { workspaceId: string; episodeId: string };
      data: { synthesizedAt: Date };
    }) => Promise<unknown>;
    deleteMany: (args: {
      where: { workspaceId: string; episodeId: string };
    }) => Promise<unknown>;
  };
}

/** Default raw TTL: short, because the buffer is dropped right after synthesis. */
export const RAW_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Run `synthesizeFn` inside a written-then-dropped EpisodeRaw buffer. The row
 * is created before synthesis (with a TTL) and DELETED after, in a finally so
 * a synthesis failure still drops the buffer (the lifecycle is bounded even on
 * error). Returns the synthesize fn's result.
 *
 * objectRef MUST be a non-sensitive marker (e.g. the breadcrumb permalink or an
 * object-storage key), NEVER a raw body. Callers pass the breadcrumb ref.
 */
export async function withEpisodeRawBuffer<T>(
  args: {
    store: EpisodeRawStore;
    workspaceId: string;
    episodeId: string;
    objectRef: string;
    ttlMs?: number;
    now?: () => Date;
  },
  synthesizeFn: () => Promise<T>,
): Promise<T> {
  const now = args.now ?? (() => new Date());
  const ttlMs = args.ttlMs ?? RAW_TTL_MS;

  // Clear any stale buffer for this episode first (a prior run that failed to
  // drop, or a re-ingest of the same episode): episodeId is @unique, so a
  // leftover would collide on create. deleteMany is idempotent (0-or-1 rows).
  await args.store.episodeRaw.deleteMany({
    where: { workspaceId: args.workspaceId, episodeId: args.episodeId },
  });

  await args.store.episodeRaw.create({
    data: {
      workspaceId: args.workspaceId,
      episodeId: args.episodeId,
      objectRef: args.objectRef,
      ttlExpiresAt: new Date(now().getTime() + ttlMs),
    },
  });

  try {
    const result = await synthesizeFn();
    // Mark synthesized (the lifecycle would otherwise also age it out by TTL),
    // then drop it: synthesize-and-discard.
    await args.store.episodeRaw.updateMany({
      where: { workspaceId: args.workspaceId, episodeId: args.episodeId },
      data: { synthesizedAt: now() },
    });
    return result;
  } finally {
    // DELETE the buffer on every exit (success or throw): EpisodeRaw must not
    // survive synthesis. The privacy assertion checks for any survivor.
    await args.store.episodeRaw.deleteMany({
      where: { workspaceId: args.workspaceId, episodeId: args.episodeId },
    });
  }
}
