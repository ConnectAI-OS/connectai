/**
 * CoBrain Design System: JS-side palette.
 *
 * Lifted from the crew-workforce Stafr editorial palette (ivory paper /
 * ink text / forest accent / ochre alt accent), with all values inlined as
 * concrete hex / rgba strings (the original raw-JSON design-tokens import was
 * dropped). This module exposes the palette so that:
 *   - MUI's `createTheme` can derive lighten/darken variants (see ./index.ts)
 *   - inline styles + emotion-css consumers paint deterministically
 *
 * The same values are mirrored as Tailwind v4 `@theme` custom properties in
 * `src/index.css` so Tailwind utilities and the MUI theme agree. If the
 * palette changes, mirror it in both places.
 */

// Palette tokens: concrete editorial values.
export const palette = {
  bg: {
    /** App page background (ivory-100). */
    page: "#F7F3EC",
    /** Card / panel surface (ivory-50). */
    surface: "#FDFBF5",
    /** Raised / banded surface (ivory-200). */
    elevated: "#EFE9DE",
    /** Inverse surface for dark panels (ink-800). */
    inverse: "#0F2A30",
  },
  border: {
    subtle: "rgba(15, 42, 48, 0.06)",
    default: "rgba(15, 42, 48, 0.08)",
    strong: "rgba(15, 42, 48, 0.16)",
  },
  text: {
    /** Primary heading + body ink (ink-800). */
    primary: "#0F2A30",
    /** Body / supporting (ink-500). */
    secondary: "#3F6970",
    /** Meta / placeholder (ink-400). */
    tertiary: "#577880",
    /** Text on dark surfaces (ivory-50). */
    inverse: "#FDFBF5",
  },
  /** Primary accent surface (forest-600). */
  accent: {
    main: "#3D5B4A",
    hover: "#556E5F",
    glow: "rgba(61, 91, 74, 0.30)",
    faint: "#E6EDE8",
  },
  /** Secondary accent (ochre-600), used sparingly. */
  accentAlt: {
    main: "#B8894A",
    faint: "#F2E7D3",
  },
  status: {
    active: "#3D6B4F",
    idle: "#577880",
    stalled: "#B8894A",
    alert: "#8C3A2F",
  },
  overlay: {
    /** Modal scrim: ink-800 at 50%. */
    scrim: "rgba(15, 42, 48, 0.50)",
  },
} as const;

// Shadow presets: editorial system.
export const shadows = {
  card: "0 1px 2px rgba(14, 28, 51, 0.04), 0 1px 3px rgba(14, 28, 51, 0.03)",
  elevated: "0 6px 16px rgba(14, 28, 51, 0.06), 0 2px 4px rgba(14, 28, 51, 0.04)",
  button: "0 1px 2px rgba(14, 28, 51, 0.04), 0 1px 3px rgba(14, 28, 51, 0.03)",
} as const;
