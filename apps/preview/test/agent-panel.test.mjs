import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importSource } from '@blockbase/core';
import { startPreviewServer } from '../dist/server/index.js';

// Agent hosts in this file store threads under a temporary directory, never the per-user default.
const previousStateDir = process.env.BLOCKBASE_STATE_DIR;
const stateDir = mkdtempSync(join(realpathSync(tmpdir()), 'blockbase-state-'));
process.env.BLOCKBASE_STATE_DIR = stateDir;
after(() => {
  if (previousStateDir === undefined) delete process.env.BLOCKBASE_STATE_DIR;
  else process.env.BLOCKBASE_STATE_DIR = previousStateDir;
  rmSync(stateDir, { recursive: true, force: true });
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

test('the isolated sidebar origin serves the browser client and its scoped agent session', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'blockbase-agent-panel-'));
  const workspace = join(directory, 'workspace');
  const catalogRoot = join(directory, 'catalog');
  let preview;
  try {
    await mkdir(workspace);
    const component = join(directory, 'AgentFixture.tsx');
    await writeFile(component, "export function AgentFixture() { return <div>agent-panel-fixture-94</div>; }\n");
    await importSource(component, { catalogRoot, displayName: 'AgentFixture' });
    const args = [fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url))];
    preview = await startPreviewServer({
      catalogRoot, port: await freePort(),
      agent: { workspace, adapter: { id: 'fixture', command: process.execPath, args } },
    });

    const { url } = await (await fetch(new URL('/api/agent-panel', preview.url))).json();
    const agentOrigin = new URL(url).origin;
    assert.notEqual(agentOrigin, new URL(preview.url).origin);
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url, {
      headers: { 'Sec-Fetch-Dest': 'iframe', Referer: 'http://127.0.0.1:1/' },
    })).status, 403);
    const frame = await fetch(url, { headers: { 'Sec-Fetch-Dest': 'iframe', Referer: preview.url } });
    assert.equal(frame.status, 200);
    assert.match(frame.headers.get('content-security-policy'), /frame-ancestors http:\/\/127.0.0.1:/);
    assert.equal(frame.headers.get('cache-control'), 'no-store');
    const html = await frame.text();
    const [, bundle] = html.match(/<script[^>]+src="([^"]+)"/);
    const script = await fetch(new URL(bundle, url));
    assert.equal(script.status, 200);
    assert.equal(script.headers.get('cross-origin-resource-policy'), 'same-origin');
    await script.body.cancel();
    const [, content] = html.match(/<meta name="blockbase-agent" content="([^"]+)"/);
    const { adapterId, token } = JSON.parse(content.replaceAll('&quot;', '"'));
    const base = `${agentOrigin}/api/agent/v1/sessions`;
    const post = (path, bearer, body, origin = agentOrigin) => fetch(base + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const wrongOrigin = await post('', token, { adapterId }, new URL(preview.url).origin);
    assert.equal(wrongOrigin.status, 403);

    const connect = await post('', token, { adapterId });
    assert.equal(connect.status, 201);
    const { sessionId, token: sessionToken } = await connect.json();
    const paths = `/${sessionId}`;
    const headers = { Authorization: `Bearer ${sessionToken}` };
    const controller = new AbortController();
    const events = await fetch(base + paths + '/events', { headers, signal: controller.signal });
    const stream = events.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      const turn = await post(paths + '/turns', sessionToken, { clientTurnId: 'first', text: 'AgentFixture' });
      assert.equal(turn.status, 202);
      let transcript = '';
      while (!transcript.includes('"type":"turn.finished"')) {
        const { value, done } = await stream.read();
        assert(!done, 'agent stream ended before the fixture completed');
        transcript += value;
      }
      assert.match(transcript, /"type":"tool.finished"/);
      assert.match(transcript, /agent-panel-fixture-94/);
    } finally {
      controller.abort();
      assert.equal((await fetch(base + paths, { headers, method: 'DELETE' })).status, 204);
    }
  } finally {
    await preview?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function panelFixture(t, agentOptions = {}) {
  const directory = await mkdtemp(join(realpathSync(tmpdir()), 'blockbase-agent-panel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = join(directory, 'workspace');
  const catalogRoot = join(directory, 'catalog');
  const threadState = join(directory, 'state');
  await mkdir(workspace);
  const component = join(directory, 'AgentFixture.tsx');
  await writeFile(component, "export function AgentFixture() { return <div>agent-panel-fixture-94</div>; }\n");
  await importSource(component, { catalogRoot, displayName: 'AgentFixture' });
  const args = [fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url))];
  const start = async () => {
    const preview = await startPreviewServer({
      catalogRoot, port: await freePort(),
      agent: { workspace, adapter: { id: 'fixture', command: process.execPath, args }, stateDir: threadState, ...agentOptions },
    });
    const { url } = await (await fetch(new URL('/api/agent-panel', preview.url))).json();
    const html = await (await fetch(url, { headers: { 'Sec-Fetch-Dest': 'iframe', Referer: preview.url } })).text();
    const [, content] = html.match(/<meta name="blockbase-agent" content="([^"]+)"/);
    const { adapterId, token } = JSON.parse(content.replaceAll('&quot;', '"'));
    const agentOrigin = new URL(url).origin;
    const call = (path, bearer, init = {}) => fetch(`${agentOrigin}/api/agent/v1${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${bearer}`, Origin: agentOrigin, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    return { preview, url, html, adapterId, token, call };
  };
  return { start, threadState };
}

async function completeTurn(panel, threadId) {
  const created = await panel.call('/sessions', panel.token, { method: 'POST', body: JSON.stringify(threadId ? { adapterId: panel.adapterId, threadId } : { adapterId: panel.adapterId }) });
  assert.equal(created.status, 201);
  const session = await created.json();
  const controller = new AbortController();
  const events = await panel.call(`/sessions/${session.sessionId}/events`, session.token, { signal: controller.signal });
  const stream = events.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const turn = await panel.call(`/sessions/${session.sessionId}/turns`, session.token, {
      method: 'POST', body: JSON.stringify({ clientTurnId: 'panel-restore', text: 'AgentFixture' }),
    });
    assert.equal(turn.status, 202);
    let transcript = '';
    while (!transcript.includes('"type":"turn.finished"')) {
      const { value, done } = await stream.read();
      assert(!done, 'agent stream ended before the fixture completed');
      transcript += value;
    }
  } finally {
    controller.abort();
    assert.equal((await panel.call(`/sessions/${session.sessionId}`, session.token, { method: 'DELETE' })).status, 204);
  }
  return session;
}

