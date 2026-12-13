import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createThreadStore, defaultStateDir, resolveStateDir, workspaceId } from '../dist/agent-store.js';
import { useTempState, useTempStateEnv } from './temp-state.mjs';

after(useTempStateEnv());

const posix = process.platform !== 'win32';
const root = posix && process.getuid?.() === 0;
const revision = (digit) => `sha256:${digit.repeat(64)}`;
const ws = workspaceId('/projects/alpha');
const otherWs = workspaceId('/projects/beta');

function turn(overrides = {}) {
  return {
    id: randomUUID(), clientTurnId: `client-${randomUUID()}`, text: 'Find a card', assistantText: 'Here is a card.',
    tools: [], reason: 'completed', ...overrides,
  };
}

async function files(directory) {
  try {
    return (await readdir(directory, { recursive: true })).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const richTurn = () => turn({
  context: {
    view: 'block',
    block: { componentId: 'cmp_fixture_card', revisionId: revision('a') },
    destinationId: 'app', displayName: 'Fixture Card', workspace: 'configured', destinationLabel: 'My app',
    details: { theme: 'blocks-dark', collectionId: 'col_1', preview: 'component' },
    project: {
      framework: { name: 'react', version: '^19.0.0', source: 'package.json' },
      conventions: { filenameCase: 'kebab', componentDirectory: 'src/components', importAlias: '@/', sources: ['package.json'] },
      tokens: [{ name: '--color-coast', value: '#2868ac', source: 'src/index.css', line: 2 }],
    },
  },
  tools: [
    {
      toolCallId: 'search-1', title: 'search_components', status: 'completed', input: { query: 'card' },
      result: { kind: 'search', matches: [{ componentId: 'cmp_fixture_card', revisionId: revision('a'), displayName: 'Fixture Card' }], total: 1 },
    },
    {
      toolCallId: 'inspect-1', title: 'get_component', status: 'completed', input: { id: 'cmp_fixture_card', revision: revision('a') },
      result: { kind: 'component', match: { componentId: 'cmp_fixture_card', revisionId: revision('a'), displayName: 'Fixture Card' }, category: 'cards', framework: 'react', current: true },
    },
    { toolCallId: 'proposal', title: 'prepare_adaptation', status: 'completed', result: { kind: 'adaptation', bundleId: 'bundle_0123456789abcdef' } },
  ],
  preferenceCount: 2,
});

test('S1 create, append a turn, read back: equal', async (t) => {
  const store = createThreadStore({ stateDir: await useTempState(t), workspaceId: ws });
  const id = randomUUID();
  const created = await store.create({ id, adapterId: 'fixture', title: 'Find a card' });
  assert.equal(created.ok, true);
  const first = turn();
  assert.deepEqual(await store.appendTurn(id, first), { ok: true });
  const thread = await store.read(id);
  assert.equal(thread.v, 1);
  assert.equal(thread.id, id);
  assert.equal(thread.workspaceId, ws);
  assert.equal(thread.adapterId, 'fixture');
  assert.equal(thread.title, 'Find a card');
  assert.deepEqual(thread.turns, [first]);
});

test('S1b the first append creates the thread lazily with a title from the first user text', async (t) => {
  const store = createThreadStore({ stateDir: await useTempState(t), workspaceId: ws });
  const id = randomUUID();
  assert.deepEqual(await store.appendTurn(id, turn()), { ok: false, reason: 'not_found' });
  const first = turn({ text: 'x'.repeat(200) });
  assert.deepEqual(await store.appendTurn(id, first, { adapterId: 'fixture' }), { ok: true });
  const thread = await store.read(id);
  assert.equal(thread.title, 'x'.repeat(80));
  assert.deepEqual(thread.turns, [first]);
});

test('S2 list returns this workspace only, newest updatedAt first', async (t) => {
  const stateDir = await useTempState(t);
  const store = createThreadStore({ stateDir, workspaceId: ws });
  const other = createThreadStore({ stateDir, workspaceId: otherWs });
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  await store.appendTurn(a, turn({ text: 'first' }), { adapterId: 'fixture' });
  await store.appendTurn(b, turn({ text: 'second' }), { adapterId: 'fixture' });
  await other.appendTurn(c, turn({ text: 'foreign' }), { adapterId: 'fixture' });
  await store.appendTurn(a, turn({ text: 'again' }));
  const listed = await store.list();
  assert.deepEqual(listed.map(({ id }) => id), [a, b]);
  assert.deepEqual(Object.keys(listed[0]).sort(), ['createdAt', 'id', 'title', 'turnCount', 'updatedAt']);
  assert.equal(listed[0].turnCount, 2);
  assert.equal(listed[0].title, 'first');
  assert.deepEqual((await other.list()).map(({ id }) => id), [c]);
});

test('S3 a store for a different workspace cannot read, list or delete the thread', async (t) => {
  const stateDir = await useTempState(t);
  const owner = createThreadStore({ stateDir, workspaceId: ws });
  const intruder = createThreadStore({ stateDir, workspaceId: otherWs });
  const id = randomUUID();
  await owner.appendTurn(id, turn(), { adapterId: 'fixture' });
  assert.equal(await intruder.read(id), null);
  assert.equal(await intruder.has(id), false);
  assert.deepEqual(await intruder.list(), []);
  assert.equal(await intruder.delete(id), false);
  assert.equal((await owner.read(id)).id, id);
});

test('S4 delete removes the file and a later list and read do not return it', async (t) => {
  const stateDir = await useTempState(t);
  const store = createThreadStore({ stateDir, workspaceId: ws });
  const id = randomUUID();
  await store.appendTurn(id, turn(), { adapterId: 'fixture' });
  assert.equal(await store.delete(id), true);
  assert.equal(await store.read(id), null);
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await files(join(stateDir, 'threads', ws)), []);
  assert.equal(await store.delete(id), false);
});

test('S5 thread ids with separators or dot segments are rejected before touching the filesystem', async (t) => {
  const stateDir = await useTempState(t);
  const store = createThreadStore({ stateDir, workspaceId: ws });
  for (const id of ['../escape', '..', 'a/b', 'a\\b', `${randomUUID()}/../x`, '', 'not-a-uuid']) {
    assert.equal(await store.read(id), null, id);
    assert.equal(await store.has(id), false, id);
    assert.equal(await store.delete(id), false, id);
    assert.deepEqual(await store.appendTurn(id, turn(), { adapterId: 'fixture' }), { ok: false, reason: 'invalid_id' }, id);
    assert.deepEqual(await store.create({ id, adapterId: 'fixture' }), { ok: false, reason: 'invalid_id' }, id);
  }
  assert.deepEqual(await files(stateDir), []);
  assert.throws(() => createThreadStore({ stateDir, workspaceId: '../x' }));
});

test('S6 a corrupt file is skipped by list and does not break other threads', async (t) => {
  const stateDir = await useTempState(t);
  const store = createThreadStore({ stateDir, workspaceId: ws });
  const good = randomUUID();
  const bad = randomUUID();
  await store.appendTurn(good, turn(), { adapterId: 'fixture' });
  await writeFile(join(stateDir, 'threads', ws, `${bad}.json`), '{ not json');
  await writeFile(join(stateDir, 'threads', ws, 'notes.txt'), 'ignored');
  assert.deepEqual((await store.list()).map(({ id }) => id), [good]);
  assert.equal(await store.read(bad), null);
  assert.equal((await store.read(good)).id, good);
});

test('S7 files are 0600 and directories 0700 under a permissive umask', { skip: !posix && 'POSIX file modes only' }, async (t) => {
  const stateDir = join(await useTempState(t), 'nested', 'state');
  const previous = process.umask(0);
  try {
    const store = createThreadStore({ stateDir, workspaceId: ws });
    const id = randomUUID();
    await store.appendTurn(id, turn(), { adapterId: 'fixture' });
    const mode = async (path) => (await stat(path)).mode & 0o777;
    assert.equal(await mode(stateDir), 0o700);
    assert.equal(await mode(join(stateDir, 'threads')), 0o700);
    assert.equal(await mode(join(stateDir, 'threads', ws)), 0o700);
    assert.equal(await mode(join(stateDir, 'threads', ws, `${id}.json`)), 0o600);
  } finally {
    process.umask(previous);
  }
});

test('S8 caps: 100 threads, 200 turns, 1 MiB; nothing deleted silently', async (t) => {
  const stateDir = await useTempState(t);
  const store = createThreadStore({ stateDir, workspaceId: ws });
  const ids = [];
  for (let index = 0; index < 100; index += 1) {
    const id = randomUUID();
    ids.push(id);
    assert.equal((await store.create({ id, adapterId: 'fixture', title: `t${index}` })).ok, true);
  }
  assert.equal(await store.status(), 'full');
  const extra = randomUUID();
  assert.deepEqual(await store.create({ id: extra, adapterId: 'fixture' }), { ok: false, reason: 'full' });
  assert.deepEqual(await store.appendTurn(extra, turn(), { adapterId: 'fixture' }), { ok: false, reason: 'full' });
  assert.equal((await files(join(stateDir, 'threads', ws))).length, 100);
  assert.equal(await store.read(extra), null);

  const turnsDir = await useTempState(t);
  const turns = createThreadStore({ stateDir: turnsDir, workspaceId: ws });
  const id = randomUUID();
  for (let index = 0; index < 200; index += 1) {
    assert.deepEqual(await turns.appendTurn(id, turn({ text: `turn ${index}` }), { adapterId: 'fixture' }), { ok: true });
  }
  assert.deepEqual(await turns.appendTurn(id, turn({ text: 'one too many' })), { ok: false, reason: 'full' });
  const kept = await turns.read(id);
  assert.equal(kept.turns.length, 200);
  assert.equal(kept.turns[0].text, 'turn 0');
  assert.equal(await turns.status(), 'full');

  const bytesDir = await useTempState(t);
  const bytes = createThreadStore({ stateDir: bytesDir, workspaceId: ws });
  const big = randomUUID();
  assert.deepEqual(await bytes.appendTurn(big, turn(), { adapterId: 'fixture' }), { ok: true });
  const before = await readFile(join(bytesDir, 'threads', ws, `${big}.json`), 'utf8');
  assert.deepEqual(await bytes.appendTurn(big, turn({ assistantText: 'y'.repeat(1024 * 1024) })), { ok: false, reason: 'full' });
  assert.equal(await readFile(join(bytesDir, 'threads', ws, `${big}.json`), 'utf8'), before);
  assert.equal((await bytes.read(big)).turns.length, 1);
  assert.deepEqual((await readdir(join(bytesDir, 'threads', ws))).sort(), [`${big}.json`]);
  for (const kept of ids) assert.notEqual(await store.read(kept), null);
});

test('S9 an unwritable state directory yields a store in off state', { skip: (!posix || root) && 'needs POSIX permissions as a non-root user' }, async (t) => {
  const parent = await useTempState(t);
  const locked = join(parent, 'locked');
  await mkdir(locked);
  await chmod(locked, 0o500);
  // `t.after` hooks run in registration order, after the temp-dir removal, so restore modes here.
  try {
    const store = createThreadStore({ stateDir: join(locked, 'state'), workspaceId: ws });
    assert.equal(await store.status(), 'off');
    assert.deepEqual(await store.list(), []);
    const id = randomUUID();
    assert.deepEqual(await store.appendTurn(id, turn(), { adapterId: 'fixture' }), { ok: false, reason: 'off' });
    assert.equal(await store.status(), 'off');
    assert.deepEqual(await readdir(locked), []);

    // A write failure after a writable check also switches the store off and never throws.
    const writable = join(parent, 'writable');
    const failing = createThreadStore({ stateDir: writable, workspaceId: ws });
    await failing.appendTurn(randomUUID(), turn(), { adapterId: 'fixture' });
    await chmod(join(writable, 'threads', ws), 0o500);
    try {
      assert.deepEqual(await failing.appendTurn(randomUUID(), turn(), { adapterId: 'fixture' }), { ok: false, reason: 'off' });
      assert.equal(await failing.status(), 'off');
    } finally {
      await chmod(join(writable, 'threads', ws), 0o700);
    }
  } finally {
    await chmod(locked, 0o700);
  }
});

test('S10 default state directories sit outside the catalog root and honor the override', () => {
  const home = '/Users/someone';
  const catalogRoot = join(home, '.blocks');
  const inside = (path, parent) => path === parent || path.startsWith(parent + '/') || path.startsWith(parent + '\\');
  const mac = defaultStateDir({ env: {}, platform: 'darwin', home });
  assert.equal(mac, '/Users/someone/Library/Application Support/Blockbase/state');
  assert.equal(defaultStateDir({ env: {}, platform: 'linux', home: '/home/someone' }), '/home/someone/.local/state/blockbase');
  assert.equal(defaultStateDir({ env: { XDG_STATE_HOME: '/xdg/state' }, platform: 'linux', home: '/home/someone' }), '/xdg/state/blockbase');
  assert.equal(defaultStateDir({ env: { XDG_STATE_HOME: 'relative' }, platform: 'linux', home: '/home/someone' }), '/home/someone/.local/state/blockbase');
  assert.equal(defaultStateDir({ env: {}, platform: 'freebsd', home: '/home/someone' }), '/home/someone/.local/state/blockbase');
  assert.equal(defaultStateDir({ env: { LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local' }, platform: 'win32', home: 'C:\\Users\\someone' }),
    'C:\\Users\\someone\\AppData\\Local\\Blockbase\\state');
  assert.equal(defaultStateDir({ env: {}, platform: 'win32', home: 'C:\\Users\\someone' }), 'C:\\Users\\someone\\AppData\\Local\\Blockbase\\state');
  for (const path of [mac, defaultStateDir({ env: {}, platform: 'linux', home })]) {
    assert(!inside(path, catalogRoot), path);
    assert(!inside(path, process.cwd()), path);
  }
  assert.equal(defaultStateDir({ env: { BLOCKBASE_STATE_DIR: '/tmp/override' }, platform: 'darwin', home }), '/tmp/override');
  assert.deepEqual(resolveStateDir({ env: { BLOCKBASE_STATE_DIR: '/tmp/override' }, platform: 'darwin', home }), { path: '/tmp/override', source: 'env' });
  assert.deepEqual(resolveStateDir({ stateDir: '/tmp/explicit', env: { BLOCKBASE_STATE_DIR: '/tmp/override' }, platform: 'darwin', home }), { path: '/tmp/explicit', source: 'option' });
  assert.deepEqual(resolveStateDir({ env: {}, platform: 'darwin', home }), { path: mac, source: 'default' });
});

test('S11 tool events for one toolCallId are stored as one merged entry', async (t) => {
  const { mergeToolActivity } = await import('../dist/agent-store.js');
  let tools = [];
  tools = mergeToolActivity(tools, { toolCallId: 'search-1', title: 'search_components', status: 'in_progress', input: { query: 'card' } });
  tools = mergeToolActivity(tools, { toolCallId: 'search-1', status: 'running' });
  tools = mergeToolActivity(tools, { toolCallId: 'other', title: 'get_component', input: { id: 'cmp_x' } });
  tools = mergeToolActivity(tools, { toolCallId: 'search-1', status: 'completed', result: { kind: 'search', matches: [], total: 0 } });
  assert.deepEqual(tools, [
    { toolCallId: 'search-1', title: 'search_components', status: 'completed', input: { query: 'card' }, result: { kind: 'search', matches: [], total: 0 } },
    { toolCallId: 'other', title: 'get_component', input: { id: 'cmp_x' } },
  ]);
  const store = createThreadStore({ stateDir: await useTempState(t), workspaceId: ws });
  const id = randomUUID();
  await store.appendTurn(id, turn({ tools }), { adapterId: 'fixture' });
  assert.deepEqual((await store.read(id)).turns[0].tools, tools);
});

test('S12 a block-view context with displayName, destinationLabel and project passes read validation; a turn with no context passes; an unknown key is treated as corrupt', async (t) => {
  const stateDir = await useTempState(t);
  const store = createThreadStore({ stateDir, workspaceId: ws });
  const id = randomUUID();
  const rich = richTurn();
  const catalogTurn = turn({ context: { view: 'catalog', details: { theme: 'blocks-light' }, workspace: 'configured' } });
  const bare = turn();
  await store.appendTurn(id, rich, { adapterId: 'fixture' });
  await store.appendTurn(id, catalogTurn);
  await store.appendTurn(id, bare);
  const thread = await store.read(id);
  assert.deepEqual(thread.turns, [rich, catalogTurn, bare]);
  assert(!('context' in thread.turns[2]));

  const file = join(stateDir, 'threads', ws, `${id}.json`);
  const valid = JSON.parse(await readFile(file, 'utf8'));
  const mutations = {
    'unknown key in context': (r) => { r.turns[0].context.extra = 1; },
    'unknown key in project': (r) => { r.turns[0].context.project.extra = 1; },
    'unknown key in a tool entry': (r) => { r.turns[0].tools[0].extra = 1; },
    'unknown key at the top level': (r) => { r.extra = 1; },
    'unknown key in a turn': (r) => { r.turns[0].note = 'text'; },
    'malformed revisionId': (r) => { r.turns[0].context.block.revisionId = 'sha256:xyz'; },
    'too many tokens': (r) => { r.turns[0].context.project.tokens = Array.from({ length: 21 }, (_, line) => ({ name: '--x', value: '1px', source: 'a.css', line: line + 1 })); },
    'wrong workspace id': (r) => { r.workspaceId = otherWs; },
    'preferenceCount out of range': (r) => { r.turns[0].preferenceCount = 6; },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const record = structuredClone(valid);
    mutate(record);
    await writeFile(file, JSON.stringify(record));
    assert.equal(await store.read(id), null, name);
    assert.deepEqual(await store.list(), [], name);
  }
  await writeFile(file, JSON.stringify(valid));
  assert.equal((await store.read(id)).turns.length, 3);
});

test('S13 the suites use the env override, and a store on a missing directory creates nothing before its first write', async (t) => {
  const override = process.env.BLOCKBASE_STATE_DIR;
  assert(override, 'BLOCKBASE_STATE_DIR must be set by the temp-state preamble');
  const resolved = defaultStateDir({ env: process.env, platform: process.platform, home: homedir() });
  assert.equal(resolved, override);
  assert.match(resolved, /blockbase-state-/);

  const parent = await useTempState(t);
  const stateDir = join(parent, 'missing', 'state');
  const store = createThreadStore({ stateDir, workspaceId: ws });
  assert.equal(await store.status(), 'on');
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.read(randomUUID()), null);
  assert.equal(await store.has(randomUUID()), false);
  assert.equal(await store.delete(randomUUID()), false);
  assert.deepEqual(await files(parent), []);
});

test('workspaceId is a stable 32-character sha256 prefix', () => {
  assert.match(ws, /^[a-f0-9]{32}$/);
  assert.equal(workspaceId('/projects/alpha'), ws);
  assert.notEqual(ws, otherWs);
});
