import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importSource } from '../../../../packages/core/dist/import/index.js';
import { undoCatalogChanges } from '../../../../packages/core/dist/store/history/index.js';
import { removeCatalog } from '../../../../packages/core/test/tag-catalog.mjs';
import { openCatalog } from './harness.mjs';

const adapter = fileURLToPath(new URL('../../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url));
const ORIGINAL_RULE = '.video-cursor { color: rgb(255, 0, 0); }';
const EDITED_RULE = '.video-cursor { color: rgb(0, 0, 255); }';
const EDITS = [{ path: 'VideoCursor.css', old_text: ORIGINAL_RULE, new_text: EDITED_RULE }];

let root;
let source;
let imported;
let opened;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'blockbase-showcase-edit-'));
  source = await mkdtemp(join(tmpdir(), 'blockbase-showcase-edit-source-'));
  await writeFile(join(source, 'VideoCursor.tsx'), `import './VideoCursor.css';\nexport function VideoCursor() { return <span className="video-cursor">Play</span>; }\n`);
  await writeFile(join(source, 'VideoCursor.css'), `${ORIGINAL_RULE}\n`);
  imported = await importSource(source, { catalogRoot: root, namespace: 'local', slug: 'video-cursor', displayName: 'VideoCursor', entryPoint: 'VideoCursor.tsx' });
  opened = await openCatalog(root, { agent: { id: 'fixture', command: process.execPath, args: [adapter] } });
});

after(async () => {
  await opened?.close();
  for (const path of [root, source]) if (path) await removeCatalog(path);
});

test('code view follows an approved agent edit and its undo', { timeout: 90_000 }, async () => {
  const page = await opened.browser.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let loads = 0;
  page.on('load', () => { loads += 1; });
  try {
    await page.goto(`${opened.url}#block/${imported.manifest.componentId}`);
    await page.locator('.video-cursor').waitFor();
    await page.getByRole('button', { name: 'Show code', exact: true }).click();
    const cssFile = page.getByRole('group', { name: 'Component files' }).getByRole('button', { name: 'VideoCursor.css', exact: true });
    await cssFile.click();
    const showsCode = async (expected) => {
      await page.waitForFunction((value) => document.querySelector('[aria-label="Source code"]')?.textContent === value, expected);
      assert.equal(await cssFile.getAttribute('aria-pressed'), 'true', 'the same file stays selected');
      await page.getByRole('button', { name: 'Show preview', exact: true }).waitFor();
    };
    await showsCode(`${ORIGINAL_RULE}\n`);

    const panel = page.frameLocator('iframe[title*="agent" i]');
    const input = panel.getByRole('textbox').first();
    await input.fill(`propose-edit ${JSON.stringify(EDITS)}`);
    await input.press('Enter');
    const review = panel.getByRole('region', { name: 'Component edit review' });
    await review.getByRole('button', { name: 'Approve and save' }).waitFor();
    await showsCode(`${ORIGINAL_RULE}\n`);
    await review.getByRole('button', { name: 'Approve and save' }).click();
    await review.getByRole('status').getByText(/^Saved as revision/).waitFor();
    await showsCode(`${EDITED_RULE}\n`);

    await undoCatalogChanges(root);
    await showsCode(`${ORIGINAL_RULE}\n`);
    assert.equal(loads, 1, 'the page never reloaded');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
