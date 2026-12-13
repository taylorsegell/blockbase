import assert from 'node:assert/strict';
import test from 'node:test';
import { canReviewTurn, persistenceNotice, referenceMarker, restoreTurns } from '../src/agent/thread-restore.ts';

const revision = (digit) => `sha256:${digit.repeat(64)}`;

function storedThread(turns) {
  return {
    v: 1, id: '6f1c2a7e-8a0b-4c55-9d1e-2b3c4d5e6f70', adapterId: 'fixture',
    createdAt: '2026-12-13T10:00:00.000Z', updatedAt: '2026-12-13T10:05:00.000Z', title: 'First question', turns,
  };
}

const searchTool = {
  toolCallId: 'call-1', title: 'search_components', status: 'completed', input: { query: 'button' },
  result: { kind: 'search', total: 1, matches: [{ componentId: 'cmp_a', revisionId: revision('a'), displayName: 'A' }] },
};
const adaptationTool = {
  toolCallId: 'call-2', title: 'prepare_adaptation', status: 'completed', result: { kind: 'adaptation', bundleId: 'bundle_0123456789abcdef' },
};

const turns = [
  {
    id: 'turn-1', clientTurnId: 'client-1', text: 'First question', assistantText: 'First answer', tools: [searchTool], reason: 'completed',
    context: { view: 'block', block: { componentId: 'cmp_a', revisionId: revision('a') }, displayName: 'A' },
  },
  { id: 'turn-2', clientTurnId: 'client-2', text: 'Second question', assistantText: 'Partial', tools: [], reason: 'cancelled' },
  { id: 'turn-3', clientTurnId: 'client-3', text: 'Adapt it', assistantText: 'Ready', tools: [adaptationTool], reason: 'completed' },
];

test('R1 a stored thread maps to panel turns in order with text, answer, tools and outcome', () => {
  const restored = restoreTurns(storedThread(turns), []);
  assert.equal(restored.length, 3);
  assert.deepEqual(restored.map((turn) => turn.question), ['First question', 'Second question', 'Adapt it']);
  assert.deepEqual(restored.map((turn) => turn.answer), ['First answer', 'Partial', 'Ready']);
  assert.deepEqual(restored.map((turn) => turn.outcome), ['completed', 'cancelled', 'completed']);
  assert.deepEqual(restored[0].tools, [searchTool]);
  assert.deepEqual(restored[0].context, turns[0].context);
  assert.equal(new Set(restored.map((turn) => turn.key)).size, 3);
});

test('R2 restored turns carry restored: true and canReviewTurn returns false for them', () => {
  const restored = restoreTurns(storedThread(turns), []);
  for (const turn of restored) {
    assert.equal(turn.restored, true);
    assert.equal(canReviewTurn(turn), false);
  }
  assert.equal(restored[2].tools.at(-1).result.kind, 'adaptation');
  assert.equal(canReviewTurn({ key: 'live', question: 'q', answer: 'a', tools: [adaptationTool], outcome: 'completed' }), true);
});

test('R3 referenceMarker returns a marker for stale and unavailable and none for current', () => {
  const base = { componentId: 'cmp_a', revisionId: revision('a') };
  assert.equal(referenceMarker({ ...base, status: 'current' }), undefined);
  const stale = referenceMarker({ ...base, status: 'stale' });
  const unavailable = referenceMarker({ ...base, status: 'unavailable' });
  assert.equal(typeof stale, 'string');
  assert.equal(typeof unavailable, 'string');
  assert.ok(stale.length > 0 && unavailable.length > 0);
  assert.notEqual(stale, unavailable);
});

test('R4 a thread with zero turns maps to an empty list', () => {
  assert.deepEqual(restoreTurns(storedThread([]), []), []);
});

test('R5 a stored turn with preferenceCount maps without error and keeps the count', () => {
  const [turn] = restoreTurns(storedThread([{ ...turns[0], preferenceCount: 3 }]), []);
  assert.equal(turn.preferenceCount, 3);
});

test('R6 persistenceNotice maps off and full to a user-facing line and on to none', () => {
  const off = persistenceNotice('off');
  const full = persistenceNotice('full');
  assert.equal(persistenceNotice('on'), undefined);
  assert.equal(off, 'Conversations are not being saved, so this thread will not return after a restart.');
  assert.equal(full, 'Saving has stopped because a storage limit was reached. New messages will not return after a restart.');
  assert.notEqual(off, full);
  for (const line of [off, full]) assert.doesNotMatch(line, /\n/);
});
