import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { importSource } from '../../../../packages/core/dist/import/index.js';
import { removeCatalog } from '../../../../packages/core/test/tag-catalog.mjs';
import { openCatalog } from './harness.mjs';

// Blank lines, tabs, an unmatched quote and no final newline, so any change to the text shows.
const MULTI = {
  'Multi.tsx': `import { label } from './lib/label';\nimport './Multi.css';\n\n\nexport function Multi() {\n\t// A comment with "quotes"\n\treturn <p className="multi">Don't {label}</p>;\n}\n`,
  'Multi.css': '.multi { color: rgb(1, 2, 3); }\n\n.multi::after { content: "é → 漢字"; }',
  'lib/label.ts': `export const label = 'nested';\n`,
};
const DEMO = `import { Multi } from '@block';\n\nexport default function Demo() { return <div data-demo><Multi /></div>; }\n`;
const SOLO = `export function Solo() { return <p data-solo>Solo</p>; }\n`;
const WIDGET = {
  'index.ts': `// The public surface.\nexport * from './Widget.types';\nexport * from './Widget';\nexport { default } from './Widget';\n`,
  'Widget.tsx': `export function Widget() { return <p data-widget>Widget</p>; }\nexport default Widget;\n`,
  'Widget.types.ts': `export type WidgetProps = { label: string };\n`,
};
const ELIAS = `export function Elias() { return <main data-elias style={{ height: '100vh' }}>Elias</main>; }\n`;
const LONG = `export function Long() { return <p data-long>Long</p>; }\n${Array.from({ length: 5_200 }, (_, index) => (index % 10 === 0 ? '' : `export const row${index} = "value ${index}";`)).join('\n')}\n// the last line`;

let root;
let source;
let opened;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'blockbase-showcase-'));
  source = await mkdtemp(join(tmpdir(), 'blockbase-showcase-source-'));
  const add = async (slug, displayName, files, entryPoint = `${displayName}.tsx`) => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(source, slug, path)), { recursive: true });
      await writeFile(join(source, slug, path), content);
    }
    return importSource(join(source, slug), { catalogRoot: root, namespace: 'local', slug, displayName, entryPoint });
  };
  await add('elias', 'Elias', { 'Elias.tsx': ELIAS });
  await add('long', 'Long', { 'Long.tsx': LONG });
  const multi = await add('multi', 'Multi', MULTI);
  await writeFile(join(multi.packagePath, 'demo.tsx'), DEMO);
  await add('solo', 'Solo', { 'Solo.tsx': SOLO });
  await add('widget', 'Widget', WIDGET, 'index.ts');
  opened = await openCatalog(root);
});

after(async () => {
  await opened?.close();
  for (const path of [root, source]) if (path) await removeCatalog(path);
});

const toggle = (page, name) => page.getByRole('button', { name, exact: true });
const code = (page) => page.getByLabel('Source code', { exact: true });
const picker = (page) => page.getByRole('group', { name: 'Component files' });
const fileButton = (page, name) => picker(page).getByRole('button', { name, exact: true });
const text = (page) => code(page).evaluate((element) => element.textContent);
const PREVIEW = { multi: '[data-demo]', solo: '[data-solo]', long: '[data-long]' };

/** Waits until the turn is over and nothing of it is left on the stage. */
const settled = (page) => page.waitForFunction(() => {
  const stage = document.querySelector('.showcase-stage');
  const { transform, willChange, perspective } = getComputedStyle(stage);
  return stage.getAnimations().length === 0 && transform === 'none' && willChange === 'auto' && perspective === 'none';
});

