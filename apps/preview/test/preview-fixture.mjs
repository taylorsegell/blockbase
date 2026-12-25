import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPreviewServer } from '../dist/server/index.js';

let cache;

export function startTestPreview(options) {
  if (!cache) {
    cache = mkdtempSync(join(tmpdir(), 'blockbase-test-cache-'));
    // Vite can still write optimizer files after close(), so clean up at worker exit.
    process.once('exit', () => rmSync(cache, { recursive: true, force: true }));
  }
  const previousCache = process.env.XDG_CACHE_HOME;
  try {
    // The server reads XDG_CACHE_HOME when it builds the Vite config, before its first await.
    process.env.XDG_CACHE_HOME = cache;
    return startPreviewServer(options);
  } finally {
    if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previousCache;
  }
}
