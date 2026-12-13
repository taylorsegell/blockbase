import { DEFAULT_THEME, parseTheme, type ThemeMode } from './themes-config.ts';

/** The page parameters the VS Code extension sets: `?embedded=1&host=vscode&theme=<light|dark>`. */
export type EmbeddedParams = { embedded: boolean; host: 'vscode' | undefined; theme: ThemeMode | undefined };

export const THEME_MESSAGE_TYPE = 'blockbase:theme';

function themeMode(value: unknown): ThemeMode | undefined {
  return value === 'light' || value === 'dark' ? value : undefined;
}

export function parseEmbeddedParams(search: string): EmbeddedParams {
  // A hash fragment is never part of the query, even when a caller passes a whole URL tail.
  const params = new URLSearchParams(search.split('#')[0]);
  return {
    embedded: params.get('embedded') === '1',
    host: params.get('host') === 'vscode' ? 'vscode' : undefined,
    theme: themeMode(params.get('theme')),
  };
}

export type InitialThemeInput = {
  embedded: boolean;
  urlTheme: ThemeMode | undefined;
  storedTheme: string | null | undefined;
  fallback: string;
};

/**
 * Embedded pages take the IDE's light/dark choice from the URL (or the fallback) and never read
 * or write the stored theme. Standalone pages keep today's behavior: stored theme, else fallback.
 */
export function resolveInitialTheme(input: InitialThemeInput): { theme: string; persist: boolean } {
  if (input.embedded) {
    if (!input.urlTheme) return { theme: input.fallback, persist: false };
    return { theme: `${parseTheme(DEFAULT_THEME).colorTheme}-${input.urlTheme}`, persist: false };
  }
  return { theme: input.storedTheme || input.fallback, persist: true };
}

/** Whether a user-driven theme change is written to storage. */
export function themeChangePersists(embedded: boolean): boolean {
  return !embedded;
}

/** Accepts exactly `{ type: "blockbase:theme", theme: "light" | "dark" }`; anything else is undefined. */
export function parseThemeMessage(data: unknown): ThemeMode | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const message = data as { type?: unknown; theme?: unknown };
  return message.type === THEME_MESSAGE_TYPE ? themeMode(message.theme) : undefined;
}
