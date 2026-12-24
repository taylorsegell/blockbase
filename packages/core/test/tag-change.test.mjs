import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openIndex } from '../dist/index/index.js';
import { addCollectionSlug, addTag, applyTagChange, forgetTagAlias, listTagAliases, planTagChange, removeTag, resyncTagMetadata } from '../dist/organize/index.js';
import { listCatalogHistory, undoCatalogChanges } from '../dist/store/history/index.js';
import { createRevisionStore } from '../dist/store/revisions/store.js';
import { head, locksIn, manifestPath, removeCatalog, snapshot, tagCatalog, tagsBySlug, writeRules, writeTags } from './tag-catalog.mjs';

const exists = (path) => stat(path).then(() => true, () => false);
const code = (expected, message = /./) => (error) => {
  assert.equal(error.code, expected, error.message);
  assert.match(error.message, message);
  return true;
};
const aliasesOf = async (root) => Object.fromEntries((await listTagAliases(root)).aliases.map(({ from, to }) => [from, to]));
const operations = async (root) => (await listCatalogHistory(root, { limit: 100 })).entries.map((entry) => entry.operation);
const metadataTags = async (root) => JSON.parse(await readFile(join(root, 'metadata.json'), 'utf8')).tagsBySlug;

async function indexTags(root) {
  const index = await openIndex({ catalogRoot: root });
  try {
    return index.db.prepare('SELECT component_id, tags_json FROM components ORDER BY component_id').all().map((row) => ({ ...row }));
  } finally {
    index.close();
  }
}

function catalogTest(name, blocks, run, options) {
  test(name, async () => {
    const root = await tagCatalog(blocks, options);
    try {
      await run(root);
    } finally {
      await removeCatalog(root);
    }
  });
}

const merge = (sources, target, extra = {}) => ({ kind: 'merge', sources, target, ...extra });
const faces = { both: ['avatars', 'avatar', 'ui'], one: ['Avatars', 'faces'], other: ['logo'], spaced: ['Face Pile'] };

catalogTest('should leave the target exactly once and no source after a merge', faces, async (root) => {
  const result = await applyTagChange(root, merge(['avatars', 'face pile'], 'avatar'));
  assert.deepEqual(await tagsBySlug(root), { both: ['avatar', 'ui'], one: ['avatar', 'faces'], other: ['logo'], spaced: ['avatar'] });
  assert.deepEqual(result.sources, [{ tag: 'Avatars', blocks: 1 }, { tag: 'Face Pile', blocks: 1 }, { tag: 'avatars', blocks: 1 }]);
  assert.deepEqual(result.target, { tag: 'avatar', blocks: 1 });
  assert.equal(result.affectedBlocks, 3);
  assert.equal(result.commit, await head(root));
  assert.deepEqual(await aliasesOf(root), { avatars: 'avatar', 'face pile': 'avatar' });
  assert.deepEqual((await metadataTags(root)).both, ['avatar', 'ui']);
  assert.deepEqual(result.warnings.map((warning) => warning.code), ['TAG_AFFECTS_PLACEMENT']);
  assert.deepEqual(await locksIn(root), []);
});

catalogTest('should store the target once when a block also holds another spelling of it', { a: ['icons', 'Icon'], b: ['icon'] }, async (root) => {
  await applyTagChange(root, merge(['icons'], 'icon'));
  assert.deepEqual((await tagsBySlug(root)).a, ['icon']);
});

catalogTest('should rename a tag on every block that carried it and no other', { a: ['old', 'x'], b: ['Old'], c: ['older'] }, async (root) => {
  const before = await readFile(manifestPath(root, 'c'), 'utf8');
  await applyTagChange(root, { kind: 'rename', source: 'old', target: 'new' });
  assert.deepEqual(await tagsBySlug(root), { a: ['new', 'x'], b: ['new'], c: ['older'] });
  assert.equal(await readFile(manifestPath(root, 'c'), 'utf8'), before);
  assert.deepEqual(await aliasesOf(root), { old: 'new' });
});

catalogTest('should delete a tag everywhere and keep the other tags', { a: ['Wrapper', 'x', 'B C'], b: ['wrapper'], c: ['y'] }, async (root) => {
  await applyTagChange(root, { kind: 'delete', source: 'wrapper' });
  assert.deepEqual(await tagsBySlug(root), { a: ['x', 'B C'], b: [], c: ['y'] });
  assert.deepEqual(await aliasesOf(root), {}, 'a deleted tag is not remembered');
  assert.equal(await exists(join(root, 'tags.json')), false);
});

