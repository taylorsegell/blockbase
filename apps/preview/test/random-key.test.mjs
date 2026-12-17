import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { randomKey } from '../src/lib/random-key.ts';

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));

test('randomKey works where crypto.randomUUID is missing (insecure contexts)', (t) => {
  const original = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true, writable: true });
  t.after(() => {
    if (original) Object.defineProperty(crypto, 'randomUUID', original);
    else delete crypto.randomUUID;
  });
  assert.equal(crypto.randomUUID, undefined);
  const keys = new Set(Array.from({ length: 100 }, () => randomKey()));
  assert.equal(keys.size, 100);
  for (const key of keys) assert.match(key, /^[0-9a-f]{32}$/);
});

test('browser code under src never calls randomUUID (server code excepted)', () => {
  const offenders = [];
  for (const entry of readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const rel = relative(srcDir, path);
    if (rel.startsWith('server/')) continue;
    if (readFileSync(path, 'utf8').includes('randomUUID(')) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});
