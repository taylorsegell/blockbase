import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { startAgentHost } from '../dist/agent-host.js';
import { PREFERENCES_NOTICE } from '../dist/agent-turn-context.js';
import { useTempState, useTempStateEnv } from './temp-state.mjs';

// Host settings scenarios SH1 to SH25. Every host here uses a temporary state directory, never the
// per-user default. Markers are `bb-marker-` plus random hex, generated at run time.
after(useTempStateEnv());

const fixture = fileURLToPath(new URL('./fixtures/agent-adapter.mjs', import.meta.url));
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const unixUser = process.platform !== 'win32' && process.getuid?.() !== 0;
const marker = () => `bb-marker-${randomBytes(12).toString('hex')}`;
const modelOption = {
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default',
  options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast' }],
};
const MULTI_LINE = 'Project rules:\n\n  - Read `/Users/someone/work/apps/preview` first.\n\t- Keep tests beside code.';

async function* streamEvents(response) {
  assert.equal(response.status, 200);
  let buffer = '';
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += text;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      if (data) yield JSON.parse(data.slice(6));
    }
  }
}

async function readTurn(events, turnId) {
  const seen = [];
  for (;;) {
    const { done, value } = await events.next();
    assert.equal(done, false, 'stream closed before the terminal event');
    if (value.turnId !== turnId) continue;
    seen.push(value);
    if (value.type === 'turn.finished') return seen;
  }
}

async function filesUnder(directory) {
  try {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

const readLog = async (file) => {
  try {
    return (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

async function base(t) {
  const hosts = [];
  // Registered before the temp-directory cleanup, so hosts close first.
  t.after(() => Promise.all(hosts.map((host) => host.close())));
  const root = await useTempState(t);
  assert(root.startsWith(tmpdir()) || root.startsWith('/private' + tmpdir()) || root.includes(`${sep}T${sep}`), 'state stays under the temporary directory');
  const workspace = join(root, 'workspace');
  const catalogRoot = join(root, 'catalog');
  await Promise.all([mkdir(workspace), mkdir(catalogRoot)]);
  const stateDir = join(root, 'state');
  const log = join(root, 'calls.jsonl');

  async function start({ env = {}, stateDir: dir = stateDir, persistence, command, modeId } = {}) {
    const host = await startAgentHost({
      catalogRoot, workspace, stateDir: dir, ...(persistence && { persistence }),
      adapter: { id: 'fixture', command: command ?? process.execPath, args: [fixture], env: { TEST_CALL_LOG: log, ...env }, ...(modeId && { modeId }) },
    });
    hosts.push(host);
    const responses = [];
    const request = async (path, { method = 'GET', token = host.token, body, headers = {}, raw } = {}) => {
      const response = await fetch(host.url + path, {
        method, signal: AbortSignal.timeout(40_000),
        headers: {
          ...(token !== null && { Authorization: `Bearer ${token}` }),
          ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers,
        },
        body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
      });
      responses.push(response.clone());
      return response;
    };
    const json = async (path, options) => {
      const response = await request(path, options);
      return { status: response.status, body: response.status === 204 ? null : await response.json(), headers: response.headers };
    };
    const api = {
      settings: () => json('/api/agent/v1/settings'),
      patch: (body) => json('/api/agent/v1/settings', { method: 'PATCH', body }),
      reset: () => json('/api/agent/v1/settings', { method: 'DELETE' }),
      putKey: (key) => json('/api/agent/v1/settings/key', { method: 'PUT', body: { key } }),
      deleteKey: () => json('/api/agent/v1/settings/key', { method: 'DELETE' }),
      probe: () => json('/api/agent/v1/probe', { method: 'POST', body: {} }),
      diagnostics: () => json('/api/agent/v1/diagnostics'),
      create: () => json('/api/agent/v1/sessions', { method: 'POST', body: { adapterId: 'fixture' } }),
    };
    async function open() {
      const created = await api.create();
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const session = created.body;
      const path = `/api/agent/v1/sessions/${session.sessionId}`;
      const events = streamEvents(await request(path + '/events', { token: session.token }));
      const post = (clientTurnId, text, context) => json(path + '/turns', { method: 'POST', token: session.token, body: { clientTurnId, text, ...(context && { context }) } });
      async function turn(clientTurnId, text = 'capture-project-context', context) {
        const response = await post(clientTurnId, text, context);
        assert.equal(response.status, 202, JSON.stringify(response.body));
        return { turnId: response.body.turnId, seen: await readTurn(events, response.body.turnId) };
      }
      const model = (modelId) => json(path + '/model', { method: 'POST', token: session.token, body: { modelId } });
      const cancel = (turnId) => json(`${path}/turns/${turnId}/cancel`, { method: 'POST', token: session.token });
      async function close() {
        await events.return();
        await request(path, { method: 'DELETE', token: session.token });
      }
      return { ...session, events, post, turn, model, cancel, close };
    }
    return { host, request, json, api, open, responses };
  }
  return { root, workspace, catalogRoot, stateDir, log, start };
}

/** Restores one environment variable in `t.after` (E8). */
function withEnv(t, name, value) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

const promptParts = async (log) => (await readLog(log)).filter(({ method }) => method === 'session/prompt').map(({ parts }) => parts);

test('SH1 model, mode and instructions survive a host restart; key status reads the same', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const env = { TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]), TEST_MODES: JSON.stringify(['default', 'plan']) };
  const first = await setup.start({ env });
  let api = first.api;
  assert.equal((await api.probe()).body.ok, true);
  const patched = await api.patch({ model: 'fast', mode: 'plan', instructions: MULTI_LINE });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  const before = (await api.settings()).body;
  await first.host.close();
  api = (await setup.start({ env })).api; // same state directory and workspace
  const after = (await api.settings()).body;
  assert.deepEqual(after.settings, { model: 'fast', mode: 'plan', instructions: MULTI_LINE });
  assert.deepEqual(after.key, before.key);
  assert.equal(after.capabilities, null, 'the capability cache is in memory only (D1)');
});

test('SH2 the model list is read and the saved default is applied after session/new', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start({ env: { TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]) } });
  await api.patch({ model: 'fast' });
  const session = await open();
  const settings = (await api.settings()).body;
  assert.deepEqual(settings.capabilities.models, { current: 'fast', options: [{ id: 'default', name: 'Default' }, { id: 'fast', name: 'Fast' }] });
  assert.deepEqual((await readLog(setup.log)).filter(({ method }) => method === 'session/set_config_option'), [{ method: 'session/set_config_option', configId: 'model', value: 'fast' }]);
  assert.equal((await api.patch({ model: 'nope' })).body.error.reason, 'unknown_model');
  await session.close();
});

