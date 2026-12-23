import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { categoryLabel } from './category-mark';
import { frameSrc, parseKeyMessage, shouldForwardKey } from '../lib/lightbox-url';
import { neighborIds, nextToMount, pruneLoaded, relativePosition, windowAfterOpenChange } from '../lib/lightbox-window';
import type { LightboxOpener } from '../hooks/usePreviewLightbox';
import type { CatalogEntry, Collection } from '../library/types';
import { BlockCollectionControls } from './BlockCollectionControls';
import { CopyButton } from './BlockHandoff';
import '../styles/preview-lightbox.css';

/** 'live': previous/next run in their own frames; 'placeholder': only the open block does. */
const NEIGHBOR_MODE: 'live' | 'placeholder' = 'live';

const ACTION_CLASS =
  'preview-lightbox-action inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-md border bg-background px-2.5 text-[0.8125rem] font-medium text-foreground transition-colors hover:bg-accent';

type Props = {
  entriesById: Map<string, CatalogEntry>;
  openId: string;
  order: string[];
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
  opener: LightboxOpener;
  collections: Collection[];
  writable: boolean;
  /** A failed write; the page's own error line is behind the dialog. */
  error: string | null;
  onToggleFavorite: (block: CatalogEntry) => void;
  onChangeMembership: (block: CatalogEntry, value: string) => void;
};

const EDITABLE = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

/** Mounted frames around the open id; neighbors mount after the open frame has loaded. */
function useFrameWindow(openId: string, order: string[]) {
  const [mounted, setMounted] = useState<string[]>([openId]);
  const [loaded, setLoaded] = useState<Set<string>>(() => new Set());
  const [seen, setSeen] = useState(openId);
  const direction = useRef<1 | -1>(1);

  // A new open id updates the window and the loaded set in the same render.
  if (seen !== openId) {
    const delta = order.indexOf(openId) - order.indexOf(seen);
    if (delta !== 0) direction.current = delta > 0 ? 1 : -1;
    const nextMounted = windowAfterOpenChange(mounted, order, openId);
    setSeen(openId);
    setMounted(nextMounted);
    setLoaded(pruneLoaded(loaded, nextMounted));
  }

  useEffect(() => {
    if (NEIGHBOR_MODE !== 'live') return;
    const next = nextToMount({ mounted, loaded, order, openId, direction: direction.current });
    if (next === null) return;
    const mount = () =>
      setMounted((current) =>
        current.includes(next) ? current : windowAfterOpenChange([...current, next], order, openId),
      );
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(mount, { timeout: 1000 });
      return () => window.cancelIdleCallback(handle);
    }
    const handle = window.setTimeout(mount, 150);
    return () => window.clearTimeout(handle);
  }, [mounted, loaded, order, openId]);

  const markLoaded = (id: string) =>
    setLoaded((current) => (current.has(id) ? current : new Set(current).add(id)));

  const slides = NEIGHBOR_MODE === 'live' ? mounted : windowAfterOpenChange(order, order, openId);
  return { slides, loaded, markLoaded };
}

