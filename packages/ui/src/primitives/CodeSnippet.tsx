/**
 * CodeSnippet (@connectai/ui): a sunken, mono, theme-aware code surface with an
 * optional Copy button. Shared by the console Agents page (the MCP endpoint + client
 * config + the minted token) and the web connect flow so the code surface cannot
 * drift in background/border/radius/font across the two apps.
 *
 * MUI + `palette` shims (theme-aware) for the surface, the shared `fontMono` literal
 * for the font. No app CSS vars. No em dashes (CLAUDE.md).
 */
import Box from '@mui/material/Box';

import { palette, fontMono } from '../theme/tokens';
import CopyButton from './CopyButton';

export interface CodeSnippetProps {
  /** The code/text to render. */
  value: string;
  /** Show a Copy button alongside (default true). */
  copyable?: boolean;
  /** Single-line inline chip (tighter) vs a scrollable multi-line block (default). */
  inline?: boolean;
  /** Surface a copy failure to the host (passed to CopyButton). */
  onCopyError?: (message: string) => void;
  testId?: string;
}

export default function CodeSnippet({
  value,
  copyable = true,
  inline = false,
  onCopyError,
  testId,
}: CodeSnippetProps) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
      <Box
        component="pre"
        data-testid={testId}
        sx={{
          flex: 1,
          m: 0,
          px: inline ? 1 : 1.5,
          py: inline ? 0.5 : 1.25,
          background: palette.bg.page,
          border: '1px solid',
          borderColor: palette.border.subtle,
          borderRadius: 1,
          fontFamily: fontMono,
          fontSize: 13,
          color: palette.text.primary,
          overflowX: 'auto',
          whiteSpace: inline ? 'nowrap' : 'pre-wrap',
          wordBreak: 'break-all',
        }}
      >
        {value}
      </Box>
      {copyable ? <CopyButton value={value} onError={onCopyError} testId={testId ? `${testId}-copy` : undefined} /> : null}
    </Box>
  );
}
