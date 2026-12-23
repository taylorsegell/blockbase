// The id each page entry carries on `history.state`. No imports and erasable
// TypeScript only, so `node --test` can load this file directly.

export const ENTRY_STATE_KEY = 'bbEntry';

export function readEntryId(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[ENTRY_STATE_KEY];
  return typeof value === 'string' && value ? value : null;
}

/** A copy of `state` with the entry id set. Other keys are kept. */
export function withEntryId(state: unknown, id: string): Record<string, unknown> {
  return { ...(state && typeof state === 'object' ? (state as Record<string, unknown>) : {}), [ENTRY_STATE_KEY]: id };
}
