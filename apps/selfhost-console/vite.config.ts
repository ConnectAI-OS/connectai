import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Self-host console Vite config. Mirrors apps/web/vite.config.ts (the `@` -> src
// alias the generated OpenAPI client imports through), but on a DIFFERENT port
// (5273) so the console and the cloud SPA can run side by side in dev, and with
// NO Tailwind plugin: the console styles from @connectai/ui (the shared MUI
// theme) plus its own Swiss-grid CSS, not Tailwind.
//
// No em dashes (CLAUDE.md).
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5273,
  },
});
