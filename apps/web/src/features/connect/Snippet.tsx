// Shared code-surface for the connect page: a sunken, mono, theme-aware panel with a
// copy button. One definition so the hero URL, the per-client snippets, and the PAT
// snippet cannot drift in background/border/radius/font. No em dashes (CLAUDE.md).
import type { CSSProperties } from "react";

import { CopyButton } from "@/features/connect/CopyButton";

// The themed code surface (sunken panel, hairline border, mono). Shared by the inline
// <code> in the hero and the <pre> snippet blocks so they stay visually identical.
// Only the drift-prone visual identity lives here; per-element layout (padding, flex,
// overflow) is applied at each call site on purpose, since the hero is a single-line
// inline chip (tighter padding) and a snippet is a scrollable block.
export const codeSurfaceStyle: CSSProperties = {
  background: "var(--panel-sunken)",
  border: "1px solid var(--line)",
  borderRadius: 8,
  fontFamily: "var(--font-mono)",
};

// A copyable multi-line snippet: the code surface as a <pre> plus a Copy button.
export function Snippet({ value }: { value: string }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
      <pre style={{ ...codeSurfaceStyle, flex: 1, overflowX: "auto", padding: "0.8rem" }}>{value}</pre>
      <CopyButton value={value} />
    </div>
  );
}
