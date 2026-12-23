import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FRAME_PARAM,
  LIGHTBOX_KEY_MESSAGE,
} from '../src/lib/lightbox-url.ts';
import {
  GRACE_MS,
  HOVER_INTENT_MS,
  IDLE_STATE,
  THUMB_MESSAGE,
  contentFit,
  createHoverStore,
  nextTimer,
  parseThumbMessage,
  previewGeometry,
  reduce,
  thumbSrc,
} from '../src/lib/hover-preview.ts';

/** A manual clock: timers fire only when `advance` passes their due time. */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimer(fn, ms) {
      const handle = ++seq;
      timers.set(handle, { fn, due: now + ms });
      return handle;
    },
    clearTimer(handle) {
      timers.delete(handle);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [handle, timer] of timers) {
          if (timer.due <= end && (next === null || timer.due < next[1].due)) next = [handle, timer];
        }
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].due;
        next[1].fn();
      }
      now = end;
    },
    pending: () => [...timers.values()].map((timer) => timer.due - now),
    count: () => timers.size,
  };
}

function setup(canShowRef = { value: true }) {
  const clock = fakeClock();
  const store = createHoverStore({
    canShow: () => canShowRef.value,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  let notified = 0;
  store.subscribe(() => notified++);
  return { clock, store, canShowRef, notified: () => notified };
}

const state = (mounted, visible, pending) => ({ mounted, visible, pending });

/** Invariants that must hold after every event (E1 and D7). */
function checkInvariants(s) {
  assert.ok(s.mounted === null || s.pending === null || s.mounted !== s.pending, 'pending and mounted differ');
  if (s.mounted !== null && !s.visible) assert.ok(nextTimer(s) !== null, 'hidden mounted frame has a timer');
  if (s.visible) assert.ok(s.mounted !== null, 'visible implies mounted');
}

// G-U1 (AC1)
test('enter then intent mounts exactly one id', () => {
  const { clock, store } = setup();
  store.enter('a');
  assert.deepEqual(store.getState(), state(null, false, 'a'));
  clock.advance(HOVER_INTENT_MS - 1);
  assert.equal(store.getState().mounted, null, 'not before 160 ms');
  clock.advance(1);
  assert.deepEqual(store.getState(), state('a', true, null));
  assert.equal(clock.count(), 0);
});

test('repeated enter of the same pending id does not restart the intent timer', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(100);
  store.enter('a');
  clock.advance(60);
  assert.deepEqual(store.getState(), state('a', true, null));
});

// G-U2 (AC2)
test('a sweep of ten ids at 100 ms each mounts none', () => {
  const { clock, store } = setup();
  for (let i = 0; i < 10; i++) {
    store.enter(`id${i}`);
    clock.advance(100);
    store.leave(`id${i}`);
    assert.equal(store.getState().mounted, null);
  }
  clock.advance(2000);
  assert.deepEqual(store.getState(), IDLE_STATE);
  assert.equal(clock.count(), 0);
});

test('leave before intent mounts nothing and leaves no timer', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(100);
  store.leave('a');
  assert.equal(clock.count(), 0);
  clock.advance(1000);
  assert.equal(store.getState().mounted, null);
});

test('mounted is a single slot across any event sequence', () => {
  const { clock, store } = setup();
  const ids = ['a', 'b', 'c'];
  let seed = 7;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 2000; i++) {
    const id = ids[Math.floor(rand() * ids.length)];
    const r = rand();
    if (r < 0.35) store.enter(id);
    else if (r < 0.6) store.leave(id);
    else if (r < 0.65) store.cancel();
    else if (r < 0.67) store.reset();
    else clock.advance(Math.floor(rand() * 400));
    const s = store.getState();
    assert.ok(s.mounted === null || typeof s.mounted === 'string');
    checkInvariants(s);
  }
});

// G-U4 (AC4)
test('grace re-entry keeps the mounted frame', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.leave('a');
  assert.deepEqual(store.getState(), state('a', false, null));
  clock.advance(300);
  store.enter('a');
  assert.deepEqual(store.getState(), state('a', true, null), 'shown at once, no intent delay');
  assert.equal(clock.count(), 0, 'grace timer dropped');
});

