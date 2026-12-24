import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stableStringify } from '../../contracts/dist/index.js';
import { ComponentEditError, applyComponentEdit, importSource, prepareComponentEdit } from '../dist/import/index.js';
import { rebuildIndex } from '../dist/index/index.js';
import { addTag } from '../dist/organize/index.js';
import { ensureCatalogHistory, listCatalogHistory, undoCatalogChanges } from '../dist/store/history/index.js';
import { snapshot as catalogSnapshot } from './tag-catalog.mjs';

// SQLite reads create these coordination files; the index itself stays in the snapshot.
const snapshot = (root) => catalogSnapshot(root, { except: ['index.sqlite-shm', 'index.sqlite-wal'] });

const COMPONENT = `import { useState } from 'react';\nexport function Cursor() { const [on] = useState(true); return <i className="cursor">{String(on)}</i>; }\n`;
const CSS = '.cursor {\n  color: inherit;\n  opacity: 1;\n}\n.cursor-label {\n  opacity: 1;\n}\n';
const PNG = Buffer.from([0x89, 0x50, 0xff, 0x00]);
const FIX = { path: 'Cursor.css', old_text: 'color: inherit', new_text: 'color: rgb(0,0,0)' };

/** A committed catalog with one component: two source files, one asset, two tags and a demo beside it. */
async function catalog(t) {
  const root = await mkdtemp(join(tmpdir(), 'blockbase-edit-'));
  const source = await mkdtemp(join(tmpdir(), 'blockbase-edit-source-'));
  t.after(() => Promise.all([root, source].map((path) => rm(path, { recursive: true, force: true }))));
  await writeFile(join(source, 'Cursor.tsx'), COMPONENT);
  await writeFile(join(source, 'Cursor.css'), CSS);
  await mkdir(join(source, 'images'));
  await writeFile(join(source, 'images/pointer.png'), PNG);
  const imported = await importSource(source, { catalogRoot: root, namespace: 'local', slug: 'cursor', displayName: 'Cursor', entryPoint: 'Cursor.tsx' });
  const path = join(imported.packagePath, 'component.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, stableStringify({ ...manifest, tags: ['pointer'], provenance: { ...manifest.provenance, sourceType: 'legacy-filed' } }));
  await writeFile(join(imported.packagePath, 'demo.tsx'), `import { Cursor } from '@block';\nexport default () => <Cursor />;\n`);
  await rebuildIndex({ catalogRoot: root });
  await addTag(root, 'cursor', 'motion');
  return {
    root, imported,
    input: (edits = [FIX], extra = {}) => ({ catalogRoot: root, componentId: imported.manifest.componentId, revisionId: imported.revisionId, edits, ...extra }),
    original: join(imported.revisionPath, 'original'),
    manifest: async () => JSON.parse(await readFile(path, 'utf8')),
    revisionFile: (revisionId, name) => join(imported.packagePath, 'revisions', revisionId.replace('sha256:', ''), name),
  };
}

const operations = async (root) => (await listCatalogHistory(root)).entries.map(({ operation }) => operation);

test('C1 saves only the proposed text as one history entry', async (t) => {
  const c = await catalog(t);
  const before = await c.manifest();
  const operationsBefore = await operations(c.root);
  const untouched = await snapshot(c.root);
  const edits = [FIX, { path: 'Cursor.tsx', old_text: '{String(on)}', new_text: "{'$& ' + String(on)}" }];
  const prepared = await prepareComponentEdit(c.input(edits));
  assert.deepEqual(await snapshot(c.root), untouched);
  assert.equal(prepared.displayName, 'Cursor');
  assert.deepEqual(prepared.files, [
    { path: 'Cursor.css', before: CSS, after: CSS.replace('inherit', 'rgb(0,0,0)') },
    { path: 'Cursor.tsx', before: COMPONENT, after: COMPONENT.split('{String(on)}').join("{'$& ' + String(on)}") },
  ]);

  const applied = await applyComponentEdit(c.input(edits));
  assert.deepEqual(applied, { componentId: before.componentId, previousRevisionId: c.imported.revisionId, revisionId: applied.revisionId, warnings: [] });
  assert.notEqual(applied.revisionId, c.imported.revisionId);
  for (const { path, before: old, after } of prepared.files) {
    assert.equal(await readFile(c.revisionFile(applied.revisionId, `original/${path}`), 'utf8'), after);
    assert.equal(await readFile(join(c.original, path), 'utf8'), old);
  }
  assert.deepEqual(await readFile(c.revisionFile(applied.revisionId, 'assets/images/pointer.png')), PNG);

  const after = await c.manifest();
  assert.deepEqual(after, { ...before, currentRevision: applied.revisionId, manifestVersion: before.manifestVersion + 1, integrity: after.integrity });
  assert.equal(after.provenance.sourceType, 'legacy-filed');
  assert.deepEqual([...after.tags].sort(), ['motion', 'pointer']);
  assert.deepEqual(await operations(c.root), ['component.edit', ...operationsBefore]);

  const { files } = await snapshot(c.root);
  const touched = Object.keys(files).filter((name) => files[name] !== untouched.files[name] && !name.startsWith('index.sqlite'));
  assert(touched.every((name) => name.endsWith('/component.json') || name.includes(applied.revisionId.slice('sha256:'.length))), touched.join());
});

test('C1 keeps a tag added between prepare and apply, and records a newly imported package', async (t) => {
  const c = await catalog(t);
  const edits = [{ path: 'Cursor.tsx', old_text: "from 'react';\n", new_text: "from 'react';\nimport { motion } from 'motion/react';\n" }];
  await prepareComponentEdit(c.input(edits));
  await addTag(c.root, 'cursor', 'later');
  const { dependencies } = await c.manifest();
  await applyComponentEdit(c.input(edits));
  const after = await c.manifest();
  assert(after.tags.includes('later'));
  assert.deepEqual(after.dependencies, [...dependencies, { name: 'motion', range: '*', kind: 'runtime' }]);
});

test('C2 undo straight after an edit restores the previous revision', async (t) => {
  const c = await catalog(t);
  await applyComponentEdit(c.input());
  const { undone } = await undoCatalogChanges(c.root);
  assert.deepEqual(undone.map(({ operation }) => operation), ['component.edit']);
  assert.equal((await c.manifest()).currentRevision, c.imported.revisionId);
});

test('C3 every refusal leaves the catalog unchanged', async (t) => {
  const c = await catalog(t);
  async function refused(code, input) {
    const before = await snapshot(c.root);
    for (const run of [prepareComponentEdit, applyComponentEdit]) {
      await assert.rejects(run(input), (error) => error instanceof ComponentEditError && error.code === code, `${run.name} ${code}`);
      assert.deepEqual(await snapshot(c.root), before);
    }
  }
  const at = (path) => c.input([{ ...FIX, path }]);

  for (const path of ['../Cursor.css', join(c.original, 'Cursor.css'), 'demo.tsx', 'component.json', 'images/pointer.png', './Cursor.css', '']) {
    await refused('EDIT_PATH_NOT_ALLOWED', at(path));
  }
  await refused('EDIT_TEXT_NOT_MATCHED', c.input([{ ...FIX, old_text: 'color: absent' }]));
  await refused('EDIT_TEXT_NOT_MATCHED', c.input([{ ...FIX, old_text: 'opacity: 1' }]));
  await refused('EDIT_TEXT_NOT_MATCHED', c.input([{ ...FIX, old_text: '' }]));
  await refused('EDIT_TEXT_NOT_MATCHED', c.input([FIX, FIX]));
  await refused('EDIT_NO_CHANGE', c.input([{ ...FIX, new_text: FIX.old_text }]));
  await refused('EDIT_NO_CHANGE', c.input([FIX, { ...FIX, old_text: FIX.new_text, new_text: FIX.old_text }]));
  await refused('EDIT_TOO_LARGE', c.input([{ ...FIX, new_text: 'x'.repeat(1_000_000) }]));
  await refused('EDIT_NOT_CURRENT', c.input([FIX], { revisionId: `sha256:${'0'.repeat(64)}` }));

  const { env } = process;
  env.BLOCKBASE_HISTORY = 'off';
  try {
    await refused('EDIT_HISTORY_UNAVAILABLE', c.input());
  } finally {
    delete env.BLOCKBASE_HISTORY;
  }

  // The altered files stay uncommitted, so a refused edit that recorded them would move the history head.
  const css = join(c.original, 'Cursor.css');
  await writeFile(css, `${CSS}/* altered */\n`);
  await refused('EDIT_SOURCE_INVALID', c.input());
  await rm(css);
  // The symlink target holds the right bytes, so only the link itself can be the reason.
  const outside = await mkdtemp(join(tmpdir(), 'blockbase-edit-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'Cursor.css'), CSS);
  await symlink(join(outside, 'Cursor.css'), css);
  await refused('EDIT_SOURCE_INVALID', c.input());
  await rm(css);
  await writeFile(css, Buffer.concat([Buffer.from(CSS), Buffer.from([0xff])]));
  await refused('EDIT_PATH_NOT_ALLOWED', c.input());
});

test('C3 a repeated apply is not current, and a refused apply creates no history repository', async (t) => {
  const c = await catalog(t);
  const { revisionId } = await applyComponentEdit(c.input());
  await assert.rejects(applyComponentEdit(c.input()), { code: 'EDIT_NOT_CURRENT' });
  await rm(join(c.root, '.git'), { recursive: true, force: true });
  await assert.rejects(applyComponentEdit(c.input([FIX], { revisionId })), { code: 'EDIT_TEXT_NOT_MATCHED' });
  await ensureCatalogHistory(c.root);
  assert.deepEqual(await operations(c.root), ['history.start']);
});
