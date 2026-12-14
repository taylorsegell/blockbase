import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import {
  AgentSetupError, UnsupportedCapability, buildAdapterEnv, classifyFailure, connectAgent, parseCapabilities,
} from '../dist/agent-connection.js';
import { DIAGNOSTICS_LIMITS } from '../dist/agent-diagnostics.js';
import { useTempStateEnv } from './temp-state.mjs';

after(useTempStateEnv());

// Connection scenarios CN1 to CN9. Values are synthetic.
const fixture = fileURLToPath(new URL('./fixtures/agent-adapter.mjs', import.meta.url));
const modelOption = {
  id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default',
  options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast' }],
};

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'blockbase-connection-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function connect(t, env = {}, options = {}, adapter = {}) {
  const root = await scratch(t);
  const agent = await connectAgent(
    { id: 'fixture', command: process.execPath, args: [fixture], env, ...adapter },
    root, root, () => undefined, () => undefined, new AbortController().signal, [], options,
  );
  t.after(() => agent.stop(true));
  return { agent, root };
}

test('CN1 environment order: inherited, then config, then the saved key; inputs are unchanged', () => {
  const base = { PATH: '/bin', HOME: '/home/a', ANTHROPIC_API_KEY: 'inherited-value' };
  const config = { HOME: '/home/b', ANTHROPIC_API_KEY: 'config-value' };
  assert.deepEqual(buildAdapterEnv(base, config, 'saved-value', 'darwin'), { PATH: '/bin', HOME: '/home/b', ANTHROPIC_API_KEY: 'saved-value' });
  assert.deepEqual(buildAdapterEnv(base, config, undefined, 'darwin').ANTHROPIC_API_KEY, 'config-value');
  assert.deepEqual(buildAdapterEnv(base, undefined, undefined, 'darwin'), base);
  assert.equal(base.HOME, '/home/a');
  assert.equal(buildAdapterEnv({}, { EMPTY: '' }, undefined, 'linux').EMPTY, '', 'an empty string sets a variable to empty');
});

test('CN2 Windows names match case-insensitively', () => {
  const merged = buildAdapterEnv({ Path: 'C:\\old' }, { PATH: 'C:\\new' }, undefined, 'win32');
  assert.deepEqual(merged, { PATH: 'C:\\new' });
  assert.deepEqual(buildAdapterEnv({ Path: 'a' }, { PATH: 'b' }, undefined, 'linux'), { Path: 'a', PATH: 'b' });
});

test('CN3 classification uses certain evidence only', () => {
  assert.equal(classifyFailure(new Error('x'), Object.assign(new Error('spawn'), { code: 'ENOENT' })), 'binary_missing');
  assert.equal(classifyFailure(new Error('x'), undefined, true), 'timeout');
  assert.equal(classifyFailure(new UnsupportedCapability('x', 'protocol_mismatch')), 'protocol_mismatch');
  assert.equal(classifyFailure(new UnsupportedCapability('x')), 'unsupported_capability');
  assert.equal(classifyFailure(new Error('not signed in, please log in')), 'unknown', 'message text is never read');
  assert.equal(classifyFailure(Object.assign(new Error('x'), { code: -32000 })), 'unknown');
});

test('CN4 setup failures carry their reason: protocol mismatch, session/new error, missing command', { timeout: 30_000 }, async (t) => {
  await assert.rejects(connect(t, { TEST_PROTOCOL: '2' }), (error) => error instanceof UnsupportedCapability && error.reason === 'protocol_mismatch');
  await assert.rejects(connect(t, { TEST_NEW_ERROR: JSON.stringify({ code: -32000, message: 'Authentication required' }) }),
    (error) => error instanceof AgentSetupError && error.reason === 'unknown');
  await assert.rejects(connect(t, {}, {}, { command: join(tmpdir(), 'blockbase-missing-adapter-command') }),
    (error) => error instanceof AgentSetupError && error.reason === 'binary_missing');
});

