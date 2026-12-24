import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { randomKey } from '../lib/random-key';
import { readEntryId, withEntryId } from '../lib/history-entry';

/**
 * The hash route plus the scroll position of its page. Every page entry carries an id on
 * `history.state`: a new page starts at the top, and back or forward returns to the offset
 * the entry was left at. The lightbox copies the state of the entry it opens from, so its
 * entries share the page's id and opening or closing it never moves the page.
 */
export function useHashRoute<T>(readRoute: () => T) {
  const [route, setRoute] = useState(readRoute);
  const scrollRef = useRef<HTMLDivElement>(null);
  const saved = useRef(new Map<string, number>());
  const entry = useRef<string | null>(null);
  const pending = useRef<number | null>(null);
  const read = useRef(readRoute);
  read.current = readRoute;

  const sync = useCallback(() => {
    const stored = readEntryId(window.history.state);
    if (stored !== null && stored === entry.current) return;
    // The page being left is still in the document here; React renders the next one after this.
    if (entry.current !== null && pending.current === null && scrollRef.current) {
      saved.current.set(entry.current, scrollRef.current.scrollTop);
    }
    const id = stored ?? randomKey();
    if (stored === null) {
      window.history.replaceState(withEntryId(window.history.state, id), '', window.location.href);
    }
    entry.current = id;
    pending.current = saved.current.get(id) ?? 0;
    setRoute(read.current());
  }, []);

  useEffect(() => {
    sync();
    const onHash = () => {
      sync();
      setRoute(read.current());
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', onHash);
    };
  }, [sync]);

  useLayoutEffect(() => {
    if (pending.current === null) return;
    if (scrollRef.current) scrollRef.current.scrollTop = pending.current;
    pending.current = null;
  }, [route]);

  /** Go to `hash` in one synchronous step, so a lightbox entry can be pushed right after it. */
  const push = useCallback(
    (hash: string) => {
      window.history.pushState(null, '', hash);
      sync();
    },
    [sync],
  );

  return { route, scrollRef, push };
}
