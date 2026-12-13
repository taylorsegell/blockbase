import { useEffect, useLayoutEffect, useMemo } from 'react';
import { entries } from 'virtual:blockbase-catalog';
import { GenericBlock } from './GenericBlock';
import { PreviewFrame } from './PreviewFrame';
import { placeEntry } from '../lib/buckets';
import { FRAME_MODE_PARAM, FRAME_PARAM, LIGHTBOX_KEY_MESSAGE, readQueryParam, shouldForwardKey } from '../lib/lightbox-url';
import { THUMB_MESSAGE, THUMB_MODE } from '../lib/hover-preview';
import { installThumbGuards, watchThumbState } from './thumbGuards';
import '../styles/jarvis-preview.css';

/**
 * The document inside a preview iframe (`/?frame=<componentId>`): one block in the
 * block page's stage markup, no catalog chrome. The id is only looked up in the
 * virtual module's entries, never used as a path.
 */
export function BlockFrame() {
  const componentId = readQueryParam(window.location.search, FRAME_PARAM);
  const mode = readQueryParam(window.location.search, FRAME_MODE_PARAM);
  const page = mode === 'page';
  // Hover preview frame (`&mode=thumb`): guarded, reports ready or failed, no key forwarding.
  const thumb = mode === THUMB_MODE;
  const entry = useMemo(() => {
    const found = componentId ? entries.find((item) => item.componentId === componentId) : undefined;
    return found ? placeEntry(found) : undefined;
  }, [componentId]);

  useEffect(() => {
    if (thumb || page) return;
    const onKey = (event: KeyboardEvent) => {
      if (window.parent === window || !shouldForwardKey(event as unknown as Parameters<typeof shouldForwardKey>[0])) return;
      window.parent.postMessage({ type: LIGHTBOX_KEY_MESSAGE, key: event.key }, window.location.origin);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [thumb, page]);

  // Before GenericBlock's passive effect starts the block import.
  useLayoutEffect(() => {
    if (thumb) installThumbGuards();
  }, [thumb]);

  useEffect(() => {
    if (!thumb || window.parent === window || !componentId) return;
    const post = (state: 'ready' | 'failed') =>
      window.parent.postMessage({ type: THUMB_MESSAGE, id: componentId, state }, window.location.origin);
    if (!entry) {
      post('failed');
      return;
    }
    const stage = document.querySelector('.preview-stage');
    if (!stage) return;
    return watchThumbState(stage, post);
  }, [thumb, componentId, entry]);

  if (!entry) {
    return (
      <p role="alert" className="px-8 py-10 text-sm text-muted-foreground">
        Unknown block.
      </p>
    );
  }

  return (
    <div className={page ? 'preview-page' : 'preview-canvas h-dvh overflow-auto'} style={thumb ? { overflow: 'hidden' } : undefined}>
      <div
        className={page ? 'preview-stage flex min-h-dvh' : 'preview-stage flex min-h-full px-4 py-8 sm:px-8 sm:py-10'}
        data-jarvis-preview={entry.category === 'jarvis' && entry.slug !== 'jarvis-chat-shell' ? '' : undefined}
      >
        <PreviewFrame blockKey={entry.componentId}>
          <GenericBlock key={entry.componentId} entry={entry} />
        </PreviewFrame>
      </div>
    </div>
  );
}
