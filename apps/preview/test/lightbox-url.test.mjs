import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FRAME_PARAM,
  LIGHTBOX_KEY_MESSAGE,
  LIGHTBOX_STATE_KEY,
  PREVIEW_PARAM,
  classifyNavigation,
  frameSrc,
  hrefWithPreview,
  parseKeyMessage,
  readLightboxState,
  readQueryParam,
  resolveOrder,
  shouldForwardKey,
  withLightboxState,
} from '../src/lib/lightbox-url.ts';

test('constants', () => {
  assert.equal(PREVIEW_PARAM, 'preview');
  assert.equal(FRAME_PARAM, 'frame');
  assert.equal(LIGHTBOX_STATE_KEY, 'bbLightbox');
  assert.equal(LIGHTBOX_KEY_MESSAGE, 'blockbase:lightbox-key');
});

test('readQueryParam returns the id, null when absent or empty', () => {
  assert.equal(readQueryParam('?preview=cmp_a', 'preview'), 'cmp_a');
  assert.equal(readQueryParam('?host=vscode&preview=cmp%20b', 'preview'), 'cmp b');
  assert.equal(readQueryParam('?host=vscode', 'preview'), null);
  assert.equal(readQueryParam('?preview=', 'preview'), null);
  assert.equal(readQueryParam('', 'preview'), null);
});

test('hrefWithPreview keeps host=vscode and the hash', () => {
  const loc = { pathname: '/', search: '?host=vscode&embedded=1', hash: '#category/forms' };
  assert.equal(hrefWithPreview(loc, 'cmp_a'), '/?host=vscode&embedded=1&preview=cmp_a#category/forms');
});

test('hrefWithPreview adds, replaces and removes preview, keeps path', () => {
  assert.equal(hrefWithPreview({ pathname: '/x/', search: '', hash: '' }, 'a'), '/x/?preview=a');
  assert.equal(
    hrefWithPreview({ pathname: '/', search: '?preview=a&host=vscode', hash: '#home' }, 'b'),
    '/?preview=b&host=vscode#home',
  );
  assert.equal(
    hrefWithPreview({ pathname: '/', search: '?host=vscode&preview=a', hash: '#home' }, null),
    '/?host=vscode#home',
  );
  assert.equal(hrefWithPreview({ pathname: '/', search: '?preview=a', hash: '' }, null), '/');
});

test('frameSrc keeps the path and encodes the id', () => {
  assert.equal(frameSrc({ pathname: '/' }, 'cmp_a'), '/?frame=cmp_a');
  assert.equal(frameSrc({ pathname: '/sub/' }, 'a b/c'), '/sub/?frame=a%20b%2Fc');
  assert.equal(frameSrc({ pathname: '/sub/' }, 'a b/c', 'page'), '/sub/?frame=a%20b%2Fc&mode=page');
});

test('should reject malformed history state and keep unrelated keys on merge', () => {
  assert.equal(readLightboxState(null), null);
  assert.equal(readLightboxState('x'), null);
  assert.equal(readLightboxState({}), null);
  assert.equal(readLightboxState({ bbLightbox: { order: 'a', pushed: true } }), null);
  assert.equal(readLightboxState({ bbLightbox: { order: ['a', 1], pushed: true } }), null);
  assert.equal(readLightboxState({ bbLightbox: { order: ['a'], pushed: 'yes' } }), null);
  assert.deepEqual(readLightboxState({ bbLightbox: { order: ['a', 'b'], pushed: true } }), {
    order: ['a', 'b'],
    pushed: true,
  });
  const merged = withLightboxState({ other: 1 }, { order: ['a'], pushed: false });
  assert.deepEqual(merged, { other: 1, bbLightbox: { order: ['a'], pushed: false } });
  assert.deepEqual(withLightboxState({ other: 1, bbLightbox: { order: ['a'], pushed: true } }, null), { other: 1 });
  assert.deepEqual(withLightboxState(null, null), {});
  assert.deepEqual(withLightboxState('junk', { order: [], pushed: true }), { bbLightbox: { order: [], pushed: true } });
});

test('resolveOrder falls back to [openId] when stored and fallback lack it', () => {
  const known = new Set(['a', 'b', 'c']);
  assert.deepEqual(resolveOrder('a', null, [], known), ['a']);
  assert.deepEqual(resolveOrder('a', ['b'], ['c'], known), ['a']);
});

