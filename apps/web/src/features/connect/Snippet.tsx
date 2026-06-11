// The connect-page code surface is now the shared @connectai/ui CodeSnippet (S14,
// single source of truth). Re-exported as `Snippet` so existing call sites (ClientSetup)
// keep importing from here unchanged. The old inline `codeSurfaceStyle` export is gone;
// the one consumer (ConnectHero) now uses <CodeSnippet inline/>. No em dashes (CLAUDE.md).
export { CodeSnippet as Snippet } from "@connectai/ui";
