import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createSettingsStore, INSTRUCTION_LIMIT, normalizeInstructionText, validateInstructionText } from '../dist/agent-settings.js';
import { validatePreferenceText } from '../dist/agent-preferences.js';
import { looksSecretLikeValue } from '../dist/secret-like.js';
import { workspaceId } from '../dist/agent-store.js';
import { useTempState, useTempStateEnv } from './temp-state.mjs';

after(useTempStateEnv());

// Settings and instructions store scenarios ST1 to ST9. Every secret-shaped sample is synthetic.
const posix = process.platform !== 'win32';
const ws = workspaceId('/projects/alpha');
const cases = JSON.parse(await readFile(new URL('./fixtures/instruction-normalization-cases.json', import.meta.url), 'utf8')).cases;

async function storeFor(t) {
  const stateDir = await useTempState(t);
  return { stateDir, store: createSettingsStore({ stateDir, workspaceId: ws }) };
}

async function listing(directory) {
  try {
    return (await readdir(directory, { recursive: true })).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const rejects = (text, reason) => assert.deepEqual(validateInstructionText(text), { ok: false, reason }, `expected ${reason}`);
const accepts = (text) => assert.equal(validateInstructionText(text).ok, true, `expected acceptance of ${JSON.stringify(text.slice(0, 60))}`);

test('ST1 a fresh state directory reads defaults and nothing is created', async (t) => {
  const { stateDir, store } = await storeFor(t);
  assert.deepEqual(await store.read('claude'), {});
  assert.equal(await store.readInstructions(), null);
  assert.equal(await store.status(), 'on');
  assert.equal(await listing(stateDir).then((entries) => entries.length), 0);
});

test('ST2 model and mode round trip per adapter, and null clears', async (t) => {
  const { stateDir, store } = await storeFor(t);
  assert.deepEqual(await store.update('claude', { model: 'sonnet', mode: 'plan' }), { ok: true, settings: { model: 'sonnet', mode: 'plan' } });
  await store.update('other', { model: 'x' });
  assert.deepEqual(await store.read('claude'), { model: 'sonnet', mode: 'plan' });
  assert.deepEqual(await store.read('other'), { model: 'x' });
  await store.update('claude', { model: null });
  assert.deepEqual(await store.read('claude'), { mode: 'plan' });
  if (posix) {
    assert.equal((await stat(join(stateDir, 'settings.json'))).mode & 0o777, 0o600);
    assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
  }
});

test('ST3 instructions keep line breaks, blank lines, indentation and tabs; CRLF is stored as LF', async (t) => {
  const { store } = await storeFor(t);
  const text = 'Project rules:\r\n\r\n  - Use `apps/preview/src` for UI.\r\n\t- Keep tests beside code.';
  const saved = await store.saveInstructions(text);
  assert.deepEqual(saved, { ok: true, text: 'Project rules:\n\n  - Use `apps/preview/src` for UI.\n\t- Keep tests beside code.' });
  assert.equal(await store.readInstructions(), saved.text);
  assert.deepEqual(await store.clearInstructions(), { ok: true });
  assert.equal(await store.readInstructions(), null);
});

test('ST4 limits, rejection reasons and path tolerance', () => {
  accepts('x'.repeat(INSTRUCTION_LIMIT));
  rejects('x'.repeat(INSTRUCTION_LIMIT + 1), 'too_long');
  accepts('x'.repeat(1990) + ' \n\t   \n          ');
  rejects('  \n\t ', 'empty');
  rejects(String.fromCharCode(0x200b, 0), 'empty');
  assert.deepEqual(validateInstructionText('a\u0000b'), { ok: true, text: 'ab' });
  // Accepted paths in every usual form.
  const owner = '/Users/databased/Developer/04-Design/blocks/blockbase/apps/preview';
  for (const text of [
    owner, `Read \`${owner}\` first.`, `Start (${owner}) here.`, `${owner}, then the tests.`,
    'Edit ~/Developer/blocks/packages/mcp/src/agent-host.ts carefully.',
    'apps/preview/src/agent/assistant/settings-view-v2-extra-long-name-here.css',
    'See src/components/ui/some-very-long-component-name-with-v2.tsx:120 for the pattern.',
  ]) accepts(text);
  // The default call (notes, project context) still rejects the relative path.
  assert.equal(looksSecretLikeValue('apps/preview/src/agent/assistant/settings-view-v2-extra-long-name-here.css'), true);
  // Still rejected.
  rejects('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'secret_like');
  rejects('a-very-long-hyphenated-name-with-digit-2-and-more-words', 'secret_like');
  rejects('/tmp/sk-SYNTHETICabcdefgh12345678', 'secret_like');
  rejects('api_key=abc123', 'secret_like');
  // Pinned known miss (R7): a generic token as the last segment of a path-shaped token passes.
  accepts('/tmp/wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
  // Pinned accepted false positives (R7).
  rejects('Secrets: never print them', 'secret_like');
  rejects('Never log the API key: read it from the environment', 'secret_like');
});

test('ST5 the shared normalization table matches the host', () => {
  for (const { name, input, normalized } of cases) assert.equal(normalizeInstructionText(input), normalized, name);
  assert.equal(normalizeInstructionText('ok 👍').length, 5);
});

test('ST6 strict schemas: unknown keys, invalid modes and oversize files read as defaults', async (t) => {
  const { stateDir, store } = await storeFor(t);
  await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ v: 1, adapters: { claude: { model: 'x', extra: 1 } } }));
  assert.deepEqual(await store.read('claude'), {});
  await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ v: 1, adapters: { claude: { mode: 'bypassPermissions' } } }));
  assert.deepEqual(await store.read('claude'), {});
  await writeFile(join(stateDir, 'settings.json'), JSON.stringify({ v: 1, adapters: { claude: { model: 'x'.repeat(20_000) } } }));
  assert.deepEqual(await store.read('claude'), {});
  await mkdir(join(stateDir, 'instructions'));
  await writeFile(join(stateDir, 'instructions', `${ws}.json`), JSON.stringify({ v: 1, text: 'password: hunter2', updatedAt: new Date().toISOString() }));
  assert.equal(await store.readInstructions(), null, 'stored text that no longer validates reads as none');
});

