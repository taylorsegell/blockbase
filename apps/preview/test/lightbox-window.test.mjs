import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_FRAMES,
  neighborIds,
  nextToMount,
  pruneLoaded,
  relativePosition,
  windowAfterOpenChange,
} from '../src/lib/lightbox-window.ts';

const order = ['a', 'b', 'c', 'd', 'e'];

test('windowAfterOpenChange never keeps more than 3 ids', () => {
  assert.equal(MAX_FRAMES, 3);
  const next = windowAfterOpenChange(['a', 'b', 'c', 'd', 'e'], order, 'c');
  assert.deepEqual(next, ['b', 'c', 'd']);
  assert.ok(next.length <= MAX_FRAMES);
});

test('windowAfterOpenChange keeps ids within 1, adds the open id, returns list order', () => {
  assert.deepEqual(windowAfterOpenChange(['b', 'c', 'd'], order, 'd'), ['c', 'd']);
  assert.deepEqual(windowAfterOpenChange(['c'], order, 'a'), ['a']);
  assert.deepEqual(windowAfterOpenChange(['d', 'b'], order, 'c'), ['b', 'c', 'd']);
  assert.deepEqual(windowAfterOpenChange([], order, 'e'), ['e']);
  assert.deepEqual(windowAfterOpenChange(['zz', 'b'], order, 'b'), ['b']);
});

test('nextToMount waits for every mounted frame to load', () => {
  const base = { order, openId: 'c', direction: 1 };
  assert.equal(nextToMount({ ...base, mounted: ['c'], loaded: new Set() }), null);
  assert.equal(nextToMount({ ...base, mounted: ['c', 'd'], loaded: new Set(['c']) }), null);
  assert.equal(nextToMount({ ...base, mounted: ['c', 'd'], loaded: new Set(['d']) }), null);
});

test('nextToMount mounts the direction of travel first, then the other side', () => {
  assert.equal(nextToMount({ order, openId: 'c', direction: 1, mounted: ['c'], loaded: new Set(['c']) }), 'd');
  assert.equal(nextToMount({ order, openId: 'c', direction: -1, mounted: ['c'], loaded: new Set(['c']) }), 'b');
  assert.equal(nextToMount({ order, openId: 'c', direction: 1, mounted: ['c', 'd'], loaded: new Set(['c', 'd']) }), 'b');
  assert.equal(nextToMount({ order, openId: 'c', direction: 1, mounted: ['b', 'c'], loaded: new Set(['b', 'c']) }), 'd');
});

test('nextToMount returns null at list ends and when 3 are mounted', () => {
  assert.equal(nextToMount({ order, openId: 'a', direction: 1, mounted: ['a', 'b'], loaded: new Set(['a', 'b']) }), null);
  assert.equal(nextToMount({ order, openId: 'e', direction: 1, mounted: ['e'], loaded: new Set(['e']) }), 'd');
  assert.equal(nextToMount({ order: ['a'], openId: 'a', direction: 1, mounted: ['a'], loaded: new Set(['a']) }), null);
  assert.equal(
    nextToMount({ order, openId: 'c', direction: 1, mounted: ['b', 'c', 'd'], loaded: new Set(['b', 'c', 'd']) }),
    null,
  );
});

test('should compute relative position and neighbor ids at list ends and for a single item', () => {
  assert.equal(relativePosition(order, 'c', 'c'), 0);
  assert.equal(relativePosition(order, 'b', 'c'), -1);
  assert.equal(relativePosition(order, 'd', 'c'), 1);
  assert.deepEqual(neighborIds(order, 'a'), { prev: null, next: 'b' });
  assert.deepEqual(neighborIds(order, 'c'), { prev: 'b', next: 'd' });
  assert.deepEqual(neighborIds(order, 'e'), { prev: 'd', next: null });
  assert.deepEqual(neighborIds(['a'], 'a'), { prev: null, next: null });
  assert.deepEqual(neighborIds(order, 'zz'), { prev: null, next: null });
});

test('pruneLoaded drops ids that are no longer mounted', () => {
  const loaded = new Set(['a', 'b', 'c']);
  const next = pruneLoaded(loaded, ['b', 'c', 'd']);
  assert.deepEqual([...next].sort(), ['b', 'c']);
  assert.notEqual(next, loaded);
  assert.deepEqual([...pruneLoaded(new Set(), ['a'])], []);
  assert.deepEqual([...pruneLoaded(loaded, [])], []);
});
