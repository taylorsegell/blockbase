import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { listCatalogHistory } from '../../core/dist/store/history/index.js';
import { head, locksIn, removeCatalog, snapshot, tagCatalog, tagsBySlug } from '../../core/test/tag-catalog.mjs';

const executable = resolve(import.meta.dirname, '../dist/index.js');
const fixture = resolve(import.meta.dirname, '../../../tests/fixtures/sources/normalization/static-tailwind/StaticCard.tsx');

function run(root, args, input) {
  // The catalog is always named, and the home points at it too, so no run can reach a real catalog.
  return spawnSync(process.execPath, [executable, ...args, '--catalog', root], { encoding: 'utf8', input, env: { ...process.env, BLOCKBASE_HOME: root, BLOCKBASE_REMOTE_URL: '' } });
}

function invoke(root, args, input) {
  const result = run(root, [...args, '--json'], input);
  return { ...result, json: result.stdout.trim() ? JSON.parse(result.stdout) : null };
}

async function withCatalog(blocks, options, body) {
  const root = await tagCatalog(blocks, options);
  try {
    await body(root);
  } finally {
    await removeCatalog(root);
  }
}

const blocks = { a: ['icons', 'dark'], b: ['Icon', 'icons'], c: ['icon'], d: ['dark'] };