test('grace expiry unmounts 600 ms after leave', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.leave('a');
  clock.advance(GRACE_MS - 1);
  assert.equal(store.getState().mounted, 'a');
  clock.advance(1);
  assert.deepEqual(store.getState(), IDLE_STATE);
});

test('entering another tile replaces the frame in one update when its intent fires', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.leave('a');
  store.enter('b');
  assert.deepEqual(store.getState(), state('a', false, 'b'), 'old frame kept hidden until intent');
  const seen = [];
  store.subscribe(() => seen.push(store.getState()));
  clock.advance(HOVER_INTENT_MS);
  assert.deepEqual(seen, [state('b', true, null)], 'one update, never two mounted');
});

test('leave before ready: store state hides it and unmounts 600 ms after leave', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  clock.advance(60);
  store.leave('a');
  assert.equal(store.getState().visible, false);
  clock.advance(GRACE_MS);
  assert.equal(store.getState().mounted, null);
});

// Transition table, one test per row (G-U4 and G-U6).
test('T1: enter when canShow is false or the id failed changes nothing', () => {
  const { clock, store, canShowRef, notified } = setup();
  const before = store.getState();
  canShowRef.value = false;
  store.enter('a');
  assert.equal(store.getState(), before);
  assert.equal(clock.count(), 0);
  canShowRef.value = true;
  store.fail('b');
  const afterFail = store.getState();
  const n = notified();
  store.enter('b');
  assert.equal(store.getState(), afterFail);
  assert.equal(notified(), n);
  assert.equal(clock.count(), 0);
});

test('T2: enter of the mounted id shows it and clears pending', () => {
  assert.deepEqual(reduce(state('a', false, null), { kind: 'enter', id: 'a' }), state('a', true, null));
  assert.deepEqual(reduce(state('a', false, 'b'), { kind: 'enter', id: 'a' }), state('a', true, null));
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.leave('a');
  store.enter('b');
  store.enter('a');
  assert.deepEqual(store.getState(), state('a', true, null));
  assert.equal(clock.count(), 0);
});

test('T3: enter of another id sets pending and hides the mounted one at once', () => {
  assert.deepEqual(reduce(state('a', true, null), { kind: 'enter', id: 'b' }), state('a', false, 'b'));
  assert.deepEqual(reduce(IDLE_STATE, { kind: 'enter', id: 'b' }), state(null, false, 'b'));
});

test('T4: leave only touches state owned by the id', () => {
  const s = state('a', true, 'b');
  assert.equal(reduce(s, { kind: 'leave', id: 'c' }), s);
  assert.deepEqual(reduce(s, { kind: 'leave', id: 'b' }), state('a', true, null));
  assert.deepEqual(reduce(s, { kind: 'leave', id: 'a' }), state('a', false, 'b'));
});

test('T5: intent fire re-checks canShow; false cancels pending, true mounts in one update', () => {
  const { clock, store, canShowRef } = setup();
  store.enter('a');
  canShowRef.value = false;
  clock.advance(HOVER_INTENT_MS);
  assert.deepEqual(store.getState(), IDLE_STATE, 'pending never sticks');
  assert.equal(clock.count(), 0);
  canShowRef.value = true;
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  assert.deepEqual(store.getState(), state('a', true, null));
  const s = state(null, false, 'x');
  assert.equal(reduce(s, { kind: 'intent', id: 'y' }), s, 'intent for a non-pending id is a no-op');
});

test('T6: graceEnd unmounts only a hidden mounted id', () => {
  const hidden = state('a', false, null);
  assert.deepEqual(reduce(hidden, { kind: 'graceEnd', id: 'a' }), IDLE_STATE);
  const shown = state('a', true, null);
  assert.equal(reduce(shown, { kind: 'graceEnd', id: 'a' }), shown);
  assert.equal(reduce(hidden, { kind: 'graceEnd', id: 'b' }), hidden);
});

test('T7: cancel clears pending and hides, mounted kept so grace starts', () => {
  assert.deepEqual(reduce(state('a', true, 'b'), { kind: 'cancel' }), state('a', false, null));
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.cancel();
  assert.deepEqual(store.getState(), state('a', false, null));
  assert.deepEqual(clock.pending(), [GRACE_MS]);
  clock.advance(GRACE_MS);
  assert.deepEqual(store.getState(), IDLE_STATE);
});

