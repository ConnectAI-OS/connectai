import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // DATABASE_URL is required at runtime (dev:stack exports it; CI/migrate supply it).
    url: process.env['DATABASE_URL'] ?? '',
  },
})
