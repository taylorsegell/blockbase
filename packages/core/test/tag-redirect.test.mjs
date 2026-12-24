import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { addInboxPath, addInboxPaste, addTag, applyLegacyMigration, defaultManifest, forgetTagAlias, importEnvelope, importInboxItem, importPaste, importSource, importSourceWithExtras, listCatalogHistory, removeTag, sha256 } from '../dist/index.js';
import { locksIn, manifestPath, removeCatalog, snapshot, tagCatalog, tagsBySlug, writeRules } from './tag-catalog.mjs';

const fixture = resolve(import.meta.dirname, '../../../tests/fixtures/sources/normalization/static-tailwind/StaticCard.tsx');
const pasteFixture = resolve(import.meta.dirname, 'fixtures/twentyfirst/current-format.txt');
const legacyFixture = resolve(import.meta.dirname, '../../../tests/fixtures/legacy-catalog/valid');

const cardSource = 'export function Card() { return null; }\n';
const envelope = {
  schemaVersion: '1', sourceType: 'file', entryPoint: 'Card.tsx',
  files: [{ path: 'Card.tsx', content: cardSource, contentHash: sha256(cardSource) }],
  assets: [], provenance: { sourceType: 'file', locator: 'Card.tsx' },
};
const manifestWith = (tags, slug) => ({ ...defaultManifest({ envelope, assetBytes: new Map() }, { catalogRoot: '', slug, displayName: 'Card' }), tags });

async function withCatalog(run, options = { aliases: { avatars: 'avatar', 'logo grid': 'logo-cloud' } }) {
  const root = await tagCatalog({ seed: ['Hero', 'Logo Grid', 'keep'] }, options);
  try {
    return await run(root);
  } finally {
    await removeCatalog(root);
  }
}

const invalidRules = (error) => {
  assert.equal(error.code, 'ORGANIZE_INVALID_TAG_RULES', error.stack);
  assert.match(error.message, /tags\.json/);
  return true;
};

/** Every capture path, each storing one block with the given tags. */
const captures = {
  importSource: (root, tags) => importSource(fixture, { catalogRoot: root, manifest: manifestWith(tags, 'captured') }),
  importSourceWithExtras: (root, tags) => importSourceWithExtras(fixture, { catalogRoot: root, slug: 'captured', extras: { tags } }),
  importPaste: async (root, tags) => importPaste(await readFile(pasteFixture, 'utf8'), { catalogRoot: root, slug: 'captured', extras: { tags } }),
  'inbox file': async (root, tags) => (await importInboxItem(root, (await addInboxPath({ catalogRoot: root, sourcePath: fixture })).id, { slug: 'captured', manifest: manifestWith(tags, 'captured') })).imported,
  'inbox paste': async (root, tags) => (await importInboxItem(root, (await addInboxPaste({ catalogRoot: root, content: 'export function Parked() { return null; }\n', label: 'Parked', entryPoint: 'Parked.tsx' })).id, { slug: 'captured', extras: { tags } })).imported,
  importEnvelope: (root, tags) => importEnvelope(envelope, { catalogRoot: root, manifest: manifestWith(tags, 'captured') }),
};

async function legacySource(tags) {
  const source = await mkdtemp(join(tmpdir(), 'blockbase-tags-legacy-'));
  await cp(legacyFixture, source, { recursive: true });
  const catalog = await readFile(join(source, 'catalog.yaml'), 'utf8');
  const next = catalog.replace(/tags:.*(?:\n\s+- .*)*/, `tags: ${JSON.stringify(tags)}`);
  assert.notEqual(next, catalog);
  await writeFile(join(source, 'catalog.yaml'), next);
  return source;
}

test('should store the kept tag and report the redirect on tag add', () => withCatalog(async (root) => {
  const added = await addTag(root, 'seed', 'Avatars');
  assert.deepEqual(added.redirected, { from: 'avatars', to: 'avatar' });
  assert.ok(added.tags.includes('avatar') && !added.tags.includes('avatars'));
  assert.equal((await listCatalogHistory(root)).entries[0].summary, 'tag add avatar (from avatars) → local/seed');
  assert.equal((await addTag(root, 'seed', 'plain')).redirected, undefined);
}));

