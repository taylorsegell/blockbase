import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  UNAVAILABLE_MESSAGE, canSubmit, normalizeDraft, rejectionMessage, remainingCharacters, saveAsPreferenceDraft, usedLabel,
} from '../src/agent/assistant/preference-messages.ts';

// Pure helpers behind the Design preferences view (PM1 to PM7).
const REASONS = ['empty', 'too_long', 'invalid_characters', 'selection_state', 'secret_like', 'limit'];

test('PM1 each rejection reason maps to a distinct plain sentence that never repeats the input', () => {
  const sentences = REASONS.map(rejectionMessage);
  assert.equal(new Set(sentences).size, REASONS.length);
  const generic = rejectionMessage('something_else');
  assert.ok(generic && !sentences.includes(generic));
  assert.equal(rejectionMessage(undefined), generic);
  for (const sentence of [...sentences, generic]) {
    assert.ok(sentence.length > 10);
    assert.match(sentence, /^[A-Z].*\.$/);
    assert.doesNotMatch(sentence, /[{}$<>]|undefined|null/);
  }
  assert.ok(!rejectionMessage('password: hunter2').includes('hunter2'));
});

test('PM2 normalizeDraft trims and collapses whitespace like the host', () => {
  assert.equal(normalizeDraft('  Use\tcalm\n\nspacing\r\n  everywhere.  '), 'Use calm spacing everywhere.');
  assert.equal(normalizeDraft('Use\ttwo\n\nspaces.'), 'Use two spaces.');
  assert.equal(normalizeDraft(' \n\t '), '');
});

test('PM3 remainingCharacters and canSubmit follow the 280-character limit after normalization', () => {
  const exact = 'y'.repeat(280);
  assert.equal(remainingCharacters(''), 280);
  assert.equal(remainingCharacters(exact), 0);
  assert.equal(remainingCharacters(`${exact}y`), -1);
  assert.equal(remainingCharacters(`   ${exact}   `), 0);
  assert.equal(remainingCharacters('abc', 10), 7);
  assert.equal(canSubmit(''), false);
  assert.equal(canSubmit('  \n '), false);
  assert.equal(canSubmit(`${exact}y`), false);
  assert.equal(canSubmit(exact), true);
});

test('PM4 usedLabel names live and restored counts', () => {
  assert.equal(usedLabel(3, false), 'Design preferences used (3)');
  assert.equal(usedLabel(2, true), '2 preferences used (text no longer stored)');
  assert.equal(usedLabel(1, true), '1 preference used (text no longer stored)');
  assert.equal(usedLabel(0, false), '');
  assert.equal(usedLabel(0, true), '');
});

test('PM5 the unavailable message is fixed', () => {
  assert.equal(UNAVAILABLE_MESSAGE, 'Preferences are unavailable');
});

test('PM6 saveAsPreferenceDraft normalizes and keeps at most 280 characters', () => {
  assert.equal(saveAsPreferenceDraft('  Use  calm\nspacing. '), 'Use calm spacing.');
  const long = `${'word '.repeat(80)}end`;
  const draft = saveAsPreferenceDraft(long);
  assert.equal(draft, normalizeDraft(long).slice(0, 280));
  assert.equal(draft.length, 280);
});

test('PM7 the helpers load with no runtime imports and the view renders text only', async () => {
  const helpers = await readFile(new URL('../src/agent/assistant/preference-messages.ts', import.meta.url), 'utf8');
  for (const line of helpers.split('\n').filter((entry) => /^\s*import\b/.test(entry))) {
    assert.match(line, /^\s*import type\b/, `runtime import: ${line}`);
  }
  assert.doesNotMatch(helpers, /\b(?:window|document|localStorage|navigator)\./);
  const view = await readFile(new URL('../src/agent/assistant/PreferencesView.tsx', import.meta.url), 'utf8');
  assert.ok(!view.includes('style='), 'PreferencesView sets an inline style');
  assert.ok(!view.includes('dangerouslySetInnerHTML'), 'PreferencesView sets raw HTML');
  assert.ok(!view.includes('react-markdown'), 'PreferencesView renders markdown');
  assert.ok(!view.includes('fetch(') && !view.includes('Authorization'), 'PreferencesView calls the network itself');
});
