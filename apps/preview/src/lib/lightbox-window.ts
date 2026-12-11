// Pure helpers for the lightbox's 3-frame window: which ids are mounted around the
// open id, and which neighbor to mount next. No imports, erasable TypeScript only.

export const MAX_FRAMES = 3;

/** Mounted ids within 1 of the open id, plus the open id, in list order. */
export function windowAfterOpenChange(
  mounted: readonly string[],
  order: readonly string[],
  openId: string,
): string[] {
  const at = order.indexOf(openId);
  const keep = new Set(mounted.filter((id) => {
    const index = order.indexOf(id);
    return index >= 0 && at >= 0 && Math.abs(index - at) <= 1;
  }));
  keep.add(openId);
  const inOrder = order.filter((id) => keep.has(id));
  return (inOrder.length ? inOrder : [openId]).slice(0, MAX_FRAMES);
}

/**
 * The next neighbor to mount, or null. Waits until the open id and every mounted id
 * have loaded; the neighbor in the direction of travel goes first.
 */
export function nextToMount(input: {
  mounted: readonly string[];
  loaded: ReadonlySet<string>;
  order: readonly string[];
  openId: string;
  direction: 1 | -1;
}): string | null {
  const { mounted, loaded, order, openId, direction } = input;
  if (mounted.length >= MAX_FRAMES) return null;
  if (!loaded.has(openId) || !mounted.every((id) => loaded.has(id))) return null;
  const at = order.indexOf(openId);
  if (at < 0) return null;
  for (const candidate of [order[at + direction], order[at - direction]]) {
    if (candidate !== undefined && !mounted.includes(candidate)) return candidate;
  }
  return null;
}

/** Slide offset of `id` from the open slide: -1 left, 0 open, 1 right. */
export function relativePosition(order: readonly string[], id: string, openId: string): number {
  return order.indexOf(id) - order.indexOf(openId);
}

export function neighborIds(order: readonly string[], openId: string): { prev: string | null; next: string | null } {
  const at = order.indexOf(openId);
  if (at < 0) return { prev: null, next: null };
  return { prev: order[at - 1] ?? null, next: order[at + 1] ?? null };
}

/** Loaded ids that are still mounted; a frame that left the window must load again. */
export function pruneLoaded(loaded: ReadonlySet<string>, mounted: readonly string[]): Set<string> {
  return new Set(mounted.filter((id) => loaded.has(id)));
}