test('SH3 an adapter with no model option: null model data, saved choice kept and not sent', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start();
  assert.equal((await api.patch({ model: 'fast' })).status, 200, 'unknown capabilities accept a model id');
  const session = await open();
  const settings = (await api.settings()).body;
  assert.equal(settings.capabilities.models, null);
  assert.equal(settings.settings.model, 'fast');
  assert.equal((await readLog(setup.log)).some(({ method }) => method === 'session/set_config_option'), false);
  assert.equal((await session.model('fast')).status, 422);
  await session.close();
});

test('SH4 a model change mid-turn leaves the running turn alone; the model route answers 409', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start({ env: { TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]) } });
  const session = await open();
  const started = await session.post('t1', 'wait');
  assert.equal(started.status, 202);
  assert.equal((await api.patch({ model: 'fast' })).status, 200);
  const refused = await session.model('fast');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'turn_in_progress');
  await session.cancel(started.body.turnId);
  await readTurn(session.events, started.body.turnId);
  assert.equal((await readLog(setup.log)).some(({ method }) => method === 'session/set_config_option'), false, 'nothing sent to the running session');
  await session.close();
});

test('SH5 model switch between turns; unlisted id 422; a turn during an in-flight switch gets 409', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { open } = await setup.start({ env: { TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]), TEST_SET_CONFIG_DELAY_MS: '400' } });
  const session = await open();
  await session.turn('t1');
  const switching = session.model('fast');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const during = await session.post('t2', 'capture-project-context');
  assert.equal(during.status, 409);
  assert.equal(during.body.error.code, 'turn_in_progress');
  const switched = await switching;
  assert.equal(switched.status, 200);
  assert.deepEqual(switched.body, { model: { current: 'fast' } });
  assert.equal((await session.model('unknown')).status, 422);
  await session.turn('t3');
  await session.close();
});

test('SH6 connect with no saved key works; key saving is unavailable in this build', { timeout: 40_000 }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', undefined);
  const setup = await base(t);
  const { api, open } = await setup.start();
  const settings = (await api.settings()).body;
  assert.equal(settings.key.state, 'unavailable');
  const session = await open();
  const { seen } = await session.turn('t1');
  assert(seen.some(({ type }) => type === 'message.delta'));
  assert.equal((await api.deleteKey()).status, 204);
  await session.close();
});

