import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PREVIEW_PARAM,
  classifyNavigation,
  hrefWithPreview,
  readLightboxState,
  readQueryParam,
  resolveOrder,
  withLightboxState,
} from '../lib/lightbox-url';

export type LightboxOpener = { element: HTMLElement | null; label: string | null };

type Options = {
  /** The catalog has loaded; before that no id can be validated. */
  ready: boolean;
  known: ReadonlySet<string>;
  /** Order for a fresh tab or shared link, rebuilt from the hash route. */
  getFallbackIds: () => string[];
};

const NO_OPENER: LightboxOpener = { element: null, label: null };

/**
 * Lightbox state lives in the URL (`?preview=<id>`) and `history.state.bbLightbox`
 * (`{ order, pushed }`). Open pushes one entry, a step replaces it, close goes back
 * when this session pushed the entry and replaces otherwise.
 */
export function usePreviewLightbox({ ready, known, getFallbackIds }: Options) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const [opener, setOpener] = useState<LightboxOpener>(NO_OPENER);

  // Listeners register once and read current values through refs.
  const readyRef = useRef(ready);
  const knownRef = useRef(known);
  const fallbackRef = useRef(getFallbackIds);
  readyRef.current = ready;
  knownRef.current = known;
  fallbackRef.current = getFallbackIds;

  const isOpenRef = useRef(false);
  const openIdRef = useRef<string | null>(null);
  const orderRef = useRef<string[]>([]);
  const openHashRef = useRef('');
  const goingBackRef = useRef(false);

  const setOpen = useCallback((id: string, ids: string[]) => {
    isOpenRef.current = true;
    openIdRef.current = id;
    orderRef.current = ids;
    openHashRef.current = window.location.hash;
    setOpenId(id);
    setOrder(ids);
  }, []);

  const setClosed = useCallback(() => {
    isOpenRef.current = false;
    openIdRef.current = null;
    orderRef.current = [];
    goingBackRef.current = false;
    setOpenId(null);
    setOrder([]);
  }, []);

  /** Drop `preview` and the lightbox state from the current entry, without a new entry. */
  const closeByReplace = useCallback(() => {
    window.history.replaceState(
      withLightboxState(window.history.state, null),
      '',
      hrefWithPreview(window.location, null),
    );
    setClosed();
  }, [setClosed]);

  /** Open or close from the URL and history state (popstate, fresh load). */
  const derive = useCallback(() => {
    const previewId = readQueryParam(window.location.search, PREVIEW_PARAM);
    const action = classifyNavigation({
      previewId,
      known: knownRef.current,
      state: window.history.state,
      isOpen: isOpenRef.current,
      hash: window.location.hash,
      openHash: openHashRef.current,
    });
    if (action === 'close') {
      setClosed();
      return;
    }
    if (action === 'strip' || action === 'close-replace' || previewId === null) {
      closeByReplace();
      return;
    }
    const stored = readLightboxState(window.history.state);
    const ids = resolveOrder(previewId, stored?.order ?? null, fallbackRef.current(), knownRef.current);
    if (!ids) {
      closeByReplace();
      return;
    }
    if (!stored) {
      // Fresh load or shared link: record the order so a reload keeps it; close replaces.
      window.history.replaceState(
        withLightboxState(window.history.state, { order: ids, pushed: false }),
        '',
        window.location.href,
      );
    }
    setOpen(previewId, ids);
  }, [closeByReplace, setClosed, setOpen]);

  useEffect(() => {
    const onPopState = () => {
      goingBackRef.current = false;
      // Before the catalog loads every id looks unknown; the ready derivation handles it.
      if (!readyRef.current) return;
      derive();
    };
    const onHashChange = () => {
      if (!readyRef.current) return;
      if (isOpenRef.current && window.location.hash !== openHashRef.current) closeByReplace();
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [closeByReplace, derive]);

  // Fresh load: derive once the catalog is ready.
  useEffect(() => {
    if (ready) derive();
  }, [ready, derive]);

  // The open entry left the catalog.
  useEffect(() => {
    if (ready && isOpenRef.current && openIdRef.current && !known.has(openIdRef.current)) closeByReplace();
  }, [ready, known, closeByReplace]);

  const open = useCallback(
    (componentId: string, orderedIds: string[], openerLabel: string) => {
      if (!knownRef.current.has(componentId)) return;
      const ids = resolveOrder(componentId, orderedIds, [], knownRef.current) ?? [componentId];
      const active = document.activeElement;
      setOpener({
        element: active instanceof HTMLElement && active.classList.contains('hairline-tile') ? active : null,
        label: openerLabel,
      });
      window.history.pushState(
        withLightboxState(window.history.state, { order: ids, pushed: true }),
        '',
        hrefWithPreview(window.location, componentId),
      );
      setOpen(componentId, ids);
    },
    [setOpen],
  );

  const step = useCallback(
    (direction: 1 | -1) => {
      const current = openIdRef.current;
      if (!isOpenRef.current || current === null) return;
      const ids = orderRef.current;
      const next = ids[ids.indexOf(current) + direction];
      if (next === undefined) return;
      const pushed = readLightboxState(window.history.state)?.pushed ?? false;
      window.history.replaceState(
        withLightboxState(window.history.state, { order: ids, pushed }),
        '',
        hrefWithPreview(window.location, next),
      );
      openIdRef.current = next;
      setOpenId(next);
    },
    [],
  );

  const close = useCallback(() => {
    if (!isOpenRef.current || goingBackRef.current) return;
    if (readLightboxState(window.history.state)?.pushed) {
      // popstate derives the closed state from the previous entry.
      goingBackRef.current = true;
      isOpenRef.current = false;
      window.history.back();
      return;
    }
    closeByReplace();
  }, [closeByReplace]);

  return { openId, order, open, step, close, opener };
}