test('T8: reset clears everything and the timer but keeps the failed set', () => {
  const { clock, store } = setup();
  store.fail('x');
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.enter('b');
  store.reset();
  assert.deepEqual(store.getState(), IDLE_STATE);
  assert.equal(clock.count(), 0);
  assert.equal(store.isFailed('x'), true);
});

test('T9: fail clears the mounted id, keeps another pending id and its timer', () => {
  assert.deepEqual(reduce(state('a', true, null), { kind: 'fail', id: 'a' }), IDLE_STATE);
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.leave('a');
  store.enter('b');
  store.fail('a');
  assert.deepEqual(store.getState(), state(null, false, 'b'));
  assert.deepEqual(clock.pending(), [HOVER_INTENT_MS]);
  clock.advance(HOVER_INTENT_MS);
  assert.deepEqual(store.getState(), state('b', true, null));
});

test('T10: timer key rule, including grace:A, enter(B), leave(B) restarting grace with a fresh 600 ms', () => {
  const { clock, store } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.leave('a');
  assert.deepEqual(clock.pending(), [GRACE_MS]);
  clock.advance(400);
  store.enter('b');
  assert.equal(nextTimer(store.getState()).key, 'intent:b', 'intent beats grace');
  assert.deepEqual(clock.pending(), [HOVER_INTENT_MS]);
  clock.advance(100);
  store.leave('b');
  assert.equal(nextTimer(store.getState()).key, 'grace:a');
  assert.deepEqual(clock.pending(), [GRACE_MS], 'fresh 600 ms');
  clock.advance(GRACE_MS);
  assert.deepEqual(store.getState(), IDLE_STATE);
});

test('T11: fail while pending clears pending, no timer fires, later enter is a no-op', () => {
  const { clock, store } = setup();
  store.enter('a');
  store.fail('a');
  assert.deepEqual(store.getState(), IDLE_STATE);
  assert.equal(clock.count(), 0);
  clock.advance(1000);
  assert.deepEqual(store.getState(), IDLE_STATE);
  store.enter('a');
  assert.deepEqual(store.getState(), IDLE_STATE);
});

test('T12: no-op events return the same state object and notify nobody', () => {
  const s = state('a', true, null);
  for (const event of [
    { kind: 'leave', id: 'z' },
    { kind: 'intent', id: 'z' },
    { kind: 'graceEnd', id: 'a' },
    { kind: 'fail', id: 'z' },
    { kind: 'enter', id: 'a' },
  ]) {
    assert.equal(reduce(s, event), s, event.kind);
  }
  assert.equal(reduce(IDLE_STATE, { kind: 'cancel' }), IDLE_STATE);
  assert.equal(reduce(IDLE_STATE, { kind: 'reset' }), IDLE_STATE);
  const { store, notified } = setup();
  store.leave('z');
  store.cancel();
  store.reset();
  assert.equal(notified(), 0);
});

test('T13: isFailed is true after fail and still after reset', () => {
  const { store } = setup();
  assert.equal(store.isFailed('a'), false);
  store.fail('a');
  assert.equal(store.isFailed('a'), true);
  store.reset();
  assert.equal(store.isFailed('a'), true);
});

// G-U6 (AC12)
test('cancel, reset, fail and a blocked canShow leave the documented state', () => {
  const { clock, store, canShowRef } = setup();
  store.enter('a');
  clock.advance(HOVER_INTENT_MS);
  store.cancel();
  assert.deepEqual(store.getState(), state('a', false, null));
  store.reset();
  assert.deepEqual(store.getState(), IDLE_STATE);
  store.enter('b');
  store.fail('b');
  assert.deepEqual(store.getState(), IDLE_STATE);
  canShowRef.value = false;
  store.enter('c');
  assert.deepEqual(store.getState(), IDLE_STATE);
  assert.equal(clock.count(), 0);
});