test('should change no file and create no repository during a preview', async () => {
  const changes = [merge(['avatars'], 'avatar'), { kind: 'rename', source: 'logo', target: 'brand' }, { kind: 'delete', source: 'faces' }, { kind: 'merge-source-names', target: 'arkitect' }];
  for (const history of [true, false]) {
    const root = await tagCatalog({ ...faces, sourced: ['framer'] }, { history });
    try {
      const before = await snapshot(root);
      for (const change of changes) {
        const plan = await planTagChange(root, change);
        assert.ok(plan.affectedBlocks > 0);
        assert.equal(plan.components.length, plan.affectedBlocks);
      }
      assert.deepEqual(await snapshot(root), before);
      assert.equal(await exists(join(root, '.git')), history);
      assert.equal(await exists(join(root, '.gitignore')), history);
    } finally {
      await removeCatalog(root);
    }
  }
});

for (const aliases of [undefined, { portraits: 'faces' }]) {
  catalogTest(`should record one entry and restore tags and rules with one undo (${aliases ? 'existing' : 'no'} tags.json)`, faces, async (root) => {
    const rules = aliases && await readFile(join(root, 'tags.json'), 'utf8');
    const expected = [
      [merge(['avatars'], 'avatar'), 'tag.merge'],
      [{ kind: 'rename', source: 'faces', target: 'people' }, 'tag.rename'],
      [{ kind: 'delete', source: 'faces' }, 'tag.delete'],
    ];
    for (const [change, operation] of expected) {
      const before = await tagsBySlug(root);
      const history = await operations(root);
      await applyTagChange(root, change);
      assert.notDeepEqual(await tagsBySlug(root), before);
      assert.deepEqual(await operations(root), [operation, ...history]);
      await undoCatalogChanges(root, { steps: 1 });
      assert.deepEqual(await tagsBySlug(root), before);
      if (aliases) assert.equal(await readFile(join(root, 'tags.json'), 'utf8'), rules);
      else assert.equal(await exists(join(root, 'tags.json')), false);
    }
  }, { aliases });
}

const refusals = [
  ['a missing source', merge(['nope', 'avatars'], 'avatar'), 'ORGANIZE_TAG_NOT_FOUND', /nope/],
  ['a missing target', merge(['avatars'], 'portrait'), 'ORGANIZE_TAG_NOT_FOUND', /--create/],
  ['a missing deleted tag', { kind: 'delete', source: 'nope' }, 'ORGANIZE_TAG_NOT_FOUND', /nope/],
  ['a merge into itself', merge(['avatar'], 'avatar'), 'ORGANIZE_TAG_CONFLICT', /avatar/],
  ['a rename to itself', { kind: 'rename', source: 'Avatar', target: 'avatar' }, 'ORGANIZE_TAG_CONFLICT', /avatar/],
  ['one of three sources matching the target', merge(['avatars', 'avatar', 'faces'], 'avatar'), 'ORGANIZE_TAG_CONFLICT', /"avatar"/],
  ['a remembered target', merge(['avatar'], 'headshot'), 'ORGANIZE_TAG_CONFLICT', /tag forget headshot/],
  ['a loop through rename', { kind: 'rename', source: 'avatar', target: 'headshot' }, 'ORGANIZE_TAG_CONFLICT', /tag forget headshot/],
  ['a rename onto a used tag', { kind: 'rename', source: 'avatars', target: 'logo' }, 'ORGANIZE_TAG_CONFLICT', /[Mm]erge/],
  ['a target with a space', merge(['avatars'], 'two words'), 'ORGANIZE_INVALID_TAG', /./],
  ['an empty source', merge([' '], 'avatar'), 'ORGANIZE_INVALID_TAG', /./],
  ['no source', merge([], 'avatar'), 'ORGANIZE_INVALID_ARGUMENT', /./],
  ['no source names left', { kind: 'merge-source-names', target: 'headshots' }, 'ORGANIZE_TAG_NOT_FOUND', /./],
];
const sourceNames = ['21st', '21stdev', 'arkitect', 'arkitectnative', 'chanhdai', 'chatcn', 'framer', 'hirael', 'kokonut', 'kokonutui', 'neuform', 'osmo', 'motionprimitives', 'ruixen', 'ruixenui', 'spectrumui', 'threeui'];

