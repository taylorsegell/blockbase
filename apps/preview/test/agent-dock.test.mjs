import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AGENT_BAR_CLEARANCE,
  AGENT_BAR_MAX_WIDTH_REM,
  AGENT_DISMISSED_STORAGE_KEY,
  AGENT_MINIMISED_STORAGE_KEY,
  AGENT_POSITION_STORAGE_KEY,
  AGENT_FOCUS_TYPE,
  AGENT_GRIP_MIN_TRAVEL_REM,
  AGENT_LAYOUT_TYPE,
  MINI_BAR_GAP_REM,
  MINI_BAR_HEIGHT_REM,
  MINI_BAR_SHELL_REM,
  agentBarCanMove,
  agentBarLeft,
  agentFocusMessage,
  agentMiniPlaceholder,
  agentShortcutLabel,
  agentLayoutMessage,
  agentPositionAt,
  clampAgentPosition,
  dockPlacement,
  isAgentFocusMessage,
  parseAgentLayoutMessage,
  parseAgentPosition,
  readAgentDismissed,
  readAgentMinimised,
  readAgentPosition,
  writeAgentDismissed,
  writeAgentMinimised,
  writeAgentPosition,
} from '../src/lib/agent-dock.ts';

const moduleSource = () => readFile(new URL('../src/lib/agent-dock.ts', import.meta.url), 'utf8');
const dockSource = () => readFile(new URL('../src/components/AgentDock.tsx', import.meta.url), 'utf8');
const panelSource = () => readFile(new URL('../src/agent/main.tsx', import.meta.url), 'utf8');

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
  assert.ok(MINI_BAR_HEIGHT_REM >= 2.75 && MINI_BAR_HEIGHT_REM <= 3.5, 'one-row card with 32 px controls, slim strip');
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

test('dock D13 the reserved strip is exactly the bar height', () => {
  assert.equal(AGENT_BAR_CLEARANCE, `${MINI_BAR_HEIGHT_REM}rem`);
  assert.ok(AGENT_BAR_MAX_WIDTH_REM > 0 && AGENT_BAR_MAX_WIDTH_REM <= 24);
});

test('dock D14 stored positions parse strictly and clamp into 0..1', () => {
  assert.equal(AGENT_POSITION_STORAGE_KEY, 'blocks-preview-agent-position');
  for (const [raw, value] of [['0', 0], ['1', 1], ['0.5', 0.5], ['0.125', 0.125], ['1.0', 1]]) assert.equal(parseAgentPosition(raw), value, raw);
  for (const raw of [null, undefined, '', ' 0.5', '1.5', '-0', '-0.2', '.5', '0.5px', 'NaN', 'Infinity', '1e-1', 0.5, '2']) {
    assert.equal(parseAgentPosition(raw), undefined, String(raw));
  }
  assert.equal(clampAgentPosition(-3), 0);
  assert.equal(clampAgentPosition(7), 1);
  assert.equal(clampAgentPosition(0.4), 0.4);
  assert.equal(clampAgentPosition(Number.NaN), 1);
});

test('dock D15 the bar stays inside its area at any position and width', () => {
  assert.equal(agentBarLeft(0, 100, 800, 352), 100);
  assert.equal(agentBarLeft(1, 100, 800, 352), 548);
  assert.equal(agentBarLeft(9, 100, 800, 352), 548);
  assert.equal(agentBarLeft(-1, 100, 800, 352), 100);
  assert.equal(agentBarLeft(0.5, 0, 300, 400), 0, 'a bar wider than the area pins to its left edge');
  assert.equal(agentPositionAt(548, 100, 800, 352), 1);
  assert.equal(agentPositionAt(324, 100, 800, 352), 0.5);
  assert.equal(agentPositionAt(-5000, 100, 800, 352), 0);
  assert.equal(agentPositionAt(5000, 100, 800, 352), 1);
  assert.equal(agentPositionAt(10, 0, 300, 300), 1, 'no travel keeps the default');
});

