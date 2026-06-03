import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The ledger integration tests stand up a throwaway Postgres container and
    // apply migrations; give them room.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Single-fork keeps the container lifecycle + advisory-lock semantics
    // predictable across files.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
