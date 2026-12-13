import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AGENT_LAYOUT_TYPE,
  MINI_BAR_HEIGHT_REM,
  agentLayoutMessage,
  dockPlacement,
  parseAgentLayoutMessage,
} from '../src/lib/agent-dock.ts';

test('dock D1: a strict layout message yields its mode', () => {
  assert.equal(parseAgentLayoutMessage({ type: 'blockbase:agent-layout', mode: 'mini' }), 'mini');
  assert.equal(parseAgentLayoutMessage({ type: 'blockbase:agent-layout', mode: 'sidebar' }), 'sidebar');
  assert.equal(AGENT_LAYOUT_TYPE, 'blockbase:agent-layout');
});

test('dock D2: a layout message with any extra key is rejected', () => {
  for (const extra of ['token', 'content', 'view', 'height']) {
    assert.equal(parseAgentLayoutMessage({ type: 'blockbase:agent-layout', mode: 'sidebar', [extra]: 'x' }), undefined, extra);
  }
});

test('dock D3: wrong type, unknown or missing mode and non-objects are rejected', () => {
  for (const data of [
    { type: 'blockbase:agent-view', mode: 'mini' },
    { type: 'blockbase:agent-layout', mode: 'full' },
    { type: 'blockbase:agent-layout', mode: 'closed' },
    { type: 'blockbase:agent-layout' },
    null, undefined, 'blockbase:agent-layout', ['blockbase:agent-layout', 'mini'], 4,
  ]) {
    assert.equal(parseAgentLayoutMessage(data), undefined, JSON.stringify(data));
  }
});

test('dock D4: agentLayoutMessage round trips and has exactly two keys', () => {
  for (const mode of ['mini', 'sidebar']) {
    const message = agentLayoutMessage(mode);
    assert.deepEqual(Object.keys(message).sort(), ['mode', 'type']);
    assert.equal(parseAgentLayoutMessage(message), mode);
  }
});

test('dock D5: mini is always the bar, and the bar fits the measured card', () => {
  for (const width of [0, 320, 899, 900, 2560]) assert.equal(dockPlacement('mini', width), 'bar');
  assert.equal(typeof MINI_BAR_HEIGHT_REM, 'number');
  assert.ok(Number.isFinite(MINI_BAR_HEIGHT_REM) && MINI_BAR_HEIGHT_REM >= 11.4);
});

test('dock D6: sidebar is a column from 900 px and an overlay below', () => {
  assert.equal(dockPlacement('sidebar', 900), 'column');
  assert.equal(dockPlacement('sidebar', 1600), 'column');
  assert.equal(dockPlacement('sidebar', 899), 'overlay');
});

test('dock D7: the module has no runtime imports and touches no browser global', async () => {
  const source = await readFile(new URL('../src/lib/agent-dock.ts', import.meta.url), 'utf8');
  for (const line of source.split('\n').filter((l) => /^\s*import\b/.test(l))) {
    assert.match(line, /^\s*import type\b/, line);
  }
  // It already loaded under Node above, where window and document do not exist.
  assert.equal(typeof globalThis.window, 'undefined');
});

test('dock D8: the dock posts only to the agent origin and never touches storage', async () => {
  const source = await readFile(new URL('../src/components/AgentDock.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
  assert.doesNotMatch(source, /['"`]\*['"`]/);
  const calls = [...source.matchAll(/postMessage\(([\s\S]*?)\);/g)];
  assert.ok(calls.length > 0, 'the dock posts the view to the iframe');
  for (const [, args] of calls) assert.match(args.trim(), /,\s*agentOrigin$/, args);
  const assignments = [...source.matchAll(/agentOrigin\s*=\s*([^;\n]+)/g)].map(([, value]) => value.trim());
  assert.ok(assignments.length > 0);
  for (const value of assignments) assert.equal(value, 'new URL(url).origin');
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

test('dock D9: the startup bearer never reaches the catalog origin', { timeout: 120_000 }, async () => {
  const { importSource } = await import('@blockbase/core');
  const { startPreviewServer } = await import('../dist/server/index.js');
  const directory = await mkdtemp(join(tmpdir(), 'blockbase-agent-dock-'));
  const workspace = join(directory, 'workspace');
  const catalogRoot = join(directory, 'catalog');
  let preview;
  try {
    await mkdir(workspace);
    const component = join(directory, 'DockFixture.tsx');
    await writeFile(component, 'export function DockFixture() { return <div>agent-dock-fixture</div>; }\n');
    await importSource(component, { catalogRoot, displayName: 'DockFixture' });
    const args = [fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url))];
    preview = await startPreviewServer({
      catalogRoot, port: await freePort(),
      agent: { workspace, adapter: { id: 'fixture', command: process.execPath, args } },
    });

    const discovery = await fetch(new URL('/api/agent-panel', preview.url));
    const discoveryText = await discovery.text();
    const discovered = JSON.parse(discoveryText);
    assert.deepEqual(Object.keys(discovered), ['url']);
    const frame = await fetch(discovered.url, { headers: { 'Sec-Fetch-Dest': 'iframe', Referer: preview.url } });
    const [, content] = (await frame.text()).match(/<meta name="blockbase-agent" content="([^"]+)"/);
    const { token } = JSON.parse(content.replaceAll('&quot;', '"'));
    assert.ok(typeof token === 'string' && token.length >= 16);
    assert.ok(!discoveryText.includes(token), 'discovery response carries the bearer');

    const origin = new URL(preview.url).origin;
    const bodies = new Map();
    async function fetchBody(path) {
      const url = new URL(path, origin);
      if (url.origin !== origin || bodies.has(url.href) || bodies.size >= 60) return undefined;
      const response = await fetch(url);
      const body = await response.text();
      bodies.set(url.href, { status: response.status, body });
      return body;
    }
    const page = await fetchBody('/');
    assert.ok(page && page.length > 0, 'the catalog page was fetched');
    const references = [...page.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g)].map(([, ref]) => ref);
    const entries = references.filter((ref) => ref.startsWith('/') && !ref.startsWith('//'));
    assert.ok(entries.length > 0, 'the page references at least one script or stylesheet');
    const importsOf = (body) => [...body.matchAll(/\bimport\s+(?:[^'"]*?\s+from\s+)?["'](\/[^"']+)["']/g)].map(([, s]) => s);
    let frontier = [];
    for (const ref of entries) {
      const body = await fetchBody(ref);
      if (body) frontier.push(...importsOf(body));
    }
    for (let depth = 0; depth < 2 && frontier.length > 0; depth += 1) {
      const next = [];
      for (const ref of frontier) {
        const body = await fetchBody(ref);
        if (body) next.push(...importsOf(body));
      }
      frontier = next;
    }
    const entryModule = entries.find((ref) => /\.(t|j)sx?($|\?)/.test(ref));
    assert.ok(entryModule && bodies.get(new URL(entryModule, origin).href)?.status === 200, 'the entry module was fetched');
    assert.ok(bodies.size >= 2);
    for (const [url, { body }] of bodies) assert.ok(!body.includes(token), `the bearer appears in ${url}`);
  } finally {
    await preview?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