test('should refuse self, missing and looping merges without a write', async () => {
  const aliases = { headshot: 'avatar', ...Object.fromEntries(sourceNames.map((name) => [name, 'headshots'])) };
  for (const history of [true, false]) {
    const root = await tagCatalog(faces, { history, aliases });
    try {
      const before = await snapshot(root);
      for (const [name, change, expected, message] of refusals) {
        await assert.rejects(() => applyTagChange(root, change), code(expected, message), name);
        await assert.rejects(() => planTagChange(root, change), code(expected, message), name);
      }
      assert.deepEqual(await snapshot(root), before);
      assert.equal(await exists(join(root, '.git')), history);
    } finally {
      await removeCatalog(root);
    }
  }
});

catalogTest('should fix a spelling variant of the target and remember nothing', { a: ['Hero', 'x'], b: ['hero'] }, async (root) => {
  const result = await applyTagChange(root, merge(['Hero'], 'hero'));
  assert.deepEqual(await tagsBySlug(root), { a: ['hero', 'x'], b: ['hero'] });
  assert.equal(result.affectedBlocks, 1);
  assert.deepEqual(result.aliasesAdded, []);
  assert.equal(await exists(join(root, 'tags.json')), false);
});

catalogTest('should repoint a remembered source and list the old pairing', { a: ['logos'], b: ['brand'], c: ['logo'] }, async (root) => {
  const plan = await planTagChange(root, merge(['logos'], 'brand'));
  assert.deepEqual(plan.aliasesRemoved, [{ from: 'logos', to: 'logo' }]);
  assert.deepEqual(plan.aliasesAdded, [{ from: 'logos', to: 'brand' }]);
  const warning = plan.warnings.find((entry) => entry.code === 'TAG_ALIAS_REPOINTED');
  assert.match(warning.message, /"logo".*"brand"/);
  await applyTagChange(root, merge(['logos'], 'brand'));
  assert.deepEqual(await aliasesOf(root), { logos: 'brand' });
}, { aliases: { logos: 'logo' } });

catalogTest('should flatten chains, and drop remembered wordings with a deleted tag', { a: ['a'], b: ['b'], c: ['c'] }, async (root) => {
  await applyTagChange(root, merge(['a'], 'b'));
  const second = await applyTagChange(root, merge(['b'], 'c'));
  assert.deepEqual(await aliasesOf(root), { a: 'c', b: 'c' });
  assert.deepEqual(second.aliasesRemoved, [{ from: 'a', to: 'b' }]);
  const deleted = await planTagChange(root, { kind: 'delete', source: 'c' });
  assert.deepEqual(deleted.aliasesRemoved, [{ from: 'a', to: 'c' }, { from: 'b', to: 'c' }]);
  await applyTagChange(root, { kind: 'delete', source: 'c' });
  assert.deepEqual(await aliasesOf(root), {});
});

const spellings = { a: ['framer', 'x'], b: ['21st.dev'], c: ['Spectrum UI', 'kokonut-ui'], d: ['Arkitect'], e: ['arkitect'], f: ['arkitect-official', 'segmentui'] };
catalogTest('should collapse and remember every source name', spellings, async (root) => {
  const result = await applyTagChange(root, { kind: 'merge-source-names', target: 'arkitect' });
  assert.deepEqual(await tagsBySlug(root), { a: ['arkitect', 'x'], b: ['arkitect'], c: ['arkitect'], d: ['arkitect'], e: ['arkitect'], f: ['arkitect-official', 'segmentui'] });
  assert.equal(result.affectedBlocks, 4);
  const aliases = await aliasesOf(root);
  for (const name of [...sourceNames.filter((entry) => entry !== 'arkitect'), '21st.dev', 'spectrum ui', 'kokonut-ui']) assert.equal(aliases[name], 'arkitect', name);
  assert.equal(Object.keys(aliases).length, 19, 'the 16 other names and three more spellings');
  assert.equal((await operations(root))[0], 'tag.merge');
});

/* Failures and locks */

// Reading the index leaves SQLite side files, so its contents are compared instead of its bytes.
const indexFiles = ['index.sqlite', 'index.sqlite-shm', 'index.sqlite-wal'];