test('C11 a thread written through the panel origin is listed and read back after a catalog restart', { timeout: 30_000 }, async (t) => {
  const { start } = await panelFixture(t);
  let panel = await start();
  let session;
  try {
    const [, bundle] = panel.html.match(/<script[^>]+src="([^"]+)"/);
    const assets = [panel.html, await (await fetch(new URL(bundle, panel.url))).text()];
    for (const [, sheet] of panel.html.matchAll(/<link[^>]+href="([^"]+\.css)"/g)) assets.push(await (await fetch(new URL(sheet, panel.url))).text());
    for (const text of assets) assert.ok(!text.includes('web_search'), 'the built iframe carries web_search');
    session = await completeTurn(panel);
    assert.equal(session.persistence, 'on');
    assert.match(session.threadId, /^[0-9a-f-]{36}$/);
  } finally {
    await panel.preview.close();
  }

  panel = await start();
  try {
    const listed = await panel.call('/threads', panel.token);
    assert.equal(listed.status, 200);
    const list = await listed.json();
    assert.equal(list.persistence, 'on');
    assert.deepEqual(list.threads.map(({ id }) => id), [session.threadId]);
    assert.equal(list.threads[0].turnCount, 1);
    const read = await panel.call(`/threads/${session.threadId}`, panel.token);
    assert.equal(read.status, 200);
    const { thread, references } = await read.json();
    assert.equal(thread.turns[0].text, 'AgentFixture');
    assert.match(thread.turns[0].assistantText, /agent-panel-fixture-94/);
    assert.ok(thread.turns[0].tools.length > 0);
    assert.ok(references.every(({ status }) => status === 'current'));
    const attached = await completeTurn(panel, session.threadId);
    assert.equal(attached.threadId, session.threadId);
    assert.equal((await (await panel.call(`/threads/${session.threadId}`, panel.token)).json()).thread.turns.length, 2);
  } finally {
    await panel.preview.close();
  }
});

