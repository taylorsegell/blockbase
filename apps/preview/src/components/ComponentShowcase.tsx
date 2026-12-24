import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { CodeXml, Component } from 'lucide-react';
import type { CatalogEntry } from '../library/types';
import { ArkitectScope } from './arkitect-scope';
import { SourcePanel } from './SourcePanel';
import { useTheme } from './theme-provider';
import './component-showcase.css';

type Face = 'preview' | 'code';

// The perspective lives in the keyframes. As a property it would move a preview's fixed-position content at rest.
const turned = (degrees: number) => ({ transform: `perspective(1600px) rotateY(${degrees}deg)` });
const TURN_AWAY = { frames: [turned(0), turned(90)], timing: { duration: 160, easing: 'ease-in' } };
const TURN_BACK = { frames: [turned(-90), turned(0)], timing: { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' } };

/**
 * Flips between a component's live preview and its source. The preview stays mounted at full size while the
 * code shows, and is never put inside ArkitectScope, so it renders exactly as it does without the showcase.
 * Key it by componentId: a new revision keeps the shown side, and another component opens on the preview.
 */
export function ComponentShowcase({ entry, children }: { entry: CatalogEntry; children: ReactNode }) {
  const { mode } = useTheme();
  /** The side in view, and the side asked for. They differ only during the first half of a turn. */
  const [shown, setShown] = useState<Face>('preview');
  const [target, setTarget] = useState<Face>('preview');
  const [selected, setSelected] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const turn = useRef<Animation | null>(null);
  const next: Face = target === 'preview' ? 'code' : 'preview';
  const hidden = shown === 'code';

  useEffect(() => () => turn.current?.cancel(), []);

  function flip(to: Face) {
    turn.current?.cancel();
    turn.current = null;
    setTarget(to);
    const element = stage.current;
    if (!element || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(to);
      return;
    }
    const away = element.animate(TURN_AWAY.frames, TURN_AWAY.timing);
    turn.current = away;
    // A cancelled animation never finishes, so only the newest press swaps the sides.
    away.onfinish = () => {
      // Swap and start the second half before the browser paints, so the old side never flashes back.
      flushSync(() => setShown(to));
      turn.current = element.animate(TURN_BACK.frames, TURN_BACK.timing);
    };
  }

  return (
    <div className="component-showcase">
      <div className="showcase-scope">
        <ArkitectScope theme={mode}>
          <div className="showcase-toolbar">
            <button ref={button} type="button" className="showcase-button" onClick={() => flip(next)}>
              {next === 'code' ? <CodeXml aria-hidden="true" className="size-4" /> : <Component aria-hidden="true" className="size-4" />}
              {next === 'code' ? 'Show code' : 'Show preview'}
            </button>
          </div>
        </ArkitectScope>
      </div>
      <div ref={stage} className="showcase-stage">
        <div className="showcase-face showcase-preview" inert={hidden} aria-hidden={hidden || undefined}>
          {children}
        </div>
        {shown === 'code' ? (
          <div
            className="showcase-face showcase-scope showcase-code"
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented) return;
              event.preventDefault();
              button.current?.focus();
              flip('preview');
            }}
          >
            <ArkitectScope theme={mode}>
              <SourcePanel entry={entry} selected={selected} onSelect={setSelected} />
            </ArkitectScope>
          </div>
        ) : null}
      </div>
    </div>
  );
}