test('ST7 reset clears model, mode and instructions and touches no other file', async (t) => {
  const { stateDir, store } = await storeFor(t);
  await store.update('claude', { model: 'sonnet', mode: 'plan' });
  await store.update('other', { model: 'x' });
  await store.saveInstructions('Keep it short.');
  await mkdir(join(stateDir, 'preferences'));
  await writeFile(join(stateDir, 'preferences', 'keep.json'), '{}');
  assert.deepEqual(await store.reset('claude'), { ok: true });
  assert.deepEqual(await store.read('claude'), {});
  assert.deepEqual(await store.read('other'), { model: 'x' });
  assert.equal(await store.readInstructions(), null);
  assert.equal(await readFile(join(stateDir, 'preferences', 'keep.json'), 'utf8'), '{}');
});

test('ST8 an unwritable state directory reports off and refuses writes', { skip: (!posix || process.getuid?.() === 0) && 'needs POSIX permissions as a non-root user' }, async (t) => {
  const { stateDir, store } = await storeFor(t);
  await chmod(stateDir, 0o500);
  t.after(() => chmod(stateDir, 0o700).catch(() => undefined));
  assert.equal(await store.status(), 'off');
  assert.deepEqual(await store.update('claude', { model: 'x' }), { ok: false, reason: 'off' });
  assert.deepEqual(await store.saveInstructions('Keep it short.'), { ok: false, reason: 'off' });
});

test('ST9 preference note rules are unchanged', () => {
  assert.deepEqual(validatePreferenceText('one\n\ntwo'), { ok: true, text: 'one two' });
  assert.deepEqual(validatePreferenceText('/Users/someone/project'), { ok: false, reason: 'selection_state' });
  assert.deepEqual(validatePreferenceText('a\u0007b'), { ok: false, reason: 'invalid_characters' });
  assert.deepEqual(validatePreferenceText('a'.repeat(281)), { ok: false, reason: 'too_long' });
});