test('should redirect a remembered wording with a space, and refuse an unknown one', () => withCatalog(async (root) => {
  assert.deepEqual((await addTag(root, 'seed', ' Logo Grid ')).redirected, { from: 'logo grid', to: 'logo-cloud' });
  const before = await snapshot(root);
  await assert.rejects(() => addTag(root, 'seed', 'two words'), (error) => error.code === 'ORGANIZE_INVALID_TAG');
  await assert.rejects(() => removeTag(root, 'seed', '  '), (error) => error.code === 'ORGANIZE_INVALID_TAG');
  assert.deepEqual(await snapshot(root), before);
}));

test('should remove stored spellings without following remembered wordings', () => withCatalog(async (root) => {
  await addTag(root, 'seed', 'avatar');
  assert.ok((await removeTag(root, 'seed', 'avatars')).tags.includes('avatar'));
  assert.deepEqual((await removeTag(root, 'seed', 'hero')).tags, ['Logo Grid', 'avatar', 'keep']);
  assert.deepEqual((await removeTag(root, 'seed', 'logo grid')).tags, ['avatar', 'keep']);
}));

test('should store the kept tag through every capture path', async () => {
  for (const [name, capture] of Object.entries(captures)) {
    await withCatalog(async (root) => {
      const imported = await capture(root, ['Avatars', 'Glass', 'avatar', 'logo grid', 'Two Words']);
      assert.deepEqual((await tagsBySlug(root)).captured, ['avatar', 'Glass', 'logo-cloud', 'Two Words'], name);
      assert.deepEqual(imported.tagRedirects, [{ from: 'Avatars', to: 'avatar' }, { from: 'logo grid', to: 'logo-cloud' }], name);
    });
  }
});

test('should store the kept tag during a legacy migration', () => withCatalog(async (root) => {
  const source = await legacySource(['avatars', 'other']);
  try {
    const result = await applyLegacyMigration({ sourceRoot: source, targetRoot: root });
    assert.equal(result.status, 'complete');
    assert.deepEqual((await tagsBySlug(root))[result.entries[0].target.slug], ['avatar', 'other']);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
}));

test('should stop redirecting once a wording is forgotten', () => withCatalog(async (root) => {
  await forgetTagAlias(root, 'avatars');
  const imported = await captures.importSource(root, ['avatars']);
  assert.deepEqual((await tagsBySlug(root)).captured, ['avatars']);
  assert.equal(imported.tagRedirects, undefined);
  assert.equal((await addTag(root, 'seed', 'avatars')).redirected, undefined);
}));

test('should leave captures as they were without tags.json', async () => {
  for (const [name, capture] of Object.entries(captures)) {
    await withCatalog(async (root) => {
      const imported = await capture(root, ['Avatars', 'avatar', 'Logo Grid']);
      assert.deepEqual((await tagsBySlug(root)).captured, ['Avatars', 'avatar', 'Logo Grid'], name);
      assert.equal('tagRedirects' in imported, false, name);
    }, {});
  }
});

test('should store nothing when tags.json is malformed', async () => {
  for (const [name, capture] of Object.entries(captures)) {
    await withCatalog(async (root) => {
      await writeFile(join(root, 'tags.json'), '{ not json');
      await assert.rejects(() => capture(root, ['avatars']), invalidRules, name);
      assert.deepEqual(Object.keys(await tagsBySlug(root)), ['seed'], name);
      assert.deepEqual((await readdir(join(root, 'components'), { recursive: true })).filter((path) => path.includes('.staging-')), [], name);
      assert.deepEqual(await locksIn(root), [], name);
      assert.equal(await readFile(join(root, 'tags.json'), 'utf8'), '{ not json');
    });
  }
});

test('should list migration entries as blocked, naming tags.json, when it is malformed', () => withCatalog(async (root) => {
  const source = await legacySource(['avatars']);
  try {
    await writeFile(join(root, 'tags.json'), '[]');
    const result = await applyLegacyMigration({ sourceRoot: source, targetRoot: root });
    assert.equal(result.status, 'blocked');
    assert.ok(result.blocked.length > 0 && result.blocked.every((entry) => /tags\.json/.test(entry.reason)));
  } finally {
    await rm(source, { recursive: true, force: true });
  }
}));

test('should keep the tags of a block that already existed when it is captured again', () => withCatalog(async (root) => {
  await writeRules(root, { avatars: 'avatar' });
  const manifest = JSON.parse(await readFile(manifestPath(root, 'seed'), 'utf8'));
  await importSource(fixture, { catalogRoot: root, manifest });
  assert.deepEqual((await tagsBySlug(root)).seed, ['Hero', 'Logo Grid', 'keep']);
}));
