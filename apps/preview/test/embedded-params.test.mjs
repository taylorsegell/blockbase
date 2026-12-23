import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEmbeddedParams, parseThemeMessage, resolveInitialTheme } from '../src/lib/embedded-params.ts';

const throwingStorage = () => {
  throw new Error('storage must not be read in embedded mode');
};

test('E1 parses the VS Code embedded URL', () => {
  assert.deepEqual(parseEmbeddedParams('?embedded=1&host=vscode&theme=dark'), { embedded: true, host: 'vscode', theme: 'dark' });
});

test('E2 ignores an unknown theme value', () => {
  assert.deepEqual(parseEmbeddedParams('?embedded=1&host=vscode&theme=purple'), { embedded: true, host: 'vscode' });
});

test('E3 embedded=0 or absent is not embedded, and the URL theme is then ignored', () => {
  assert.deepEqual(parseEmbeddedParams('?embedded=0&host=vscode&theme=light'), { embedded: false, host: 'vscode', theme: 'light' });
  assert.deepEqual(parseEmbeddedParams('?theme=light'), { embedded: false, theme: 'light' });
  assert.deepEqual(parseEmbeddedParams(''), { embedded: false });
  assert.deepEqual(
    resolveInitialTheme({ embedded: false, urlTheme: 'light', storedTheme: () => null, fallback: 'arkitect-dark' }),
    { theme: 'arkitect-dark', persist: true },
  );
});

test('E4 ignores an unknown host', () => {
  assert.deepEqual(parseEmbeddedParams('?embedded=1&host=other&theme=dark'), { embedded: true, theme: 'dark' });
});

test('should apply the URL theme only in embedded mode and report persist false (E5)', () => {
  assert.deepEqual(
    resolveInitialTheme({ embedded: true, urlTheme: 'dark', storedTheme: () => 'catppuccin-light', fallback: 'arkitect-dark' }),
    { theme: 'arkitect-dark', persist: false },
  );
});

test('E6 outside embedded mode the stored theme wins and persists as today', () => {
  assert.deepEqual(
    resolveInitialTheme({ embedded: false, urlTheme: 'dark', storedTheme: () => 'catppuccin-light', fallback: 'arkitect-dark' }),
    { theme: 'catppuccin-light', persist: true },
  );
  assert.deepEqual(
    resolveInitialTheme({ embedded: false, storedTheme: () => '', fallback: 'arkitect-dark' }),
    { theme: 'arkitect-dark', persist: true },
  );
});

test('E7 parseThemeMessage accepts only the strict theme message', () => {
  assert.equal(parseThemeMessage({ type: 'blockbase:theme', theme: 'light' }), 'light');
  assert.equal(parseThemeMessage({ type: 'blockbase:theme', theme: 'dark' }), 'dark');
  for (const data of [
    { type: 'blockbase:other', theme: 'light' },
    { type: 'blockbase:theme' },
    { type: 'blockbase:theme', theme: 'purple' },
    { type: 'blockbase:theme', theme: 'light', extra: true },
    null, undefined, 'blockbase:theme', 42, ['blockbase:theme', 'light'],
  ]) {
    assert.equal(parseThemeMessage(data), undefined, JSON.stringify(data));
  }
});

test('E8 the hash fragment and unrelated parameters do not affect parsing', () => {
  assert.deepEqual(
    parseEmbeddedParams('?foo=bar&embedded=1&host=vscode&theme=light&x=1#/blocks/theme=dark'),
    { embedded: true, host: 'vscode', theme: 'light' },
  );
  assert.deepEqual(parseEmbeddedParams('embedded=1&theme=dark'), { embedded: true, theme: 'dark' });
});

test('E9 embedded theme=light resolves to arkitect-light without reading storage', () => {
  assert.deepEqual(
    resolveInitialTheme({ embedded: true, urlTheme: 'light', storedTheme: throwingStorage, fallback: 'arkitect-dark' }),
    { theme: 'arkitect-light', persist: false },
  );
  assert.deepEqual(
    resolveInitialTheme({ embedded: true, storedTheme: throwingStorage, fallback: 'arkitect-dark' }),
    { theme: 'arkitect-dark', persist: false },
  );
});

test('E10 a user-driven theme change persists only outside embedded mode', () => {
  assert.equal(resolveInitialTheme({ embedded: true, storedTheme: throwingStorage, fallback: 'arkitect-dark' }).persist, false);
  assert.equal(resolveInitialTheme({ embedded: false, storedTheme: () => null, fallback: 'arkitect-dark' }).persist, true);
});
