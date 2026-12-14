import assert from 'node:assert/strict';
import test from 'node:test';
import { copyText } from '../src/agent/assistant/copy-text.ts';

// The diagnostics Copy decision (CT1 to CT4), with injected effects and no DOM.
const effects = (overrides = {}) => {
  const calls = [];
  return {
    calls,
    value: {
      clipboard: async (text) => { calls.push(['clipboard', text]); },
      execCopy: (text) => { calls.push(['exec', text]); return true; },
      selectForManualCopy: (text) => { calls.push(['select', text]); },
      ...overrides,
    },
  };
};

test('CT1 the async clipboard succeeds', async () => {
  const { calls, value } = effects();
  assert.equal(await copyText('block', value), 'copied');
  assert.deepEqual(calls, [['clipboard', 'block']]);
});

test('CT2 the clipboard rejects (cross-origin iframe), and the selection fallback copies', async () => {
  const { calls, value } = effects({ clipboard: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); } });
  const exec = value.execCopy;
  value.execCopy = (text) => { calls.push(['exec', text]); return true; };
  assert.equal(await copyText('block', value), 'copied');
  assert.deepEqual(calls, [['exec', 'block']]);
  assert.equal(typeof exec, 'function');
});

test('CT3 both fail: the text is selected and the manual hint is returned, never a rejection', async () => {
  const { calls, value } = effects({ clipboard: async () => { throw new Error('denied'); }, execCopy: () => false });
  value.selectForManualCopy = (text) => { calls.push(['select', text]); };
  assert.equal(await copyText('block', value), 'manual');
  assert.deepEqual(calls, [['select', 'block']]);
});

test('CT4 no clipboard API and a throwing execCommand still end in the manual hint', async () => {
  const { value } = effects({ clipboard: undefined, execCopy: () => { throw new Error('unsupported'); }, selectForManualCopy: () => { throw new Error('gone'); } });
  assert.equal(await copyText('block', value), 'manual');
});

test('CT5 a clipboard call that never settles times out and the fallback still runs', async () => {
  const { calls, value } = effects({ clipboard: () => new Promise(() => {}) });
  value.execCopy = (text) => { calls.push(['exec', text]); return true; };
  const started = Date.now();
  assert.equal(await copyText('block', value, 50), 'copied');
  assert(Date.now() - started < 1000);
  assert.deepEqual(calls, [['exec', 'block']]);
});
