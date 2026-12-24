export type ThemeMode = 'light' | 'dark';

export interface ThemeConfig {
  name: string;
  title: string;
  primaryLight: string;
  primaryDark: string;
}

export const themes: ThemeConfig[] = [
  {
    name: 'arkitect',
    title: 'Arkitect',
    primaryLight: '#ec5c13',
    primaryDark: '#ec5c13',
  },
  {
    name: 'modern-minimal',
    title: 'Modern Minimal',
    primaryLight: 'oklch(0.62 0.19 259.81)',
    primaryDark: 'oklch(0.62 0.19 259.81)',
  },
  {
    name: 'catppuccin',
    title: 'Catppuccin',
    primaryLight: 'oklch(0.55 0.25 297.02)',
    primaryDark: 'oklch(0.79 0.12 304.77)',
  },
  {
    name: 'vercel',
    title: 'Vercel',
    primaryLight: 'oklch(0 0 0)',
    primaryDark: 'oklch(1 0 0)',
  },
  {
    name: 'github',
    title: 'GitHub',
    primaryLight: 'oklch(0.52 0.16 145)',
    primaryDark: 'oklch(0.62 0.16 145)',
  },
  {
    name: 'neo-brutalism',
    title: 'Neo Brutalism',
    primaryLight: 'oklch(0.65 0.24 26.97)',
    primaryDark: 'oklch(0.70 0.19 23.19)',
  },
  {
    name: 'cyberpunk',
    title: 'Cyberpunk',
    primaryLight: 'oklch(0.67 0.29 341.41)',
    primaryDark: 'oklch(0.67 0.29 341.41)',
  },
];

export const DEFAULT_COLOR_THEME = 'arkitect';
export const DEFAULT_THEME = `${DEFAULT_COLOR_THEME}-dark`;
export const THEME_STORAGE_KEY = 'blocks-preview-theme';

/** Unknown names (including the retired `blocks` theme) resolve to the default theme. */
export function parseTheme(theme: string | undefined): {
  colorTheme: string;
  mode: ThemeMode;
} {
  const match = theme?.match(/^(.+)-(light|dark)$/);
  if (!match) return { colorTheme: DEFAULT_COLOR_THEME, mode: 'dark' };
  const known = themes.some((entry) => entry.name === match[1]);
  return { colorTheme: known ? match[1] : DEFAULT_COLOR_THEME, mode: match[2] as ThemeMode };
}

/** A stored or passed theme string, rewritten to one this build still ships. */
export function normalizeTheme(theme: string | undefined): string {
  const { colorTheme, mode } = parseTheme(theme);
  return `${colorTheme}-${mode}`;
}

export function applyThemeToDocument(theme: string) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.classList.toggle('dark', theme.endsWith('-dark'));
}
