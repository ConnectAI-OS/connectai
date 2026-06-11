/**
 * CopyButton (@connectai/ui): a copy-to-clipboard button with explicit feedback.
 *
 * Shared by the console Agents page and the web connect flow so the copy UX (and the
 * non-secure-context fallback) lives in ONE place instead of a per-app reimplementation.
 * MUI + `palette` styled, like the other shared components, so it themes in both apps.
 *
 * A once-only secret (a freshly minted token) must NOT fail to copy silently:
 * navigator.clipboard is absent on a plain-http origin, so on failure we surface a
 * "copy manually" message via the optional onError callback rather than swallowing it.
 *
 * No em dashes (CLAUDE.md).
 */
import { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';

import { palette } from '../theme/tokens';

export interface CopyButtonProps {
  /** The text to copy. */
  value: string;
  /** Idle label (default "Copy"); switches to "Copied" for ~1.5s after a copy. */
  label?: string;
  /** Surface a copy failure (e.g. non-secure context) to the host for a toast. */
  onError?: (message: string) => void;
  size?: 'small' | 'medium';
  testId?: string;
}

export default function CopyButton({
  value,
  label = 'Copy',
  onError,
  size = 'small',
  testId,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  // Hold the reset timer so we clear it on unmount (no setState after unmount) and on
  // a rapid re-click (restart the 1.5s window rather than stack timers).
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      onError?.('Could not copy automatically. Select the text and copy it manually.');
    }
  };

  return (
    <Button
      type="button"
      variant="outlined"
      size={size}
      onClick={() => void copy()}
      data-testid={testId}
      sx={{
        color: palette.text.secondary,
        borderColor: palette.border.default,
        flex: 'none',
        '&:hover': { borderColor: palette.border.strong },
      }}
    >
      {copied ? 'Copied' : label}
    </Button>
  );
}
