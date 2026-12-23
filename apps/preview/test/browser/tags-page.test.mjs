import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { listCatalogHistory } from '../../../../packages/core/dist/store/history/index.js';
import { snapshot, tagsBySlug, writeTags } from '../../../../packages/core/test/tag-catalog.mjs';
import { assertTemporaryCatalog, startHarness } from './harness.mjs';

const START = {
  alpha: ['icon', 'dark'],
  beta: ['icons', 'dark'],
  gamma: ['icons', 'framer'],
  delta: ['arkitect', 'kpi-stats'],
  epsilon: ['stats-kpis', 'logo'],
  zeta: ['logo', 'logo-cloud'],
};
let harness;

before(async () => {
  harness = await startHarness(START);
});

beforeEach(async () => {
  await rm(join(harness.root, 'tags.json'), { force: true });
  for (const [slug, tags] of Object.entries(START)) await writeTags(harness.root, slug, tags);
});

after(() => harness?.close());

/** Runs `body` on a fresh page, and fails if the page logged an uncaught error. */
async function onPage(hash, body, options) {
  const page = await harness.browser.newPage(options);
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${harness.url}${hash}`);
    await page.locator('main').getByRole('heading').first().waitFor();
    await body(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

const catalogTags = () => tagsBySlug(harness.root);
const operations = async () => (await listCatalogHistory(harness.root)).entries.map(({ operation }) => operation);
const dialog = (page) => page.getByRole('dialog', { name: /tag|rename|merge/i });
const editTag = (page, label) => page.getByRole('button', { name: `Edit tag ${label}`, exact: true }).click();
const press = (page, name) => dialog(page).getByRole('button', { name, exact: true }).click();
const row = (page, label) => page.locator(`.tag-row[href="#tag/${label}"]`);
const toast = (page) => page.locator('.preview-toast');
const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);

test('should refuse a catalog outside the temporary folder', async () => {
  await assert.rejects(() => assertTemporaryCatalog(homedir()), /only use a catalog inside/);
});

test('should show the tag counts and open a tag page', () => onPage('#tags', async (page) => {
  await row(page, 'dark').waitFor();
  assert.match(await row(page, 'dark').innerText(), /^dark\s+2/);
  assert.match(await row(page, 'icon').innerText(), /^icon\s+1/);
  await row(page, 'dark').click();
  await page.getByRole('heading', { level: 1, name: /^dark/ }).waitFor();
  assert.equal(new URL(page.url()).hash, '#tag/dark');
}));

test('should merge from the Tags page and restore with Undo', () => onPage('#tags', async (page) => {
  await editTag(page, 'icons');
  await press(page, 'Merge into another tag');
  await dialog(page).getByLabel('Tag to keep').fill('icon');
  await dialog(page).getByRole('button', { name: /^icon 1 block$/ }).click();
  await dialog(page).getByText('This changes 2 blocks.').waitFor();
  assert.match(await dialog(page).innerText(), /Merges icons \(2 blocks\) into icon \(1 block\)/);
  assert.deepEqual(await catalogTags(), START);
  await press(page, 'Merge tags');
  await toast(page).getByText('Merged icons into icon on 2 blocks.').waitFor();
  await dialog(page).waitFor({ state: 'detached' });
  await row(page, 'icons').waitFor({ state: 'detached' });
  assert.match(await row(page, 'icon').innerText(), /^icon\s+3/);
  assert.equal(await focused(page), 'H1');
  const merged = await catalogTags();
  assert.deepEqual([merged.beta, merged.gamma], [['icon', 'dark'], ['icon', 'framer']]);
  assert.equal((await operations())[0], 'tag.merge');

  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await toast(page).getByText(/^Undone/).waitFor();
  assert.match(await row(page, 'icons').innerText(), /^icons\s+2/);
  assert.equal(await toast(page).getByRole('button', { name: 'Undo' }).count(), 0);
  assert.deepEqual(await catalogTags(), START);
}));

test('should confirm rename and delete, and change nothing on cancel', async () => {
  await onPage('#tags', async (page) => {
    const before = await snapshot(harness.root);
    await editTag(page, 'dark');
    await press(page, 'Rename');
    await dialog(page).getByLabel('New name').fill('night');
    await press(page, 'Continue');
    await dialog(page).getByText('This changes 2 blocks.').waitFor();
    await press(page, 'Cancel');
    await dialog(page).waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Edit tag dark');

    await editTag(page, 'dark');
    await press(page, 'Delete');
    await dialog(page).getByText('This changes 2 blocks.').waitFor();
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'detached' });

    await editTag(page, 'dark');
    await press(page, 'Delete');
    await dialog(page).getByText('This changes 2 blocks.').waitFor();
    await press(page, 'Cancel');
    await dialog(page).waitFor({ state: 'detached' });
    assert.deepEqual(await snapshot(harness.root), before);

    await editTag(page, 'dark');
    await page.mouse.click(5, 5);
    await dialog(page).waitFor({ state: 'detached' });
    assert.deepEqual(await snapshot(harness.root), before);

    await editTag(page, 'dark');
    await press(page, 'Delete');
    await press(page, 'Delete tag');
    await toast(page).getByText('Deleted dark from 2 blocks.').waitFor();
    await row(page, 'dark').waitFor({ state: 'detached' });
    assert.deepEqual((await catalogTags()).alpha, ['icon']);
  });
  await onPage('#tags', async (page) => {
    await row(page, 'icon').waitFor();
    assert.equal(await row(page, 'dark').count(), 0);
  });
});

test('should follow a renamed tag from its own page, and return on Undo', () => onPage('#tag/dark', async (page) => {
  await page.getByRole('button', { name: 'Edit tag' }).click();
  await press(page, 'Rename');
  await dialog(page).getByLabel('New name').fill('Night');
  await page.keyboard.press('Enter');
  await press(page, 'Rename tag');
  await page.getByRole('heading', { level: 1, name: /^night/ }).waitFor();
  assert.equal(new URL(page.url()).hash, '#tag/night');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('heading', { level: 1, name: /^dark/ }).waitFor();
  assert.deepEqual(await catalogTags(), START);

  await page.getByRole('button', { name: 'Edit tag' }).click();
  await press(page, 'Delete');
  await press(page, 'Delete tag');
  await page.waitForFunction(() => window.location.hash === '#tags');
}));

test('should apply a suggestion and keep a dismissed one hidden', async () => {
  const suggestions = (page) => page.getByRole('region', { name: 'Tag suggestions' });
  await onPage('#tags', async (page) => {
    await suggestions(page).getByRole('button', { name: 'Apply: merge icon into icons' }).click();
    await dialog(page).getByText('This changes 1 block.').waitFor();
    assert.deepEqual(await catalogTags(), START);
    await press(page, 'Merge tags');
    await toast(page).getByText('Merged icon into icons on 1 block.').waitFor();
    await suggestions(page).getByRole('button', { name: /merge icon into icons/ }).waitFor({ state: 'detached' });
    assert.deepEqual((await catalogTags()).alpha, ['icons', 'dark']);

    await suggestions(page).getByRole('button', { name: /^Dismiss: .*stats/ }).click();
    await toast(page).getByText('Suggestion dismissed.').waitFor();
    assert.equal(await suggestions(page).getByRole('button', { name: /stats/ }).count(), 0);
  });
  const history = await operations();
  assert.deepEqual(history.slice(0, 2), ['tag.dismiss', 'tag.merge']);
  await onPage('#tags', async (page) => {
    await suggestions(page).getByText('Possible matches').waitFor();
    assert.equal(await suggestions(page).getByRole('button', { name: /stats/ }).count(), 0);
    assert.equal(await suggestions(page).getByRole('button', { name: /logo-cloud/ }).isVisible(), false);
    await suggestions(page).getByText('Possible matches').click();
    assert.equal(await suggestions(page).getByRole('button', { name: 'Apply: merge logo-cloud into logo' }).isVisible(), true);
  });
  const audit = await (await fetch(new URL('/api/tags/audit', harness.url))).json();
  assert.equal(audit.totals.dismissedGroups, 1);
});

test('should treat the Arkitect row as the tags it stands for', () => onPage('#tags', async (page) => {
  await editTag(page, 'Arkitect');
  assert.match(await dialog(page).innerText(), /stands for arkitect, framer/);
  assert.equal(await dialog(page).getByRole('button', { name: 'Delete', exact: true }).isDisabled(), true);
  await press(page, 'Rename');
  await dialog(page).getByLabel('New name').fill('arkitect');
  await press(page, 'Continue');
  await press(page, 'Merge tags');
  await toast(page).getByText('Merged framer into arkitect on 1 block.').waitFor();
  const tags = await catalogTags();
  assert.deepEqual([tags.gamma, tags.delta], [['icons', 'arkitect'], ['arkitect', 'kpi-stats']]);
}));

test('should offer a merge when the new name is taken, using only the keyboard', () => onPage('#tags', async (page) => {
  await page.getByRole('button', { name: 'Edit tag icons', exact: true }).focus();
  await page.keyboard.press('Enter');
  await dialog(page).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === 'Rename');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.tagName === 'INPUT');
  await page.keyboard.type('Icon');
  await dialog(page).getByText('icon is already a tag on 1 block.').waitFor();
  assert.equal(await dialog(page).getByRole('button', { name: 'Continue' }).isDisabled(), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Merge into icon instead');
  await page.keyboard.press('Enter');
  await dialog(page).getByText('This changes 2 blocks.').waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Merge tags');
  await page.keyboard.press('Enter');
  await toast(page).getByText('Merged icons into icon on 2 blocks.').waitFor();
}));

test('should show a failed request in the dialog and keep what was typed', () => onPage('#tags', async (page) => {
  let failing = true;
  await page.route('**/api/tags/change', (route) => (failing && route.request().postDataJSON().apply
    ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'STORE_LOCKED', message: 'Another program is writing. Try again.' }) })
    : route.continue()));
  await editTag(page, 'dark');
  await press(page, 'Rename');
  await dialog(page).getByLabel('New name').fill('two words');
  await press(page, 'Continue');
  await dialog(page).getByRole('alert').waitFor();
  assert.equal(await dialog(page).getByRole('button', { name: 'Rename tag' }).isDisabled(), true);
  await press(page, 'Back');
  assert.equal(await dialog(page).getByLabel('New name').inputValue(), 'two words');
  await dialog(page).getByLabel('New name').fill('night');
  await press(page, 'Continue');
  await press(page, 'Rename tag');
  await dialog(page).getByRole('alert').getByText('Another program is writing. Try again.').waitFor();
  assert.deepEqual(await catalogTags(), START);
  failing = false;
  await press(page, 'Rename tag');
  await toast(page).getByText('Renamed dark to night on 2 blocks.').waitFor();
}));

test('should stay open while a change runs, and report its failure in the dialog and the notice', () => onPage('#tags', async (page) => {
  let answer;
  const asked = new Promise((resolve) => { answer = resolve; });
  await page.route('**/api/tags/change', async (route) => {
    if (!route.request().postDataJSON().apply) return route.continue();
    await asked;
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'STORE_LOCKED', message: 'Another program is writing. Try again.' }) });
  });
  await editTag(page, 'dark');
  await press(page, 'Delete');
  await press(page, 'Delete tag');
  await dialog(page).getByRole('button', { name: 'Working…' }).waitFor();
  const reopened = await dialog(page).evaluate(async (node) => {
    const closed = new Promise((resolve) => node.addEventListener('close', resolve, { once: true }));
    node.close();
    await closed;
    return node.open;
  });
  assert.equal(reopened, true);
  await page.keyboard.press('Escape');
  await dialog(page).getByRole('button', { name: 'Working…' }).waitFor();
  answer();
  await dialog(page).getByRole('alert').getByText('Another program is writing. Try again.').waitFor();
  await toast(page).getByText('Could not change the tags. Another program is writing. Try again.').waitFor();
  await press(page, 'Cancel');
  await dialog(page).waitFor({ state: 'detached' });
  assert.equal(await toast(page).isVisible(), true);
  assert.deepEqual(await catalogTags(), START);
}));

test('should hide Undo when the change has no history entry', () => onPage('#tags', async (page) => {
  await page.route('**/api/tags/change', async (route) => {
    const response = await route.fetch();
    const { commit, ...body } = await response.json();
    if (commit) body.warnings.push({ code: 'HISTORY_NOT_RECORDED', message: 'One undo may not reverse it.' });
    await route.fulfill({ response, json: body });
  });
  await editTag(page, 'dark');
  await press(page, 'Delete');
  await press(page, 'Delete tag');
  await toast(page).getByText(/One undo may not reverse it/).waitFor();
  assert.equal(await toast(page).getByRole('button', { name: 'Undo' }).count(), 0);
}));

test('should say so when the block page saves an old wording as the kept tag', async () => {
  const merged = await fetch(new URL('/api/tags/change', harness.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apply: true, change: { kind: 'merge', sources: ['icons'], target: 'icon' } }) });
  assert.equal(merged.status, 200);
  await onPage('#block/epsilon', async (page) => {
    await page.getByLabel('Add tag').fill('icons');
    await page.keyboard.press('Enter');
    await toast(page).getByText('Saved as icon. icons was merged into it.').waitFor();
    assert.deepEqual((await catalogTags()).epsilon, ['icon', 'logo', 'stats-kpis']);
  });
});

test('should replace a tag notice with the removed-block notice, which still restores the block', () => onPage('#tags', async (page) => {
  const post = (body) => fetch(new URL('/api/collections', harness.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ op: 'add', id: 'favorites', slug: 'alpha' })).status, 200);
  await editTag(page, 'dark');
  await press(page, 'Delete');
  await press(page, 'Delete tag');
  await toast(page).getByText('Deleted dark from 2 blocks.').waitFor();
  await page.evaluate(() => { window.location.hash = '#collection/favorites'; });
  await page.getByRole('button', { name: 'Actions for Alpha' }).click();
  await page.getByText('Remove from Favorites').click();
  await toast(page).getByText('Removed Alpha from Favorites.').waitFor();
  assert.equal(await toast(page).count(), 1);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Actions for Alpha' }).waitFor();
  assert.deepEqual((await catalogTags()).alpha, ['icon']);
}));

test('should still list tags on a server without the tag tools', () => onPage('#home', async (page) => {
  await page.route('**/api/tags/audit', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"code":"NOT_FOUND","message":"No API route"}' }));
  await page.goto(`${harness.url}#tags`);
  await row(page, 'dark').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.tag-row-edit').length === 0);
  assert.equal(await page.getByRole('region', { name: 'Tag suggestions' }).count(), 0);
}));

for (const [name, query] of [['Arkitect', ''], ['classic', '?home=classic']]) {
  test(`should fit a 375 px window without sideways scrolling (${name})`, () => onPage(`${query}#tags`, async (page) => {
    await row(page, 'dark').waitFor();
    await page.getByRole('region', { name: 'Tag suggestions' }).waitFor();
    const overflow = () => page.evaluate(() => [...document.querySelectorAll('main, main *, dialog')].filter((node) => node.scrollWidth > node.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(node).overflowX)).map((node) => node.className));
    assert.deepEqual(await overflow(), []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await editTag(page, 'icons');
    await press(page, 'Delete');
    await dialog(page).getByText('This changes 2 blocks.').waitFor();
    const box = await dialog(page).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 375, JSON.stringify(box));
    assert.deepEqual(await overflow(), []);
  }, { viewport: { width: 375, height: 740 } }));
}