test('dock D16 position and minimised choice round trip through storage', () => {
  assert.equal(AGENT_MINIMISED_STORAGE_KEY, 'blocks-preview-agent-minimised');
  const storage = memoryStorage();
  assert.equal(readAgentPosition(storage, false), 1, 'default is the right end');
  writeAgentPosition(storage, false, 0.33333);
  writeAgentPosition(storage, false, 4);
  assert.deepEqual(storage.writes, [[AGENT_POSITION_STORAGE_KEY, '0.333'], [AGENT_POSITION_STORAGE_KEY, '1']]);
  assert.equal(readAgentPosition(memoryStorage({ [AGENT_POSITION_STORAGE_KEY]: '0.25' }), false), 0.25);
  assert.equal(readAgentPosition(memoryStorage({ [AGENT_POSITION_STORAGE_KEY]: 'left' }), false), 1);
  assert.equal(readAgentMinimised(storage, false), false);
  writeAgentMinimised(storage, false, true);
  assert.equal(readAgentMinimised(storage, false), true);
  writeAgentMinimised(storage, false, false);
  assert.equal(readAgentMinimised(storage, false), false);
  assert.equal(readAgentMinimised(memoryStorage({ [AGENT_MINIMISED_STORAGE_KEY]: 'yes' }), false), false);
});

test('dock D17 embedded pages neither read nor write the position or minimised choice', () => {
  const storage = memoryStorage({ [AGENT_POSITION_STORAGE_KEY]: '0', [AGENT_MINIMISED_STORAGE_KEY]: '1' });
  assert.equal(readAgentPosition(storage, true), 1);
  assert.equal(readAgentMinimised(storage, true), false);
  writeAgentPosition(storage, true, 0.5);
  writeAgentMinimised(storage, true, true);
  assert.deepEqual(storage.writes, []);
});

