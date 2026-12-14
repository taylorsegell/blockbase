import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AGENT_BAR_CLEARANCE,
  AGENT_DISMISSED_STORAGE_KEY,
  AGENT_LAYOUT_TYPE,
  MINI_BAR_HEIGHT_REM,
  agentLayoutMessage,
  dockPlacement,
  parseAgentLayoutMessage,
  readAgentDismissed,
  writeAgentDismissed,
} from '../src/lib/agent-dock.ts';

const moduleSource = () => readFile(new URL('../src/lib/agent-dock.ts', import.meta.url), 'utf8');
const dockSource = () => readFile(new URL('../src/components/AgentDock.tsx', import.meta.url), 'utf8');

test('dock D1 accepts the two layout modes', () => {
  assert.equal(AGENT_LAYOUT_TYPE, 'blockbase:agent-layout');
  assert.equal(parseAgentLayoutMessage({ type: 'blockbase:agent-layout', mode: 'mini' }), 'mini');
  assert.equal(parseAgentLayoutMessage({ type: 'blockbase:agent-layout', mode: 'sidebar' }), 'sidebar');
});

test('dock D2 should reject a layout message that carries any extra key such as a token', () => {
  for (const extra of [{ token: 'x' }, { content: 'hello' }, { view: {} }, { height: 12 }]) {
    assert.equal(parseAgentLayoutMessage({ type: 'blockbase:agent-layout', mode: 'sidebar', ...extra }), undefined, JSON.stringify(extra));
  }
});

test('dock D3 rejects a wrong type, an unknown or missing mode and non-objects', () => {
  for (const data of [
    { type: 'blockbase:agent-view', mode: 'mini' },
    { type: 'blockbase:agent-layout', mode: 'full' },
    { type: 'blockbase:agent-layout', mode: 'closed' },
    { type: 'blockbase:agent-layout' },
    null, undefined, 'blockbase:agent-layout', ['blockbase:agent-layout', 'mini'], 7,
  ]) {
    assert.equal(parseAgentLayoutMessage(data), undefined, JSON.stringify(data));
  }
});

test('dock D4 agentLayoutMessage round trips and has exactly two keys', () => {
  for (const mode of ['mini', 'sidebar']) {
    const message = agentLayoutMessage(mode);
    assert.deepEqual(Object.keys(message).sort(), ['mode', 'type']);
    assert.equal(parseAgentLayoutMessage(message), mode);
  }
});

test('dock D5 mini is always the bar and the bar height covers the measured card', () => {
  for (const width of [0, 320, 899, 900, 1440, 4000]) assert.equal(dockPlacement('mini', width), 'bar');
  assert.ok(Number.isFinite(MINI_BAR_HEIGHT_REM));
  assert.ok(MINI_BAR_HEIGHT_REM >= 3.4 && MINI_BAR_HEIGHT_REM <= 4.5, 'one-row card plus inset, no dead zone');
});

test('dock D6 sidebar is a column at 900 px and wider, an overlay below', () => {
  assert.equal(dockPlacement('sidebar', 900), 'column');
  assert.equal(dockPlacement('sidebar', 1600), 'column');
  assert.equal(dockPlacement('sidebar', 899), 'overlay');
  assert.equal(dockPlacement('sidebar', 320), 'overlay');
});

test('dock D7 the module has no runtime imports and no browser globals at import time', async () => {
  const source = await moduleSource();
  const imports = source.split('\n').filter((line) => /^\s*import\s/.test(line));
  for (const line of imports) assert.match(line, /^\s*import type\s/, line);
  assert.equal(typeof globalThis.window, 'undefined');
  assert.equal(typeof globalThis.document, 'undefined');
});

