import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createPreferenceStore, selectPreferences, validatePreferenceText } from '../dist/agent-preferences.js';
import { workspaceId } from '../dist/agent-store.js';
import { isSecretLikeName } from '../dist/secret-like.js';
import { useTempState, useTempStateEnv } from './temp-state.mjs';

after(useTempStateEnv());

// Design preference scenarios P1 to P16. Every secret sample here is synthetic.
const posix = process.platform !== 'win32';
const root = posix && process.getuid?.() === 0;
const ws = workspaceId('/projects/alpha');
const otherWs = workspaceId('/projects/beta');
const file = (stateDir, workspace = ws) => join(stateDir, 'preferences', `${workspace}.json`);

async function storeFor(t, workspace = ws) {
  const stateDir = await useTempState(t);
  return { stateDir, store: createPreferenceStore({ stateDir, workspaceId: workspace }) };
}

function rejects(text, reason) {
  const result = validatePreferenceText(text);
  assert.equal(result.ok, false, `expected a ${reason} rejection`);
  assert.equal(result.reason, reason);
  assert.deepEqual(Object.keys(result).sort(), ['ok', 'reason'], 'a rejection never carries the text');
}

async function listing(directory) {
  try {
    return (await readdir(directory, { recursive: true })).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

test('P1 create, list, update, remove and reset round trip', async (t) => {
  const { store } = await storeFor(t);
  const first = await store.create('Use 8px spacing steps.');
  assert.equal(first.ok, true);
  assert.match(first.item.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(first.item.text, 'Use 8px spacing steps.');
  assert.equal(first.item.createdAt, first.item.updatedAt);
  const second = await store.create('Keep headings in sentence case.');
  assert.deepEqual((await store.list()).map(({ text }) => text).sort(), ['Keep headings in sentence case.', 'Use 8px spacing steps.']);
  const updated = await store.update(first.item.id, 'Use 4px spacing steps.');
  assert.equal(updated.ok, true);
  assert.equal(updated.item.text, 'Use 4px spacing steps.');
  assert.equal(updated.item.createdAt, first.item.createdAt);
  assert.deepEqual(await store.update('00000000-0000-4000-8000-000000000000', 'Anything here.'), { ok: false, reason: 'not_found' });
  assert.deepEqual(await store.remove(second.item.id), { ok: true });
  assert.deepEqual(await store.remove(second.item.id), { ok: false, reason: 'not_found' });
  assert.deepEqual((await store.list()).map(({ text }) => text), ['Use 4px spacing steps.']);
  assert.deepEqual(await store.reset(), { ok: true });
  assert.deepEqual(await store.list(), []);
});

test('P2 notes are scoped by workspace id on the same state directory', async (t) => {
  const { stateDir, store } = await storeFor(t);
  await store.create('Cards use one 8px radius.');
  const other = createPreferenceStore({ stateDir, workspaceId: otherWs });
  assert.deepEqual(await other.list(), []);
  assert.equal((await store.list()).length, 1);
  assert.throws(() => createPreferenceStore({ stateDir, workspaceId: 'not-a-workspace' }), /workspace/i);
  assert.throws(() => createPreferenceStore({ stateDir: 'relative/state', workspaceId: ws }), /absolute/i);
});

test('P3 empty or whitespace text is rejected with empty', () => {
  for (const text of ['', '   ', '\n\t \r\n']) rejects(text, 'empty');
});

test('P4 text over 280 characters after normalization is rejected with too_long', () => {
  const words = 'Prefer calm layouts with generous whitespace and clear hierarchy. ';
  const long = words.repeat(5).slice(0, 281);
  assert.equal(long.trim().length, 281);
  rejects(long, 'too_long');
  // Whitespace runs collapse before measuring, so this is exactly 280 characters after normalization.
  const exact = 'Prefer calm layouts.'.padEnd(280, 'x').replace(/x/g, 'y');
  assert.equal(validatePreferenceText(`  ${exact.slice(0, 100)}\n\n   ${exact.slice(101)}  `).ok, true);
});

test('P5 secret-like assignments and values are rejected on create and update without echoing the text', async (t) => {
  const samples = [
    'api_key=abc123',
    'password: hunter2',
    'Load settings from .env before starting.',
    'sk-SYNTHETICabcdefgh12345678',
    'ghp_SYNTHETIC0123456789abcdef',
    '-----BEGIN PRIVATE KEY----- synthetic',
    'Fetch from https://admin:synthetic99@example.test/api',
    'Pin version 0123456789abcdef0123456789abcdef01234567 here.',
    'my password is hunter2',
    '"password": "x"',
    'api key: x',
    'AIzaSySYNTHETIC0123456789abcdefghijk',
    'sk_live_SYNTHETIC12345',
    'xoxb-SYNTHETIC-1234',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljc2ln',
    'redis://:pw1234@host',
  ];
  for (const text of samples) rejects(text, 'secret_like');
  const { store } = await storeFor(t);
  const created = await store.create(samples[1]);
  assert.deepEqual(created, { ok: false, reason: 'secret_like' });
  assert.deepEqual(await store.list(), []);
  const kept = await store.create('Use the shared spacing scale.');
  const refused = await store.update(kept.item.id, samples[0]);
  assert.deepEqual(refused, { ok: false, reason: 'secret_like' });
  assert.deepEqual((await store.list()).map(({ text }) => text), ['Use the shared spacing scale.']);
});

test('P6 selection-shaped text is rejected with selection_state', () => {
  for (const text of [
    'Use 3f2b8c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f as the default block.',
    `Pin sha256:${'ab'.repeat(32)} for cards.`,
    '/Users/someone/project/src/Card.tsx is the base.',
    'Copy from ~/work/app/theme.css first.',
    'C:\\work\\app\\theme.css holds the colors.',
    'See https://example.test/catalog?block=card&rev=2 for the reference.',
  ]) rejects(text, 'selection_state');
});

test('P7 retrieval is bounded, newest first, deterministic and stops at the first overflow', () => {
  const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  const words = (length, seed) => `Prefer ${seed} layouts with calm spacing and clear type `.repeat(12).slice(0, length);
  const note = (id, length, second) => ({ id, text: words(length, `n${id.slice(-1)}`), createdAt: at(0), updatedAt: at(second) });
  const ids = [1, 2, 3, 4, 5, 6, 7].map((n) => `00000000-0000-4000-8000-00000000000${n}`);

  const big = [0, 1, 2, 3, 4].map((n) => note(ids[n], 280, 10 - n));
  const selected = selectPreferences(big, { maxItems: 5, maxChars: 1200 });
  assert.equal(selected.length, 4);
  assert.equal(selected.reduce((sum, { text }) => sum + text.length, 0), 1120);
  assert.deepEqual(selected.map(({ id }) => id), ids.slice(0, 4));

  // Stop, not skip: a shorter older note is not taken after the first note that does not fit.
  const stop = [note(ids[0], 280, 9), note(ids[1], 280, 8), note(ids[2], 280, 7), note(ids[3], 280, 6), note(ids[4], 250, 5), note(ids[5], 20, 4)];
  assert.deepEqual(selectPreferences(stop, { maxItems: 5, maxChars: 1200 }).map(({ id }) => id), ids.slice(0, 4));

  const small = ids.map((id, n) => note(id, 30, n));
  const five = selectPreferences(small, { maxItems: 5, maxChars: 1200 });
  assert.deepEqual(five.map(({ id }) => id), [ids[6], ids[5], ids[4], ids[3], ids[2]]);

  // Ties on updatedAt break by id ascending.
  const tied = [note(ids[2], 30, 1), note(ids[0], 30, 1), note(ids[1], 30, 1)];
  assert.deepEqual(selectPreferences(tied, { maxItems: 5, maxChars: 1200 }).map(({ id }) => id), [ids[0], ids[1], ids[2]]);
  assert.deepEqual(Object.keys(five[0]).sort(), ['id', 'text']);
});

test('P8 the 51st note is refused with limit and nothing is deleted', async (t) => {
  const { store } = await storeFor(t);
  for (let n = 0; n < 50; n += 1) assert.equal((await store.create(`Design note number ${n} for spacing.`)).ok, true);
  assert.deepEqual(await store.create('One more design note.'), { ok: false, reason: 'limit' });
  assert.equal((await store.list()).length, 50);
});

test('P9 file and directory modes are 0600 and 0700 under a permissive umask', { skip: !posix }, async (t) => {
  const previous = process.umask(0o000);
  t.after(() => process.umask(previous));
  const { stateDir, store } = await storeFor(t);
  await store.create('Use the shared radius token.');
  assert.equal((await stat(join(stateDir, 'preferences'))).mode & 0o777, 0o700);
  assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
  assert.equal((await stat(file(stateDir))).mode & 0o777, 0o600);
});

test('P10 corrupt, oversized or invalid files read as empty, read errors list nothing, and stale notes are not selected', async (t) => {
  const { stateDir, store } = await storeFor(t);
  await mkdir(join(stateDir, 'preferences'), { recursive: true });
  const target = file(stateDir);
  const valid = { id: '00000000-0000-4000-8000-000000000001', text: 'Use calm spacing.', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  for (const body of [
    '{not json',
    JSON.stringify({ v: 1, items: [valid], padding: 'x'.repeat(130 * 1024) }),
    JSON.stringify({ v: 2, items: [valid] }),
    JSON.stringify({ v: 1, items: [{ ...valid, extra: true }] }),
    JSON.stringify({ v: 1, items: [{ ...valid, text: 'y'.repeat(281) }] }),
    JSON.stringify({ v: 1, items: Array.from({ length: 51 }, (_, n) => ({ ...valid, id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` })) }),
  ]) {
    await writeFile(target, body);
    assert.deepEqual(await store.list(), []);
  }
  const created = await store.create('Use the shared spacing scale.');
  assert.equal(created.ok, true);
  const parsed = JSON.parse(await readFile(target, 'utf8'));
  assert.equal(parsed.v, 1);
  assert.deepEqual(parsed.items.map(({ text }) => text), ['Use the shared spacing scale.']);
  assert.deepEqual((await readdir(join(stateDir, 'preferences'))).filter((name) => name.endsWith('.tmp')), []);

  // A hand-edited note that no longer validates stays listed but is never selected.
  const stale = { ...valid, id: '00000000-0000-4000-8000-000000000002', text: 'password: hunter2', updatedAt: '2030-01-01T00:00:00.000Z' };
  await writeFile(target, JSON.stringify({ v: 1, items: [valid, stale] }));
  const items = await store.list();
  assert.equal(items.length, 2);
  assert.deepEqual(selectPreferences(items, { maxItems: 5, maxChars: 1200 }).map(({ id }) => id), [valid.id]);

  // A read error of any kind lists no notes.
  const errorDir = await useTempState(t);
  await mkdir(join(errorDir, 'preferences', `${ws}.json`), { recursive: true });
  assert.deepEqual(await createPreferenceStore({ stateDir: errorDir, workspaceId: ws }).list(), []);
});

test('P11 editing a note updates updatedAt and reorders retrieval, also within one millisecond', async (t) => {
  const { store } = await storeFor(t);
  const older = await store.create('Older note about spacing.');
  const newer = await store.create('Newer note about color.');
  const order = async () => selectPreferences(await store.list(), { maxItems: 5, maxChars: 1200 }).map(({ id }) => id);
  assert.deepEqual(await order(), [newer.item.id, older.item.id]);
  const edited = await store.update(older.item.id, 'Edited note about spacing.');
  assert(edited.item.updatedAt > newer.item.updatedAt);
  assert.deepEqual(await order(), [older.item.id, newer.item.id]);
  // Two writes in a tight loop still get strictly increasing stamps.
  const [a, b] = await Promise.all([store.create('Rapid note one.'), store.create('Rapid note two.')]);
  assert.notEqual(a.item.updatedAt, b.item.updatedAt);
  const third = await store.update(a.item.id, 'Rapid note one, edited.');
  assert.equal((await order())[0], third.item.id);
});

test('P12 isSecretLikeName matches the names the old project-context rule excluded and no ordinary token names', () => {
  for (const name of ['--api-key', 'API_KEY', 'secret.json', 'config/password.txt', 'passwd', 'credentials.json', 'access-key', 'private_key.pem', 'auth_token', 'authtoken', '.env', '.env.local', 'app/.env']) {
    assert.equal(isSecretLikeName(name), true, name);
  }
  for (const name of ['--color-coast', '--color-ridge', '--radius-md', '--spacing-4', '--font-sans', 'src/index.css', 'tokens.css', '--keyline', '--environment-tint', 'src/components']) {
    assert.equal(isSecretLikeName(name), false, name);
  }
  // The rule is non-global, so repeated calls are stateless.
  assert.equal(isSecretLikeName('API_KEY'), true);
  assert.equal(isSecretLikeName('API_KEY'), true);
});

test('P13 concurrent creates lose no note and respect the 50 cap', async (t) => {
  const { store } = await storeFor(t);
  const results = await Promise.all(Array.from({ length: 20 }, (_, n) => store.create(`Concurrent design note ${n}.`)));
  assert(results.every(({ ok }) => ok));
  assert.equal((await store.list()).length, 20);

  const { store: full } = await storeFor(t);
  for (let n = 0; n < 45; n += 1) await full.create(`Existing design note ${n}.`);
  const racing = await Promise.all(Array.from({ length: 10 }, (_, n) => full.create(`Racing design note ${n}.`)));
  assert.equal(racing.filter(({ ok }) => ok).length, 5);
  assert.equal(racing.filter(({ reason }) => reason === 'limit').length, 5);
  assert.equal((await full.list()).length, 50);
});

test('P14 whitespace normalizes, hidden characters are rejected, and the first reason wins', async (t) => {
  const accepted = validatePreferenceText('  Use\tcalm\n\nspacing\r\n  everywhere.  ');
  assert.deepEqual(accepted, { ok: true, text: 'Use calm spacing everywhere.' });
  for (const text of ['Use\u0007 calm spacing.', 'Use\u200Bcalm spacing.', 'Use \u202Ecalm spacing.', 'Use calm\u{E0041} spacing.', 'Use\u2028calm spacing.', 'Use\u00ADcalm.', '\uFEFFUse calm.']) {
    rejects(text, 'invalid_characters');
  }
  rejects(`sha256:${'cd'.repeat(32)}`, 'selection_state');
  rejects(`${'x'.repeat(279)} \u200B`, 'too_long');
  rejects('password: hunter2 at /Users/someone/key', 'selection_state');
  const { store } = await storeFor(t);
  const stored = await store.create('Use\ttwo\n\nspaces.');
  assert.equal(stored.item.text, 'Use two spaces.');
});

test('P15 ordinary design notes are accepted', () => {
  for (const text of [
    'Use #1a73e8 for links and focus rings.',
    'Buttons and/or cards share one 8px radius.',
    'Never use `--color-primary` inline; reference the token.',
    'Prefer 4px spacing steps: 4, 8, 12, 16, 24.',
    'Use AccentButtonPrimaryHoverStateBackgroundColorToken as the exact token name in the theme file.',
    'Style the password field like every other input.',
    'Keep headings in sentence case and avoid trailing punctuation.',
    'Cards use a 1px border at 12% opacity in dark mode and 16% in light mode.',
    'Components live in src/components, not in a nested ui folder.',
    'The password field is 44px tall.',
    'The password is shown as dots until the eye icon is toggled.',
    'Use mask-image for fades.',
    'Prefer a task-based layout for dashboards.',
    'Use a slash ( / ) between breadcrumbs.',
    'Disk-shaped avatars are fine; risk-free defaults; ask-first for destructive actions.',
  ]) {
    const result = validatePreferenceText(text);
    assert.equal(result.ok, true, `rejected an ordinary note (${result.reason})`);
  }
});

test('P16 a fresh state directory is not written by list or status; the first create makes 0700 and 0600 entries', async (t) => {
  const { stateDir, store } = await storeFor(t);
  const before = await listing(stateDir);
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.status(), 'on');
  assert.deepEqual(await listing(stateDir), before);
  const missing = join(stateDir, 'not-yet');
  const lazy = createPreferenceStore({ stateDir: missing, workspaceId: ws });
  assert.equal(await lazy.status(), 'on');
  assert.deepEqual(await lazy.list(), []);
  assert.equal(await listing(missing), null);
  assert.equal((await lazy.create('Use the shared spacing scale.')).ok, true);
  if (posix) {
    assert.equal((await stat(join(missing, 'preferences'))).mode & 0o777, 0o700);
    assert.equal((await stat(file(missing))).mode & 0o777, 0o600);
  }
});

test('P16b an unwritable state directory reports off and a later write failure switches the store off', { skip: !posix || root }, async (t) => {
  const { stateDir, store } = await storeFor(t);
  await store.create('Use the shared spacing scale.');
  // `t.after` hooks run in registration order, so the mode is restored here, before the directory is removed.
  await chmod(join(stateDir, 'preferences'), 0o500);
  try {
    assert.equal(await store.status(), 'off');
    assert.deepEqual(await store.create('Another design note.'), { ok: false, reason: 'off' });
  } finally {
    await chmod(join(stateDir, 'preferences'), 0o700);
  }
});
