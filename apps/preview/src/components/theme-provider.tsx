import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  applyThemeToDocument,
  DEFAULT_THEME,
  normalizeTheme,
  parseTheme,
  THEME_STORAGE_KEY,
  type ThemeMode,
} from '@/lib/themes-config';
import { parseEmbeddedParams, parseThemeMessage, resolveInitialTheme } from '@/lib/embedded-params';

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultTheme?: string;
};

type ThemeProviderState = {
  theme: string;
  setTheme: (theme: string) => void;
  setColorTheme: (name: string) => void;
  setMode: (mode: ThemeMode) => void;
  colorTheme: string;
  mode: ThemeMode;
};

const ThemeProviderContext = createContext<ThemeProviderState | null>(null);

export function ThemeProvider({
  children,
  defaultTheme = DEFAULT_THEME,
}: ThemeProviderProps) {
  // Embedded pages (VS Code) follow the URL theme and never read or write storage.
  const [initial] = useState(() => {
    if (typeof window === 'undefined') return { theme: defaultTheme, persist: true };
    const params = parseEmbeddedParams(window.location.search);
    return resolveInitialTheme({
      embedded: params.embedded,
      urlTheme: params.theme,
      storedTheme: () => window.localStorage.getItem(THEME_STORAGE_KEY),
      fallback: defaultTheme,
    });
  });
  const persist = initial.persist;
  const [theme, setThemeState] = useState(() => normalizeTheme(initial.theme));

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    if (!persist) return;
    const syncTheme = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) setThemeState(normalizeTheme(event.newValue || defaultTheme));
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, [defaultTheme]);

  useEffect(() => {
    if (persist) return;
    const applyHostTheme = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const next = parseThemeMessage(event.data);
      if (next) setThemeState((current) => `${parseTheme(current).colorTheme}-${next}`);
    };
    window.addEventListener('message', applyHostTheme);
    return () => window.removeEventListener('message', applyHostTheme);
  }, [persist]);

  const setTheme = useCallback((next: string) => {
    if (persist) window.localStorage.setItem(THEME_STORAGE_KEY, next);
    setThemeState(next);
  }, [persist]);

  const { colorTheme, mode } = parseTheme(theme);

  const setColorTheme = useCallback(
    (name: string) => {
      setTheme(`${name}-${mode}`);
    },
    [mode, setTheme],
  );

  const setMode = useCallback(
    (next: ThemeMode) => {
      setTheme(`${colorTheme}-${next}`);
    },
    [colorTheme, setTheme],
  );

  const value = useMemo(
    () => ({ theme, setTheme, setColorTheme, setMode, colorTheme, mode }),
    [theme, setTheme, setColorTheme, setMode, colorTheme, mode],
  );

  return (
    <ThemeProviderContext.Provider value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeProviderContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
