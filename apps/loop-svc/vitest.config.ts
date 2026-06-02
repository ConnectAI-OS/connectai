import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The sync integration tests stand up a throwaway Postgres container and apply migrations; give
    // them room. Unit tests are fast.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Single-fork keeps ALS context + container lifecycles predictable across files. Each file
    // builds its OWN factory client (createPrismaClient(DB_URL)) bound to its own container, so no
    // file depends on the process-wide Prisma singleton's DATABASE_URL.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
