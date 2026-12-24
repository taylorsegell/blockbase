import assert from 'node:assert/strict';
import test from 'node:test';
import { readEntryId, withEntryId } from '../src/lib/history-entry.ts';
import { withLightboxState } from '../src/lib/lightbox-url.ts';

test('the entry id is read only when it is a non-empty string', () => {
  for (const bad of [null, undefined, 'x', 3, {}, { bbEntry: '' }, { bbEntry: 4 }]) assert.equal(readEntryId(bad), null);
  assert.equal(readEntryId({ bbEntry: 'a' }), 'a');
});

test('a lightbox entry keeps the id of the page it opened from', () => {
  const page = withEntryId(null, 'page-1');
  const open = withLightboxState(page, { order: ['a'], pushed: true });
  assert.equal(readEntryId(open), 'page-1');
  assert.deepEqual(withLightboxState(open, null), page);
  assert.deepEqual(withEntryId({ other: 1 }, 'b'), { other: 1, bbEntry: 'b' });
});