test('should preview by default, merge with --apply and undo in one step', () => withCatalog(blocks, {}, async (root) => {
  const before = await snapshot(root);
  for (const extra of [[], ['--dry-run']]) {
    const preview = invoke(root, ['tag', 'merge', 'icons', '--into', 'icon', ...extra]);
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(preview.json.data.applied, false);
    assert.deepEqual(preview.json.data.sources, [{ tag: 'icons', blocks: 2 }]);
    assert.equal(preview.json.data.commit, undefined);
  }
  assert.deepEqual(await snapshot(root), before);
  const applied = invoke(root, ['tag', 'merge', 'icons', '--into', 'icon', '--apply']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(applied.json.data.applied, true);
  assert.equal(applied.json.data.commit, await head(root));
  assert.deepEqual(applied.json.warnings, []);
  assert.deepEqual(await tagsBySlug(root), { a: ['icon', 'dark'], b: ['icon'], c: ['icon'], d: ['dark'] });
  assert.equal((await listCatalogHistory(root)).entries[0].operation, 'tag.merge');
  assert.equal(invoke(root, ['history', 'undo']).status, 0);
  assert.deepEqual(await tagsBySlug(root), blocks);
  assert.deepEqual(invoke(root, ['tag', 'aliases']).json.data.aliases, []);
}));

test('should rename, delete, list and forget', () => withCatalog(blocks, {}, async (root) => {
  assert.equal(invoke(root, ['tag', 'rename', 'dark', '--into', 'night', '--apply']).status, 0);
  assert.deepEqual(invoke(root, ['tag', 'aliases']).json.data.aliases, [{ from: 'dark', to: 'night' }]);
  assert.deepEqual((await tagsBySlug(root)).d, ['night']);
  const forgotten = invoke(root, ['tag', 'forget', 'Dark']);
  assert.deepEqual(forgotten.json.data, { removed: { from: 'dark', to: 'night' }, aliases: [] });
  assert.equal(invoke(root, ['tag', 'forget', 'dark']).status, 3);
  assert.equal(invoke(root, ['tag', 'delete', 'night', '--apply']).status, 0);
  assert.deepEqual(await tagsBySlug(root), { a: ['icons'], b: ['Icon', 'icons'], c: ['icon'], d: [] });
}));

test('should collapse the source names', () => withCatalog({ a: ['21st', 'x'], b: ['Kokonut UI', 'arkitect'] }, {}, async (root) => {
  const names = invoke(root, ['tag', 'merge', '--source-names', '--into', 'arkitect', '--apply']);
  assert.equal(names.status, 0, names.stderr);
  const tags = await tagsBySlug(root);
  assert.deepEqual(tags, { a: ['arkitect', 'x'], b: ['arkitect'] });
  assert.ok(names.json.data.aliasesAdded.length >= 16);
}));

test('should list the audit without a change', () => withCatalog(blocks, {}, async (root) => {
  const before = await snapshot(root);
  const { json, status } = invoke(root, ['tag', 'audit']);
  assert.equal(status, 0);
  assert.deepEqual(json.data.groups.map(({ kind, kept }) => [kind, kept.tag]), [['plural', 'icons']]);
  assert.match(run(root, ['tag', 'audit']).stdout, /keep icons: icons \(2\), Icon \(1\), icon \(1\)\. .+\n[\s\S]+Nothing was changed/);
  assert.deepEqual(await snapshot(root), before);
}));

test('should refuse with the documented exit code and no write', () => withCatalog(blocks, { aliases: { old: 'icon' } }, async (root) => {
  const before = await snapshot(root);
  for (const [args, status, code] of [
    [['merge', 'missing', '--into', 'icon'], 3, 'ORGANIZE_TAG_NOT_FOUND'],
    [['merge', 'icons', '--into', 'new-tag'], 3, 'ORGANIZE_TAG_NOT_FOUND'],
    [['merge', 'dark', '--into', 'dark'], 5, 'ORGANIZE_TAG_CONFLICT'],
    [['merge', 'icons', '--into', 'old', '--create'], 5, 'ORGANIZE_TAG_CONFLICT'],
    [['rename', 'dark', '--into', 'icon'], 5, 'ORGANIZE_TAG_CONFLICT'],
    [['rename', 'dark', '--into', 'two words'], 4, 'ORGANIZE_INVALID_TAG'],
    [['delete', 'missing'], 3, 'ORGANIZE_TAG_NOT_FOUND'],
  ]) {
    const refused = invoke(root, ['tag', ...args, '--apply']);
    assert.equal(refused.status, status, args.join(' '));
    assert.equal(refused.json.error.code, code, args.join(' '));
  }
  for (const args of [
    ['merge', 'icons', '--into', 'icon', '--dry-run', '--apply'],
    ['rename', 'dark', '--into', 'night', '--dry-run', '--apply'],
    ['delete', 'dark', '--dry-run', '--apply'],
    ['merge', '--into', 'icon'],
    ['merge', 'icons', '--source-names', '--into', 'icon'],
    ['merge', 'icons'],
    ['rename', 'dark'],
    ['delete', 'dark', '--into', 'icon'],
    ['add', 'a', '--tag', 'new', '--dry-run'],
    ['add', 'a', '--tag', 'new', '--apply'],
    ['remove', 'a', '--tag', 'dark', '--dry-run'],
    ['forget', 'old', '--dry-run'],
  ]) {
    const refused = invoke(root, ['tag', ...args]);
    assert.equal(refused.status, 2, args.join(' '));
    assert.equal(refused.json.error.code, 'INVALID_ARGUMENTS');
  }
  assert.deepEqual(await snapshot(root), before);
}));

test('should exit with 5 and write nothing while a block is locked', () => withCatalog(blocks, {}, async (root) => {
  const before = await snapshot(root);
  const lock = join(root, 'components/local/b.lock');
  await writeFile(lock, JSON.stringify({ pid: process.pid, hostname: hostname(), token: 'running' }));
  const refused = invoke(root, ['tag', 'merge', 'icons', '--into', 'icon', '--apply']);
  assert.equal(refused.status, 5, refused.stderr);
  assert.equal(refused.json.error.code, 'STORE_LOCKED');
  await rm(lock);
  assert.deepEqual(await snapshot(root), before);
}));

test('should exit with 10 when history is off', () => withCatalog(blocks, { history: false }, async (root) => {
  const before = await snapshot(root);
  const result = spawnSync(process.execPath, [executable, 'tag', 'delete', 'dark', '--apply', '--catalog', root], { encoding: 'utf8', env: { ...process.env, BLOCKBASE_HOME: root, BLOCKBASE_HISTORY: 'off' } });
  assert.equal(result.status, 10);
  assert.match(result.stderr, /HISTORY_UNAVAILABLE/);
  assert.deepEqual(await snapshot(root), before);
}));

test('should exit with 10 and write nothing when no restore point can be saved', () => withCatalog(blocks, {}, async (root) => {
  const lock = join(root, '.git/index.lock');
  await writeFile(lock, '');
  const before = await snapshot(root);
  const refused = invoke(root, ['tag', 'merge', 'icons', '--into', 'icon', '--apply']);
  assert.equal(refused.status, 10, refused.stderr);
  assert.equal(refused.json.error.code, 'HISTORY_FAILED');
  assert.match(refused.json.error.message, /nothing was changed/);
  assert.deepEqual(await snapshot(root), before);
  assert.deepEqual(await locksIn(root), []);
}));

test('should report redirects in both output modes', () => withCatalog(blocks, { aliases: { cards: 'card', 'logo grid': 'logo-grid' } }, async (root) => {
  const added = invoke(root, ['tag', 'add', 'a', '--tag', 'Logo Grid']);
  assert.deepEqual(added.json.data.redirected, { from: 'logo grid', to: 'logo-grid' });
  assert.deepEqual(added.json.warnings.map(({ code }) => code), ['TAG_REDIRECTED']);
  assert.match(run(root, ['tag', 'add', 'c', '--tag', 'cards']).stderr, /TAG_REDIRECTED.*"cards" as "card"/);
  assert.deepEqual((await tagsBySlug(root)).c, ['card', 'icon']);

  const importArgs = ['import', fixture, '--namespace', 'local', '--name', 'Static Card', '--tag', 'cards'];
  const imported = invoke(root, [...importArgs, '--slug', 'one']);
  assert.equal(imported.status, 0, imported.stderr);
  assert.deepEqual(imported.json.data.tagRedirects, [{ from: 'cards', to: 'card' }]);
  assert.deepEqual(imported.json.data.manifest.tags, ['card']);
  assert.deepEqual(imported.json.warnings.map(({ code }) => code), ['TAG_REDIRECTED']);
  assert.match(run(root, [...importArgs, '--slug', 'two']).stderr, /TAG_REDIRECTED/);

  for (const json of [true, false]) {
    const parked = invoke(root, ['inbox', 'add', '--path', fixture]);
    const args = ['inbox', 'import', parked.json.data.id, '--namespace', 'local', '--slug', `inbox-${json}`, '--name', 'Static Card', '--tag', 'cards'];
    const result = json ? invoke(root, args) : run(root, args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /TAG_REDIRECTED/);
    if (json) assert.deepEqual(result.json.data.tagRedirects, [{ from: 'cards', to: 'card' }]);
  }
}));

test('should name a malformed tags.json on import and on tag commands', () => withCatalog(blocks, {}, async (root) => {
  await writeFile(join(root, 'tags.json'), '{ nope');
  for (const args of [['import', fixture, '--namespace', 'local', '--slug', 'one', '--name', 'One'], ['tag', 'audit'], ['tag', 'add', 'a', '--tag', 'x'], ['tag', 'merge', 'icons', '--into', 'icon']]) {
    const refused = invoke(root, args);
    assert.equal(refused.status, 4, args.join(' '));
    assert.equal(refused.json.error.code, 'ORGANIZE_INVALID_TAG_RULES');
    assert.match(refused.json.error.message, /tags\.json/);
  }
  assert.deepEqual(await locksIn(root), []);
}));

test('should print a readable preview, result and warnings', () => withCatalog({ a: ['Logo Grid'], b: ['avatar'] }, {}, async (root) => {
  const args = ['tag', 'merge', 'Logo Grid', '--into', 'logo-grid', '--create'];
  const preview = run(root, [...args, '--dry-run']);
  assert.match(preview.stdout, /Logo Grid  1 block\n/);
  assert.match(preview.stdout, /Will be remembered:\n  logo grid -> logo-grid\nNothing was changed\.\n/);
  assert.ok(preview.stdout.includes(`Apply with: blockbase tag merge 'Logo Grid' --into logo-grid --create --catalog ${root} --apply\n`), preview.stdout);
  const applied = run(root, [...args, '--apply']);
  assert.equal(applied.stdout, `Merged 1 tag into "logo-grid" on 1 block.\nUndo with: blockbase history undo --catalog ${root}\n`);
  assert.match(run(root, ['tag', 'delete', 'avatar']).stderr, /TAG_AFFECTS_PLACEMENT/);
}));

test('should not offer undo when the change is missing from history', async () => {
  const { tagSummary } = await import('../dist/library.js');
  const data = { applied: true, kind: 'delete', sources: [{ tag: 'x', blocks: 1 }], affectedBlocks: 1, components: [], aliasesAdded: [], aliasesRemoved: [] };
  const next = { apply: '', undo: 'blockbase history undo' };
  assert.match(tagSummary('tag.delete', data, [], next), /history undo/);
  assert.doesNotMatch(tagSummary('tag.delete', data, [{ code: 'HISTORY_NOT_RECORDED', message: '' }], next), /undo/);
});

test('should list the tag commands under Organize in the help', () => {
  const help = spawnSync(process.execPath, [executable, '--help'], { encoding: 'utf8' }).stdout;
  const organize = help.slice(help.indexOf('Organize'), help.indexOf('History'));
  for (const name of ['merge', 'rename', 'delete', 'audit', 'aliases', 'forget']) assert.match(organize, new RegExp(`tag ${name}\\b`));
  const manual = spawnSync(process.execPath, [executable, 'help', 'tag', 'merge'], { encoding: 'utf8' });
  assert.equal(manual.status, 0);
  assert.match(manual.stdout, /--source-names/);
});