async function assertUntouched(root, change, expected, message, options) {
  const before = await snapshot(root, { except: indexFiles });
  const index = await indexTags(root);
  const history = await operations(root);
  await assert.rejects(() => applyTagChange(root, change, options), code(expected, message));
  assert.deepEqual(await snapshot(root, { except: indexFiles }), before);
  assert.deepEqual(await indexTags(root), index);
  assert.deepEqual(await operations(root), history);
}

const onSecondWrite = (run) => {
  let writes = 0;
  return { onCommitStep: () => { if ((writes += 1) === 2) run(); } };
};

for (const aliases of [undefined, { portraits: 'faces' }]) {
  catalogTest(`should leave no block changed when one write fails (${aliases ? 'existing' : 'no'} tags.json)`, faces, async (root) => {
    const fail = () => { throw new Error('injected write failure'); };
    await assertUntouched(root, merge(['avatars', 'faces', 'face pile'], 'avatar'), 'ORGANIZE_TAG_CHANGE_FAILED', /injected write failure/, onSecondWrite(fail));
    assert.deepEqual(await locksIn(root), []);
    await addTag(root, 'other', 'next');
    assert.equal((await operations(root)).includes('external'), false);
  }, { aliases });
}

catalogTest('should put everything back when finishing the change fails', faces, async (root) => {
  // A folder where the search index belongs makes the index step fail after both root files are written.
  const index = join(root, 'index.sqlite');
  await rm(index);
  await mkdir(join(index, 'in-the-way'), { recursive: true });
  const before = await snapshot(root);
  await assert.rejects(() => applyTagChange(root, merge(['avatars'], 'avatar')), code('ORGANIZE_TAG_CHANGE_FAILED', /blockbase catalog rebuild/));
  assert.deepEqual(await snapshot(root), before);
  assert.deepEqual(await locksIn(root), []);
  await rm(index, { recursive: true });
  await addTag(root, 'other', 'next');
  assert.equal((await operations(root)).includes('external'), false);
});

catalogTest('should name the broken manifest, and suggest no rebuild that would fail the same way', { ...faces, broken: ['x'] }, async (root) => {
  await writeFile(manifestPath(root, 'broken'), '{}');
  execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'break a manifest']);
  await assertUntouched(root, merge(['avatars'], 'avatar'), 'ORGANIZE_TAG_CHANGE_FAILED', /components\/local\/broken\/component\.json is invalid[^]*Every file was put back/);
  await assert.rejects(() => applyTagChange(root, merge(['avatars'], 'avatar')), (error) => {
    assert.doesNotMatch(error.message, /catalog rebuild/);
    assert.equal(error.details.path, manifestPath(root, 'broken'));
    assert.ok(error.details.reason);
    return true;
  });
  assert.deepEqual(await locksIn(root), []);
});

const ownedLock = (values) => JSON.stringify({ pid: process.pid, hostname: hostname(), acquiredAt: new Date().toISOString(), token: 'held', ...values });
const lockPaths = (root) => ({ block: `${join(root, 'components/local/both')}.lock`, metadata: join(root, 'metadata.json.lock'), rules: join(root, 'tags.json.lock') });
async function holdLock(path, folder, owner) {
  if (!folder) return writeFile(path, owner ?? '');
  await mkdir(path);
  if (owner !== undefined) await writeFile(join(path, 'owner.json'), owner);
}

for (const [kind, folder, expected, message] of [['block', false, 'STORE_LOCKED', /both\.lock/], ['metadata', true, 'METADATA_CONFLICT', /metadata\.json/], ['rules', true, 'METADATA_CONFLICT', /tags\.json/]]) {
  catalogTest(`should refuse to start, and keep the lock, while the ${kind} lock may be in use`, faces, async (root) => {
    const path = lockPaths(root)[kind];
    for (const owner of [ownedLock({}), ownedLock({ hostname: 'another-computer', pid: 999999 }), undefined, 'not json']) {
      await holdLock(path, folder, owner);
      await assertUntouched(root, merge(['avatars'], 'avatar'), expected, message);
      assert.equal((await locksIn(root)).length, 1);
      await assert.rejects(() => undoCatalogChanges(root), code('HISTORY_BUSY', message));
      await rm(path, { recursive: true });
    }
  });
}

