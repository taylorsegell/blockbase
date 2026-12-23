import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { rebuildIndex } from '@blockbase/core';
import { locksIn, removeCatalog, snapshot, tagCatalog, tagsBySlug, writeTags } from '../../../packages/core/test/tag-catalog.mjs';
import { startPreviewServer } from '../dist/server/index.js';

const START = { a: ['icons', 'dark'], b: ['Icon', 'icons'], c: ['icon'], d: ['Hero', 'Logo Grid'] };
let root;
let server;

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

async function request(path, body, headers = {}) {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
  const response = await fetch(new URL(path, server.url), init);
  return { status: response.status, body: await response.json() };
}

const change = (value, apply = true) => request('/api/tags/change', { change: value, apply });
const mergeIcons = { kind: 'merge', sources: ['icons'], target: 'icon' };
const saveTags = (slug, tags) => request('/api/tags', { componentId: slug, tags });
const pageTags = async () => Object.fromEntries((await request('/api/catalog')).body.entries.map(({ slug, tags }) => [slug, tags]));

before(async () => {
  delete process.env.BLOCKBASE_HISTORY;
  root = await tagCatalog(START);
  server = await startPreviewServer({ catalogRoot: root, port: await freePort() });
});

beforeEach(async () => {
  await rm(join(root, 'tags.json'), { force: true });
  for (const [slug, tags] of Object.entries(START)) await writeTags(root, slug, tags);
});

after(async () => {
  await server?.close();
  if (root) await removeCatalog(root);
});

test('should preview a change without making it', async () => {
  const before = await snapshot(root);
  const preview = await change(mergeIcons, false);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.affectedBlocks, 2);
  assert.equal(preview.body.commit, undefined);
  assert.deepEqual(await snapshot(root), before);
});

test('should apply a change and undo it', async () => {
  const applied = await change(mergeIcons);
  assert.equal(applied.status, 200);
  assert.match(applied.body.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(await pageTags(), { ...START, a: ['icon', 'dark'], b: ['icon'] });
  const undone = await request('/api/tags/undo', { commit: applied.body.commit });
  assert.equal(undone.status, 200);
  assert.deepEqual(await pageTags(), START);
  assert.deepEqual(await tagsBySlug(root), START);
});

test('should refuse to undo after a later change', async () => {
  const applied = await change(mergeIcons);
  assert.equal((await saveTags('c', ['icon', 'later'])).status, 200);
  const before = await snapshot(root);
  const refused = await request('/api/tags/undo', { commit: applied.body.commit });
  assert.deepEqual([refused.status, refused.body.code], [409, 'HISTORY_CHANGED']);
  assert.deepEqual(await snapshot(root), before);
});

test('should keep a dismissed suggestion hidden in a new audit', async () => {
  const [group] = (await request('/api/tags/audit')).body.groups;
  const dismissed = await request('/api/tags/dismiss', { tags: group.tags.map(({ tag }) => tag) });
  assert.equal(dismissed.status, 200);
  const audit = await request('/api/tags/audit');
  assert.deepEqual([audit.body.groups, audit.body.totals.dismissedGroups], [[], 1]);
});

test('should save an old wording from an outdated page as the kept tag', async () => {
  await change(mergeIcons);
  const saved = await saveTags('a', ['icons', 'dark']);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.redirects, [{ from: 'icons', to: 'icon' }]);
  assert.deepEqual((await tagsBySlug(root)).a, ['icon', 'dark']);
  const added = await saveTags('d', ['Hero', 'Logo Grid', 'Icons']);
  assert.deepEqual(added.body.redirects, [{ from: 'icons', to: 'icon' }]);
  assert.deepEqual((await tagsBySlug(root)).d, ['Hero', 'Logo Grid', 'icon']);
  assert.deepEqual((await saveTags('c', ['icon'])).body.redirects, []);
});

test('should keep and remove stored tags with capitals or spaces', async () => {
  await saveTags('d', ['Hero', 'Logo Grid']);
  assert.deepEqual((await tagsBySlug(root)).d, ['Hero', 'Logo Grid']);
  await saveTags('d', ['Logo Grid']);
  assert.deepEqual((await tagsBySlug(root)).d, ['Logo Grid']);
  await saveTags('d', []);
  assert.deepEqual((await tagsBySlug(root)).d, []);
});

