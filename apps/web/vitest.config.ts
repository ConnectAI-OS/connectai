import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Vitest config for the SPA component unit tests (M5b). Kept SEPARATE from
// vite.config.ts so the Tailwind plugin (which needs a real CSS pipeline) does
// not run under jsdom. The `@` alias mirrors vite.config.ts so component imports
// resolve identically. Playwright e2e (apps/web/e2e) is NOT run by vitest; it has
// its own runner (`npm run e2e`).
//
// No em dashes (CLAUDE.md).
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.tsx", "src/**/*.test.ts"],
    css: false,
  },
});