/** A merge of `old` into `new`. Another program edits `slug`, without a new version, each time the change is planned. */
function editWhilePlanning(root, slug) {
  const path = manifestPath(root, slug);
  let edits = 0;
  return {
    description: () => JSON.parse(readFileSync(path, 'utf8')).description,
    change: {
      kind: 'merge', sources: ['old'], create: true,
      get target() {
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), description: `edit ${(edits += 1)}` }));
        return 'new';
      },
    },
  };
}

catalogTest('should report an outdated version without a write', { a: ['old'], b: ['old'] }, async (root) => {
  const before = await tagsBySlug(root);
  // The plan reads the manifests before the target, so each read of the target makes that plan outdated.
  const change = {
    kind: 'merge', sources: ['old'], create: true,
    get target() {
      const manifest = JSON.parse(readFileSync(manifestPath(root, 'b'), 'utf8'));
      writeFileSync(manifestPath(root, 'b'), JSON.stringify({ ...manifest, manifestVersion: (manifest.manifestVersion ?? 1) + 1 }));
      return 'new';
    },
  };
  const untouched = await snapshot(root, { except: ['components/local/b/component.json'] });
  await assert.rejects(() => applyTagChange(root, change), code('STORE_STALE_MANIFEST'));
  assert.deepEqual((await snapshot(root, { except: ['components/local/b/component.json'] })).files, untouched.files);
  assert.deepEqual(await tagsBySlug(root), before);
  assert.equal((await operations(root)).includes('tag.merge'), false);
  assert.deepEqual(await locksIn(root), []);
});

catalogTest('should report a manifest edited by another program while the change was planned', { a: ['old'], b: ['old'] }, async (root) => {
  const edit = editWhilePlanning(root, 'b');
  await assert.rejects(() => applyTagChange(root, edit.change), code('STORE_STALE_MANIFEST'));
  assert.equal(edit.description(), 'edit 2', 'the edit is not overwritten');
  assert.deepEqual(await tagsBySlug(root), { a: ['old'], b: ['old'] });
  assert.deepEqual(await locksIn(root), []);
});

catalogTest('should treat an update to a block without a stored version as a conflict', { a: ['old'] }, async (root) => {
  const store = createRevisionStore(root);
  await writeTags(root, 'a', ['old'], { manifestVersion: undefined });
  const read = await store.readManifest('local', 'a');
  assert.equal(read.manifestVersion, undefined);
  await store.updateManifest('local', 'a', { ...read, description: 'newer' });
  await assert.rejects(() => store.updateManifests([{ namespace: 'local', slug: 'a', manifest: { ...read, tags: ['new'] } }]), code('STORE_STALE_MANIFEST'));
  assert.equal((await store.readManifest('local', 'a')).description, 'newer');
});

catalogTest('should not overwrite a manifest edited while the restore point was saved', { a: ['old'], b: ['old'] }, async (root) => {
  const store = createRevisionStore(root);
  const updates = await Promise.all(['a', 'b'].map(async (slug) => ({ namespace: 'local', slug, manifest: { ...await store.readManifest('local', slug), tags: ['new'] } })));
  let released = false;
  const prepare = async () => {
    await writeTags(root, 'b', ['old'], { description: 'edited elsewhere' });
    return { restore: async () => assert.fail('nothing was written'), release: async () => { released = true; } };
  };
  await assert.rejects(() => store.updateManifests(updates, { prepare }), code('STORE_STALE_MANIFEST'));
  assert.equal(released, true);
  assert.equal((await store.readManifest('local', 'b')).description, 'edited elsewhere');
  assert.deepEqual(await tagsBySlug(root), { a: ['old'], b: ['old'] });
  assert.deepEqual(await locksIn(root), []);
});

/* A merge killed partway */

