// Pure helpers for the preview lightbox: URL, history state, order and key
// forwarding. No imports and erasable TypeScript only, so `node --test` can load
// this file directly (the same pattern as hostHandoff.ts).

export const PREVIEW_PARAM = 'preview';
export const FRAME_PARAM = 'frame';
export const FRAME_MODE_PARAM = 'mode';
export const LIGHTBOX_STATE_KEY = 'bbLightbox';
export const LIGHTBOX_KEY_MESSAGE = 'blockbase:lightbox-key';

export type LightboxKey = 'ArrowLeft' | 'ArrowRight' | 'Escape';
export type LightboxState = { order: string[]; pushed: boolean };
export type NavigationAction = 'close' | 'strip' | 'close-replace' | 'open';

const KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'Escape'];
const EDITABLE_TAGS: readonly string[] = ['INPUT', 'TEXTAREA', 'SELECT'];

/** The named query param, or null when it is absent or empty. */
export function readQueryParam(search: string, name: string): string | null {
  const value = new URLSearchParams(search).get(name);
  return value ? value : null;
}

/** Same path, other params and hash; `preview` set to `id`, or removed for null. */
export function hrefWithPreview(
  loc: { pathname: string; search: string; hash: string },
  id: string | null,
): string {
  const params = new URLSearchParams(loc.search);
  if (id === null) params.delete(PREVIEW_PARAM);
  else params.set(PREVIEW_PARAM, id);
  const query = params.toString();
  return `${loc.pathname}${query ? `?${query}` : ''}${loc.hash}`;
}

export function frameSrc(loc: { pathname: string }, id: string, mode?: 'page' | 'thumb'): string {
  const source = `${loc.pathname}?${FRAME_PARAM}=${encodeURIComponent(id)}`;
  return mode ? `${source}&${FRAME_MODE_PARAM}=${mode}` : source;
}

/** The lightbox entry on `history.state`, or null when missing or malformed. */
export function readLightboxState(state: unknown): LightboxState | null {
  if (!state || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[LIGHTBOX_STATE_KEY];
  if (!value || typeof value !== 'object') return null;
  const { order, pushed } = value as Record<string, unknown>;
  if (!Array.isArray(order) || !order.every((item) => typeof item === 'string')) return null;
  if (typeof pushed !== 'boolean') return null;
  return { order: [...order], pushed };
}

/** A copy of `state` with the lightbox entry set, or deleted for null. Other keys are kept. */
export function withLightboxState(state: unknown, value: LightboxState | null): Record<string, unknown> {
  const next: Record<string, unknown> =
    state && typeof state === 'object' ? { ...(state as Record<string, unknown>) } : {};
  if (value === null) delete next[LIGHTBOX_STATE_KEY];
  else next[LIGHTBOX_STATE_KEY] = { order: [...value.order], pushed: value.pushed };
  return next;
}

/**
 * The order to step through: the stored list when it holds the open id, else the
 * fallback when it does, else just the open id. Unknown ids are dropped. Null when
 * the open id itself is unknown.
 */
export function resolveOrder(
  openId: string,
  stored: readonly string[] | null,
  fallback: readonly string[],
  known: ReadonlySet<string>,
): string[] | null {
  if (!known.has(openId)) return null;
  for (const list of [stored, fallback]) {
    if (!list) continue;
    const filtered = list.filter((id) => known.has(id));
    if (filtered.includes(openId)) return [...new Set(filtered)];
  }
  return [openId];
}

export type KeyLike = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
};

/** Plain ArrowLeft/ArrowRight/Escape that nothing handled, outside an editable element. */
export function shouldForwardKey(event: KeyLike): boolean {
  if (!KEYS.includes(event.key)) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (event.defaultPrevented) return false;
  const target = event.target;
  if (target) {
    if (target.isContentEditable) return false;
    if (typeof target.tagName === 'string' && EDITABLE_TAGS.includes(target.tagName.toUpperCase())) return false;
  }
  return true;
}

export function parseKeyMessage(data: unknown): LightboxKey | null {
  if (!data || typeof data !== 'object') return null;
  const { type, key } = data as Record<string, unknown>;
  if (type !== LIGHTBOX_KEY_MESSAGE || typeof key !== 'string' || !KEYS.includes(key)) return null;
  return key as LightboxKey;
}

/**
 * What a `popstate` (or a fresh load) means for the lightbox. A fragment navigation
 * from inside the open dialog arrives with null state while the URL still holds
 * `preview`; that closes by replace instead of reopening.
 */
export function classifyNavigation(input: {
  previewId: string | null;
  known: ReadonlySet<string>;
  state: unknown;
  isOpen: boolean;
  hash: string;
  openHash: string;
}): NavigationAction {
  if (input.previewId === null) return 'close';
  if (!input.known.has(input.previewId)) return 'strip';
  if (input.isOpen && readLightboxState(input.state) === null && input.hash !== input.openHash) {
    return 'close-replace';
  }
  return 'open';
}
