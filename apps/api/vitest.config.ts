import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    // The cross-workspace integration test stands up a throwaway Postgres container and
    // applies migrations; give it room. Unit tests are fast.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Single-fork keeps ALS context and container lifecycles predictable across files. The two
    // integration files DO share this one process, but each builds its OWN factory client
    // (createPrismaClient(DB_URL), cf-1) bound to its own throwaway container, so neither depends
    // on the process-wide Prisma singleton's DATABASE_URL. That removes the previous nondeterminism
    // where whichever beforeAll bound the singleton first left the other file on the wrong client.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
