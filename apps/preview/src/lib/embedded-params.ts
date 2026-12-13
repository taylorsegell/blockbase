import { DEFAULT_THEME, parseTheme, type ThemeMode } from './themes-config.ts';

/** Query parameters the VS Code extension adds: `/?embedded=1&host=vscode&theme=<light|dark>`. */
export type EmbeddedParams = { embedded: boolean; host?: 'vscode'; theme?: ThemeMode };

export const THEME_MESSAGE_TYPE = 'blockbase:theme';

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark';
}

export function parseEmbeddedParams(search: string): EmbeddedParams {
  const query = search.split('#', 1)[0];
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  const result: EmbeddedParams = { embedded: params.get('embedded') === '1' };
  if (params.get('host') === 'vscode') result.host = 'vscode';
  const theme = params.get('theme');
  if (isThemeMode(theme)) result.theme = theme;
  return result;
}

export type InitialThemeInput = {
  embedded: boolean;
  urlTheme?: ThemeMode;
  /** Read lazily: in embedded mode storage is never read. */
  storedTheme: () => string | null | undefined;
  fallback: string;
};

/**
 * Embedded pages follow the URL theme (or the fallback) and never touch storage
 * (`persist: false`); standalone pages keep the stored theme exactly as before.
 */
export function resolveInitialTheme({ embedded, urlTheme, storedTheme, fallback }: InitialThemeInput): {
  theme: string;
  persist: boolean;
} {
  if (embedded) {
    return { theme: urlTheme ? `${parseTheme(DEFAULT_THEME).colorTheme}-${urlTheme}` : fallback, persist: false };
  }
  return { theme: storedTheme() || fallback, persist: true };
}

/** Accepts only `{ type: "blockbase:theme", theme: "light" | "dark" }` with no other key. */
export function parseThemeMessage(data: unknown): ThemeMode | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const keys = Object.keys(data);
  if (keys.length !== 2) return undefined;
  const message = data as { type?: unknown; theme?: unknown };
  if (message.type !== THEME_MESSAGE_TYPE || !isThemeMode(message.theme)) return undefined;
  return message.theme;
}