test('SH7 SH8 SH19 a pass-through marker key never appears in a response, a state file or diagnostics', { timeout: 60_000 }, async (t) => {
  const setup = await base(t);
  const key = marker();
  const stderrText = `adapter saw ${key} and sk-SYNTHETICabcdefgh12345678`;
  const writes = [];
  const restore = [process.stdout.write, process.stderr.write];
  process.stdout.write = function (chunk, ...rest) { writes.push(String(chunk)); return restore[0].call(this, chunk, ...rest); };
  process.stderr.write = function (chunk, ...rest) { writes.push(String(chunk)); return restore[1].call(this, chunk, ...rest); };
  t.after(() => { [process.stdout.write, process.stderr.write] = restore; });
  const good = await setup.start({ env: { ANTHROPIC_API_KEY: key, TEST_STDERR: stderrText } });
  const bad = await setup.start({ env: { ANTHROPIC_API_KEY: key, TEST_STDERR: stderrText, TEST_NEW_ERROR: JSON.stringify({ code: -32000, message: `bad key ${key}` }) } });
  const probe = await good.api.probe();
  assert.equal(probe.body.ok, true);
  assert.match(probe.body.diagnostics, /ANTHROPIC_API_KEY/, 'variable names appear');
  const failed = await bad.api.create();
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.body, { error: { code: 'adapter_unavailable', reason: 'unknown' } });
  const badProbe = await bad.api.probe();
  assert.equal(badProbe.body.ok, false);
  await good.api.patch({ instructions: MULTI_LINE });
  const session = await good.open();
  await session.turn('t1');
  await session.close();
  for (const api of [good.api, bad.api]) {
    await api.settings();
    await api.diagnostics();
    await api.putKey('anything-long-enough');
    await api.deleteKey();
  }
  await good.request('/api/agent/v1/threads');
  await good.request('/api/agent/v1/preferences');
  await good.request('/api/agent/v1/nope');
  await good.request('/api/agent/v1/settings', { token: 'wrong' });
  await good.request('/api/agent/v1/settings', { headers: { Origin: 'http://evil.example' } });
  await good.request('/api/agent/v1/settings', { method: 'PATCH', raw: '{"bogus":1}' });
  await good.request('/api/agent/v1/settings', { method: 'PATCH', body: { instructions: 'x' }, headers: { 'Content-Type': 'text/plain' } });
  const suffix = key.slice(-6);
  for (const response of [...good.responses, ...bad.responses]) {
    const text = await response.text();
    const headers = JSON.stringify([...response.headers]);
    assert(!text.includes(suffix) && !headers.includes(suffix), `marker in a response to ${response.url}`);
    assert(!text.includes('sk-SYNTHETIC'), 'key-like text redacted');
  }
  for (const file of await filesUnder(setup.stateDir)) assert(!(await readFile(file, 'utf8')).includes(suffix), `marker in ${file}`);
  assert(!writes.join('').includes(suffix), 'marker in host stdout or stderr');
  try {
    execFileSync('git', ['grep', '-F', '-l', '--untracked', '-e', key], { cwd: repositoryRoot, stdio: 'pipe' });
    assert.fail('marker found in the working tree');
  } catch (error) {
    assert.equal(error.status, 1, 'git grep exits 1 when nothing matches');
  }
});

test('SH9 a pass-through key reaches the adapter; the scoped MCP child environment does not carry it (fixture only)', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const key = marker();
  const dump = join(setup.root, 'env.json');
  const { api } = await setup.start({ env: { ANTHROPIC_API_KEY: key, TEST_ENV_MARKER: key, TEST_ENV_DUMP: dump } });
  assert.equal((await api.probe()).body.ok, true);
  const seen = JSON.parse(await readFile(dump, 'utf8'));
  assert.equal(seen.adapterHasMarker, true);
  assert.equal(seen.mcpChildHasKey, false);
  assert(!(await readFile(dump, 'utf8')).includes(key), 'the dump holds names, never values');
  assert(!JSON.stringify((await api.settings()).body).includes(key.slice(-6)));
});

test('SH11 SH12 instruction validation, round trip and clear through the route', { timeout: 30_000 }, async (t) => {
  const setup = await base(t);
  const { api } = await setup.start();
  const reject = async (instructions, reason) => {
    const response = await api.patch({ instructions });
    assert.equal(response.status, 422);
    assert.deepEqual(response.body, { error: { code: 'settings_rejected', reason } });
  };
  await reject('x'.repeat(2001), 'too_long');
  await reject(' \n\t ', 'empty');
  await reject('password: hunter2', 'secret_like');
  assert.equal((await api.settings()).body.settings.instructions, null, 'nothing saved on failure');
  assert.equal((await api.patch({ instructions: 'x'.repeat(2000) })).status, 200);
  const withPath = await api.patch({ instructions: `Use ${'/Users/databased/Developer/04-Design/blocks/blockbase/apps/preview'} a${String.fromCharCode(7)}b` });
  assert.equal(withPath.status, 200);
  assert(withPath.body.settings.instructions.endsWith(' ab'), 'control characters are stripped');
  const saved = await api.patch({ instructions: MULTI_LINE.replaceAll('\n', '\r\n') });
  assert.equal(saved.body.settings.instructions, MULTI_LINE);
  assert.equal((await api.settings()).body.settings.instructions, MULTI_LINE);
  assert.equal((await api.patch({ instructions: null })).body.settings.instructions, null);
});

