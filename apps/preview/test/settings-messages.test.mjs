import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  CONFIRM, CREDENTIAL_PRIORITY, CREDENTIAL_PRIORITY_NOTES, DIAGNOSTICS_NOTE, INSTRUCTION_LIMIT, MODEL_TEXT, REVIEW_BEFORE_SHARING, SIGN_IN_HINT,
  canSaveInstructions, connectFailureMessage, connectionLabel, connectionReason, instructionCounter, instructionLength, instructionRejection,
  keyStatusText, normalizeInstructionDraft, settingRejection,
} from '../src/agent/assistant/settings-messages.ts';

// Settings view helpers SM1 to SM9.
const OLD_GENERIC = 'Could not reach the agent.';
const sentence = (text) => {
  assert.ok(text.length > 10);
  assert.doesNotMatch(text, /undefined|null|\{|\}/);
};

test('SM1 every host connect code and reason has a distinct message with a next step', () => {
  const pairs = [
    ['adapter_unavailable', 'binary_missing'], ['adapter_unavailable', 'timeout'], ['adapter_unavailable', 'unknown'],
    ['unsupported_capability', 'protocol_mismatch'], ['unsupported_capability', 'unsupported_capability'],
    ['session_limit'], ['host_closing'], ['adapter_disconnected'], ['turn_in_progress'], ['thread_not_found'], ['thread_in_use'],
  ];
  const messages = pairs.map(([code, reason]) => connectFailureMessage(code, reason));
  assert.equal(new Set(messages).size, messages.length);
  for (const message of messages) {
    sentence(message);
    assert.notEqual(message, OLD_GENERIC);
  }
  const fallback = connectFailureMessage('something_new');
  assert(!messages.includes(fallback) && fallback !== OLD_GENERIC);
  assert.equal(connectFailureMessage(undefined), fallback);
  assert.notEqual(connectFailureMessage('adapter_unavailable'), fallback, 'a known code without a reason is still specific');
});

test('SM2 the secret_like rejection points to the key section and says what to change', () => {
  const text = instructionRejection('secret_like');
  assert.match(text, /API key section/);
  assert.match(text, /colon or equals sign/);
  assert.match(text, /File paths are fine/);
  assert(!instructionRejection('secret_like').includes('hunter2'));
});

test('SM3 limits, counter and the shared normalization table match the host', async () => {
  const table = JSON.parse(await readFile(new URL('../../../packages/mcp/test/fixtures/instruction-normalization-cases.json', import.meta.url), 'utf8'));
  for (const { name, input, normalized } of table.cases) assert.equal(normalizeInstructionDraft(input), normalized, name);
  assert.equal(INSTRUCTION_LIMIT, 2000);
  assert.equal(canSaveInstructions('x'.repeat(2000)), true);
  assert.equal(canSaveInstructions('x'.repeat(2001)), false);
  assert.equal(canSaveInstructions(' \n '), false);
  assert.equal(instructionLength('x'.repeat(1990) + '   \n\t  '), 1990);
  assert.deepEqual(instructionCounter('x'.repeat(2001)), { label: '2,001 / 2,000', over: true });
  assert.equal(instructionCounter('ok').over, false);
  const reasons = ['empty', 'too_long', 'secret_like'].map(instructionRejection);
  assert.equal(new Set(reasons).size, 3);
  reasons.forEach(sentence);
});

test('SM4 sign-in text instructs and never offers to run anything', () => {
  assert.match(SIGN_IN_HINT, /terminal/);
  assert.match(SIGN_IN_HINT, /API key/);
  assert.doesNotMatch(SIGN_IN_HINT, /click to log in|Connect agent/i);
});

test('SM5 key status variants, including the exposure messages', () => {
  assert.equal(keyStatusText({ state: 'saved', last4: 'wxyz' }), 'Key saved, ending in wxyz');
  assert.match(keyStatusText({ state: 'none' }), /optional/);
  const reasons = ['platform_unsupported', 'insecure_permissions', 'persistence_off', 'storage_unwritable', 'exposure_unverified', 'exposure_risk', 'inside_repository'];
  const texts = reasons.map((reason) => keyStatusText({ state: 'unavailable', reason }));
  assert.equal(new Set(texts).size, reasons.length);
  assert.match(keyStatusText({ state: 'unavailable', reason: 'exposure_unverified' }), /turned off until/);
  assert.match(keyStatusText({ state: 'unavailable', reason: 'exposure_risk' }), /could read it/);
});