/** Opens a component on a fresh page, and fails if the page logged an uncaught error. */
async function onComponent(slug, body, { theme, ...options } = {}) {
  const context = await opened.browser.newContext(options);
  if (theme) await context.addInitScript((value) => localStorage.setItem('blocks-preview-theme', value), theme);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${opened.url}#block/cmp_local_${slug}`);
    await toggle(page, 'Show code').waitFor();
    if (PREVIEW[slug]) await page.locator(PREVIEW[slug]).waitFor();
    await body(page, context);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function showCode(page) {
  await toggle(page, 'Show code').click();
  await code(page).waitFor();
  await settled(page);
}

test('component page flips between preview and code and keeps its existing actions', async () => {
  await onComponent('multi', async (page) => {
    const canvas = page.locator('.preview-canvas');
    const header = page.locator('main header').last();
    const collectionControls = async () => {
      await header.getByRole('button', { name: 'Add to favorites', exact: true }).waitFor();
      await header.getByRole('combobox', { name: 'Manage collections', exact: true }).waitFor();
    };
    assert.equal(await code(page).count(), 0, 'the page opens on the preview');
    await collectionControls();
    await canvas.evaluate((element) => { element.dataset.kept = 'yes'; });
    const size = await canvas.boundingBox();
    assert.ok(size.width > 300 && size.height > 100);

    await showCode(page);
    await collectionControls();
    await page.locator('[data-demo]').waitFor({ state: 'hidden' });
    assert.deepEqual(await canvas.boundingBox(), size, 'the hidden preview keeps its size');
    assert.equal(await canvas.evaluate((element) => Boolean(element.closest('[inert][aria-hidden="true"]'))), true);

    await toggle(page, 'Show preview').click();
    await toggle(page, 'Show code').waitFor();
    await page.locator('[data-demo]').waitFor();
    await code(page).waitFor({ state: 'detached' });
    assert.equal(await canvas.getAttribute('data-kept'), 'yes', 'the preview stays mounted');
    assert.equal(await canvas.evaluate((element) => Boolean(element.closest('[inert]'))), false);

    await collectionControls();
    await header.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Catalog' }).waitFor();
    await header.getByRole('heading', { name: 'Multi' }).waitFor();
    for (const name of ['Copy ID', 'Copy commands']) await header.getByRole('button', { name, exact: true }).waitFor();
    await header.getByLabel('Add tag').waitFor();
    await header.getByRole('link', { name: /^Previous block:/ }).waitFor();
    const colours = await header.getByRole('button', { name: 'Copy ID', exact: true }).evaluate((element) => {
      const resolve = (value) => {
        const probe = document.createElement('i');
        probe.style.color = value;
        element.append(probe);
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      };
      return { token: getComputedStyle(element).getPropertyValue('--arkitect-code-accent').trim(), accent: resolve('var(--accent)'), code: resolve('var(--arkitect-code-accent)') };
    });
    assert.notEqual(colours.token, '');
    assert.notEqual(colours.accent, colours.code, 'header controls do not fill orange on hover');

    await showCode(page);
    await header.getByRole('link', { name: /^Next block:/ }).click();
    await header.getByRole('heading', { name: 'Solo' }).waitFor();
    await page.locator('[data-solo]').waitFor();
    await toggle(page, 'Show code').waitFor();
    assert.equal(await code(page).count(), 0, 'the next component opens on the preview');
  });

  await onComponent('elias', async (page) => {
    const frame = page.locator('iframe[title="Elias preview"]');
    const inside = page.frameLocator('iframe[title="Elias preview"]').locator('[data-elias]');
    await inside.waitFor();
    await inside.evaluate((element) => { element.dataset.kept = 'yes'; });
    const size = await frame.boundingBox();
    assert.ok(size.width > 300 && size.height > 100);
    await showCode(page);
    assert.equal(await text(page), ELIAS);
    assert.deepEqual(await frame.boundingBox(), size);
    await toggle(page, 'Show preview').click();
    await toggle(page, 'Show code').waitFor();
    await inside.waitFor();
    assert.equal(await inside.getAttribute('data-kept'), 'yes', 'the framed preview does not reload');
  });
});

test('file picker shows each file, including single-file and no-demo components', async () => {
  await onComponent('multi', async (page) => {
    await showCode(page);
    assert.deepEqual(await picker(page).getByRole('button').allInnerTexts(), ['Multi.css', 'Multi.tsx', 'lib/label.ts', 'demo.tsx (demo)']);
    assert.equal(await fileButton(page, 'Multi.tsx').getAttribute('aria-pressed'), 'true', 'the entry point is selected first');
    assert.equal(await text(page), MULTI['Multi.tsx']);
    const colours = await code(page).evaluate((element) => {
      const keyword = [...element.querySelectorAll('span')].find((span) => span.textContent === 'import');
      return { keyword: getComputedStyle(keyword).color, plain: getComputedStyle(element).color };
    });
    assert.notEqual(colours.keyword, colours.plain);
    assert.equal(await code(page).evaluate((element) => element.isContentEditable || Boolean(element.querySelector('textarea, input'))), false);

    for (const [name, content] of [...Object.entries(MULTI), ['demo.tsx (demo)', DEMO]]) {
      await fileButton(page, name).click();
      assert.equal(await fileButton(page, name).getAttribute('aria-pressed'), 'true');
      assert.equal(await picker(page).locator('[aria-pressed="true"]').count(), 1);
      assert.equal(await text(page), content);
      await page.locator('.source-name').getByText(name, { exact: true }).waitFor();
    }

    await fileButton(page, 'lib/label.ts').click();
    await toggle(page, 'Show preview').click();
    await showCode(page);
    assert.equal(await text(page), MULTI['lib/label.ts'], 'the selected file survives a flip');
  });

  await onComponent('solo', async (page) => {
    await showCode(page);
    assert.equal(await text(page), SOLO);
    await page.locator('.source-name').getByText('Solo.tsx', { exact: true }).waitFor();
    assert.equal(await picker(page).count(), 0, 'one file needs no choice');
    assert.equal(await page.getByRole('button', { name: /demo/i }).count(), 0);
  });
});

test('a re-exporting entry point opens on the main component file', () => onComponent('widget', async (page) => {
  await showCode(page);
  assert.deepEqual((await picker(page).getByRole('button').allInnerTexts()).sort(), ['Widget.tsx', 'Widget.types.ts', 'index.ts']);
  assert.equal(await fileButton(page, 'Widget.tsx').getAttribute('aria-pressed'), 'true');
  assert.equal(await text(page), WIDGET['Widget.tsx']);

  await fileButton(page, 'index.ts').click();
  assert.equal(await fileButton(page, 'index.ts').getAttribute('aria-pressed'), 'true', 'an explicit pick wins');
  assert.equal(await text(page), WIDGET['index.ts']);
}));

test('copy and download return the selected file unchanged', () => onComponent('multi', async (page, context) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(opened.url).origin });
  await showCode(page);
  for (const [name, saved, content] of [['Multi.css', 'Multi.css', MULTI['Multi.css']], ['lib/label.ts', 'label.ts', MULTI['lib/label.ts']], ['demo.tsx (demo)', 'demo.tsx', DEMO]]) {
    await fileButton(page, name).click();
    await toggle(page, 'Copy file').click();
    const status = page.getByRole('status').filter({ hasText: `Copied ${saved}` });
    await status.waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), content);

    const [download] = await Promise.all([page.waitForEvent('download'), toggle(page, 'Download file').click()]);
    assert.equal(download.suggestedFilename(), saved);
    assert.equal(await readFile(await download.path(), 'utf8'), content);
    await status.waitFor({ state: 'detached' });
  }
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
    document.execCommand = () => false;
  });
  await toggle(page, 'Copy file').click();
  await page.getByRole('status').filter({ hasText: "Couldn't copy the file." }).waitFor();
}, { acceptDownloads: true }));