test('SH13 SH14 instructions travel in their own delimited part, separate from notes, and are never stored or streamed', { timeout: 60_000 }, async (t) => {
  const setup = await base(t);
  const { api, open, request } = await setup.start();
  await api.patch({ instructions: MULTI_LINE });
  const note = await request('/api/agent/v1/preferences', { method: 'POST', body: { text: 'Use the shared 8px spacing scale.' } });
  assert.equal(note.status, 201);
  const session = await open();
  const first = await session.turn('t1');
  let parts = (await promptParts(setup.log)).at(-1);
  assert.equal(parts.length, 3);
  assert(parts[0].startsWith(PREFERENCES_NOTICE));
  assert(parts[0].includes('8px spacing'));
  assert(!parts[0].includes('Project rules'), 'the context JSON never carries the instructions');
  const id = /BLOCKBASE-INSTRUCTIONS-BEGIN ([0-9a-f]{16})/.exec(parts[1])[1];
  assert(parts[1].includes(`BLOCKBASE-INSTRUCTIONS-BEGIN ${id}\n${MULTI_LINE}\nBLOCKBASE-INSTRUCTIONS-END ${id}`));
  assert(!parts[1].includes('8px spacing'));
  assert.equal(parts[2], 'capture-project-context');
  const context = first.seen.find(({ type }) => type === 'turn.context').payload;
  assert.equal(context.instructions, undefined, 'turn.context lacks the text');
  // A turn request carrying instructions is refused.
  assert.equal((await session.post('bad', 'x', { view: 'catalog', instructions: 'x' })).status, 400);
  // A mid-turn save does not change the running prompt.
  const waiting = await session.post('t2', 'wait');
  await api.patch({ instructions: 'Changed later.' });
  parts = (await promptParts(setup.log)).at(-1);
  assert(parts[1].includes(MULTI_LINE));
  await session.cancel(waiting.body.turnId);
  await readTurn(session.events, waiting.body.turnId);
  // Editing the instructions leaves the notes alone; clearing removes the part.
  await session.turn('t3');
  parts = (await promptParts(setup.log)).at(-1);
  assert(parts[1].includes('Changed later.') && parts[0].includes('8px spacing'));
  await api.patch({ instructions: null });
  await session.turn('t4');
  parts = (await promptParts(setup.log)).at(-1);
  assert.equal(parts.length, 2);
  assert(!parts.join('\n').includes('BLOCKBASE-INSTRUCTIONS'));
  await session.close();
  const threads = (await (await request('/api/agent/v1/threads')).json()).threads;
  assert.equal(threads.length, 1);
  assert.equal(threads[0].turnCount, 4, 'every turn was stored despite the strict stored schema');
  const detail = await (await request(`/api/agent/v1/threads/${threads[0].id}`)).json();
  // The fixture's reply echoes the context JSON (with the notes) as assistant text, so only the
  // instructions text and the stored context fields are checked here.
  const stored = JSON.stringify(detail);
  assert(!stored.includes('Project rules') && !stored.includes('Changed later'));
  for (const turn of detail.thread.turns) assert(!turn.context || (!('instructions' in turn.context) && !('preferences' in turn.context)));
});

test('SH15 modes: only allowed and offered, bypass never offered, saved mode applied', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start({ env: { TEST_MODES: JSON.stringify(['auto', 'default', 'plan', 'bypassPermissions']) } });
  assert.equal((await api.patch({ mode: 'bypassPermissions' })).body.error.reason, 'mode_not_offered');
  assert.equal((await api.patch({ mode: 'auto' })).body.error.reason, 'mode_not_offered');
  await api.probe();
  assert.deepEqual((await api.settings()).body.capabilities.modes.map(({ id }) => id), ['default', 'plan']);
  assert.equal((await api.patch({ mode: 'acceptEdits' })).body.error.reason, 'mode_not_offered', 'not listed by the adapter');
  assert.equal((await api.patch({ mode: 'plan' })).status, 200);
  const session = await open();
  assert.deepEqual((await readLog(setup.log)).filter(({ method }) => method === 'session/set_mode').at(-1), { method: 'session/set_mode', modeId: 'plan' });
  await session.close();
});

