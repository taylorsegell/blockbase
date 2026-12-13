import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MINI_BAR_HEIGHT_REM } from '../src/lib/agent-dock.ts';

const srcRoot = fileURLToPath(new URL('../src/', import.meta.url));
const agentRoot = join(srcRoot, 'agent');

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else if (/\.(tsx?|css)$/.test(entry.name)) files.push(path);
  }
  return files;
}

async function sources(directory = agentRoot) {
  return Promise.all((await walk(directory)).map(async (path) => ({ path, name: relative(srcRoot, path), text: await readFile(path, 'utf8') })));
}

const read = (path) => readFile(join(agentRoot, path), 'utf8');
const adoptedFiles = ['assistant/blockbase-assistant.tsx', 'assistant/assistant-details.tsx', 'assistant/blockbase-assistant.css'];

/** Declaration blocks of a style sheet: `{ selector, body }` for every innermost rule. */
function rules(css) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = [];
  const pattern = /([^{}]*)\{([^{}]*)\}/g;
  let match;
  while ((match = pattern.exec(stripped))) found.push({ selector: match[1].trim(), body: match[2] });
  return found;
}

const declarations = (body) => body.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
  const colon = part.indexOf(':');
  return { property: part.slice(0, colon).trim(), value: part.slice(colon + 1).trim() };
});

test('A1 no file under src/agent carries web search code', async () => {
  for (const { name, text } of await sources()) {
    for (const forbidden of ['web_search', 'WebSearch', 'webSearchEnabled', 'Globe', 'ark-assistant__web-toggle', 'ark-assistant__sources', 'URL.parse']) {
      assert.ok(!text.includes(forbidden), `${name} contains ${forbidden}`);
    }
  }
});

test('A2 no file under src/agent imports HandoffBeam, the code block or local catalog code', async () => {
  for (const { name, text } of await sources()) {
    assert.ok(!text.includes('HandoffBeam'), `${name} contains HandoffBeam`);
    for (const [, specifier] of text.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      assert.ok(!specifier.endsWith('handoff-beam'), `${name} imports ${specifier}`);
      assert.notEqual(specifier, '../code-block', `${name} imports ${specifier}`);
      assert.ok(!specifier.startsWith('../../local'), `${name} imports ${specifier}`);
    }
  }
});