test('dock D8 AgentDock posts only to the agent origin and uses storage only for the dismissal marker', async () => {
  const source = await dockSource();
  const targets = [...source.matchAll(/postMessage\(([\s\S]*?)\);/g)].map((match) => match[1]);
  assert.ok(targets.length > 0, 'AgentDock posts the view to the iframe');
  for (const call of targets) {
    assert.doesNotMatch(call, /['"]\*['"]/);
    assert.match(call, /agentOrigin\s*$/);
  }
  assert.match(source, /const agentOrigin = new URL\(url\)\.origin/);
  assert.doesNotMatch(source, /['"]\*['"]/);
  assert.doesNotMatch(source, /sessionStorage|\.setItem|\.getItem/);
  assert.equal([...source.matchAll(/localStorage/g)].length, 1, 'one storage lookup, passed to the dismissal helpers');
});

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  const writes = [];
  return {
    writes,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { writes.push([key, value]); data.set(key, String(value)); },
  };
}

test('dock D10 a stored dismissal marker reads as dismissed and the write stores only the marker', () => {
  assert.equal(AGENT_DISMISSED_STORAGE_KEY, 'blocks-preview-agent-dismissed');
  assert.equal(readAgentDismissed(memoryStorage(), false), false);
  assert.equal(readAgentDismissed(memoryStorage({ [AGENT_DISMISSED_STORAGE_KEY]: '1' }), false), true);
  assert.equal(readAgentDismissed(memoryStorage({ [AGENT_DISMISSED_STORAGE_KEY]: 'true-ish' }), false), false);
  const storage = memoryStorage();
  writeAgentDismissed(storage, false);
  assert.deepEqual(storage.writes, [[AGENT_DISMISSED_STORAGE_KEY, '1']]);
  assert.equal(readAgentDismissed(storage, false), true);
});

test('dock D11 blocked storage reads as not dismissed and never throws', () => {
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(readAgentDismissed(throwing, false), false);
  assert.doesNotThrow(() => writeAgentDismissed(throwing, false));
  assert.equal(readAgentDismissed(undefined, false), false);
  assert.doesNotThrow(() => writeAgentDismissed(undefined, false));
});

test('dock D12 embedded pages neither read nor write the dismissal marker', () => {
  const storage = memoryStorage({ [AGENT_DISMISSED_STORAGE_KEY]: '1' });
  assert.equal(readAgentDismissed(storage, true), false);
  writeAgentDismissed(storage, true);
  assert.deepEqual(storage.writes, []);
});

test('dock D13 the bar clearance is derived from the bar height', () => {
  assert.equal(AGENT_BAR_CLEARANCE, `${MINI_BAR_HEIGHT_REM + 1}rem`);
});

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

function referencedUrls(html, base) {
  const urls = [];
  for (const match of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) urls.push(new URL(match[1], base).href);
  for (const match of html.matchAll(/<link[^>]*\shref="([^"]+)"/g)) urls.push(new URL(match[1], base).href);
  return urls;
}

function staticImports(source, base) {
  const urls = [];
  for (const match of source.matchAll(/\bimport\s+(?:[^'"]*?\sfrom\s+)?["'](\/[^"']+)["']/g)) urls.push(new URL(match[1], base).href);
  return urls;
}

test('dock D9 should keep the startup bearer out of every catalog-origin response', { timeout: 120_000 }, async () => {
  const { startPreviewServer } = await import('../dist/server/index.js');
  const { importSource } = await import('@blockbase/core');
  const directory = await mkdtemp(join(tmpdir(), 'blockbase-agent-dock-'));
  const workspace = join(directory, 'workspace');
  const catalogRoot = join(directory, 'catalog');
  let preview;
  try {
    await mkdir(workspace);
    const component = join(directory, 'DockFixture.tsx');
    await writeFile(component, "export function DockFixture() { return <div>agent-dock-fixture</div>; }\n");
    await importSource(component, { catalogRoot, displayName: 'DockFixture' });
    const args = [fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url))];
    preview = await startPreviewServer({
      catalogRoot, port: await freePort(),
      agent: { workspace, adapter: { id: 'fixture', command: process.execPath, args } },
    });
    const catalogOrigin = new URL(preview.url).origin;

    const discovery = await fetch(new URL('/api/agent-panel', preview.url));
    const discoveryText = await discovery.text();
    const discoveryBody = JSON.parse(discoveryText);
    assert.deepEqual(Object.keys(discoveryBody), ['url']);
    const frame = await fetch(discoveryBody.url, { headers: { 'Sec-Fetch-Dest': 'iframe', Referer: preview.url } });
    assert.equal(frame.status, 200);
    const [, content] = (await frame.text()).match(/<meta name="blockbase-agent" content="([^"]+)"/);
    const { token } = JSON.parse(content.replaceAll('&quot;', '"'));
    assert.ok(typeof token === 'string' && token.length >= 16, 'the iframe origin minted a bearer');
    assert.ok(!discoveryText.includes(token), 'discovery response holds the bearer');

    const page = await fetch(new URL('/', preview.url));
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(!html.includes(token), 'catalog page holds the bearer');
    const fetched = new Set([new URL('/', preview.url).href]);
    let frontier = referencedUrls(html, preview.url).filter((url) => new URL(url).origin === catalogOrigin);
    const entry = new URL('/src/main.tsx', preview.url).href;
    assert.ok(frontier.includes(entry), 'the page references its entry module');
    for (let depth = 0; depth <= 2 && frontier.length > 0; depth += 1) {
      const next = [];
      for (const url of frontier) {
        if (fetched.has(url) || fetched.size >= 60) continue;
        fetched.add(url);
        const response = await fetch(url);
        const body = await response.text();
        assert.ok(!body.includes(token), `${url} holds the bearer`);
        if (depth < 2) next.push(...staticImports(body, url).filter((candidate) => new URL(candidate).origin === catalogOrigin));
      }
      frontier = next;
    }
    assert.ok(fetched.has(entry), 'the entry module was fetched');
    assert.ok(fetched.size >= 3, `the crawl fetched only ${fetched.size} URLs`);
  } finally {
    await preview?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
