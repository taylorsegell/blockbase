import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseEmbeddedParams,
  parseThemeMessage,
  resolveInitialTheme,
  themeChangePersists,
} from '../src/lib/embedded-params.ts';

/** Embedded input whose stored theme throws when read, so any storage read fails the test. */
function embeddedInput(urlTheme) {
  return {
    embedded: true,
    urlTheme,
    fallback: 'blocks-dark',
    get storedTheme() {
      throw new Error('storage must not be read in embedded mode');
    },
  };
}

test('E1: the extension URL parses to embedded, vscode and dark', () => {
  assert.deepEqual(parseEmbeddedParams('?embedded=1&host=vscode&theme=dark'), {
    embedded: true, host: 'vscode', theme: 'dark',
  });
});

test('E2: an unknown theme value is ignored', () => {
  assert.equal(parseEmbeddedParams('?embedded=1&theme=purple').theme, undefined);
});

test('E3: embedded=0 or absent means not embedded, and the URL theme is ignored', () => {
  assert.equal(parseEmbeddedParams('?embedded=0&host=vscode&theme=light').embedded, false);
  const absent = parseEmbeddedParams('?host=vscode&theme=light');
  assert.deepEqual(absent, { embedded: false, host: 'vscode', theme: 'light' });
  assert.deepEqual(
    resolveInitialTheme({ embedded: false, urlTheme: 'light', storedTheme: 'blocks-dark', fallback: 'blocks-dark' }),
    { theme: 'blocks-dark', persist: true },
  );
});

test('E4: an unknown host is ignored', () => {
  assert.equal(parseEmbeddedParams('?embedded=1&host=other').host, undefined);
});

test('E5: in embedded mode the URL theme beats a stored theme and is not persisted', () => {
  assert.deepEqual(
    resolveInitialTheme({ embedded: true, urlTheme: 'dark', storedTheme: 'vercel-light', fallback: 'blocks-dark' }),
    { theme: 'blocks-dark', persist: false },
  );
  assert.deepEqual(
    resolveInitialTheme(embeddedInput(undefined)),
    { theme: 'blocks-dark', persist: false },
  );
});

test('E6: outside embedded mode the stored theme wins as today', () => {
  assert.deepEqual(
    resolveInitialTheme({ embedded: false, urlTheme: 'light', storedTheme: 'vercel-dark', fallback: 'blocks-dark' }),
    { theme: 'vercel-dark', persist: true },
  );
  assert.deepEqual(
    resolveInitialTheme({ embedded: false, urlTheme: undefined, storedTheme: null, fallback: 'blocks-dark' }),
    { theme: 'blocks-dark', persist: true },
  );
});

test('E7: only a strict blockbase:theme message yields a theme', () => {
  assert.equal(parseThemeMessage({ type: 'blockbase:theme', theme: 'light' }), 'light');
  assert.equal(parseThemeMessage({ type: 'blockbase:theme', theme: 'dark' }), 'dark');
  for (const bad of [
    { type: 'blockbase:other', theme: 'light' },
    { type: 'blockbase:theme' },
    { type: 'blockbase:theme', theme: 'purple' },
    null, undefined, 'blockbase:theme', 7, ['blockbase:theme', 'light'],
  ]) {
    assert.equal(parseThemeMessage(bad), undefined, JSON.stringify(bad));
  }
});

test('E8: the hash and unrelated parameters do not affect parsing', () => {
  assert.deepEqual(parseEmbeddedParams('?foo=bar&embedded=1&theme=light&host=vscode#/block/x?theme=dark'), {
    embedded: true, host: 'vscode', theme: 'light',
  });
  assert.deepEqual(parseEmbeddedParams(''), { embedded: false, host: undefined, theme: undefined });
});

test('E9: embedded theme=light resolves to blocks-light without reading storage', () => {
  assert.deepEqual(
    resolveInitialTheme(embeddedInput('light')),
    { theme: 'blocks-light', persist: false },
  );
});

test('E10: a user theme change persists only outside embedded mode', () => {
  assert.equal(themeChangePersists(true), false);
  assert.equal(themeChangePersists(false), true);
});
