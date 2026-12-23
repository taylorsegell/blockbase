import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createCatalogRefresh } from '../dist/server/catalog-refresh.js';

/** Longer than the pause that groups file events. */
const APART = 150;

async function withBlocks(body) {
  const root = await mkdtemp(join(tmpdir(), 'blockbase-refresh-'));
  const path = (slug) => join(root, 'local', slug, 'component.json');
  const write = async (slug, text) => {
    await mkdir(join(root, 'local', slug), { recursive: true });
    await writeFile(`${path(slug)}.tmp-1`, text);
    await rename(`${path(slug)}.tmp-1`, path(slug));
  };
  let sent = 0;
  try {
    for (const slug of ['a', 'b', 'c']) await write(slug, 'old');
    await body({ ...createCatalogRefresh(root, () => { sent += 1; }), path, write, sent: () => sent });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('should announce one change once, however far apart its file events arrive', () => withBlocks(async ({ asOneChange, fileChanged, path, write, sent }) => {
  await asOneChange(async () => {
    await write('a', 'new');
    fileChanged(path('a'));
    await pause(APART);
    await write('b', 'new');
    assert.equal(sent(), 0, 'nothing is announced halfway');
  });
  assert.equal(sent(), 1);
  await pause(APART);
  fileChanged(path('b'));
  await pause(APART);
  fileChanged(path('b'));
  await pause(APART);
  assert.equal(sent(), 1);
}));

test('should still announce what another program does to the same files afterwards', () => withBlocks(async ({ asOneChange, fileChanged, path, write, sent }) => {
  await asOneChange(async () => {
    await write('a', 'new');
    await rm(path('b'));
  });
  fileChanged(path('a'));
  fileChanged(path('b'));
  await pause(APART);
  assert.equal(sent(), 1);
  let expected = 1;
  for (const change of [() => write('a', 'other'), () => rm(path('a')), () => write('b', 'back'), () => rm(path('b'))]) {
    const file = [1, 2].includes(expected) ? path('a') : path('b');
    await change();
    fileChanged(file);
    await pause(APART);
    assert.equal(sent(), (expected += 1));
  }
}));

test('should announce a failed change that rewrote files, and nothing for a refused one', () => withBlocks(async ({ asOneChange, write, sent }) => {
  await assert.rejects(asOneChange(async () => { throw new Error('refused'); }), /refused/);
  assert.equal(sent(), 0);
  await assert.rejects(asOneChange(async () => {
    await write('a', 'new');
    await write('a', 'old');
    throw new Error('failed');
  }), /failed/);
  assert.equal(sent(), 1);
}));

test('should announce another program\'s edit made during a change', () => withBlocks(async ({ asOneChange, fileChanged, path, write, sent }) => {
  await write('c', 'edited just before');
  fileChanged(path('c'));
  await asOneChange(() => pause(APART));
  assert.equal(sent(), 1);
  await pause(APART);
  assert.equal(sent(), 1);
}));
