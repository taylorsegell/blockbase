import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { failPreview } from '../hooks/useHoverPreview';
import {
  READY_TIMEOUT_MS,
  contentFit,
  parseThumbMessage,
  previewGeometry,
  thumbSrc,
  type ContentBox,
  type PreviewGeometry,
} from '../lib/hover-preview';
import { measureContentBox, onceSettled } from '../lib/content-box';
import '../styles/hover-preview.css';

/**
 * A live, non-interactive miniature of one block over its tile. Mounted by
 * HairlineGrid for the single tile the hover store holds; shown once the frame
 * reports `ready` and the store says visible. `fitContent` (card stages) zooms in on a
 * block much smaller than the frame, so its text stays readable.
 */
export function HoverPreviewLayer({
  id,
  name,
  visible,
  onFailure,
  fitContent = false,
}: { id: string; name: string; visible: boolean; onFailure?: () => void; fitContent?: boolean }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [geometry, setGeometry] = useState<PreviewGeometry | null>(null);
  const [ready, setReady] = useState(false);
  const [box, setBox] = useState<ContentBox | null>(null);
  const [src] = useState(() => thumbSrc(window.location, id));

  // Size: one synchronous measure for the first paint, then follow grid reflows.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const measure = (width: number, height: number) => {
      const next = previewGeometry(width, height);
      setGeometry((prev) =>
        prev && next && prev.width === next.width && prev.height === next.height && prev.scale === next.scale
          ? prev
          : next,
      );
    };
    const rect = layer.getBoundingClientRect();
    measure(rect.width, rect.height);
    const observer = new ResizeObserver((records) => {
      const box = records[records.length - 1]?.contentRect;
      if (box) measure(box.width, box.height);
    });
    observer.observe(layer);
    return () => observer.disconnect();
  }, []);

  // Readiness from the frame, checked for origin, source and id; fail on timeout.
  useEffect(() => {
    if (ready) return;
    const fail = onFailure ?? (() => failPreview(id));
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const message = parseThumbMessage(event.data);
      if (!message || message.id !== id) return;
      if (message.state === 'ready') {
        if (fitContent) setBox(measureContentBox(frameRef.current));
        setReady(true);
      } else fail();
    };
    window.addEventListener('message', onMessage);
    const timer = window.setTimeout(fail, READY_TIMEOUT_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
  }, [fitContent, id, onFailure, ready]);

  // One more measurement when fonts, images and entrance motion have settled.
  useEffect(() => {
    if (!ready || !fitContent) return;
    return onceSettled(frameRef.current, () => setBox(measureContentBox(frameRef.current)));
  }, [fitContent, ready]);

  // Focus belt: if block code still pulls focus into the frame, give it back.
  useEffect(() => {
    const opener = document.activeElement;
    let timer = 0;
    const onBlur = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const frame = frameRef.current;
        if (!frame || document.activeElement !== frame) return;
        frame.blur();
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
      }, 0);
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(timer);
    };
  }, []);

  const fit = geometry && contentFit(geometry, box);

  return (
    <div
      ref={layerRef}
      className="hover-preview"
      aria-hidden="true"
      inert
      data-shown={visible && ready ? '' : undefined}
    >
      <iframe
        ref={frameRef}
        className="hover-preview-frame"
        sandbox="allow-scripts allow-same-origin"
        src={src}
        title={`${name}, preview`}
        tabIndex={-1}
        style={
          geometry
            ? { width: geometry.width, height: geometry.height, transform: fit ? `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})` : `scale(${geometry.scale})` }
            : { display: 'none' }
        }
      />
      <div className="hover-preview-name">{name}</div>
    </div>
  );
}
