import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The cross-workspace integration test stands up a throwaway Postgres container and
    // applies migrations; give it room. Unit tests are fast.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Single-fork so the integration test's process-wide Prisma singleton and ALS context are
    // not shared across workers in surprising ways.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
