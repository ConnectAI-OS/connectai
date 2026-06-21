/**
 * ComponentStatusBadge (S8, TASK-10): the ok / degraded / down status token shared
 * by the health rows and (for the overall banner) the dashboard header.
 *
 * Accessibility (design-brief C-3, REQ-W3): the status is NEVER color-only. Each
 * badge carries BOTH a glyph (a Unicode mark, aria-hidden) AND a text label, plus a
 * semantic color. A screen reader reads the label; a color-blind operator reads the
 * label + glyph. The three states are visually distinct (filled / outlined / dotted)
 * beyond hue alone.
 *
 * Re-skinned to the self-host redesign mockup (DESIGN section 6.4): a token-styled
 * status pill colored by the shared --ok / --warn / --alert vars (defined in both
 * the light and dark token sets), so the status reads correctly in either theme.
 * One palette, semantic hues only, per the Swiss-grid "functional color" rule.
 *
 * No em dashes (CLAUDE.md).
 */

import Box from "@mui/material/Box";

export type HealthState = "ok" | "degraded" | "down";

// Semantic hue per state, sourced from the shared theme tokens (both palettes).
const SPEC: Record<HealthState, { label: string; glyph: string; color: string }> = {
  ok: { label: "OK", glyph: "●", color: "var(--ok)" }, // filled circle
  degraded: { label: "Degraded", glyph: "▲", color: "var(--warn)" }, // triangle
  down: { label: "Down", glyph: "✕", color: "var(--alert)" }, // cross
};

export default function ComponentStatusBadge({
  state,
  labelOverride,
}: {
  state: HealthState;
  /** Replace the default label (e.g. an overall "All systems operational"). */
  labelOverride?: string;
}) {
  const spec = SPEC[state];
  return (
    <Box
      component="span"
      data-testid={`status-badge-${state}`}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.75,
        px: 0.875,
        py: 0.375,
        borderRadius: "var(--radius-full)",
        border: "1px solid",
        borderColor: `color-mix(in srgb, ${spec.color} 32%, transparent)`,
        background: `color-mix(in srgb, ${spec.color} 12%, transparent)`,
        fontFamily: "var(--con-mono)",
        fontSize: 11,
        fontWeight: 600,
        color: spec.color,
        whiteSpace: "nowrap",
      }}
    >
      <Box aria-hidden component="span" sx={{ fontSize: 10, lineHeight: 1 }}>
        {spec.glyph}
      </Box>
      <Box component="span">{labelOverride ?? spec.label}</Box>
    </Box>
  );
}
