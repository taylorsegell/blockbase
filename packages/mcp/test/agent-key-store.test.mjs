import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, link, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { CREDENTIALS_FILE, createKeyStore, keyStorageFromEnvironment, validateKey } from '../dist/agent-key-store.js';
import { useTempState, useTempStateEnv } from './temp-state.mjs';

// Key store scenarios CR1 to CR8. Every key is `bb-marker-` plus random hex generated here; none is a literal.
after(useTempStateEnv());
const posix = process.platform !== 'win32' && process.getuid?.() !== 0;
const marker = () => `bb-marker-${randomBytes(12).toString('hex')}`;

async function setup(t, options = {}) {
  const root = await useTempState(t);
  assert(root.startsWith(realpathSync(tmpdir())), 'state stays under the temporary directory');
  const stateDir = join(root, 'state');
  return { stateDir, store: createKeyStore({ stateDir, adapterId: 'fixture', keyStorageEnabled: true, ...options }) };
}

test('CR1 save, read, last four, replace and remove; file 0600 in a 0700 directory', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  assert.deepEqual(await store.status(), { state: 'none', present: false });
  const first = marker();
  assert.deepEqual(await store.save(`  ${first}\n`), { ok: true, last4: first.slice(-4) });
  assert.deepEqual(await store.status(), { state: 'saved', last4: first.slice(-4), present: true });
  assert.equal(await store.read(), first);
  assert.equal((await stat(join(stateDir, CREDENTIALS_FILE))).mode & 0o777, 0o600);
  assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(await readFile(join(stateDir, CREDENTIALS_FILE), 'utf8')), { v: 1, keys: { fixture: first } });
  const second = marker();
  await store.save(second);
  assert.equal(await store.read(), second);
  assert.equal((await store.status()).last4, second.slice(-4));
  await store.remove();
  await store.remove();
  assert.deepEqual(await store.status(), { state: 'none', present: false });
  assert.deepEqual(await readdir(stateDir), []);
});

test('CR2 the atomic write leaves no temporary file; a leftover temp file is swept on remove', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  await store.save(marker());
  assert.deepEqual(await readdir(stateDir), [CREDENTIALS_FILE]);
  await writeFile(join(stateDir, `.${CREDENTIALS_FILE}.abcdef.tmp`), 'x');
  await store.remove();
  assert.deepEqual(await readdir(stateDir), []);
});

test('CR3 a loosened mode is refused as insecure_permissions; remove still works', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  const key = marker();
  await store.save(key);
  await chmod(join(stateDir, CREDENTIALS_FILE), 0o644);
  assert.deepEqual(await store.status(), { state: 'unavailable', reason: 'insecure_permissions', present: true });
  assert.equal(await store.read(), undefined);
  await chmod(join(stateDir, CREDENTIALS_FILE), 0o600);
  await chmod(stateDir, 0o777);
  assert.equal((await store.status()).reason, 'insecure_permissions', 'a world-writable directory is refused');
  await chmod(stateDir, 0o700);
  await chmod(join(stateDir, CREDENTIALS_FILE), 0o640);
  await store.remove();
  assert.equal((await store.status()).state, 'none');
});

test('CR4 a symlink in place of the key file is refused and never followed', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const elsewhere = join(stateDir, '..', 'elsewhere.json');
  await writeFile(elsewhere, JSON.stringify({ v: 1, keys: { fixture: marker() } }), { mode: 0o600 });
  await symlink(elsewhere, join(stateDir, CREDENTIALS_FILE));
  assert.equal((await store.status()).reason, 'insecure_permissions');
  assert.equal(await store.read(), undefined);
  const saved = await store.save(marker());
  assert.deepEqual(saved, { ok: false, unavailable: 'insecure_permissions' });
});

test('CR5 a corrupt or unknown-shaped file means no key', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  for (const body of ['not json', '{"v":2,"keys":{}}', '{"v":1,"keys":[]}', '{"v":1,"keys":{"fixture":7}}']) {
    await writeFile(join(stateDir, CREDENTIALS_FILE), body, { mode: 0o600 });
    assert.equal((await store.status()).state, 'none', body);
    assert.equal(await store.read(), undefined);
  }
});