test('SH16 probe outcomes, reasons and signInChecked; no thread is created', { timeout: 60_000 }, async (t) => {
  const setup = await base(t);
  const ok = await (await setup.start({ env: { TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]) } })).api.probe();
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.signInChecked, false);
  assert.equal(ok.body.capabilities.models.options.length, 2);
  assert.equal(typeof ok.body.durationMs, 'number');
  const reasons = [
    [{ command: join(tmpdir(), 'blockbase-missing-adapter') }, 'binary_missing'],
    [{ env: { TEST_PROTOCOL: '2' } }, 'protocol_mismatch'],
    [{ modeId: 'plan' }, 'unsupported_capability'],
    [{ env: { TEST_NEW_ERROR: JSON.stringify({ code: -32000, message: 'Authentication required' }) } }, 'unknown'],
  ];
  for (const [options, reason] of reasons) {
    const { api } = await setup.start(options);
    const result = await api.probe();
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.reason, reason);
    assert.equal(typeof result.body.diagnostics, 'string');
    const settings = (await api.settings()).body;
    assert.deepEqual([settings.connection.state, settings.connection.reason], ['failed', reason]);
  }
  const { api } = await setup.start();
  await api.probe();
  const connection = (await api.settings()).body.connection;
  assert.equal(connection.state, 'ready');
  assert.equal(connection.signInChecked, false);
  assert.deepEqual(await filesUnder(join(setup.stateDir, 'threads')), []);
});

test('SH17 SH18 probe is busy during a turn or another probe, respects the cap, and runs beside a real create', { timeout: 60_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start({ env: { TEST_STARTUP_DELAY_MS: '400' } });
  const session = await open();
  const waiting = await session.post('t1', 'wait');
  assert.equal((await api.probe()).body.reason, 'busy');
  await session.cancel(waiting.body.turnId);
  await readTurn(session.events, waiting.body.turnId);
  const [a, b] = await Promise.all([api.probe(), api.probe()]);
  assert.deepEqual([a.body.ok, b.body.ok].sort(), [false, true]);
  assert.equal([a, b].find(({ body }) => !body.ok).body.reason, 'busy');
  const [probe, created] = await Promise.all([api.probe(), api.create()]);
  assert.equal(probe.body.ok, true);
  assert.equal(created.status, 201);
  const others = [await open(), await open()];
  assert.equal((await api.probe()).body.reason, 'session_limit', 'four live sessions fill the cap');
  for (const other of [session, ...others]) await other.close();
});

test('SH20 reset settings, remove key and preference notes are separate', { timeout: 30_000 }, async (t) => {
  const setup = await base(t);
  const { api, request } = await setup.start();
  await api.patch({ model: 'fast', mode: 'plan', instructions: 'Keep it short.' });
  await request('/api/agent/v1/preferences', { method: 'POST', body: { text: 'Use the shared 8px spacing scale.' } });
  const removed = await api.deleteKey();
  assert.equal(removed.status, 204);
  assert.equal(removed.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await api.settings()).body.settings, { model: 'fast', mode: 'plan', instructions: 'Keep it short.' });
  assert.equal((await api.reset()).status, 204);
  assert.deepEqual((await api.settings()).body.settings, { model: null, mode: null, instructions: null });
  assert.equal((await (await request('/api/agent/v1/preferences')).json()).items.length, 1);
});

test('SH21 environment: PATH kept, config overrides inherited, process.env unchanged after a connect', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const key = marker();
  withEnv(t, 'ANTHROPIC_API_KEY', 'bb-marker-inherited-value');
  const snapshot = JSON.stringify(process.env);
  const dump = join(setup.root, 'env.json');
  const { open } = await setup.start({ env: { ANTHROPIC_API_KEY: key, TEST_ENV_MARKER: key, TEST_ENV_DUMP: dump, HOME: setup.root } });
  const session = await open();
  const seen = JSON.parse(await readFile(dump, 'utf8'));
  assert(seen.names.includes('PATH'), 'inherited PATH kept when config env is set');
  assert(seen.names.includes('HOME'));
  assert.equal(seen.adapterHasMarker, true, 'config value wins over the inherited one');
  assert.equal(JSON.stringify(process.env), snapshot, 'the host process environment is unchanged');
  await session.close();
});

test('SH22 an unwritable state directory: settings off, key unavailable, sessions still connect', { timeout: 40_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  const setup = await base(t);
  await mkdir(setup.stateDir);
  await chmod(setup.stateDir, 0o500);
  t.after(() => chmod(setup.stateDir, 0o700).catch(() => undefined));
  const { api, open } = await setup.start();
  const settings = (await api.settings()).body;
  assert.equal(settings.persistence, 'off');
  assert.equal(settings.key.state, 'unavailable');
  const refused = await api.patch({ model: 'x' });
  assert.deepEqual([refused.status, refused.body.error.code], [503, 'persistence_off']);
  const session = await open();
  await session.close();
});

