import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { importSource } from '@blockbase/core';
import { startPreviewServer } from '../dist/server/index.js';

const SECRET = 'OUTSIDE-SECRET-TEXT';
// A blank line, an unmatched quote, tabs, CRLF, non-ASCII text and no final newline, so any change to the text shows.
const CARD_FILES = {
  'Card.tsx': `import { label } from './lib/label';\nimport './Card.css';\n\nexport function Card() {\n\treturn <p className="card">Don't {label}</p>;\n}\n`,
  'Card.css': '.card { color: red; }\r\n\r\n.card::after { content: "é → 漢字"; }',
  'lib/label.ts': `export const label = 'nested';\n`,
};
const DEMO = `import { Card } from '@block';\n\nexport default function Demo() { return <Card />; }\n`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let dir;
let catalogRoot;
let outside;
let server;
let base;
let card;
let solo;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const filesPath = (id) => `/api/components/${id}/files`;
const originalOf = (imported) => join(imported.packagePath, 'revisions', imported.revisionId.replace(/^sha256:/, ''), 'original');

async function get(path, init) {
  const res = await fetch(base + path, init);
  const text = await res.text();
  return { res, text, body: JSON.parse(text) };
}

function assertRefused({ res, text, body }, label, statuses = [404]) {
  assert.ok(statuses.includes(res.status), `${label}: ${res.status}`);
  assert.deepEqual(Object.keys(body).sort(), ['code', 'message'], label);
  assert.ok(!text.includes(SECRET), `${label} leaked the outside file`);
}

async function importSolo(slug, name) {
  const file = join(dir, `${name}.tsx`);
  await writeFile(file, `export function ${name}() { return <div>${name}</div>; }\n`);
  return importSource(file, { catalogRoot, namespace: 'fixture', slug, displayName: name });
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'blockbase-component-files-'));
  catalogRoot = join(dir, 'catalog');
  outside = join(dir, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'secret.tsx'), `export const secret = '${SECRET}';\n`);

  const source = join(dir, 'card');
  for (const [path, content] of Object.entries(CARD_FILES)) {
    await mkdir(dirname(join(source, path)), { recursive: true });
    await writeFile(join(source, path), content);
  }
  await writeFile(join(source, 'photo.png'), PNG);
  card = await importSource(source, { catalogRoot, namespace: 'fixture', slug: 'card', displayName: 'Card', entryPoint: 'Card.tsx' });
  await writeFile(join(card.packagePath, 'demo.tsx'), DEMO);
  solo = await importSolo('solo', 'Solo');

  server = await startPreviewServer({ catalogRoot, port: await freePort() });
  base = server.url.replace(/\/$/, '');
});

after(async () => {
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('serves every component file and the demo exactly as stored', async () => {
  const { res, body } = await get(filesPath(card.manifest.componentId));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(body.componentId, card.manifest.componentId);
  assert.equal(body.revisionId, card.revisionId);
  assert.equal(body.entryPoint, 'Card.tsx');
  assert.deepEqual(body.files.map(({ path }) => path), ['Card.css', 'Card.tsx', 'lib/label.ts']);
  for (const { path, content } of body.files) {
    assert.ok(Buffer.from(content, 'utf8').equals(await readFile(join(originalOf(card), path))), path);
  }
  assert.deepEqual(body.demo, { path: 'demo.tsx', content: DEMO });

  const single = (await get(filesPath(solo.manifest.componentId))).body;
  assert.deepEqual(single.files.map(({ path }) => path), ['Solo.tsx']);
  assert.equal(single.entryPoint, 'Solo.tsx');
  assert.equal(single.demo, null);
});

test("refuses file requests outside the component's own files", async () => {
  const id = card.manifest.componentId;
  for (const [label, path] of Object.entries({
    'an unknown ID': filesPath('cmp_fixture_nope'),
    'a slug instead of an ID': filesPath('card'),
    'encoded traversal': filesPath('..%2F..%2F..%2Foutside'),
    'encoded traversal after an ID': filesPath(`${id}%2F..%2F..%2Foutside`),
    'a malformed percent escape': filesPath('%E0%A4%A'),
    'an extra segment': `${filesPath(id)}/Card.tsx`,
    'an extra traversal segment': `${filesPath(id)}/..%2F..%2Foutside%2Fsecret.tsx`,
  })) assertRefused(await get(path), label);

  assertRefused(await get(filesPath(id), { method: 'POST' }), 'a POST without JSON', [415]);
  assertRefused(await get(filesPath(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 'a JSON POST');

  const foreign = await new Promise((resolve, reject) => {
    const { hostname, port } = new URL(base);
    request({ hostname, port, path: filesPath(id), headers: { Host: 'evil.example' } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    }).on('error', reject).end();
  });
  assert.equal(foreign.status, 403);
  assert.ok(!foreign.text.includes('className="card"'));

  const linked = await importSolo('linked-file', 'LinkedFile');
  await symlink(join(outside, 'secret.tsx'), join(linked.packagePath, 'demo.tsx'));
  await symlink(join(outside, 'secret.tsx'), join(originalOf(linked), 'secret.tsx'));
  const folder = await importSolo('linked-folder', 'LinkedFolder');
  await rename(originalOf(folder), join(dir, 'moved-original'));
  await symlink(outside, originalOf(folder));
  const missing = await importSolo('missing-folder', 'MissingFolder');
  await rm(originalOf(missing), { recursive: true });
  // The server reads the new components once its watcher sees them.
  const end = Date.now() + 10_000;
  while ((await get('/api/catalog')).body.entries.length < 5) {
    assert.ok(Date.now() < end, 'the server never listed the new components');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const links = await get(filesPath(linked.manifest.componentId));
  assert.equal(links.res.status, 200);
  assert.deepEqual(links.body.files.map(({ path }) => path), ['LinkedFile.tsx']);
  assert.equal(links.body.demo, null);
  assert.ok(!links.text.includes(SECRET));
  assertRefused(await get(filesPath(folder.manifest.componentId)), 'an original folder that is a link');
  assertRefused(await get(filesPath(missing.manifest.componentId)), 'a missing original folder', [500]);
});
