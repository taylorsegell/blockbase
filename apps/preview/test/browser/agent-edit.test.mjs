import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importSource } from '../../../../packages/core/dist/import/index.js';
import { listCatalogHistory, undoCatalogChanges } from '../../../../packages/core/dist/store/history/index.js';
import { removeCatalog, snapshot as catalogSnapshot } from '../../../../packages/core/test/tag-catalog.mjs';
import { openCatalog } from './harness.mjs';

const adapter = fileURLToPath(new URL('../../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url));
// The original rule outranks the edited one, and the edited one adds a property, so a leftover stylesheet shows in both directions.
const ORIGINAL_RULE = 'span.video-cursor { color: inherit; }';
const EDITED_RULE = '.video-cursor { color: rgb(0, 0, 255); opacity: 0.5; }';
const EDITS = [{ path: 'VideoCursor.css', old_text: ORIGINAL_RULE, new_text: EDITED_RULE }];

let root;
let source;
let imported;
let opened;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'blockbase-agent-edit-'));
  source = await mkdtemp(join(tmpdir(), 'blockbase-agent-edit-source-'));
  await writeFile(join(source, 'VideoCursor.tsx'), `import './VideoCursor.css';\nexport function VideoCursor() { return <span className="video-cursor">Play</span>; }\n`);
  await writeFile(join(source, 'VideoCursor.css'), `${ORIGINAL_RULE}\n`);
  imported = await importSource(source, { catalogRoot: root, namespace: 'local', slug: 'video-cursor', displayName: 'VideoCursor', entryPoint: 'VideoCursor.tsx' });
  await writeFile(join(imported.packagePath, 'demo.tsx'), `import { VideoCursor } from '@block';\nexport default function Demo() { return <div style={{ color: 'rgb(255, 0, 0)' }}><VideoCursor /></div>; }\n`);
  opened = await openCatalog(root, { agent: { id: 'fixture', command: process.execPath, args: [adapter] } });
});

after(async () => {
  await opened?.close();
  for (const path of [root, source]) if (path) await removeCatalog(path);
});

const snapshot = () => catalogSnapshot(root, { except: ['index.sqlite-shm', 'index.sqlite-wal'] });
const currentRevision = async () => JSON.parse(await readFile(join(imported.packagePath, 'component.json'), 'utf8')).currentRevision;

test('B1 the agent proposes, the user approves, the page renders it, and undo reverses it', { timeout: 90_000 }, async () => {
  const page = await opened.browser.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    let loads = 0;
    page.on('load', () => { loads += 1; });
    await page.goto(`${opened.url}#block/${imported.manifest.componentId}`);
    const cursor = page.locator('.video-cursor').first();
    const looksLike = (colour, opacity) => page.waitForFunction((expected) => {
      const element = document.querySelector('.video-cursor');
      const style = element && getComputedStyle(element);
      return style?.color === expected.colour && style.opacity === expected.opacity;
    }, { colour, opacity });
    await cursor.waitFor();
    await looksLike('rgb(255, 0, 0)', '1');
    const operations = async () => (await listCatalogHistory(root)).entries.map(({ operation }) => operation);
    const before = await snapshot();

    const panel = page.frameLocator('iframe[title*="agent" i]');
    const input = panel.getByRole('textbox').first();
    await input.fill(`propose-edit ${JSON.stringify(EDITS)}`);
    await input.press('Enter');
    const review = panel.getByRole('region', { name: 'Component edit review' });
    await review.getByRole('button', { name: 'Approve and save' }).waitFor();
    assert.equal(await review.locator('.diff-remove').innerText(), `−${ORIGINAL_RULE}`);
    assert.equal(await review.locator('.diff-add').innerText(), `+${EDITED_RULE}`);
    assert.match(await review.innerText(), /VideoCursor · [0-9a-f]{8}/);
    assert.deepEqual(await snapshot(), before);
    await looksLike('rgb(255, 0, 0)', '1');

    await review.getByRole('button', { name: 'Approve and save' }).click();
    await review.getByRole('status').getByText(/^Saved as revision [0-9a-f]{8}\. Run blockbase history undo to reverse it\.$/).waitFor();
    assert.notEqual(await currentRevision(), imported.revisionId);
    assert.equal((await operations())[0], 'component.edit');
    await looksLike('rgb(0, 0, 255)', '0.5');

    await undoCatalogChanges(root);
    assert.equal(await currentRevision(), imported.revisionId);
    await looksLike('rgb(255, 0, 0)', '1');
    assert.equal(loads, 1, 'the page never reloaded');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