export function PreviewLightbox({
  entriesById,
  openId,
  order,
  onStep,
  onClose,
  opener,
  collections,
  writable,
  error,
  onToggleFavorite,
  onChangeMembership,
}: Props) {
  const entry = entriesById.get(openId);
  const closeRef = useRef<HTMLButtonElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const openIdRef = useRef(openId);
  openIdRef.current = openId;
  const toggleFavorite = () => {
    if (entry && writable) onToggleFavorite(entry);
  };
  const actions = useRef({ onStep, onClose, toggleFavorite });
  actions.current = { onStep, onClose, toggleFavorite };
  const openerRef = useRef(opener);
  const { slides, loaded, markLoaded } = useFrameWindow(openId, order);
  const { prev, next } = neighborIds(order, openId);

  // Modal setup: inert catalog root, body scroll lock, focus in; restore and refocus the opener.
  useEffect(() => {
    const root = document.getElementById('root');
    const wasInert = root?.inert ?? false;
    const overflow = document.body.style.overflow;
    if (root) root.inert = true;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      if (root) root.inert = wasInert;
      document.body.style.overflow = overflow;
      const { element, label } = openerRef.current;
      if (element?.isConnected) {
        element.focus({ preventScroll: true });
        return;
      }
      if (!label) return;
      for (const tile of document.querySelectorAll<HTMLElement>('.hairline-tile')) {
        if (tile.getAttribute('aria-label') === label) {
          tile.focus();
          return;
        }
      }
    };
  }, []);

  // Focus inside a neighbor frame (left there by a step, or taken by a block that focuses
  // itself on mount) would send keys to a frame whose messages are ignored.
  useEffect(() => {
    const reclaim = () => {
      const active = document.activeElement;
      if (
        active instanceof HTMLIFrameElement &&
        active !== frames.current.get(openIdRef.current) &&
        active.closest('.preview-lightbox')
      ) {
        closeRef.current?.focus();
      }
    };
    reclaim();
    // The parent window blurs when focus moves into a frame; activeElement updates after.
    const onBlur = () => window.setTimeout(reclaim, 0);
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [openId]);

  useEffect(() => {
    const act = (key: string) => {
      if (key === 'Escape') actions.current.onClose();
      else actions.current.onStep(key === 'ArrowLeft' ? -1 : 1);
    };
    const onKey = (event: KeyboardEvent) => {
      // The collection menu is a native select: while its list is open the browser keeps the
      // keys, so one that arrives here from the closed control still drives the dialog.
      const fromSelect = event.target instanceof HTMLSelectElement;
      const { key, altKey, ctrlKey, metaKey, shiftKey, defaultPrevented } = event;
      if (key.toLowerCase() === 's' && !altKey && !ctrlKey && !metaKey && !defaultPrevented) {
        if (event.repeat || event.isComposing) return;
        if (event.target instanceof Element && event.target.closest(EDITABLE)) return;
        event.preventDefault();
        actions.current.toggleFavorite();
        return;
      }
      const target = fromSelect ? null : (event.target as HTMLElement | null);
      if (!shouldForwardKey({ key, altKey, ctrlKey, metaKey, shiftKey, defaultPrevented, target })) return;
      event.preventDefault();
      act(event.key);
    };
    // CommandPalette is a native <dialog>; keep it from opening inside the inert root.
    const onPaletteKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.stopPropagation();
        event.preventDefault();
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const frame = frames.current.get(openIdRef.current);
      if (!frame || event.source !== frame.contentWindow) return;
      const key = parseKeyMessage(event.data);
      if (key) act(key);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onPaletteKey, true);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onPaletteKey, true);
      window.removeEventListener('message', onMessage);
    };
  }, []);

  if (!entry) return null;

  return createPortal(
    <div className="preview-lightbox" role="dialog" aria-modal="true" aria-labelledby="preview-lightbox-title">
      <div className="preview-lightbox-header">
        <div className="preview-lightbox-heading">
          <h2 id="preview-lightbox-title" className="preview-lightbox-title" aria-live="polite">
            {entry.displayName}
          </h2>
          {error ? (
            <p role="alert" className="preview-lightbox-subtitle">{error}</p>
          ) : (
            <p className="preview-lightbox-subtitle">{categoryLabel(entry.category)}</p>
          )}
        </div>
        <div className="preview-lightbox-actions">
          <BlockCollectionControls
            block={entry}
            collections={collections}
            writable={writable}
            onToggleFavorite={onToggleFavorite}
            onChangeMembership={onChangeMembership}
            controlClassName={ACTION_CLASS}
            favoriteShortcut="S"
          />
          <CopyButton
            key={openId}
            icon="id"
            label="Copy ID"
            copiedLabel="Copied ID"
            text={openId}
            className={`${ACTION_CLASS} max-md:[&>span]:hidden`}
          />
          <a href={`#block/${encodeURIComponent(openId)}`} className={ACTION_CLASS}>
            <span className="max-md:sr-only">Open block page</span>
            <ArrowUpRight className="size-3.5" />
          </a>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close preview" className={ACTION_CLASS}>
            <X className="size-4" />
          </button>
        </div>
      </div>
      {slides.map((id) => {
        const rel = relativePosition(order, id, openId);
        const isOpen = id === openId;
        const name = entriesById.get(id)?.displayName ?? id;
        const live = isOpen || NEIGHBOR_MODE === 'live';
        return (
          <div
            key={id}
            className="preview-lightbox-slide"
            style={{ '--rel': String(rel) } as CSSProperties}
            data-open={isOpen ? '' : undefined}
            data-side={rel < 0 ? 'prev' : rel > 0 ? 'next' : undefined}
          >
            <div className="preview-lightbox-poster">{name}</div>
            {live ? (
              <iframe
                ref={(node) => {
                  if (node) frames.current.set(id, node);
                  else frames.current.delete(id);
                }}
                className="preview-lightbox-frame"
                src={frameSrc(window.location, id)}
                title={`${name}, live`}
                data-loaded={loaded.has(id) ? '' : undefined}
                onLoad={() => markLoaded(id)}
                inert={!isOpen}
                tabIndex={isOpen ? undefined : -1}
                aria-hidden={isOpen ? undefined : true}
              />
            ) : null}
            {!isOpen && (rel === -1 || rel === 1) ? (
              <button
                type="button"
                className="preview-lightbox-peek"
                tabIndex={-1}
                aria-hidden={true}
                onClick={() => onStep(rel < 0 ? -1 : 1)}
              />
            ) : null}
          </div>
        );
      })}
      {prev !== null ? (
        <button type="button" className="preview-lightbox-arrow" data-side="prev" aria-label="Previous block" onClick={() => onStep(-1)}>
          <ChevronLeft className="size-4" />
        </button>
      ) : null}
      {next !== null ? (
        <button type="button" className="preview-lightbox-arrow" data-side="next" aria-label="Next block" onClick={() => onStep(1)}>
          <ChevronRight className="size-4" />
        </button>
      ) : null}
    </div>,
    document.body,
  );
}
