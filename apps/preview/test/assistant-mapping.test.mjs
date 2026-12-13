import assert from 'node:assert/strict';
import test from 'node:test';
import { activityToToolPart, outcomeToStatus, turnQueue, turnsToMessages } from '../src/agent/assistant/turn-messages.ts';

const revision = `sha256:${'b'.repeat(64)}`;

const turn = (patch = {}) => ({ key: 'turn-a', question: 'Find a button', answer: 'Here it is', tools: [], outcome: 'completed', ...patch });

test('M1 each turn maps to a user message then an assistant message with the cumulative answer', () => {
  const messages = turnsToMessages([turn(), turn({ key: 'turn-b', question: 'Second', answer: 'Two' })]);
  assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(messages[0].content, [{ type: 'text', text: 'Find a button' }]);
  assert.deepEqual(messages[1].content, [{ type: 'text', text: 'Here it is' }]);
  assert.deepEqual(messages[3].content, [{ type: 'text', text: 'Two' }]);
  assert.equal(new Set(messages.map((message) => message.id)).size, 4);
});

test('M2 tool events for one toolCallId become one tool-call part, ordered before the text', () => {
  const merged = {
    toolCallId: 'call-1', title: 'get_component', status: 'completed', input: { id: 'cmp_b', revision },
    result: { kind: 'component', match: { componentId: 'cmp_b', revisionId: revision, displayName: 'B' }, category: 'buttons', framework: 'react', current: true },
  };
  const [, assistant] = turnsToMessages([turn({ tools: [merged] })]);
  assert.equal(assistant.content.length, 2);
  const [part, text] = assistant.content;
  assert.equal(part.type, 'tool-call');
  assert.equal(part.toolCallId, 'call-1');
  assert.deepEqual(part.args, merged.input);
  assert.deepEqual(part.result, merged.result);
  assert.equal(text.type, 'text');
});

test('M3 no mapped tool part ever has the toolName web_search', () => {
  const titles = ['search_components', 'get_component', 'get_component_package', 'inspect_project', 'prepare_adaptation', 'unsupported', undefined];
  for (const title of titles) {
    const part = activityToToolPart({ toolCallId: `call-${title}`, ...(title && { title }), status: 'pending' });
    assert.notEqual(part.toolName, 'web_search');
    if (title) assert.equal(part.toolName, title);
  }
  assert.equal(activityToToolPart({ toolCallId: 'x', title: 'search_components', input: { query: 'q' } }).toolName, 'search_components');
});

test('M4 outcomes map to message statuses', () => {
  assert.equal(outcomeToStatus('completed').type, 'complete');
  assert.deepEqual(outcomeToStatus('cancelled'), { type: 'incomplete', reason: 'cancelled' });
  assert.deepEqual(outcomeToStatus('failed'), { type: 'incomplete', reason: 'error' });
  assert.deepEqual(outcomeToStatus('disconnected'), { type: 'incomplete', reason: 'error' });
});

test('M5 a restored turn keeps restored: true and its assistant message is not review-eligible', () => {
  const [user, assistant] = turnsToMessages([turn({ restored: true, tools: [{ toolCallId: 'p', title: 'prepare_adaptation', result: { kind: 'adaptation', bundleId: 'bundle_0123456789abcdef' } }] })]);
  assert.equal(user.metadata.custom.restored, true);
  assert.equal(assistant.metadata.custom.restored, true);
  assert.notEqual(assistant.metadata.custom.reviewable, true);
  assert.equal(assistant.metadata.custom.turnKey, 'turn-a');
});

test('M6 turnQueue delivers in order to early and late consumers and ends after close', async () => {
  const early = turnQueue();
  const received = [];
  const consumer = (async () => { for await (const item of early) received.push(item); })();
  early.push(1);
  early.push(2);
  await new Promise((resolve) => setTimeout(resolve, 0));
  early.push(3);
  early.close();
  early.push(4);
  await consumer;
  assert.deepEqual(received, [1, 2, 3]);

  const late = turnQueue();
  late.push('a');
  late.push('b');
  late.close();
  late.push('c');
  const lateItems = [];
  for await (const item of late) lateItems.push(item);
  assert.deepEqual(lateItems, ['a', 'b']);
});

test('M7 a turn with an empty answer and no tools maps to an assistant message with no text part', () => {
  const [, assistant] = turnsToMessages([turn({ answer: '', outcome: 'failed' })]);
  assert.deepEqual(assistant.content, []);
  assert.equal(assistant.status.type, 'incomplete');
});
