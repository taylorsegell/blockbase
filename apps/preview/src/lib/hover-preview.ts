// Pure helpers for live hover previews on block tiles: the single-slot hover
// store, its timers, the miniature geometry and the frame message contract.
// No React and erasable TypeScript only, so `node --test` can load this file.
import { frameSrc } from './lightbox-url.ts';

export const HOVER_INTENT_MS = 160;
export const GRACE_MS = 600;
export const READY_TIMEOUT_MS = 6000;
export const THUMB_VIEWPORT_WIDTH = 1280;
export const THUMB_MODE = 'thumb';
export const THUMB_MESSAGE = 'blockbase:thumb-state';

export type HoverState = { mounted: string | null; visible: boolean; pending: string | null };

export type HoverEvent =
  | { kind: 'enter'; id: string }
  | { kind: 'leave'; id: string }
  | { kind: 'intent'; id: string }
  | { kind: 'graceEnd'; id: string }
  | { kind: 'cancel' }
  | { kind: 'reset' }
  | { kind: 'fail'; id: string };

export type ThumbState = 'ready' | 'failed';
export type HoverTimer = { key: string; ms: number };

export const IDLE_STATE: HoverState = { mounted: null, visible: false, pending: null };

/** `patch` applied to `state`, or the same object when nothing would change. */
function update(state: HoverState, patch: Partial<HoverState>): HoverState {
  const next = { ...state, ...patch };
  if (next.mounted === state.mounted && next.visible === state.visible && next.pending === state.pending) {
    return state;
  }
  return next;
}

/** The store transition table (T2 to T9, T12). T1 and the failed set live in the store. */
export function reduce(state: HoverState, event: HoverEvent): HoverState {
  switch (event.kind) {
    case 'enter':
      if (state.mounted === event.id) return update(state, { visible: true, pending: null });
      return update(state, { pending: event.id, visible: false });
    case 'leave': {
      const patch: Partial<HoverState> = {};
      if (state.pending === event.id) patch.pending = null;
      if (state.mounted === event.id) patch.visible = false;
      return update(state, patch);
    }
    case 'intent':
      if (state.pending !== event.id) return state;
      return update(state, { mounted: event.id, visible: true, pending: null });
    case 'graceEnd':
      if (state.mounted !== event.id || state.visible) return state;
      return update(state, { mounted: null });
    case 'cancel':
      return update(state, { pending: null, visible: false });
    case 'reset':
      return update(state, IDLE_STATE);
    case 'fail': {
      const patch: Partial<HoverState> = {};
      if (state.mounted === event.id) {
        patch.mounted = null;
        patch.visible = false;
      }
      if (state.pending === event.id) patch.pending = null;
      return update(state, patch);
    }
  }
}

/** The one timer the state needs: intent for a pending id first, else grace for a hidden mounted frame. */
export function nextTimer(state: HoverState): HoverTimer | null {
  if (state.pending !== null) return { key: `intent:${state.pending}`, ms: HOVER_INTENT_MS };
  if (state.mounted !== null && !state.visible) return { key: `grace:${state.mounted}`, ms: GRACE_MS };
  return null;
}

export type PreviewGeometry = { width: number; height: number; scale: number };

/** CSS size and scale of the iframe so a 1280 px wide layout fills a `width` x `height` layer. */
export function previewGeometry(width: number, height: number): PreviewGeometry | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (width >= THUMB_VIEWPORT_WIDTH) return { width, height, scale: 1 };
  return {
    width: THUMB_VIEWPORT_WIDTH,
    height: Math.ceil((height * THUMB_VIEWPORT_WIDTH) / width),
    scale: width / THUMB_VIEWPORT_WIDTH,
  };
}

/** A rectangle in the iframe's own CSS pixels. */
export type ContentBox = { x: number; y: number; width: number; height: number };
export type ContentFit = { scale: number; x: number; y: number };

/** Room left around fitted content, as a share of its size. */
const FIT_PADDING = 0.08;
/** A block this much of the frame's width or height already fills it, and stays as it is. */
const FILLED_SHARE = 0.6;

/**
 * Scale and offset that center `box` in the layer `geometry` fills, never above natural size and
 * never showing past the iframe's edges. Null when the full-width view already serves the block.
 */
export function contentFit(geometry: PreviewGeometry, box: ContentBox | null): ContentFit | null {
  if (!box || !(box.width > 0) || !(box.height > 0)) return null;
  if (box.width >= geometry.width * FILLED_SHARE || box.height >= geometry.height * FILLED_SHARE) return null;
  const layerWidth = geometry.width * geometry.scale;
  const layerHeight = geometry.height * geometry.scale;
  const room = 1 + FIT_PADDING;
  const scale = Math.min(1, layerWidth / (box.width * room), layerHeight / (box.height * room));
  if (scale <= geometry.scale) return null;
  const offset = (layer: number, frame: number, center: number) =>
    Math.min(0, Math.max(layer - frame * scale, layer / 2 - center * scale));
  return {
    scale,
    x: offset(layerWidth, geometry.width, box.x + box.width / 2),
    y: offset(layerHeight, geometry.height, box.y + box.height / 2),
  };
}

export function thumbSrc(loc: { pathname: string }, id: string): string {
  return frameSrc(loc, id, THUMB_MODE);
}

export function parseThumbMessage(data: unknown): { id: string; state: ThumbState } | null {
  if (!data || typeof data !== 'object') return null;
  const { type, id, state } = data as Record<string, unknown>;
  if (type !== THUMB_MESSAGE || typeof id !== 'string' || id === '') return null;
  if (state !== 'ready' && state !== 'failed') return null;
  return { id, state };
}

export type HoverStoreOptions = {
  canShow?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type HoverStore = {
  getState: () => HoverState;
  subscribe: (listener: () => void) => () => void;
  enter: (id: string) => void;
  leave: (id: string) => void;
  cancel: () => void;
  reset: () => void;
  fail: (id: string) => void;
  isFailed: (id: string) => boolean;
};

export function createHoverStore(options: HoverStoreOptions = {}): HoverStore {
  const canShow = options.canShow ?? (() => true);
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const listeners = new Set<() => void>();
  const failed = new Set<string>();
  let state: HoverState = IDLE_STATE;
  let armed: { key: string; handle: unknown } | null = null;

  function onTimer(key: string) {
    if (!armed || armed.key !== key) return;
    armed = null;
    const [kind, ...rest] = key.split(':');
    const id = rest.join(':');
    if (kind === 'intent') {
      if (!canShow()) dispatch({ kind: 'cancel' });
      else dispatch({ kind: 'intent', id });
    } else {
      dispatch({ kind: 'graceEnd', id });
    }
  }

  function syncTimer() {
    const wanted = nextTimer(state);
    if (wanted?.key === armed?.key) return;
    if (armed) clearTimer(armed.handle);
    armed = null;
    if (wanted) {
      const key = wanted.key;
      armed = { key, handle: setTimer(() => onTimer(key), wanted.ms) };
    }
  }

  function dispatch(event: HoverEvent) {
    const prev = state;
    state = reduce(state, event);
    syncTimer();
    if (state !== prev) for (const listener of [...listeners]) listener();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    enter(id) {
      if (!canShow() || failed.has(id)) return;
      dispatch({ kind: 'enter', id });
    },
    leave: (id) => dispatch({ kind: 'leave', id }),
    cancel: () => dispatch({ kind: 'cancel' }),
    reset: () => dispatch({ kind: 'reset' }),
    fail(id) {
      failed.add(id);
      dispatch({ kind: 'fail', id });
    },
    isFailed: (id) => failed.has(id),
  };
}