test('very long file is complete and scrolls inside the code area', () => onComponent('long', async (page) => {
  await showCode(page);
  assert.equal(await text(page), LONG);
  assert.notEqual(await code(page).evaluate((element) => getComputedStyle(element).getPropertyValue('--arkitect-code-accent').trim()), '');
  const before = await toggle(page, 'Show preview').boundingBox();
  const scroll = await code(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return { top: element.scrollTop, inner: element.scrollHeight, outer: element.clientHeight, page: document.documentElement.scrollTop };
  });
  assert.ok(scroll.inner > scroll.outer * 10);
  assert.ok(scroll.top > 0);
  assert.equal(scroll.page, 0);
  assert.deepEqual(await toggle(page, 'Show preview').boundingBox(), before, 'the toolbar stays in view');
  const { box, height } = await code(page).evaluate((element) => ({ box: element.getBoundingClientRect().toJSON(), height: innerHeight }));
  assert.ok(box.bottom <= height && box.height > 100);
}));

test('file load failure shows an error and recovers on retry', () => onComponent('multi', async (page) => {
  let fail = true;
  await page.route('**/api/components/*/files', (route) => (fail
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"INTERNAL_ERROR","message":"broken"}' })
    : route.continue()));
  await toggle(page, 'Show code').click();
  await page.getByRole('alert').getByText("Couldn't load the code.").waitFor();
  assert.equal(await code(page).count(), 0);
  await toggle(page, 'Show preview').click();
  await page.locator('[data-demo]').waitFor();
  await toggle(page, 'Show code').click();
  await page.getByRole('alert').getByText("Couldn't load the code.").waitFor();
  fail = false;
  await toggle(page, 'Retry').click();
  await code(page).waitFor();
  assert.equal(await text(page), MULTI['Multi.tsx']);
  assert.equal(await page.getByRole('alert').count(), 0);
}));

