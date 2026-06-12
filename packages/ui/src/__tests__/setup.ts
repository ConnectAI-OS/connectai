// Vitest + Testing Library setup for @connectai/ui. Registers jest-dom matchers
// and clears the DOM between tests. No em dashes (CLAUDE.md).
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});