// G-U3 (AC3)
test('previewGeometry fills the layer', () => {
  assert.deepEqual(previewGeometry(330, 170), { width: 1280, height: 660, scale: 0.2578125 });
  assert.deepEqual(previewGeometry(256, 168), { width: 1280, height: 840, scale: 0.2 });
  assert.equal(previewGeometry(448, 168).height, 480);
  assert.deepEqual(previewGeometry(1400, 300), { width: 1400, height: 300, scale: 1 });
  assert.deepEqual(previewGeometry(1280, 300), { width: 1280, height: 300, scale: 1 });
  for (const [w, h] of [[0, 100], [100, 0], [NaN, 100], [100, NaN], [-5, 100], [100, -1], [Infinity, 100]]) {
    assert.equal(previewGeometry(w, h), null, `${w}x${h}`);
  }
  for (let w = 256; w < 1280; w += 7) {
    for (const h of [168, 170, 211, 333]) {
      const g = previewGeometry(w, h);
      assert.ok(g.height * g.scale >= h - 1e-9, `${w}x${h} scaled height covers the layer`);
    }
  }
});

test('contentFit zooms small content to the layer, never past natural size or the frame edges', () => {
  const geometry = previewGeometry(320, 200); // 1280x800 at 0.25
  const small = contentFit(geometry, { x: 440, y: 300, width: 400, height: 200 });
  assert.ok(Math.abs(small.scale - 320 / 432) < 1e-9);
  assert.ok(Math.abs(640 * small.scale + small.x - 160) < 1e-9, 'centered across');
  assert.ok(Math.abs(400 * small.scale + small.y - 100) < 1e-9, 'centered down');

  assert.equal(contentFit(geometry, { x: 630, y: 390, width: 20, height: 20 }).scale, 1);
  assert.equal(contentFit(geometry, { x: 40, y: 0, width: 1200, height: 200 }), null, 'full width stays');
  assert.equal(contentFit(geometry, { x: 224, y: 300, width: 832, height: 200 }), null, 'most of the width stays');
  assert.equal(contentFit(geometry, { x: 440, y: 0, width: 400, height: 800 }), null, 'full height stays');
  assert.equal(contentFit(geometry, null), null);
  assert.equal(contentFit(geometry, { x: 0, y: 0, width: 0, height: 50 }), null);

  const corner = contentFit(geometry, { x: 0, y: 0, width: 200, height: 100 });
  assert.deepEqual([corner.x, corner.y], [0, 0], 'no empty strip past the frame edge');
  const end = contentFit(geometry, { x: 1080, y: 700, width: 200, height: 100 });
  assert.ok(Math.abs(end.x - (320 - 1280 * end.scale)) < 1e-9);
  assert.equal(contentFit(previewGeometry(1400, 300), { x: 600, y: 100, width: 200, height: 50 }), null);
});

// G-U5 (AC5)
test('parseThumbMessage rejects key messages', () => {
  assert.equal(parseThumbMessage({ type: LIGHTBOX_KEY_MESSAGE, key: 'Escape' }), null);
  assert.equal(parseThumbMessage({ type: LIGHTBOX_KEY_MESSAGE, id: 'a', state: 'ready' }), null);
  assert.deepEqual(parseThumbMessage({ type: THUMB_MESSAGE, id: 'a', state: 'ready' }), { id: 'a', state: 'ready' });
  assert.deepEqual(parseThumbMessage({ type: THUMB_MESSAGE, id: 'a', state: 'failed' }), { id: 'a', state: 'failed' });
  for (const bad of [null, undefined, 'x', 3, {}, { type: THUMB_MESSAGE, id: 'a', state: 'done' },
    { type: THUMB_MESSAGE, id: '', state: 'ready' }, { type: THUMB_MESSAGE, id: 4, state: 'ready' },
    { type: THUMB_MESSAGE, state: 'ready' }]) {
    assert.equal(parseThumbMessage(bad), null, JSON.stringify(bad));
  }
});

test('thumbSrc encodes the id and appends mode=thumb', () => {
  assert.equal(thumbSrc({ pathname: '/' }, 'cmp_ai-chats_error-state'), `/?${FRAME_PARAM}=cmp_ai-chats_error-state&mode=thumb`);
  assert.equal(thumbSrc({ pathname: '/x/' }, 'a b&c'), '/x/?frame=a%20b%26c&mode=thumb');
});