test('showcase is fully usable from the keyboard', () => onComponent('multi', async (page, context) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(opened.url).origin });
  const focused = () => page.evaluate(() => {
    const element = document.activeElement;
    const { outlineStyle, outlineWidth, outlineOffset, outlineColor } = getComputedStyle(element);
    const probe = document.createElement('i');
    probe.style.color = 'var(--ring)';
    element.parentElement.append(probe);
    const ring = getComputedStyle(probe).color;
    probe.remove();
    // The focus rule in component-showcase.css. The browser's own ring is `auto`, so it does not count.
    const offset = element.matches('.source-code') ? '-2px' : '2px';
    return {
      name: element.getAttribute('aria-label') ?? element.textContent.trim(),
      outlined: outlineStyle === 'solid' && outlineWidth === '2px' && outlineOffset === offset && outlineColor === ring,
    };
  });
  const tabTo = async (name) => {
    for (let presses = 0; presses < 80; presses += 1) {
      await page.keyboard.press('Tab');
      if ((await focused()).name === name) break;
    }
    assert.deepEqual(await focused(), { name, outlined: true });
  };
  await tabTo('Show code');
  await page.keyboard.press('Enter');
  await code(page).waitFor();
  assert.equal((await focused()).name, 'Show preview', 'focus stays on the toggle');

  await tabTo('Copy file');
  await page.evaluate(() => navigator.clipboard.writeText('not copied yet'));
  await page.keyboard.press('Enter');
  await page.getByRole('status').filter({ hasText: 'Copied Multi.tsx' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), MULTI['Multi.tsx']);
  await tabTo('Download file');
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  assert.equal(download.suggestedFilename(), 'Multi.tsx');
  await tabTo('lib/label.ts');
  await page.keyboard.press('Space');
  assert.equal(await text(page), MULTI['lib/label.ts']);
  await tabTo('Source code');

  await page.keyboard.press('Escape');
  await code(page).waitFor({ state: 'detached' });
  await page.locator('[data-demo]').waitFor();
  assert.deepEqual(await focused(), { name: 'Show code', outlined: true });
  await page.keyboard.press('Space');
  await code(page).waitFor();
  assert.equal(await text(page), MULTI['lib/label.ts']);
}, { acceptDownloads: true }));

test('reduced motion switches without animating', () => onComponent('multi', async (page) => {
  /** Presses the toggle and counts the animations on the turning element in the same moment. */
  const press = (name) => page.evaluate((label) => {
    [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === label).click();
    return document.querySelector('.showcase-stage').getAnimations().length;
  }, name);

  assert.equal(await press('Show code'), 1, 'without reduced motion the showcase turns');
  await code(page).waitFor();
  await settled(page);
  // A second press during a turn wins.
  await press('Show preview');
  assert.equal(await press('Show code'), 1);
  await settled(page);
  await toggle(page, 'Show preview').waitFor();
  assert.equal(await text(page), MULTI['Multi.tsx']);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await press('Show preview'), 0);
  assert.equal(await code(page).count(), 0);
  assert.equal(await page.locator('[data-demo]').isVisible(), true);
  assert.equal(await press('Show code'), 0);
  await code(page).waitFor();
}));

test('showcase stays usable on other themes and at narrow width', async () => {
  const usable = async (page) => {
    const { width, height } = page.viewportSize();
    const reach = async (control) => {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${await control.innerText()} ${JSON.stringify(box)}`);
      await control.click();
    };
    const sideways = () => page.evaluate(() => [document.documentElement, document.querySelector('main')].some((node) => node.scrollWidth > node.clientWidth));
    assert.equal(await sideways(), false, 'the preview side does not scroll sideways');
    await reach(toggle(page, 'Show code'));
    await code(page).waitFor();
    await reach(fileButton(page, 'lib/label.ts'));
    assert.equal(await text(page), MULTI['lib/label.ts']);
    await reach(toggle(page, 'Copy file'));
    await Promise.all([page.waitForEvent('download'), reach(toggle(page, 'Download file'))]);
    const codeHeight = await code(page).evaluate((element) => element.clientHeight);
    assert.ok(codeHeight >= 80, `the code area is ${codeHeight}px high`);
    assert.equal(await sideways(), false, 'the code side does not scroll sideways');
    await reach(toggle(page, 'Show preview'));
    await page.locator('[data-demo]').waitFor();
    assert.ok((await page.locator('.preview-canvas').boundingBox()).height >= 200);
  };
  for (const theme of ['github-light', 'neo-brutalism-dark']) {
    await onComponent('multi', async (page) => {
      const applied = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, dark: document.documentElement.classList.contains('dark') }));
      assert.deepEqual(applied, { theme, dark: theme.endsWith('-dark') });
      await usable(page);
    }, { theme, acceptDownloads: true });
  }
  await onComponent('multi', usable, { viewport: { width: 375, height: 667 }, acceptDownloads: true });
});