test('C11 a preview server started with agent persistence off reports off and writes nothing', { timeout: 30_000 }, async (t) => {
  const { start, threadState } = await panelFixture(t, { persistence: 'off' });
  const panel = await start();
  try {
    const session = await completeTurn(panel);
    assert.equal(session.persistence, 'off');
    assert.equal(session.threadId, undefined);
    assert.deepEqual(await (await panel.call('/threads', panel.token)).json(), { persistence: 'off', threads: [] });
  } finally {
    await panel.preview.close();
  }
  assert.equal(existsSync(threadState), false);
});

// Design preferences through the isolated panel origin, with the echo fixture (Phase 3, D6).
const echoAdapter = fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter-echo.mjs', import.meta.url));

async function contextTurn(panel, text, context) {
  const created = await panel.call('/sessions', panel.token, { method: 'POST', body: JSON.stringify({ adapterId: panel.adapterId }) });
  assert.equal(created.status, 201);
  const session = await created.json();
  const controller = new AbortController();
  const events = await panel.call(`/sessions/${session.sessionId}/events`, session.token, { signal: controller.signal });
  const stream = events.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const turn = await panel.call(`/sessions/${session.sessionId}/turns`, session.token, {
      method: 'POST', body: JSON.stringify({ clientTurnId: 'panel-preferences', text, context }),
    });
    assert.equal(turn.status, 202);
    let transcript = '';
    while (!transcript.includes('"type":"turn.finished"')) {
      const { value, done } = await stream.read();
      assert(!done, 'agent stream ended before the fixture completed');
      transcript += value;
    }
    const events = transcript.split('\n\n').flatMap((frame) => {
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      return data ? [JSON.parse(data.slice(6))] : [];
    });
    return {
      context: events.find(({ type }) => type === 'turn.context')?.payload,
      reply: events.filter(({ type }) => type === 'message.delta').map(({ payload }) => payload.text).join(''),
    };
  } finally {
    controller.abort();
    assert.equal((await panel.call(`/sessions/${session.sessionId}`, session.token, { method: 'DELETE' })).status, 204);
  }
}

test('D6 design preferences round-trip through the panel origin and the built iframe carries the view', { timeout: 30_000 }, async (t) => {
  const { start } = await panelFixture(t, { adapter: { id: 'fixture', command: process.execPath, args: [echoAdapter] } });
  const panel = await start();
  try {
    const [, bundle] = panel.html.match(/<script[^>]+src="([^"]+)"/);
    const script = await (await fetch(new URL(bundle, panel.url))).text();
    for (const marker of ['Design preferences used', 'Preferences are unavailable', '/api/agent/v1/preferences']) {
      assert.ok(script.includes(marker), `the built iframe bundle lacks ${marker}`);
    }

    const created = await panel.call('/preferences', panel.token, { method: 'POST', body: JSON.stringify({ text: 'Prefer outlined icons.' }) });
    assert.equal(created.status, 201);
    const note = await created.json();
    const used = await contextTurn(panel, 'Make a card', { view: 'catalog' });
    assert.deepEqual(used.context.preferences, [{ id: note.id, text: 'Prefer outlined icons.' }]);
    assert.ok(used.reply.includes('Prefer outlined icons.'));

    const rejected = await panel.call('/preferences', panel.token, { method: 'POST', body: JSON.stringify({ text: 'password: SYNTHETIC-pw-77' }) });
    assert.equal(rejected.status, 422);
    const body = await rejected.text();
    assert.ok(!body.includes('SYNTHETIC-pw-77'));
    assert.deepEqual(JSON.parse(body), { error: { code: 'preference_rejected', reason: 'secret_like' } });

    assert.equal((await panel.call(`/preferences/${note.id}`, panel.token, { method: 'DELETE' })).status, 204);
    assert.deepEqual(await (await panel.call('/preferences', panel.token)).json(), { persistence: 'on', items: [] });
    const after = await contextTurn(panel, 'Make a card', { view: 'catalog' });
    assert.ok(!('preferences' in after.context));
    assert.ok(!after.reply.includes('Prefer outlined icons.'));
  } finally {
    await panel.preview.close();
  }
});

