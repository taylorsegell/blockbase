import assert from 'node:assert/strict';
import test from 'node:test';
import { isRetryableConnectError, retryOnce } from '../src/agent/connect-retry.ts';

function attempts(...results) {
  let calls = 0;
  const run = async () => {
    const result = results[calls++];
    if (result instanceof Error) throw result;
    return result;
  };
  return { run, count: () => calls };
}

test('a first success is returned without a retry', async () => {
  const fake = attempts('session');
  assert.equal(await retryOnce(fake.run), 'session');
  assert.equal(fake.count(), 1);
});

test('adapter_unavailable is retried once and the second success is returned', async () => {
  const fake = attempts(new Error('adapter_unavailable'), 'session');
  assert.equal(await retryOnce(fake.run), 'session');
  assert.equal(fake.count(), 2);
});

test('a second adapter_unavailable is reported, never a third attempt', async () => {
  const fake = attempts(new Error('adapter_unavailable'), new Error('adapter_unavailable'), 'session');
  await assert.rejects(retryOnce(fake.run), /adapter_unavailable/);
  assert.equal(fake.count(), 2);
});

test('other failures are reported without a retry', async () => {
  const fake = attempts(new Error('thread_in_use'), 'session');
  await assert.rejects(retryOnce(fake.run), /thread_in_use/);
  assert.equal(fake.count(), 1);
  assert.equal(isRetryableConnectError(new Error('connection_failed')), false);
  assert.equal(isRetryableConnectError('adapter_unavailable'), false);
});
