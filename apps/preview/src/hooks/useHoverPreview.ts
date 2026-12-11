import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createHoverStore } from '../lib/hover-preview';

// One store for the whole page, so at most one hover frame exists across every grid.
function canShow(): boolean {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return false;
  if (document.visibilityState !== 'visible') return false;
  return !document.getElementById('root')?.inert;
}

const store = createHoverStore({ canShow });

/** The layer reports a block that failed or never became ready. */
export const failPreview = store.fail;

let listening = 0;
let detach: (() => void) | null = null;

function attachGlobalListeners(): () => void {
  const onScroll = () => store.cancel();
  const onVisibility = () => {
    if (document.visibilityState !== 'visible') store.cancel();
  };
  const onHash = () => store.reset();
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('hashchange', onHash);
  const root = document.getElementById('root');
  const observer = new MutationObserver(() => {
    if (root?.inert) store.reset();
  });
  if (root) observer.observe(root, { attributes: true, attributeFilter: ['inert'] });
  return () => {
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('hashchange', onHash);
    observer.disconnect();
  };
}

export function useHoverPreview(ids: readonly string[]) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const idsKey = ids.join('\n');

  // (a) Global listeners, registered once per mounted grid and shared.
  useEffect(() => {
    if (listening++ === 0) detach = attachGlobalListeners();
    return () => {
      if (--listening === 0) {
        detach?.();
        detach = null;
      }
    };
  }, []);

  // (b) Unmount: drop the frame only when it belongs to this grid.
  useEffect(
    () => () => {
      const { mounted, pending } = store.getState();
      const own = idsRef.current;
      if ((mounted !== null && own.includes(mounted)) || (pending !== null && own.includes(pending))) store.reset();
    },
    [],
  );

  // (c) Prune: the hovered tile left this grid's list (a filter removed it).
  // Only ids this grid listed before the change count, so one grid never prunes another's frame.
  const previousKey = useRef(idsKey);
  useEffect(() => {
    const before = previousKey.current.split('\n');
    const now = idsKey.split('\n');
    previousKey.current = idsKey;
    const removed = (id: string | null) => id !== null && before.includes(id) && !now.includes(id);
    const { mounted, pending } = store.getState();
    if (removed(mounted) || removed(pending)) store.reset();
  }, [idsKey]);

  return { state, enter: store.enter, leave: store.leave, dismiss: store.reset };
}