test('CR6 two concurrent saves leave one complete file with one of the keys', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  const [a, b] = [marker(), marker()];
  await Promise.all([store.save(a), store.save(b)]);
  const saved = await store.read();
  assert([a, b].includes(saved));
  assert.deepEqual(await readdir(stateDir), [CREDENTIALS_FILE]);
});

test('CR7 gates: win32, inside a repository, and the shipped default all refuse without touching disk', async (t) => {
  const windows = await setup(t, { platform: 'win32' });
  assert.deepEqual(await windows.store.status(), { state: 'unavailable', reason: 'platform_unsupported', present: false });
  assert.deepEqual(await windows.store.save(marker()), { ok: false, unavailable: 'platform_unsupported' });
  const off = await setup(t, { keyStorageEnabled: undefined });
  assert.deepEqual(await off.store.status(), { state: 'unavailable', reason: 'exposure_unverified', present: false });
  assert.deepEqual(await off.store.save(marker()), { ok: false, unavailable: 'exposure_unverified' });
  const repository = await useTempState(t);
  await mkdir(join(repository, '.git'));
  const inside = createKeyStore({ stateDir: join(repository, 'state'), adapterId: 'fixture', keyStorageEnabled: true });
  assert.equal((await inside.status()).reason, 'inside_repository');
  assert.deepEqual(await inside.save(marker()), { ok: false, unavailable: 'inside_repository' });
  for (const { stateDir } of [windows, off]) await assert.rejects(readdir(stateDir), { code: 'ENOENT' });
  assert.equal(keyStorageFromEnvironment({}), false);
  assert.equal(keyStorageFromEnvironment({ BLOCKBASE_AGENT_KEY_STORAGE: 'true' }), false);
  assert.equal(keyStorageFromEnvironment({ BLOCKBASE_AGENT_KEY_STORAGE: '1' }), true);
});

test('CR8 key validation reasons; rejections never echo the value', async (t) => {
  assert.deepEqual(validateKey('   '), { ok: false, reason: 'empty' });
  assert.deepEqual(validateKey('abc1234'), { ok: false, reason: 'too_short' });
  assert.deepEqual(validateKey('x'.repeat(513)), { ok: false, reason: 'too_long' });
  assert.deepEqual(validateKey('abcd efgh ijkl'), { ok: false, reason: 'invalid_characters' });
  assert.equal(validateKey(`${'x'.repeat(10)}${String.fromCharCode(0)}`).ok, false);
  assert.equal(validateKey('x'.repeat(512)).ok, true);
  const { store } = await setup(t);
  const rejected = await store.save('short');
  assert.deepEqual(rejected, { ok: false, rejected: 'too_short' });
  assert(!JSON.stringify(rejected).includes('"short"'), 'the value is not echoed');
});

test('CR9 an oversize or multiply linked key file is refused as insecure', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  await store.save(marker());
  const file = join(stateDir, CREDENTIALS_FILE);
  await link(file, join(stateDir, 'second-link'));
  assert.equal((await store.status()).reason, 'insecure_permissions', 'nlink > 1');
  await rm(join(stateDir, 'second-link'));
  assert.equal((await store.status()).state, 'saved');
  await writeFile(file, JSON.stringify({ v: 1, keys: { fixture: 'x'.repeat(70 * 1024) } }), { mode: 0o600 });
  assert.equal((await store.status()).reason, 'insecure_permissions', 'over 64 KiB');
  assert.equal(await store.read(), undefined);
});

test('CR10 a dangling symlink counts as present so Remove is offered, and remove clears it', { skip: !posix && 'POSIX modes' }, async (t) => {
  const { stateDir, store } = await setup(t);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await symlink(join(stateDir, 'missing-target'), join(stateDir, CREDENTIALS_FILE));
  assert.equal((await store.status()).present, true);
  await store.remove();
  assert.equal((await store.status()).present, false);
});

test('CR11 a symlinked state directory inside a repository is detected at its real path', { skip: !posix && 'POSIX modes' }, async (t) => {
  const root = await useTempState(t);
  const repository = join(root, 'repository');
  await mkdir(join(repository, '.git'), { recursive: true });
  await mkdir(join(repository, 'state'));
  await symlink(join(repository, 'state'), join(root, 'linked-state'));
  const store = createKeyStore({ stateDir: join(root, 'linked-state'), adapterId: 'fixture', keyStorageEnabled: true });
  assert.equal((await store.status()).reason, 'inside_repository');
});
