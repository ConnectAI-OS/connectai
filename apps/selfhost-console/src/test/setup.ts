// Vitest + Testing Library setup for the self-host console. Registers jest-dom
// matchers and clears the DOM between tests. Mirrors apps/web/src/test/setup.ts.
// No em dashes (CLAUDE.md).
import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// jsdom does not implement scrollIntoView; the Ask transcript scrolls the latest
// turn into view in a requestAnimationFrame, which would otherwise throw an uncaught
// exception in the async tail of a test. Stub it (mirrors apps/web/src/test/setup.ts).
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => undefined;
}

afterEach(() => {
  cleanup();
});
