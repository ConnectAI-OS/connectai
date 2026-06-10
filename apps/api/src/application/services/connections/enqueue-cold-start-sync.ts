import PgBoss from "pg-boss";
import { err, ok, type AppResult } from "@connectai/result";

const QUEUE_SYNC_CONNECTION = "sync.connection";
const JOB_RETRY_POLICY = {
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
} as const;

export type ColdStartSyncJob = {
  workspaceId: string;
  connectionId: string;
  phase: "COLD_START_RECENT";
};

export async function enqueueColdStartSync(args: {
  workspaceId: string;
  connectionId: string;
  logger?: unknown;
}): Promise<AppResult<{ enqueued: true }>> {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) {
    return err({
      code: "SYNC_ENQUEUE_DATABASE_URL_MISSING",
      message: "DATABASE_URL is required to enqueue a connection cold-start sync.",
      statusHint: 503,
    });
  }

  const boss = new PgBoss({ connectionString });
  try {
    boss.on("error", () => undefined);
    await boss.start();
    await boss.createQueue(QUEUE_SYNC_CONNECTION);
    await boss.send(
      QUEUE_SYNC_CONNECTION,
      {
        workspaceId: args.workspaceId,
        connectionId: args.connectionId,
        phase: "COLD_START_RECENT",
      } satisfies ColdStartSyncJob,
      { ...JOB_RETRY_POLICY, singletonKey: `sync:${args.connectionId}` },
    );
    return ok({ enqueued: true });
  } catch (cause) {
    return err({
      code: "SYNC_ENQUEUE_FAILED",
      message: cause instanceof Error ? cause.message : String(cause),
      statusHint: 503,
    });
  } finally {
    try {
      await boss.stop({ graceful: true, wait: true });
    } catch {
      // A failed stop must not turn a successful connect into a failed connect.
    }
  }
}