test('CN5 a hang past setupTimeoutMs gives timeout', { timeout: 20_000 }, async (t) => {
  const started = Date.now();
  await assert.rejects(connect(t, { TEST_HANG: 'initialize' }, { setupTimeoutMs: 300 }),
    (error) => error instanceof AgentSetupError && error.reason === 'timeout');
  assert(Date.now() - started < 10_000);
});

test('CN6 capabilities parse from a model list, no list, and a malformed block', () => {
  const full = parseCapabilities({ configOptions: [modelOption], modes: { currentModeId: 'auto', availableModes: [
    { id: 'default', name: 'Manual' }, { id: 'auto', name: 'Auto' }, { id: 'bypassPermissions', name: 'Bypass' }, { id: 'plan', name: 'Plan' },
  ] } });
  assert.deepEqual(full.models, { current: 'default', options: [{ id: 'default', name: 'Default' }, { id: 'fast', name: 'Fast' }] });
  assert.deepEqual(full.modes.map(({ id }) => id), ['default', 'plan'], 'auto and bypassPermissions are never offered');
  assert.equal(full.currentMode, 'auto');
  const none = parseCapabilities({ sessionId: 'x' });
  assert.equal(none.models, null);
  assert.deepEqual(none.modes, []);
  assert.equal(parseCapabilities({ configOptions: [{ ...modelOption, options: 'broken' }] }), null);
  const many = parseCapabilities({ configOptions: [{ ...modelOption, options: Array.from({ length: 150 }, (_, i) => ({ value: `m${i}`, name: `M${i}` })) }] });
  assert.equal(many.models.options.length, 100);
});

test('CN7 the saved model and mode are applied after session/new and recorded by the fixture', { timeout: 20_000 }, async (t) => {
  const root = await scratch(t);
  const log = join(root, 'calls.jsonl');
  const { agent } = await connect(t, {
    TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]), TEST_MODES: JSON.stringify(['default', 'plan', 'bypassPermissions']), TEST_CALL_LOG: log,
  }, { modelId: 'fast', modeId: 'plan' });
  assert.equal(agent.modelApply, 'applied');
  assert.equal(agent.capabilities.models.current, 'fast');
  assert.equal(agent.capabilities.currentMode, 'plan');
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(calls, [{ method: 'session/set_mode', modeId: 'plan' }, { method: 'session/set_config_option', configId: 'model', value: 'fast' }]);
  // A saved mode the adapter does not list is skipped; an unlisted saved model is not sent.
  const log2 = join(root, 'calls2.jsonl');
  const { agent: second } = await connect(t, {
    TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]), TEST_MODES: JSON.stringify(['default']), TEST_CALL_LOG: log2,
  }, { modelId: 'unknown-model', modeId: 'plan' });
  assert.equal(second.modelApply, 'skipped');
  await assert.rejects(readFile(log2, 'utf8'), { code: 'ENOENT' });
});

test('CN8 a refused model apply is recorded, not fatal; setModel validates the id', { timeout: 20_000 }, async (t) => {
  const { agent } = await connect(t, { TEST_CONFIG_OPTIONS: JSON.stringify([modelOption]), TEST_SET_CONFIG_FAIL: '1' }, { modelId: 'fast' });
  assert.equal(agent.modelApply, 'failed');
  assert.equal(agent.capabilities.models.current, 'default');
  await assert.rejects(agent.setModel('nope'), { name: 'Error' });
  const { agent: noModel } = await connect(t, {}, { modelId: 'fast' });
  assert.equal(noModel.capabilities.models, null);
  assert.equal(noModel.modelApply, 'skipped');
  await assert.rejects(noModel.setModel('fast'));
});

test('CN9 the stderr tail is bounded and holds fixture stderr', { timeout: 20_000 }, async (t) => {
  const { agent } = await connect(t, { TEST_STDERR: 'fixture says hello\n' + 'y'.repeat(40_000) });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const tail = agent.stderrTail();
  assert(tail.length <= DIAGNOSTICS_LIMITS.rawTailBytes);
  assert(tail.includes('yyyy'));
  const { agent: small } = await connect(t, { TEST_STDERR: 'fixture says hello' });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.match(small.stderrTail(), /fixture says hello/);
});
