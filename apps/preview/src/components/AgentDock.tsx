import { GripVertical, Minus } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  AGENT_BAR_CLEARANCE,
  AGENT_BAR_MAX_WIDTH_REM,
  MINI_BAR_HEIGHT_REM,
  SIDEBAR_COLUMN_MIN_WIDTH,
  agentBarLeft,
  agentPositionAt,
  clampAgentPosition,
  dockPlacement,
  parseAgentLayoutMessage,
  readAgentDismissed,
  readAgentMinimised,
  readAgentPosition,
  writeAgentDismissed,
  writeAgentMinimised,
  writeAgentPosition,
  type AgentLayoutMode,
  type CatalogAgentView,
  type DockPlacement,
} from '@/lib/agent-dock';
import { parseEmbeddedParams } from '@/lib/embedded-params';

function dismissalStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const PLACEMENT_CLASS: Record<DockPlacement, string> = {
  bar: 'fixed bottom-0 z-40 flex items-center bg-transparent',
  column: 'relative h-dvh w-[clamp(20rem,28vw,26rem)] shrink-0 border-l bg-background',
  overlay: 'fixed inset-0 z-50 bg-background',
};

/** Horizontal room (rem) the bar keeps from the edges of the main area. */
const AREA_INSET_REM = 0.5;
/** How far one arrow key press moves the bar along the strip. */
const KEY_STEP = 0.05;

type Area = { left: number; width: number; rem: number };

/** The main area's horizontal span, inset from its edges; falls back to the window. */
function measureArea(): Area {
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const main = document.querySelector('.preview-shell > main');
  const rect = main?.getBoundingClientRect() ?? { left: 0, width: window.innerWidth };
  const inset = AREA_INSET_REM * rem;
  return { left: rect.left + inset, width: Math.max(0, rect.width - 2 * inset), rem };
}

/**
 * Hosts the isolated agent iframe on the catalog page: a slim bar in a strip at the bottom of
 * the main area (mini), a right column (sidebar), or a full-screen overlay (sidebar on a narrow
 * viewport). The iframe picks the mode with a strict layout message; the host only changes
 * classes and draws its own grip and minimise button beside the iframe, so the iframe never
 * moves in the DOM and never reloads. The Dismiss marker, the bar position and the minimised
 * choice are persisted (never when embedded). `onRestoreChange` hands the page a restore
 * function while the bar is available, in bar placement and minimised, and undefined otherwise;
 * `focus` is true only right after the user pressed Minimise, so the page moves focus to its
 * Show button once that button has rendered.
 */
