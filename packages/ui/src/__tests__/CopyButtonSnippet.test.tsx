// Tests for CopyButton + CodeSnippet. CopyButton writes to the clipboard and shows
// "Copied"; on a missing clipboard (non-secure context) it surfaces onError instead of
// failing silently. CodeSnippet renders the value + an embedded copy. No em dashes.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderUi } from './render';
import CopyButton from '../primitives/CopyButton';
import CodeSnippet from '../primitives/CodeSnippet';

afterEach(() => {
  vi.restoreAllMocks();
  // Clear any clipboard stub between tests.
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
});

describe('CopyButton', () => {
  it('writes to the clipboard and flips to "Copied"', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderUi(<CopyButton value="cmcp_secret" testId="copy" />);

    await userEvent.click(screen.getByTestId('copy'));
    expect(writeText).toHaveBeenCalledWith('cmcp_secret');
    await waitFor(() => expect(screen.getByTestId('copy')).toHaveTextContent('Copied'));
  });

  it('surfaces onError when the clipboard is unavailable (no silent fail)', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const onError = vi.fn();
    renderUi(<CopyButton value="cmcp_secret" testId="copy" onError={onError} />);

    await userEvent.click(screen.getByTestId('copy'));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringMatching(/copy it manually/i)));
    expect(screen.getByTestId('copy')).toHaveTextContent('Copy'); // did not falsely claim success
  });
});

describe('CodeSnippet', () => {
  it('renders the value and an embedded copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderUi(<CodeSnippet value="POST https://api.example.com/mcp" testId="snip" />);

    expect(screen.getByTestId('snip')).toHaveTextContent('https://api.example.com/mcp');
    await userEvent.click(screen.getByTestId('snip-copy'));
    expect(writeText).toHaveBeenCalledWith('POST https://api.example.com/mcp');
  });

  it('omits the copy button when copyable=false', () => {
    renderUi(<CodeSnippet value="x" testId="snip" copyable={false} />);
    expect(screen.queryByTestId('snip-copy')).not.toBeInTheDocument();
  });
});