test('resolveOrder: stored wins, unknown dropped, fallback, null for unknown open id', () => {
  const known = new Set(['a', 'b', 'c']);
  assert.deepEqual(resolveOrder('b', ['a', 'b', 'c'], ['c', 'b'], known), ['a', 'b', 'c']);
  assert.deepEqual(resolveOrder('b', ['a', 'zz', 'b'], [], known), ['a', 'b']);
  assert.deepEqual(resolveOrder('b', null, ['c', 'b', 'zz'], known), ['c', 'b']);
  assert.deepEqual(resolveOrder('b', ['a', 'c'], ['b', 'c'], known), ['b', 'c']);
  assert.equal(resolveOrder('zz', ['zz'], ['zz'], known), null);
});

const body = { tagName: 'BODY', isContentEditable: false };
function key(k, extra = {}) {
  return { key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false, target: body, ...extra };
}

test('shouldForwardKey accepts plain arrows and Escape on body or a div', () => {
  for (const k of ['ArrowLeft', 'ArrowRight', 'Escape']) {
    assert.equal(shouldForwardKey(key(k)), true);
    assert.equal(shouldForwardKey(key(k, { target: { tagName: 'DIV' } })), true);
  }
  assert.equal(shouldForwardKey(key('ArrowRight', { target: null })), true);
});

test('shouldForwardKey rejects editable targets', () => {
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
    assert.equal(shouldForwardKey(key('ArrowRight', { target: { tagName } })), false);
  }
  assert.equal(shouldForwardKey(key('Escape', { target: { tagName: 'DIV', isContentEditable: true } })), false);
});

test('shouldForwardKey rejects modifiers, default-prevented and other keys', () => {
  for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
    assert.equal(shouldForwardKey(key('ArrowRight', { [mod]: true })), false);
  }
  assert.equal(shouldForwardKey(key('ArrowLeft', { defaultPrevented: true })), false);
  assert.equal(shouldForwardKey(key('ArrowUp')), false);
  assert.equal(shouldForwardKey(key('a')), false);
});

test('parseKeyMessage accepts only the exact shape and three keys', () => {
  assert.equal(parseKeyMessage({ type: 'blockbase:lightbox-key', key: 'ArrowLeft' }), 'ArrowLeft');
  assert.equal(parseKeyMessage({ type: 'blockbase:lightbox-key', key: 'Escape' }), 'Escape');
  assert.equal(parseKeyMessage({ type: 'blockbase:lightbox-key', key: 'ArrowUp' }), null);
  assert.equal(parseKeyMessage({ type: 'blockbase:copy-handoff', key: 'Escape' }), null);
  assert.equal(parseKeyMessage('Escape'), null);
  assert.equal(parseKeyMessage(null), null);
});

const known = new Set(['a', 'b']);
const stored = { bbLightbox: { order: ['a', 'b'], pushed: true } };
const nav = (over) => classifyNavigation({ previewId: 'a', known, state: null, isOpen: false, hash: '#home', openHash: '#home', ...over });

test('classifyNavigation close when no preview in the URL', () => {
  assert.equal(nav({ previewId: null, isOpen: true }), 'close');
  assert.equal(nav({ previewId: null, state: stored }), 'close');
});

test('classifyNavigation strip for an unknown id', () => {
  assert.equal(nav({ previewId: 'zz' }), 'strip');
  assert.equal(nav({ previewId: 'zz', isOpen: true, state: stored }), 'strip');
});

test('classifyNavigation closes by replace on a fragment navigation with null state', () => {
  assert.equal(nav({ isOpen: true, hash: '#block/a', openHash: '#category/x' }), 'close-replace');
});

test('classifyNavigation open for a traversal with stored state', () => {
  assert.equal(nav({ state: stored, hash: '#category/x', openHash: '' }), 'open');
});

test('classifyNavigation open for a fresh load with null state while closed', () => {
  assert.equal(nav({ isOpen: false, hash: '#category/x', openHash: '' }), 'open');
});

test('classifyNavigation open with null state and an unchanged hash', () => {
  assert.equal(nav({ isOpen: true, hash: '#category/x', openHash: '#category/x' }), 'open');
});

test('classifyNavigation open when open with stored state and a different hash', () => {
  assert.equal(nav({ isOpen: true, state: stored, hash: '#category/y', openHash: '#category/x' }), 'open');
});

test('classifyNavigation open when closed with stored state', () => {
  assert.equal(nav({ isOpen: false, state: stored }), 'open');
});
