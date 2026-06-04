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

export const palette = {
  dark,
  light,
  status,
  bg: {
    page: dark.bg,
    surface: dark.panel,
    elevated: dark.panelRaised,
    inverse: dark.fgStrong,
  },
  border: {
    subtle: dark.line,
    default: dark.line,
    strong: dark.lineStrong,
  },
  text: {
    primary: dark.fg,
    secondary: dark.fgMuted,
    tertiary: dark.fgSubtle,
    inverse: dark.bg,
  },
  accent: {
    main: dark.accent,
    hover: dark.accentHover,
    glow: 'rgba(63, 155, 130, 0.30)',
    faint: 'rgba(63, 155, 130, 0.16)',
  },
  accentAlt: {
    main: dark.gold,
    faint: 'rgba(224, 184, 96, 0.16)',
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