test('SH23 bearer, origin, strict bodies, no-store, unknown routes and no adapter override', { timeout: 30_000 }, async (t) => {
  const setup = await base(t);
  const { request, json } = await setup.start();
  for (const path of ['/api/agent/v1/settings', '/api/agent/v1/diagnostics']) {
    assert.equal((await request(path, { token: 'wrong' })).status, 401);
    assert.equal((await request(path, { token: null })).status, 401);
    assert.equal((await request(path, { headers: { Origin: 'http://evil.example' } })).status, 403);
  }
  assert.equal((await request('/api/agent/v1/probe', { method: 'POST', body: {}, token: 'wrong' })).status, 401);
  const ok = await request('/api/agent/v1/settings');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const statuses = await Promise.all([
    json('/api/agent/v1/settings', { method: 'PATCH', body: {} }),
    json('/api/agent/v1/settings', { method: 'PATCH', body: { adapterId: 'other', model: 'x' } }),
    json('/api/agent/v1/settings', { method: 'PATCH', body: { model: 'x' }, headers: { 'Content-Type': 'text/plain' } }),
    json('/api/agent/v1/settings/key', { method: 'PUT', body: { key: 'abcdefgh', adapterId: 'x' } }),
    json('/api/agent/v1/probe', { method: 'POST', body: { adapterId: 'x' } }),
    json('/api/agent/v1/settings/extra'),
    json('/api/agent/v1/settings', { method: 'POST', body: {} }),
  ]);
  assert.deepEqual(statuses.map(({ status }) => status), [400, 400, 415, 400, 400, 404, 404]);
  for (const { headers } of statuses) assert.equal(headers.get('cache-control'), 'no-store');
  assert.deepEqual((await json('/api/agent/v1/diagnostics')).body, { diagnostics: null, checkedAt: null });
});

test('SH24 a failed connect returns a reason and diagnostics; the next connect succeeds without a restart', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start({ env: { TEST_FAIL_ONCE_MARKER: join(setup.root, 'failed-once') } });
  const failed = await api.create();
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.body, { error: { code: 'adapter_unavailable', reason: 'unknown' } });
  const diagnostics = (await api.diagnostics()).body;
  assert.match(diagnostics.diagnostics, /Outcome: failed \(unknown\)/);
  assert.equal((await api.settings()).body.connection.state, 'failed');
  const session = await open();
  assert.equal((await api.settings()).body.connection.state, 'ready');
  await session.close();
  const missing = await (await setup.start({ command: join(tmpdir(), 'blockbase-missing-adapter') })).api.create();
  assert.deepEqual(missing.body, { error: { code: 'adapter_unavailable', reason: 'binary_missing' } });
  const mismatch = await (await setup.start({ env: { TEST_PROTOCOL: '2' } })).api.create();
  assert.deepEqual([mismatch.status, mismatch.body], [422, { error: { code: 'unsupported_capability', reason: 'protocol_mismatch' } }]);
});

test('SH25 shipped default: key saving off with exposure_unverified, PUT 503, no credentials file, pass-through connects', { timeout: 40_000 }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', undefined);
  const setup = await base(t);
  const key = marker();
  const dump = join(setup.root, 'env.json');
  const { api, open } = await setup.start({ env: { ANTHROPIC_API_KEY: key, TEST_ENV_MARKER: key, TEST_ENV_DUMP: dump } });
  const settings = (await api.settings()).body;
  assert.deepEqual(settings.key, { state: 'unavailable', reason: 'exposure_unverified', environment: true, present: false });
  const refused = await api.putKey('abcdefghijkl');
  assert.deepEqual([refused.status, refused.body], [503, { error: { code: 'key_storage_unavailable', reason: 'exposure_unverified' } }]);
  const session = await open();
  assert.equal(JSON.parse(await readFile(dump, 'utf8')).adapterHasMarker, true);
  await session.close();
  assert(!(await filesUnder(setup.stateDir)).some((file) => file.endsWith('credentials.json')));
});

test('SH26 a saved mode the adapter lists but refuses does not fail the connect; the refusal is in diagnostics', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { api, open } = await setup.start({ env: { TEST_MODES: JSON.stringify(['default', 'plan']), TEST_SET_MODE_FAIL: '1' } });
  await api.probe();
  assert.equal((await api.patch({ mode: 'plan' })).status, 200);
  const session = await open();
  await session.turn('t1');
  assert.match((await api.diagnostics()).body.diagnostics, /refused the saved permission mode "plan"/);
  await session.close();
  // A config mode keeps its old behavior: a refusal fails the connect.
  const configured = await (await setup.start({ stateDir: join(setup.root, 'state-config-mode'), modeId: 'plan', env: { TEST_MODES: JSON.stringify(['default', 'plan']), TEST_SET_MODE_FAIL: '1' } })).api.create();
  assert.notEqual(configured.status, 201);
});

test('SH27 with the settings store off, GET returns no instructions, matching what turns send', { timeout: 40_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  const setup = await base(t);
  const first = await setup.start();
  assert.equal((await first.api.patch({ instructions: MULTI_LINE })).status, 200);
  await first.host.close();
  await chmod(setup.stateDir, 0o500);
  try {
    const { api, open, host } = await setup.start();
    const view = (await api.settings()).body;
    assert.equal(view.persistence, 'off');
    assert.equal(view.settings.instructions, null);
    const session = await open();
    await session.turn('t1');
    assert(!(await promptParts(setup.log)).at(-1).join('\n').includes('BLOCKBASE-INSTRUCTIONS'));
    await session.close();
    await host.close();
  } finally {
    // Restored here, not in t.after, because the temporary directory cleanup runs first.
    await chmod(setup.stateDir, 0o700);
  }
});

