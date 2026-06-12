import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Vitest config for @connectai/ui component tests. jsdom + Testing Library, the
// same environment the SPA tests use, so the extracted components are proven in
// the same render conditions both apps will run them under. No em dashes
// (CLAUDE.md).
export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/__tests__/setup.ts"],
    include: ["src/**/*.test.tsx", "src/**/*.test.ts"],
    css: false,
  },
});
