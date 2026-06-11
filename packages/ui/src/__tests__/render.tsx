// Test render helper for @connectai/ui: wrap a component in the shared MUI
// ThemeProvider + a MemoryRouter so theme tokens resolve and <RouterLink> works,
// plus an optional injected UiApiClient. No em dashes (CLAUDE.md).
import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { MemoryRouter } from 'react-router-dom';

import { defaultTheme } from '../theme/theme';
import { UiApiClientProvider, type UiApiClient } from '../client/UiApiClient';

export function renderUi(
  ui: ReactElement,
  options: { client?: UiApiClient } = {},
): RenderResult {
  const tree = (
    <ThemeProvider theme={defaultTheme}>
      <MemoryRouter>{ui}</MemoryRouter>
    </ThemeProvider>
  );
  return render(
    options.client ? (
      <ThemeProvider theme={defaultTheme}>
        <UiApiClientProvider client={options.client}>
          <MemoryRouter>{ui}</MemoryRouter>
        </UiApiClientProvider>
      </ThemeProvider>
    ) : (
      tree
    ),
  );
}

/** A mock UiApiClient that records calls, for proving the injected-client wiring. */
export function makeMockClient(
  overrides: Partial<UiApiClient> = {},
): UiApiClient & { disconnectCalls: Array<{ provider: string }> } {
  const disconnectCalls: Array<{ provider: string }> = [];
  return {
    apiBaseUrl: 'http://api.test',
    disconnectConnection: async (params) => {
      disconnectCalls.push(params);
      return { ok: true };
    },
    // Safe defaults so the mock honestly satisfies the full contract; the access-token
    // tests pass their own overrides for fine-grained control.
    listAccessTokens: async () => [],
    createAccessToken: async (input) => ({ id: 'pat_mock', label: input.label, token: 'cmcp_mock' }),
    revokeAccessToken: async () => true,
    ...overrides,
    disconnectCalls,
  } as UiApiClient & { disconnectCalls: Array<{ provider: string }> };
}