test('A3 the adopted component has only the mini and sidebar modes', async () => {
  for (const file of ['assistant/blockbase-assistant.tsx', 'assistant/blockbase-assistant.css']) {
    const text = await read(file);
    assert.doesNotMatch(text, /['"](?:full|closed)['"]/, `${file} carries a full or closed mode value`);
  }
  const component = await read('assistant/blockbase-assistant.tsx');
  assert.match(component, /export type ChatMode = 'mini' \| 'sidebar';/);
});

test('A4 "Arkitect" appears only in comments under src/agent', async () => {
  for (const { name, text } of await sources()) {
    text.split('\n').forEach((line, index) => {
      if (!line.includes('Arkitect')) return;
      const trimmed = line.trim();
      assert.ok(trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*'), `${name}:${index + 1} uses Arkitect outside a comment`);
    });
  }
  const component = await read('assistant/blockbase-assistant.tsx');
  assert.ok(component.includes('Ask about this block or the catalog…'));
  assert.match(component, /export function BlockbaseAssistant\b/);
});

test('A5 the adopted CSS has no chart token, no space token and no hex colour literal outside box-shadow', async () => {
  const css = await read('assistant/blockbase-assistant.css');
  assert.ok(!css.includes('var(--chart-'), 'chart token found');
  assert.doesNotMatch(css, /space\.\d/);
  for (const { selector, body } of rules(css)) {
    for (const { property, value } of declarations(body)) {
      if (property === 'box-shadow') continue;
      assert.doesNotMatch(value, /#[0-9a-fA-F]{3,8}\b/, `${selector} { ${property}: ${value} }`);
    }
  }
});

test('A6 fetch and Authorization appear only in session.ts', async () => {
  for (const { name, text } of await sources()) {
    if (name === join('agent', 'session.ts')) continue;
    assert.ok(!text.includes('fetch('), `${name} calls fetch`);
    assert.ok(!text.includes('Authorization'), `${name} mentions Authorization`);
  }
  assert.ok((await read('session.ts')).includes('Authorization'));
});

test('A7 the assistant stays inside the iframe bundle, never drives threads itself, and renders only safe links', async () => {
  for (const { name, text } of await sources(srcRoot)) {
    if (name.startsWith(`agent${'/'}`)) continue;
    assert.ok(!/agent\/assistant\//.test(text), `${name} imports the agent assistant`);
  }
  for (const file of ['assistant/blockbase-assistant.tsx', 'assistant/assistant-details.tsx']) {
    assert.ok(!(await read(file)).includes('aui.threads.'), `${file} drives aui.threads`);
  }
  const details = await read('assistant/assistant-details.tsx');
  const renderer = details.slice(details.indexOf('  a('));
  assert.ok(details.indexOf('  a(') > 0, 'markdown link renderer missing');
  assert.ok(renderer.includes('target="_blank"'));
  assert.ok(renderer.includes('rel="noreferrer noopener"'));
  assert.ok(renderer.includes("'http:'") && renderer.includes("'https:'"));
});

test('A8 the adopted component source has no inline style attribute and no raw HTML', async () => {
  for (const file of adoptedFiles.filter((file) => file.endsWith('.tsx'))) {
    const text = await read(file);
    assert.ok(!text.includes('style='), `${file} has a style attribute`);
    assert.ok(!text.includes('dangerouslySetInnerHTML'), `${file} sets raw HTML`);
  }
});

test('A9 the mini card budget fits MINI_BAR_HEIGHT_REM and color-scheme is scoped to the sidebar layout in panel.css', async () => {
  const css = await read('assistant/blockbase-assistant.css');
  const rootMini = rules(css).filter(({ selector }) => selector === '.ark-assistant[data-layout="mini"]');
  const budget = {};
  for (const name of ['--ark-mini-card-rem', '--ark-mini-gutter-rem', '--ark-mini-shadow-rem']) {
    assert.equal((css.match(new RegExp(`${name}:`, 'g')) ?? []).length, 1, `${name} must be declared once`);
    const owner = rootMini.find(({ body }) => body.includes(`${name}:`));
    assert.ok(owner, `${name} must sit under .ark-assistant[data-layout="mini"]`);
    budget[name] = Number(owner.body.match(new RegExp(`${name}:\\s*([0-9.]+)`))[1]);
  }
  const total = Object.values(budget).reduce((sum, value) => sum + value, 0);
  assert.ok(total <= MINI_BAR_HEIGHT_REM, `budget ${total} rem exceeds ${MINI_BAR_HEIGHT_REM} rem`);

  assert.ok(!css.includes('bottom: clamp('), 'the source mini bottom offset is still present');
  assert.ok(!css.includes('width: min(34rem'), 'the source mini width is still present');
  for (const { selector, body } of rules(css).filter(({ selector }) => selector.includes('[data-layout="mini"]'))) {
    for (const { property, value } of declarations(body)) {
      if (property === 'min-height') assert.match(value, /^0(?:rem|px)?$/, `${selector} sets min-height ${value}`);
    }
  }
  const transparent = (selectorTest) => rules(css).some(({ selector, body }) => selectorTest(selector)
    && declarations(body).some(({ property, value }) => (property === 'background' || property === 'background-color') && value === 'transparent'));
  assert.ok(transparent((selector) => selector.includes('.ark-assistant[data-layout="mini"]') && !selector.includes(' ')), 'component root is not transparent in mini');
  for (const part of ['body', '#root']) {
    assert.ok(transparent((selector) => selector.includes('[data-agent-layout="mini"]') && selector.includes(part)), `${part} is not transparent in mini`);
  }
  assert.ok(transparent((selector) => /:root\[data-agent-layout="mini"\]\s*(?:,|$)/.test(selector)), 'html is not transparent in mini');

  const component = await read('assistant/blockbase-assistant.tsx');
  assert.ok(component.includes('rows={isMini ? 1 : 2}'), 'the mini composer must keep one row');

  const panel = await read('panel.css');
  const schemes = rules(panel).filter(({ body }) => declarations(body).some(({ property }) => property === 'color-scheme'));
  assert.ok(schemes.length >= 2, 'panel.css must declare the sidebar colour schemes');
  for (const { selector } of schemes) {
    assert.ok(selector.includes('[data-agent-layout="sidebar"]'), `panel.css declares color-scheme on ${selector}`);
  }
});