test('dock D18 blocked storage falls back to defaults and never throws', () => {
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(readAgentPosition(throwing, false), 1);
  assert.equal(readAgentMinimised(throwing, false), false);
  assert.doesNotThrow(() => writeAgentPosition(throwing, false, 0.2));
  assert.doesNotThrow(() => writeAgentMinimised(throwing, false, true));
  assert.equal(readAgentPosition(undefined, false), 1);
  assert.equal(readAgentMinimised(undefined, false), false);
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

test('dock D19 the focus message is exactly one key and anything else is rejected', () => {
  assert.equal(AGENT_FOCUS_TYPE, 'blockbase:agent-focus');
  assert.deepEqual(agentFocusMessage(), { type: 'blockbase:agent-focus' });
  assert.equal(isAgentFocusMessage(agentFocusMessage()), true);
  for (const data of [
    { type: 'blockbase:agent-focus', token: 'x' },
    { type: 'blockbase:agent-focus', mode: 'mini' },
    { type: 'blockbase:agent-view' },
    { type: 'blockbase:agent-layout', mode: 'mini' },
    {}, null, undefined, 'blockbase:agent-focus', ['blockbase:agent-focus'], 1,
  ]) {
    assert.equal(isAgentFocusMessage(data), false, JSON.stringify(data));
  }
  assert.equal(parseAgentLayoutMessage(agentFocusMessage()), undefined, 'the layout parser stays strict');
});

test('dock D20 the grip shows only with at least 2.5 rem of travel', () => {
  assert.equal(AGENT_GRIP_MIN_TRAVEL_REM, 2.5);
  assert.equal(agentBarCanMove(800, 352, 16), true);
  assert.equal(agentBarCanMove(392, 352, 16), true, 'exactly 40 px of travel');
  assert.equal(agentBarCanMove(391, 352, 16), false);
  assert.equal(agentBarCanMove(300, 300, 16), false, 'a bar as wide as its area cannot move');
  assert.equal(agentBarCanMove(Number.NaN, 300, 16), false);
});

test('dock D21 the shell fits the strip and the mini placeholder names the selection', () => {
  assert.ok(MINI_BAR_SHELL_REM + MINI_BAR_GAP_REM <= MINI_BAR_HEIGHT_REM);
  const block = { componentId: 'cmp_pricing', revisionId: 'sha256:abc' };
  assert.equal(agentMiniPlaceholder(undefined), 'Ask about the catalog…');
  assert.equal(agentMiniPlaceholder({ context: null }), 'Ask about the catalog…');
  assert.equal(agentMiniPlaceholder({ context: { view: 'catalog' } }), 'Ask about the catalog…');
  assert.equal(agentMiniPlaceholder({ context: { view: 'block', block }, displayName: 'Pricing table' }), 'Ask about Pricing table…');
  assert.equal(agentMiniPlaceholder({ context: { view: 'block', block } }), 'Ask about cmp_pricing…');
  assert.equal(agentShortcutLabel('MacIntel'), '⌥C');
  assert.equal(agentShortcutLabel('macOS'), '⌥C');
  assert.equal(agentShortcutLabel('iPad'), '⌥C');
  assert.equal(agentShortcutLabel('Win32'), 'Alt C');
  assert.equal(agentShortcutLabel('Linux x86_64'), 'Alt C');
  assert.equal(agentShortcutLabel(undefined), 'Alt C');
});

test('dock D22 the focus request goes only to the agent origin and the iframe accepts it only from the page', async () => {
  const dock = await dockSource();
  assert.match(dock, /postMessage\(agentFocusMessage\(\), agentOrigin\)/);
  assert.ok(dock.indexOf('frame.current?.focus()') < dock.indexOf('postMessage(agentFocusMessage()'), 'the frame takes focus before the request');
  for (const guard of ['event.defaultPrevented', 'event.repeat', 'event.isComposing', "event.code !== 'KeyC'", '!event.altKey', 'event.ctrlKey', 'event.metaKey', 'event.shiftKey', 'isContentEditable', "'input, textarea, select'"]) {
    assert.ok(dock.includes(guard), `Alt+C handler lacks ${guard}`);
  }
  assert.match(dock, /if \(!available \|\| suspended\) return;/);
  assert.match(dock, /removeEventListener\('keydown', onKeyDown\)/);
  assert.equal([...dock.matchAll(/<iframe\b/g)].length, 1, 'one iframe element');

  const panel = await panelSource();
  const handler = panel.slice(panel.indexOf('const updateView'), panel.indexOf('const release'));
  const check = handler.indexOf('event.source !== window.parent || event.origin !== config.parentOrigin');
  assert.ok(check > 0, 'the iframe checks source and origin');
  assert.ok(check < handler.indexOf('isAgentFocusMessage(event.data)'), 'source and origin are checked before the focus request');
});

test('dock D23 a drag ends when the grip unmounts and stores the position from pointerup', async () => {
  const dock = await dockSource();
  assert.match(dock, /if \(!gripShown\) setDrag\(undefined\);/);
  assert.match(dock, /\{gripShown \? \(/, 'the grip renders only while gripShown');
  const end = dock.slice(dock.indexOf('function onGripPointerEnd'), dock.indexOf('function onGripKeyDown'));
  assert.match(end, /event\.type === 'pointerup'/);
  assert.match(end, /agentPositionAt\(drag\.startLeft \+ event\.clientX - drag\.startX/);
  assert.match(end, /writeAgentPosition\(dismissalStorage\(\), embedded, final\)/);
});

test('dock D24 the Expand marker says Connection problem only for a lost connection', async () => {
  const panel = await panelSource();
  assert.match(panel, /connection === 'disconnected' \? 'disconnected' : error \? 'attention'/);
  const assistant = await readFile(new URL('../src/agent/assistant/blockbase-assistant.tsx', import.meta.url), 'utf8');
  assert.match(assistant, /disconnected: 'Connection problem'/);
  assert.match(assistant, /attention: 'Needs attention'/);
  const css = await readFile(new URL('../src/agent/assistant/blockbase-assistant.css', import.meta.url), 'utf8');
  assert.ok(!/placeholder[^{]*\{[^}]*text-overflow/.test(css), 'no ineffective ellipsis on the placeholder');
  assert.match(css, /textarea:placeholder-shown:not\(:focus\)\s*\{\s*mask-image:/);
  assert.match(css, /@media \(pointer: coarse\) \{\s*\.ark-assistant__key-hint \{ display: none; \}/);
});