// Settings through the isolated panel origin (PN1, PN2). The first PN1 case asserts the shipped off state;
// the second sets the development override for this process only and saves a key.
test('PN1 settings saved through the panel origin survive a preview restart; key saving ships off', { timeout: 30_000 }, async (t) => {
  const vars = process.env;
  const previous = vars.BLOCKBASE_AGENT_KEY_STORAGE;
  delete vars.BLOCKBASE_AGENT_KEY_STORAGE;
  t.after(() => { if (previous !== undefined) vars.BLOCKBASE_AGENT_KEY_STORAGE = previous; });
  const { start } = await panelFixture(t);
  const instructions = 'Project rules:\n\t- Read `/Users/someone/work/apps/preview` first.';
  let panel = await start();
  try {
    const saved = await panel.call('/settings', panel.token, { method: 'PATCH', body: JSON.stringify({ model: 'fast', instructions }) });
    assert.equal(saved.status, 200);
    const refused = await panel.call('/settings/key', panel.token, { method: 'PUT', body: JSON.stringify({ key: 'abcdefghijkl' }) });
    assert.equal(refused.status, 503);
    assert.deepEqual(await refused.json(), { error: { code: 'key_storage_unavailable', reason: 'exposure_unverified' } });
  } finally {
    await panel.preview.close();
  }
  panel = await start();
  try {
    const view = await (await panel.call('/settings', panel.token)).json();
    assert.deepEqual(view.settings, { model: 'fast', mode: null, instructions });
    assert.equal(view.key.state, 'unavailable');
    assert.equal(view.key.reason, 'exposure_unverified');
  } finally {
    await panel.preview.close();
  }
});

test('PN1 with the development override, a key saved through the panel origin survives a restart as last four only, in a 0600 file', { timeout: 30_000, skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX modes' }, async (t) => {
  const vars = process.env;
  const previous = vars.BLOCKBASE_AGENT_KEY_STORAGE;
  vars.BLOCKBASE_AGENT_KEY_STORAGE = '1';
  t.after(() => { if (previous === undefined) delete vars.BLOCKBASE_AGENT_KEY_STORAGE; else vars.BLOCKBASE_AGENT_KEY_STORAGE = previous; });
  const { start, threadState } = await panelFixture(t);
  const key = `bb-marker-${randomBytes(12).toString('hex')}`;
  let panel = await start();
  try {
    const saved = await panel.call('/settings/key', panel.token, { method: 'PUT', body: JSON.stringify({ key }) });
    assert.equal(saved.status, 200);
    const text = await saved.text();
    assert(!text.includes(key.slice(-8)));
    assert.deepEqual(JSON.parse(text), { key: { state: 'saved', last4: key.slice(-4) } });
  } finally {
    await panel.preview.close();
  }
  panel = await start();
  try {
    const view = await (await panel.call('/settings', panel.token)).text();
    assert(!view.includes(key.slice(-8)), 'the settings body never holds the key');
    assert.deepEqual(JSON.parse(view).key, { state: 'saved', last4: key.slice(-4), present: true, environment: JSON.parse(view).key.environment });
    assert.equal(statSync(join(threadState, 'credentials.json')).mode & 0o777, 0o600);
  } finally {
    await panel.preview.close();
  }
});