test('SM6 connection labels: Ready only when sign-in was checked', () => {
  assert.equal(connectionLabel({ state: 'unchecked' }), 'Not checked');
  assert.equal(connectionLabel({ state: 'checking' }), 'Checking');
  assert.equal(connectionLabel({ state: 'ready', signInChecked: true }), 'Ready');
  assert.equal(connectionLabel({ state: 'ready', signInChecked: false }), 'Agent started; sign-in not checked');
  assert.equal(connectionLabel({ state: 'ready' }), 'Agent started; sign-in not checked');
  assert.equal(connectionLabel({ state: 'failed' }), 'Failed');
  assert.equal(connectionLabel({ state: 'busy' }), 'Busy');
  const reasons = ['binary_missing', 'timeout', 'protocol_mismatch', 'unsupported_capability', 'session_limit', 'host_closing', 'busy', 'unknown'].map(connectionReason);
  assert.equal(new Set(reasons).size, 8);
});

test('SM7 diagnostics carry the review line and the privacy note', () => {
  assert.equal(REVIEW_BEFORE_SHARING, 'Review before you share this.');
  assert.match(DIAGNOSTICS_NOTE, /conversation or files/);
  assert.match(DIAGNOSTICS_NOTE, /not guaranteed clean/);
});

test('SM8 model scope text, the disabled Default state and the unknown list state', () => {
  assert.match(MODEL_TEXT.scope, /new conversations/);
  assert.match(MODEL_TEXT.scopeLive, /this conversation/);
  assert.match(MODEL_TEXT.noOption, /^Default/);
  assert.match(MODEL_TEXT.unknown, /Test connection/);
  assert.equal(CREDENTIAL_PRIORITY, 'not_verified');
  assert.equal(new Set(Object.values(CREDENTIAL_PRIORITY_NOTES)).size, 3);
  assert.equal(settingRejection('settings_rejected', 'unknown_model'), settingRejection(undefined, 'unknown_model'));
});

test('SM9 reset and remove confirmations are distinct and say what stays', () => {
  assert.notEqual(CONFIRM.removeKey, CONFIRM.resetSettings);
  assert.match(CONFIRM.resetSettings, /saved key, conversations and design preferences stay/);
  assert.match(CONFIRM.removeKey, /sign-in/);
});

test('SM10 permission text names its scope; the adapter starting mode is labeled truthfully; unsaved drafts are named', async () => {
  const { PERMISSION_TEXT, UNSAVED_INSTRUCTIONS, adapterModeLabel } = await import('../src/agent/assistant/settings-messages.ts');
  assert.match(PERMISSION_TEXT, /all your projects/);
  assert.equal(adapterModeLabel('auto'), 'Adapter default (auto)');
  assert.match(UNSAVED_INSTRUCTIONS, /unsaved/);
});

test('SM11 copy feedback strings are short, distinct and clear after a few seconds', async () => {
  const { COPY_FEEDBACK, COPY_FEEDBACK_MS } = await import('../src/agent/assistant/settings-messages.ts');
  assert.equal(COPY_FEEDBACK.copied, 'Copied');
  assert.equal(COPY_FEEDBACK.manual, 'Press Cmd/Ctrl+C to copy');
  assert(COPY_FEEDBACK_MS >= 2000 && COPY_FEEDBACK_MS <= 10000);
});

test('SM12 a rejected key gets its own sentence, never "Saving a key is not available"', async () => {
  const { keySaveFailure } = await import('../src/agent/assistant/settings-messages.ts');
  const texts = ['empty', 'too_short', 'too_long', 'invalid_characters'].map((reason) => keySaveFailure('key_rejected', reason));
  assert.equal(new Set(texts).size, 4);
  for (const text of texts) assert.doesNotMatch(text, /not available|turned off/);
  assert.match(keySaveFailure('key_rejected', 'too_short'), /too short/);
  assert.match(keySaveFailure('key_storage_unavailable', 'exposure_unverified'), /turned off until/);
});
