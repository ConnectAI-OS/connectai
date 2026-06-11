// Vitest + Testing Library setup for the self-host console. Registers jest-dom
// matchers and clears the DOM between tests. Mirrors apps/web/src/test/setup.ts.
// No em dashes (CLAUDE.md).
import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(() => {
  cleanup();
});
