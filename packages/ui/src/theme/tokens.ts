/**
 * Design tokens (shared, @connectai/ui). The single source of truth for the
 * ConnectAI palette both frontends render against.
 *
 * Two layers, on purpose:
 *   - `palette.dark` / `palette.light` / `statusColors`: real per-mode hex,
 *     consumed by `createConnectAITheme` (MUI's createTheme needs parseable
 *     colors for its contrast / lighten math).
 *   - the semantic shims (`palette.bg`, `palette.text`, `palette.accent`, ...):
 *     `var(--...)` CSS custom properties that flip with `data-theme`. Each app
 *     defines the actual CSS variables (in its own index.css); this package owns
 *     the token CONTRACT those CSS files must satisfy, so the two apps stay in
 *     one palette. Do NOT pass the `var(...)` shims to MUI's createTheme.
 *
 * No em dashes (CLAUDE.md).
 */

const dark = {
  bg: '#10140F',
  surface: '#141A16',
  panel: '#1B231E',
  panelRaised: '#212B25',
  panelSunken: '#111611',
  fg: '#F3F1E8',
  fgStrong: '#FBFAF4',
  fgMuted: '#B7C2BA',
  fgSubtle: '#9CA89F',
  accent: '#3F9B82',
  accentHover: '#54B094',
  accentInk: '#BFE6D9',
  gold: '#E0B860',
  clay: '#CF7350',
  slate: '#6F8FD6',
  line: 'rgba(243, 241, 232, 0.12)',
  lineStrong: 'rgba(243, 241, 232, 0.26)',
} as const;

const light = {
  bg: '#F6F4ED',
  surface: '#FFFFFF',
  panel: '#FFFFFF',
  panelRaised: '#F6F4ED',
  panelSunken: '#EFECE3',
  fg: '#17201B',
  fgStrong: '#11150F',
  fgMuted: '#3A463F',
  fgSubtle: '#5D6A63',
  accent: '#256D5A',
  accentHover: '#2F8A72',
  accentInk: '#1C5446',
  gold: '#D7A842',
  clay: '#B75B38',
  slate: '#314D86',
  line: 'rgba(23, 32, 27, 0.12)',
  lineStrong: 'rgba(23, 32, 27, 0.24)',
} as const;

const status = {
  ok: '#56C98C',
  warn: '#E0B860',
  alert: '#E08363',
  idle: '#8A988F',
  active: '#56C98C',
  stalled: '#E0B860',
} as const;

// Real per-mode hex, consumed by createConnectAITheme (MUI's createTheme needs
// parseable colors for contrast/lighten math, so these stay literal).
export const statusColors = status;

// The semantic shims map to the CSS custom properties defined in each app's
// index.css, which flip with `data-theme` (light/dark). Components reading these
// via MUI `sx` color/bgcolor/border therefore re-theme automatically when the
// mode toggles. Do NOT pass these to MUI's createTheme palette (it cannot parse
// `var(...)`); use `palette.dark` / `palette.light` / `statusColors` there.
//
// STYLING CONVENTION (S14): NEW shared components should style via MUI THEME keys
// (sx `bgcolor:'background.default'`, `borderColor:'divider'`, `color:'text.primary'`),
// which `createConnectAITheme` resolves to literal colors in BOTH apps. The `palette.*`
// var-shims below are LEGACY: they require each app's index.css to define the matching
// CSS var, and `apps/selfhost-console/src/index.css` does NOT define them, so the shims
// render undefined there. The older `ConnectionHealth` / `AnswerView` still use the
// shims; migrating them to theme keys is a tracked follow-up. Prefer theme keys.
export const palette = {
  dark,
  light,
  status: {
    ok: 'var(--ok)',
    warn: 'var(--warn)',
    alert: 'var(--alert)',
    idle: 'var(--idle)',
    active: 'var(--ok)',
    stalled: 'var(--warn)',
  },
  bg: {
    page: 'var(--bg)',
    surface: 'var(--panel)',
    elevated: 'var(--panel-raised)',
    inverse: 'var(--fg-strong)',
  },
  border: {
    subtle: 'var(--line)',
    default: 'var(--line)',
    strong: 'var(--line-strong)',
  },
  text: {
    primary: 'var(--fg)',
    secondary: 'var(--fg-muted)',
    tertiary: 'var(--fg-subtle)',
    inverse: 'var(--bg)',
  },
  accent: {
    main: 'var(--accent)',
    hover: 'var(--accent-hover)',
    glow: 'var(--accent-wash)',
    faint: 'var(--accent-wash)',
  },
  accentAlt: {
    main: 'var(--gold)',
    faint: 'var(--gold-wash)',
  },
  overlay: {
    scrim: 'rgba(16, 20, 15, 0.50)',
  },
} as const;

export const shadows = {
  darkPanel: '0 10px 28px rgba(0, 0, 0, 0.22)',
  darkPop: '0 24px 72px rgba(0, 0, 0, 0.36)',
  lightPanel: '0 1px 0 rgba(255, 255, 255, 0.60) inset, 0 8px 28px rgba(23, 32, 27, 0.08)',
  lightPop: '0 18px 50px rgba(23, 32, 27, 0.16)',
} as const;

// The monospace stack for IDs, tokens, code snippets. A literal (not a `var(--...)`
// shim) on purpose: the mono family does NOT flip with light/dark, and both apps
// already load Geist Mono under different CSS var names (--con-mono / --font-mono),
// so a shared literal gives shared components one identical mono without depending
// on either app's CSS var. Use this in @connectai/ui components instead of an app var.
export const fontMono = "'Geist Mono', ui-monospace, 'SFMono-Regular', Menlo, monospace";