async function killedMerge(root, sources = ['avatars', 'faces', 'face pile'], block = 'both') {
  const script = `
    import { applyTagChange } from ${JSON.stringify(new URL('../dist/organize/index.js', import.meta.url).href)};
    let writes = 0;
    await applyTagChange(process.argv[1], { kind: 'merge', sources: ${JSON.stringify(sources)}, target: 'avatar' }, { onCommitStep: () => { if ((writes += 1) === 2) process.kill(process.pid, 'SIGKILL'); } });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, root], { stdio: 'inherit' });
  const signal = await new Promise((resolveExit) => child.on('exit', (_, received) => resolveExit(received)));
  assert.equal(signal, 'SIGKILL');
  const locks = await locksIn(root);
  assert.ok(locks.includes('tags.json.lock') && locks.includes('metadata.json.lock') && locks.includes(`components/local/${block}.lock`), locks.join());
}

const mergedFaces = { both: ['avatar', 'ui'], one: ['avatar'], other: ['logo'], spaced: ['avatar'] };

catalogTest('should restore everything with one undo after a killed merge', faces, async (root) => {
  const tags = await tagsBySlug(root);
  const metadata = await metadataTags(root);
  const rules = await readFile(join(root, 'tags.json'), 'utf8');
  await killedMerge(root);
  assert.notDeepEqual(await tagsBySlug(root), tags);
  await undoCatalogChanges(root);
  assert.deepEqual(await tagsBySlug(root), tags);
  assert.deepEqual(await metadataTags(root), metadata);
  assert.equal(await readFile(join(root, 'tags.json'), 'utf8'), rules);
  assert.deepEqual(await locksIn(root), []);
}, { aliases: { portraits: 'faces' } });

catalogTest('should finish a killed merge when it is repeated', { a: ['avatars', 'x'], b: ['avatars'], c: ['avatars'], d: ['avatar'] }, async (root) => {
  await killedMerge(root, ['avatars'], 'a');
  assert.deepEqual((await tagsBySlug(root)).c, ['avatars']);
  const result = await applyTagChange(root, merge(['avatars'], 'avatar'));
  assert.ok(result.commit);
  assert.deepEqual(await tagsBySlug(root), { a: ['avatar', 'x'], b: ['avatar'], c: ['avatar'], d: ['avatar'] });
  assert.deepEqual(await aliasesOf(root), { avatars: 'avatar' });
  assert.deepEqual(await locksIn(root), []);
});

catalogTest('should let tag add and tag remove work on a block a killed merge left locked', faces, async (root) => {
  await killedMerge(root);
  assert.ok((await addTag(root, 'both', 'fresh')).tags.includes('fresh'));
  assert.deepEqual(await locksIn(root), []);
  assert.equal((await removeTag(root, 'both', 'fresh')).tags.includes('fresh'), false);
});

/* History */

catalogTest('should refuse to change anything when no restore point can be saved', faces, async (root) => {
  const manifest = JSON.parse(await readFile(manifestPath(root, 'other'), 'utf8'));
  await writeFile(manifestPath(root, 'other'), JSON.stringify({ ...manifest, description: 'edited elsewhere' }));
  const lock = join(root, '.git/index.lock');
  await writeFile(lock, '');
  await assertUntouched(root, merge(['avatars'], 'avatar'), 'HISTORY_FAILED', /could not save a restore point, so nothing was changed.*index\.lock/);
  assert.deepEqual(await locksIn(root), []);
  await rm(lock);
  assert.ok((await applyTagChange(root, merge(['avatars'], 'avatar'))).commit);
  assert.deepEqual((await operations(root)).slice(0, 2), ['tag.merge', 'external']);
});

catalogTest('should record an outside edit made just before the locks as its own entry, and keep it after one undo', { a: ['old'], other: ['x'] }, async (root) => {
  const edit = editWhilePlanning(root, 'other');
  const result = await applyTagChange(root, edit.change);
  assert.equal(result.commit, await head(root));
  assert.deepEqual(result.warnings, []);
  assert.deepEqual((await operations(root)).slice(0, 2), ['tag.merge', 'external']);
  await undoCatalogChanges(root);
  assert.equal(edit.description(), 'edit 2');
  assert.deepEqual((await tagsBySlug(root)).a, ['old']);
});

catalogTest('should keep a favorite whose slug two namespaces share', { button: ['x'], card: ['old'] }, async (root) => {
  const copy = join(root, 'components/other/button');
  await mkdir(join(root, 'components/other'));
  execFileSync('cp', ['-R', join(root, 'components/local/button'), copy]);
  const manifest = JSON.parse(await readFile(join(copy, 'component.json'), 'utf8'));
  await writeFile(join(copy, 'component.json'), JSON.stringify({ ...manifest, componentId: `${manifest.componentId}-other`, namespace: 'other' }));
  await rm(join(root, 'metadata.json'));
  await resyncTagMetadata(root);
  await addCollectionSlug(root, 'favorites', 'button');
  await applyTagChange(root, { kind: 'rename', source: 'old', target: 'new' });
  const favorites = JSON.parse(await readFile(join(root, 'metadata.json'), 'utf8')).collections.find(({ id }) => id === 'favorites');
  assert.deepEqual(favorites.slugs, ['button']);
  assert.equal('button' in await metadataTags(root), false, 'a shared slug still has no tags entry');
});

catalogTest('should warn and return no commit when another program splits the change', faces, async (root) => {
  const commitAll = () => execFileSync('sh', ['-c', 'git add -A && git -c user.name=t -c user.email=t@t commit -qm other'], { cwd: root });
  const result = await applyTagChange(root, merge(['avatars', 'faces', 'face pile'], 'avatar'), onSecondWrite(commitAll));
  assert.equal(result.commit, undefined);
  assert.match(result.warnings.find((warning) => warning.code === 'HISTORY_NOT_RECORDED').message, /may not reverse the whole change/);
  assert.deepEqual(await tagsBySlug(root), mergedFaces);
});

catalogTest('should warn and return no commit when the entry also holds a block from another program', faces, async (root) => {
  const extra = await tagCatalog({ newcomer: ['z'] }, { history: false });
  try {
    const copyBlock = () => execFileSync('cp', ['-R', join(extra, 'components/local/newcomer'), join(root, 'components/local/newcomer')]);
    const result = await applyTagChange(root, merge(['avatars', 'faces'], 'avatar'), onSecondWrite(copyBlock));
    assert.equal(result.commit, undefined);
    assert.match(result.warnings.find((warning) => warning.code === 'HISTORY_NOT_RECORDED').message, /another program/);
    assert.deepEqual((await tagsBySlug(root)).newcomer, ['z']);
    assert.deepEqual((await tagsBySlug(root)).both, ['avatar', 'ui']);
  } finally {
    await removeCatalog(extra);
  }
});

catalogTest('should refuse to apply when history is off, while previews still work', faces, async (root) => {
  process.env.BLOCKBASE_HISTORY = 'off';
  try {
    const before = await snapshot(root);
    assert.equal((await planTagChange(root, merge(['avatars'], 'avatar'))).affectedBlocks, 2);
    await assert.rejects(() => applyTagChange(root, merge(['avatars'], 'avatar')), code('HISTORY_UNAVAILABLE'));
    assert.deepEqual(await snapshot(root), before);
  } finally {
    delete process.env.BLOCKBASE_HISTORY;
  }
});

catalogTest('should undo only while the change is still the latest entry', faces, async (root) => {
  const { commit } = await applyTagChange(root, merge(['avatars'], 'avatar'));
  await addTag(root, 'other', 'later');
  const before = await tagsBySlug(root);
  await assert.rejects(() => undoCatalogChanges(root, { expectHead: commit }), code('HISTORY_CHANGED'));
  assert.deepEqual(await tagsBySlug(root), before);
  const again = await applyTagChange(root, { kind: 'delete', source: 'later' });
  await undoCatalogChanges(root, { expectHead: again.commit });
  assert.deepEqual(await tagsBySlug(root), before);
});

catalogTest('should forget one remembered wording as its own entry', faces, async (root) => {
  const result = await forgetTagAlias(root, ' Portraits ');
  assert.deepEqual(result, { removed: { from: 'portraits', to: 'faces' }, aliases: [{ from: 'heads', to: 'faces' }] });
  assert.equal((await operations(root))[0], 'tag.forget');
  const before = await snapshot(root);
  await assert.rejects(() => forgetTagAlias(root, 'portraits'), code('ORGANIZE_TAG_NOT_FOUND'));
  assert.deepEqual(await snapshot(root), before);
}, { aliases: { portraits: 'faces', heads: 'faces' } });

catalogTest('should never replace a malformed tags.json', faces, async (root) => {
  for (const contents of ['{', '[]', JSON.stringify({ schemaVersion: 'other', aliases: {}, dismissed: [] }), undefined]) {
    if (contents === undefined) await writeRules(root, { a: 'b', b: 'c' });
    else await writeFile(join(root, 'tags.json'), contents);
    const before = await snapshot(root);
    await assert.rejects(() => applyTagChange(root, merge(['avatars'], 'avatar')), code('ORGANIZE_INVALID_TAG_RULES', /tags\.json/));
    assert.deepEqual(await snapshot(root), before);
  }
});
