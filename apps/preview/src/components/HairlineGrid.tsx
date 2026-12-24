import { useCallback, useRef, useState, type PointerEvent, type ReactNode, type Ref } from 'react';
import { motion, useInView, useReducedMotion } from 'framer-motion';
import { Eye } from 'lucide-react';
import { useHoverPreview } from '../hooks/useHoverPreview';
import { HoverPreviewLayer } from './HoverPreviewLayer';

// Adapted from cmp_local_interactive-values-grid: hairline cells, crosshair
// joints, and a spotlight that follows the pointer. Every cell draws all four
// corner marks; shared corners land on the same pixel, so any column count works.

export type HairlineTile = {
  key: string;
  meta: string;
  title: string;
  description: ReactNode;
  label: string;
  onOpen: () => void;
  /** Catalog component id; when set, hovering the tile shows a live miniature of the block. */
  previewId?: string;
  /** Secondary actions, shown in the cell's corner on hover or focus. */
  tools?: ReactNode;
};

const CORNERS = ['tl', 'tr', 'bl', 'br'] as const;

function Crosshair({ corner }: { corner: (typeof CORNERS)[number] }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 13 13" className="hairline-cross" data-corner={corner}>
      <path d="M6.5 1.5v10M1.5 6.5h10" />
    </svg>
  );
}

function trackPointer(event: PointerEvent<HTMLButtonElement>) {
  const target = event.currentTarget;
  const { left, top } = target.getBoundingClientRect();
  target.style.setProperty('--mx', `${event.clientX - left}px`);
  target.style.setProperty('--my', `${event.clientY - top}px`);
}

function CardPreviewStage({ id, name }: { id: string; name: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const inView = useInView(stage, { amount: 'some', margin: '240px 0px' });
  const [failed, setFailed] = useState(false);
  const markFailed = useCallback(() => setFailed(true), []);

  return (
    <div ref={stage} className="hairline-preview-stage" aria-hidden="true">
      <Eye size={20} strokeWidth={1.5} />
      {inView && !failed ? (
        <HoverPreviewLayer id={id} name={name} visible fitContent onFailure={markFailed} />
      ) : null}
    </div>
  );
}

export function HairlineGrid({
  tiles,
  className = '',
  showPreviewStage = false,
  ref,
}: { tiles: HairlineTile[]; className?: string; showPreviewStage?: boolean; ref?: Ref<HTMLUListElement> }) {
  const reduceMotion = useReducedMotion();
  const hover = useHoverPreview(showPreviewStage ? [] : tiles.flatMap((tile) => (tile.previewId ? [tile.previewId] : [])));

  return (
    <ul ref={ref} className={`hairline-grid ${className}${showPreviewStage ? ' hairline-previews' : ''}`}>
      {tiles.map((tile, index) => (
        <motion.li
          key={tile.key}
          className="hairline-cell"
          initial={reduceMotion ? false : { opacity: 0, y: 12 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{
            duration: 0.5,
            delay: reduceMotion ? 0 : Math.min(index, 11) * 0.04,
            ease: [0.16, 1, 0.3, 1],
          }}
          onPointerEnter={(event) => {
            if (!showPreviewStage && event.pointerType !== 'touch' && tile.previewId) hover.enter(tile.previewId);
          }}
          onPointerLeave={() => {
            if (!showPreviewStage && tile.previewId) hover.leave(tile.previewId);
          }}
        >
          {showPreviewStage && tile.previewId ? (
            <CardPreviewStage id={tile.previewId} name={tile.title} />
          ) : null}
          <button
            type="button"
            className="hairline-tile"
            aria-label={tile.label}
            onClick={() => {
              hover.dismiss();
              tile.onOpen();
            }}
            onFocus={(event) => {
              if (!showPreviewStage && tile.previewId && event.currentTarget.matches(':focus-visible')) hover.enter(tile.previewId);
            }}
            onBlur={() => {
              if (!showPreviewStage && tile.previewId) hover.leave(tile.previewId);
            }}
            onPointerMove={trackPointer}
          >
            <span className="hairline-meta tabular-nums">{tile.meta}</span>
            <span className="hairline-title">{tile.title}</span>
            {tile.description ? <span className="hairline-description">{tile.description}</span> : null}
          </button>
          {!showPreviewStage && tile.previewId && hover.state.mounted === tile.previewId ? (
            <HoverPreviewLayer
              key={tile.previewId}
              id={tile.previewId}
              name={tile.title}
              visible={hover.state.visible}
            />
          ) : null}
          {tile.tools ? <div className="hairline-tools">{tile.tools}</div> : null}
          {CORNERS.map((corner) => (
            <Crosshair key={corner} corner={corner} />
          ))}
        </motion.li>
      ))}
    </ul>
  );
}
