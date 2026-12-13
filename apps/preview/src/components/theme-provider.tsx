import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  applyThemeToDocument,
  DEFAULT_THEME,
  parseTheme,
  THEME_STORAGE_KEY,
  type ThemeMode,
} from '@/lib/themes-config';
import {
  parseEmbeddedParams,
  parseThemeMessage,
  resolveInitialTheme,
  themeChangePersists,
} from '@/lib/embedded-params';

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
  // Embedded (inside the IDE): the URL theme wins for this load and storage is never read or written.
  const [embedded] = useState(
    () => typeof window !== 'undefined' && parseEmbeddedParams(window.location.search).embedded,
  );
  const [theme, setThemeState] = useState(() => {
    if (typeof window === 'undefined') return defaultTheme;
    const urlTheme = parseEmbeddedParams(window.location.search).theme;
    return resolveInitialTheme({
      embedded,
      urlTheme,
      get storedTheme() {
        return window.localStorage.getItem(THEME_STORAGE_KEY);
      },
      fallback: defaultTheme,
    }).theme;
  });

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    if (embedded) return;
    const syncTheme = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) setThemeState(event.newValue || defaultTheme);
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, [defaultTheme, embedded]);

  const setTheme = useCallback((next: string) => {
    if (themeChangePersists(embedded)) window.localStorage.setItem(THEME_STORAGE_KEY, next);
    setThemeState(next);
  }, [embedded]);

  const { colorTheme, mode } = parseTheme(theme);

  // The IDE relays later light/dark changes; accepted only when embedded and only from the parent.
  useEffect(() => {
    if (!embedded) return;
    const applyIdeTheme = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const next = parseThemeMessage(event.data);
      if (next) setThemeState((current) => `${parseTheme(current).colorTheme}-${next}`);
    };
    window.addEventListener('message', applyIdeTheme);
    return () => window.removeEventListener('message', applyIdeTheme);
  }, [embedded]);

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