test('PN2 the built panel bundle names both header buttons and carries the settings view', { timeout: 30_000 }, async (t) => {
  const { start } = await panelFixture(t);
  const panel = await start();
  try {
    const [, bundle] = panel.html.match(/<script[^>]+src="([^"]+)"/);
    const script = await (await fetch(new URL(bundle, panel.url))).text();
    for (const marker of ['"Settings"', '"Design preferences"', 'Review before you share this.', 'Test connection', '/api/agent/v1/settings', 'new-password']) {
      assert.ok(script.includes(marker), `the built iframe bundle lacks ${marker}`);
    }
  } finally {
    await panel.preview.close();
  }
});

test('the panel accepts each permitted catalog origin exactly and names only the matched one', { timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(join(realpathSync(tmpdir()), 'blockbase-agent-panel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = join(directory, 'workspace');
  await mkdir(workspace);
  const catalogRoot = join(directory, 'catalog');
  const component = join(directory, 'AgentFixture.tsx');
  await writeFile(component, "export function AgentFixture() { return <div>agent-panel-fixture-94</div>; }\n");
  await importSource(component, { catalogRoot, displayName: 'AgentFixture' });
  const args = [fileURLToPath(new URL('../../../packages/mcp/test/fixtures/agent-adapter.mjs', import.meta.url))];
  const port = await freePort();
  const preview = await startPreviewServer({
    catalogRoot, port,
    allowedHosts: ['Blocks.Local', '.wild.test', 'bad host', 'evil.test:1', 'a/b'],
    agent: { workspace, adapter: { id: 'fixture', command: process.execPath, args }, stateDir: join(directory, 'state') },
  });
  t.after(() => preview.close());
  const { url } = await (await fetch(new URL('/api/agent-panel', preview.url))).json();
  const frame = (referer) => fetch(url, { headers: { 'Sec-Fetch-Dest': 'iframe', ...(referer ? { Referer: referer } : {}) } });

  for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://blocks.local:${port}`]) {
    const response = await frame(`${origin}/`);
    assert.equal(response.status, 200, origin);
    assert.match(response.headers.get('content-security-policy'), new RegExp(`frame-ancestors ${origin.replaceAll('.', '\\.')}; `));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const [, content] = (await response.text()).match(/<meta name="blockbase-agent" content="([^"]+)"/);
    assert.equal(JSON.parse(content.replaceAll('&quot;', '"')).parentOrigin, origin);
  }
  for (const referer of [
    `http://unknown.test:${port}/`, `http://blocks.local:${port + 1}/`, `https://blocks.local:${port}/`,
    `http://blocks.local.evil.test:${port}/`, `http://sub.wild.test:${port}/`, `http://wild.test:${port}/`,
    `http://evil.test:${port}/`, `http://evil.test:1/`, `http://blocks.local:${port}/x`, undefined,
  ]) {
    const response = await frame(referer);
    assert.equal(response.status, 403, String(referer));
    await response.body?.cancel();
  }
  const noDest = await fetch(url, { headers: { Referer: `http://localhost:${port}/` } });
  assert.equal(noDest.status, 403);
});

test('catalogOrigins keeps exact hostnames only and drops the default port', async () => {
  const { catalogOrigins } = await import('../dist/server/agent-panel.js');
  assert.deepEqual(catalogOrigins(80, ['blocks.local', true, '.wild.test', 'x"; script-src *', 'h:9']), ['http://127.0.0.1', 'http://localhost', 'http://blocks.local']);
  assert.deepEqual(catalogOrigins(47821, ['LOCALHOST']), ['http://127.0.0.1:47821', 'http://localhost:47821']);
});