export function AgentDock({
  view,
  dark,
  onRestoreChange,
}: {
  view: CatalogAgentView;
  dark: boolean;
  onRestoreChange?: (restore: (() => void) | undefined, focus: boolean) => void;
}) {
  const [url, setUrl] = useState<string | null>();
  const [mode, setMode] = useState<AgentLayoutMode>('mini');
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [embedded] = useState(() => parseEmbeddedParams(window.location.search).embedded);
  const [dismissed, setDismissed] = useState(() => readAgentDismissed(dismissalStorage(), embedded));
  const [position, setPosition] = useState(() => readAgentPosition(dismissalStorage(), embedded));
  const [minimised, setMinimised] = useState(() => readAgentMinimised(dismissalStorage(), embedded));
  const [area, setArea] = useState<Area>(measureArea);
  const [drag, setDrag] = useState<{ pointerId: number; startX: number; startLeft: number }>();
  const frame = useRef<HTMLIFrameElement>(null);
  const grip = useRef<HTMLDivElement>(null);
  // Set only by the user's Minimise / Show agent actions; consumed after the next commit.
  const focusAfter = useRef<'show' | 'grip' | null>(null);

  async function discover(signal?: AbortSignal) {
    try {
      const response = await fetch('/api/agent-panel', { signal });
      if (!response.ok) throw new Error('Agent unavailable');
      const data: { url: string | null } = await response.json();
      setUrl(data.url);
    } catch {
      if (!signal?.aborted) setUrl(null);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void discover(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${SIDEBAR_COLUMN_MIN_WIDTH}px)`);
    const update = () => setViewportWidth(window.innerWidth);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // Re-measure on window resize and whenever main changes size (sidebar open/close, column mode).
  useEffect(() => {
    const update = () => setArea(measureArea());
    const main = document.querySelector('.preview-shell > main');
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : undefined;
    if (main) observer?.observe(main);
    window.addEventListener('resize', update);
    update();
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  function updateContext() {
    if (!url) return;
    const agentOrigin = new URL(url).origin;
    frame.current?.contentWindow?.postMessage({ type: 'blockbase:agent-view', view, dark }, agentOrigin);
  }

  useEffect(() => {
    if (!url) return;
    const agentOrigin = new URL(url).origin;
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== agentOrigin) return;
      if (event.data?.type === 'blockbase:agent-ready') {
        updateContext();
        return;
      }
      const next = parseAgentLayoutMessage(event.data);
      if (next) setMode(next);
    }
    window.addEventListener('message', onMessage);
    updateContext();
    return () => window.removeEventListener('message', onMessage);
  }, [url, view, dark]);

  const placement = dockPlacement(mode, viewportWidth);
  const bar = placement === 'bar';
  const available = typeof url === 'string';
  const barShown = url === null ? !dismissed : available && bar && !minimised;
  useEffect(() => {
    const root = document.documentElement;
    if (!barShown) return;
    root.style.setProperty('--agent-bar-clearance', AGENT_BAR_CLEARANCE);
    root.dataset.agentBar = '';
    return () => {
      root.style.removeProperty('--agent-bar-clearance');
      delete root.dataset.agentBar;
    };
  }, [barShown]);

  function setMinimisedChoice(next: boolean) {
    writeAgentMinimised(dismissalStorage(), embedded, next);
    setMinimised(next);
  }

  // The page shows its "Show agent" button only while the bar is available, placed as a bar and minimised.
  const restorable = available && bar && minimised;
  useEffect(() => {
    const focus = focusAfter.current === 'show';
    if (focus) focusAfter.current = null;
    onRestoreChange?.(restorable ? () => {
      focusAfter.current = 'grip';
      setMinimisedChoice(false);
    } : undefined, focus && restorable);
  }, [restorable]);

  // After Show agent, the bar is visible in this commit, so the grip can take focus.
  useEffect(() => {
    if (minimised || focusAfter.current !== 'grip') return;
    focusAfter.current = null;
    grip.current?.focus();
  }, [minimised]);

  const barWidth = Math.min(AGENT_BAR_MAX_WIDTH_REM * area.rem, area.width);
  const barLeft = agentBarLeft(position, area.left, area.width, barWidth);
  const barStyle = { left: barLeft, width: barWidth, height: `${MINI_BAR_HEIGHT_REM}rem` };

  function moveTo(next: number) {
    const clamped = clampAgentPosition(next);
    setPosition(clamped);
    writeAgentPosition(dismissalStorage(), embedded, clamped);
  }

  function onGripPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ pointerId: event.pointerId, startX: event.clientX, startLeft: barLeft });
  }

  function onGripPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    setPosition(agentPositionAt(drag.startLeft + event.clientX - drag.startX, area.left, area.width, barWidth));
  }

  function onGripPointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDrag(undefined);
    writeAgentPosition(dismissalStorage(), embedded, position);
  }

  function onGripKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = {
      ArrowLeft: position - KEY_STEP,
      ArrowDown: position - KEY_STEP,
      ArrowRight: position + KEY_STEP,
      ArrowUp: position + KEY_STEP,
      Home: 0,
      End: 1,
    };
    const next = steps[event.key];
    if (next === undefined) return;
    event.preventDefault();
    moveTo(next);
  }

  if (url === undefined || (url === null && dismissed)) return null;

  if (url === null) {
    const hint = 'Start the catalog with BLOCKBASE_AGENT_CONFIG, then try again.';
    return (
      <aside role="complementary" aria-label="Blockbase agent" className={PLACEMENT_CLASS.bar} style={barStyle}>
        <div title={hint} className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-full border bg-popover pl-3 pr-1 text-xs text-popover-foreground shadow-sm">
          <p role="status" className="min-w-0 flex-1 truncate font-medium">
            Agent host unavailable<span className="sr-only">. {hint}</span>
          </p>
          <button type="button" onClick={() => void discover()} aria-label="Retry connection" className="h-6 shrink-0 rounded-full border px-2.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Retry
          </button>
          <button type="button" onClick={() => {
            writeAgentDismissed(dismissalStorage(), embedded);
            setDismissed(true);
          }} className="h-6 shrink-0 rounded-full px-2.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Dismiss
          </button>
        </div>
      </aside>
    );
  }

  const control = 'inline-flex h-8 shrink-0 items-center justify-center rounded-full border bg-popover text-muted-foreground shadow-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <aside
      role="complementary"
      aria-label="Blockbase agent"
      data-placement={placement}
      className={bar && minimised ? 'hidden' : PLACEMENT_CLASS[placement]}
      style={bar ? barStyle : undefined}
    >
      {bar ? (
        <div
          ref={grip}
          role="slider"
          tabIndex={0}
          aria-label="Move agent bar"
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(position * 100)}
          aria-valuetext={`${Math.round(position * 100)}% from the left`}
          title="Drag to move the agent bar"
          onPointerDown={onGripPointerDown}
          onPointerMove={onGripPointerMove}
          onPointerUp={onGripPointerEnd}
          onPointerCancel={onGripPointerEnd}
          onKeyDown={onGripKeyDown}
          className={`${control} w-5 touch-none ${drag ? 'cursor-grabbing' : 'cursor-grab'}`}
        >
          <GripVertical aria-hidden className="size-3.5" />
        </div>
      ) : null}
      <iframe
        ref={frame}
        title="Blockbase agent conversation"
        src={url}
        referrerPolicy="origin"
        onLoad={updateContext}
        className="block h-full w-full min-w-0 flex-1 border-0 bg-transparent"
        style={drag ? { pointerEvents: 'none' } : undefined}
      />
      {bar ? (
        <button
          type="button"
          aria-label="Minimise agent"
          title="Minimise agent"
          onClick={() => {
            focusAfter.current = 'show';
            setMinimisedChoice(true);
          }}
          className={`${control} w-8`}
        >
          <Minus aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </aside>
  );
}