test('SH28 a client abort of a connect keeps the previous connection state and diagnostics', { timeout: 40_000 }, async (t) => {
  const setup = await base(t);
  const { host, api } = await setup.start({ env: { TEST_STARTUP_DELAY_MS: '1500' } });
  assert.equal((await api.probe()).body.ok, true);
  const before = (await api.diagnostics()).body;
  await assert.rejects(fetch(`${host.url}/api/agent/v1/sessions`, {
    method: 'POST', signal: AbortSignal.timeout(300),
    headers: { Authorization: `Bearer ${host.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ adapterId: 'fixture' }),
  }));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.deepEqual((await api.diagnostics()).body, before);
  assert.equal((await api.settings()).body.connection.state, 'ready');
});

test('SH29 key status reports present only when a credentials file exists; DELETE removes it', { timeout: 30_000 }, async (t) => {
  const setup = await base(t);
  const { api } = await setup.start();
  assert.equal((await api.settings()).body.key.present, false);
  await mkdir(setup.stateDir, { recursive: true });
  await writeFile(join(setup.stateDir, 'credentials.json'), '{"v":1,"keys":{}}\n', { mode: 0o600 });
  assert.equal((await api.settings()).body.key.present, true);
  assert.equal((await api.deleteKey()).status, 204);
  assert.equal((await api.settings()).body.key.present, false);
});

// Saved-key halves (C3). The development override is set only here, through `withEnv`, and restored in t.after.
const credentialsPath = (setup) => join(setup.stateDir, 'credentials.json');

test('SH10 SH6 SH25 with the override: save, last four, replace, remove, 0600; rejection reasons; override off again means 503', { timeout: 40_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', '1');
  const setup = await base(t);
  const dump = join(setup.root, 'env.json');
  const first = marker();
  const { api, open } = await setup.start({ env: { TEST_ENV_MARKER: first, TEST_ENV_DUMP: dump } });
  assert.deepEqual((await api.settings()).body.key, { state: 'none', present: false, environment: false });
  for (const [value, reason] of [['   ', 'empty'], ['abc1234', 'too_short'], ['x'.repeat(513), 'too_long'], ['abcd efgh ijkl', 'invalid_characters']]) {
    const rejected = await api.putKey(value);
    assert.deepEqual([rejected.status, rejected.body], [422, { error: { code: 'key_rejected', reason } }]);
  }
  const saved = await api.putKey(first);
  assert.deepEqual([saved.status, saved.body], [200, { key: { state: 'saved', last4: first.slice(-4) } }]);
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await api.settings()).body.key, { state: 'saved', last4: first.slice(-4), present: true, environment: false });
  assert.equal((await stat(credentialsPath(setup))).mode & 0o777, 0o600);
  assert.equal((await stat(setup.stateDir)).mode & 0o777, 0o700);
  const session = await open();
  assert.equal(JSON.parse(await readFile(dump, 'utf8')).adapterHasMarker, true, 'the saved key reaches the adapter');
  await session.turn('t1');
  await session.close();
  const second = marker();
  assert.equal((await api.putKey(second)).body.key.last4, second.slice(-4));
  assert.equal(JSON.parse(await readFile(credentialsPath(setup), 'utf8')).keys.fixture, second);
  assert.equal((await api.deleteKey()).status, 204);
  assert.deepEqual((await api.settings()).body.key, { state: 'none', present: false, environment: false });
  await assert.rejects(stat(credentialsPath(setup)), { code: 'ENOENT' });
  // A host started without the override reports the shipped default and refuses to save.
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', undefined);
  const off = await setup.start();
  assert.equal((await off.api.settings()).body.key.reason, 'exposure_unverified');
  assert.equal((await off.api.putKey(marker())).status, 503);
});

test('SH7 SH8 SH19 SH24 a saved key never appears in a response, event, other state file, host output or diagnostics', { timeout: 60_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', '1');
  const setup = await base(t);
  const key = marker();
  const suffix = key.slice(-8);
  const writes = [];
  const restore = [process.stdout.write, process.stderr.write];
  process.stdout.write = function (chunk, ...rest) { writes.push(String(chunk)); return restore[0].call(this, chunk, ...rest); };
  process.stderr.write = function (chunk, ...rest) { writes.push(String(chunk)); return restore[1].call(this, chunk, ...rest); };
  t.after(() => { [process.stdout.write, process.stderr.write] = restore; });
  const good = await setup.start({ env: { TEST_STDERR_ECHO_KEY: '1' } });
  assert.equal((await good.api.putKey(key)).status, 200);
  const probe = await good.api.probe();
  assert.equal(probe.body.ok, true);
  assert.match(probe.body.diagnostics, /adapter key in use: <redacted>/, 'the echoed saved key is redacted');
  await good.api.patch({ instructions: MULTI_LINE });
  const session = await good.open();
  const { seen } = await session.turn('t1');
  assert(!JSON.stringify(seen).includes(suffix), 'no key in events');
  await session.close();
  // A failed connect with the saved key in use (SH24): the diagnostics stay clean too.
  const bad = await setup.start({ env: { TEST_STDERR_ECHO_KEY: '1', TEST_NEW_ERROR: JSON.stringify({ code: -32000, message: 'bad key' }) } });
  assert.equal((await bad.api.create()).status, 502);
  assert.match((await bad.api.diagnostics()).body.diagnostics, /adapter key in use: <redacted>/);
  for (const api of [good.api, bad.api]) {
    await api.settings();
    await api.diagnostics();
    await api.putKey('short');
  }
  await good.request('/api/agent/v1/threads');
  for (const response of [...good.responses, ...bad.responses]) {
    const text = await response.text();
    assert(!text.includes(suffix) && !JSON.stringify([...response.headers]).includes(suffix), `key in a response to ${response.url}`);
  }
  for (const file of await filesUnder(setup.stateDir)) {
    if (file === credentialsPath(setup)) continue;
    assert(!(await readFile(file, 'utf8')).includes(suffix), `key in ${file}`);
  }
  assert(!writes.join('').includes(suffix), 'key in host stdout or stderr');
  try {
    execFileSync('git', ['grep', '-F', '-l', '--untracked', '-e', key], { cwd: repositoryRoot, stdio: 'pipe' });
    assert.fail('key found in the working tree');
  } catch (error) {
    assert.equal(error.status, 1);
  }
});

test('SH9 SH21 a saved key wins over inherited and config values, stays out of the scoped MCP child, and leaves process.env alone', { timeout: 40_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', '1');
  withEnv(t, 'ANTHROPIC_API_KEY', marker());
  const setup = await base(t);
  const saved = marker();
  const dump = join(setup.root, 'env.json');
  const { api, open } = await setup.start({ env: { ANTHROPIC_API_KEY: marker(), TEST_ENV_MARKER: saved, TEST_ENV_DUMP: dump } });
  assert.equal((await api.putKey(saved)).status, 200);
  const snapshot = JSON.stringify(process.env);
  const session = await open();
  const seen = JSON.parse(await readFile(dump, 'utf8'));
  assert.equal(seen.adapterHasMarker, true, 'the saved key wins');
  assert.equal(seen.mcpChildHasKey, false, 'the scoped MCP child has no key (fixture only)');
  assert(seen.names.includes('PATH'));
  assert.equal(JSON.stringify(process.env), snapshot);
  await session.close();
});

test('SH30 removing one adapter key keeps another adapter key; a removal that cannot finish answers 503', { timeout: 40_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', '1');
  const setup = await base(t);
  const other = marker();
  const { api } = await setup.start();
  assert.equal((await api.putKey(marker())).status, 200);
  const file = credentialsPath(setup);
  const stored = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ v: 1, keys: { ...stored.keys, other } }), { mode: 0o600 });
  assert.equal((await api.deleteKey()).status, 204);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).keys, { other });
  assert.equal((await api.settings()).body.key.state, 'none');
  // A directory in place of the key file cannot be removed by the store: the route answers 503, not 204.
  await rm(file);
  await mkdir(join(file, 'blocker'), { recursive: true });
  const refused = await api.deleteKey();
  assert.deepEqual([refused.status, refused.body], [503, { error: { code: 'key_storage_unavailable', reason: 'storage_unwritable' } }]);
});

test('SH31 leftover key temp files are swept at host start; diagnostics name ANTHROPIC_API_KEY when only the saved key provides it', { timeout: 40_000, skip: !unixUser && 'needs POSIX permissions as a non-root user' }, async (t) => {
  withEnv(t, 'BLOCKBASE_AGENT_KEY_STORAGE', '1');
  withEnv(t, 'ANTHROPIC_API_KEY', undefined);
  const setup = await base(t);
  await mkdir(setup.stateDir, { recursive: true, mode: 0o700 });
  const leftover = join(setup.stateDir, '.credentials.json.abcdef.tmp');
  await writeFile(leftover, 'x', { mode: 0o600 });
  const { api } = await setup.start();
  await assert.rejects(stat(leftover), { code: 'ENOENT' });
  const key = marker();
  assert.equal((await api.putKey(key)).status, 200);
  const probe = (await api.probe()).body;
  assert.match(probe.diagnostics, /Environment variable names: [^\n]*ANTHROPIC_API_KEY/);
  assert(!probe.diagnostics.includes(key.slice(-8)));
});