test('should answer 409 for a merge and an undo while a block is locked', async () => {
  const applied = await change({ kind: 'rename', source: 'dark', target: 'night' });
  const lock = join(root, 'components/local/b.lock');
  await writeFile(lock, JSON.stringify({ pid: process.pid, hostname: hostname(), token: 'running' }));
  try {
    const merge = await change(mergeIcons);
    assert.deepEqual([merge.status, merge.body.code], [409, 'STORE_LOCKED']);
    const undo = await request('/api/tags/undo', { commit: applied.body.commit });
    assert.deepEqual([undo.status, undo.body.code], [409, 'HISTORY_BUSY']);
  } finally {
    await rm(lock);
  }
  assert.deepEqual(await locksIn(root), []);
  assert.equal((await change(mergeIcons)).status, 200);
});

test('should refuse invalid bodies, unknown tags, conflicts and a foreign origin without a write', async () => {
  const before = await snapshot(root);
  for (const [path, body, status] of [
    ['/api/tags/change', { change: mergeIcons }, 400],
    ['/api/tags/change', { change: { kind: 'other' }, apply: true }, 400],
    ['/api/tags/change', { change: { kind: 'merge', sources: [], target: 'icon' }, apply: true }, 400],
    ['/api/tags/change', { change: { kind: 'merge', sources: [1], target: 'icon' }, apply: true }, 400],
    ['/api/tags/change', { change: { kind: 'delete' }, apply: true }, 400],
    ['/api/tags/change', { change: { kind: 'rename', source: 'dark', target: 'two words' }, apply: true }, 400],
    ['/api/tags/change', { change: { kind: 'delete', source: 'missing' }, apply: true }, 404],
    ['/api/tags/change', { change: { kind: 'rename', source: 'dark', target: 'icon' }, apply: true }, 409],
    ['/api/tags/dismiss', { tags: [] }, 400],
    ['/api/tags/undo', {}, 400],
    ['/api/tags/other', {}, 404],
  ]) {
    const refused = await request(path, body);
    assert.equal(refused.status, status, JSON.stringify(body));
    assert.ok(refused.body.code && refused.body.message);
  }
  for (const path of ['/api/tags/change', '/api/tags/dismiss', '/api/tags/undo']) {
    assert.equal((await request(path, { change: mergeIcons, apply: true }, { Origin: 'https://example.com' })).status, 403);
  }
  assert.deepEqual(await snapshot(root), before);
});

test('should answer 503 when history is off', async () => {
  process.env.BLOCKBASE_HISTORY = 'off';
  try {
    const refused = await change(mergeIcons);
    assert.deepEqual([refused.status, refused.body.code], [503, 'HISTORY_UNAVAILABLE']);
  } finally {
    delete process.env.BLOCKBASE_HISTORY;
  }
});

test('should answer 500 when a change fails and is rolled back', async () => {
  // A folder where the search index belongs makes the last step of the change fail.
  const index = join(root, 'index.sqlite');
  await rm(index);
  await mkdir(join(index, 'in-the-way'), { recursive: true });
  try {
    const failed = await change(mergeIcons);
    assert.deepEqual([failed.status, failed.body.code], [500, 'ORGANIZE_TAG_CHANGE_FAILED']);
    assert.deepEqual(await pageTags(), START);
  } finally {
    await rm(index, { recursive: true });
    await rebuildIndex({ catalogRoot: root });
  }
});

test('should send one refresh for a change to several blocks', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const client = await (await fetch(new URL('/@vite/client', server.url))).text();
  const token = client.match(/wsToken = "([^"]+)"/)[1];
  const socket = new WebSocket(`${server.url.replace('http', 'ws')}?token=${token}`, 'vite-hmr');
  let refreshes = 0;
  socket.addEventListener('message', ({ data }) => {
    if (JSON.parse(data).event === 'blockbase:catalog-changed') refreshes += 1;
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  try {
    assert.equal((await change(mergeIcons)).body.affectedBlocks, 2);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(refreshes, 1);
  } finally {
    socket.close();
  }
});
