import { GripVertical, Minus } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  AGENT_BAR_CLEARANCE,
  AGENT_BAR_MAX_WIDTH_REM,
  MINI_BAR_GAP_REM,
  MINI_BAR_SHELL_REM,
  SIDEBAR_COLUMN_MIN_WIDTH,
  agentBarCanMove,
  agentBarLeft,
  agentFocusMessage,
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
  bar: 'fixed z-40 flex items-center gap-0.5 rounded-full border bg-popover px-1 text-popover-foreground shadow-sm',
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
 * Show button once that button has rendered. `suspended` hides the bar (not the column or overlay)
 * while the full-screen preview is open, keeping the strip and the minimised choice as they are.
 * Alt+C anywhere on the page focuses the agent's message box, showing a minimised bar first.
 * Hidden when another app embeds the catalog: the panel's frame-ancestors policy blocks it there.
 */
export function AgentDock({
  view,
  dark,
  onRestoreChange,
  suspended = false,
}: {
  view: CatalogAgentView;
  dark: boolean;
  suspended?: boolean;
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
  // Set only by the user's Minimise / Show agent actions; consumed after the next commit.
  const focusAfter = useRef<'show' | 'composer' | null>(null);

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
    if (embedded) return;
    const controller = new AbortController();
    void discover(controller.signal);
    return () => controller.abort();
  }, [embedded]);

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

  /** Moves focus into the iframe, then asks it to focus its message box. */
  function focusComposer() {
    if (!url) return;
    const agentOrigin = new URL(url).origin;
    frame.current?.focus();
    frame.current?.contentWindow?.postMessage(agentFocusMessage(), agentOrigin);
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
      focusAfter.current = 'composer';
      setMinimisedChoice(false);
    } : undefined, focus && restorable);
  }, [restorable]);

  // After Show agent or Alt+C, the bar is visible in this commit, so the message box can take focus.
  useEffect(() => {
    if (minimised || focusAfter.current !== 'composer') return;
    focusAfter.current = null;
    focusComposer();
  }, [minimised]);

  // Alt+C from anywhere on the page, with the same guards as the iframe's own handler.
  useEffect(() => {
    if (!available || suspended) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing ||
        event.code !== 'KeyC' || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // Option+C types a character on a Mac, so text fields keep the key.
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
      event.preventDefault();
      if (bar && minimised) {
        focusAfter.current = 'composer';
        setMinimisedChoice(false);
      } else {
        focusComposer();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [available, suspended, bar, minimised, url]);

  const barWidth = Math.min(AGENT_BAR_MAX_WIDTH_REM * area.rem, area.width);
  const barLeft = agentBarLeft(position, area.left, area.width, barWidth);
  const barStyle = { left: barLeft, width: barWidth, bottom: `${MINI_BAR_GAP_REM}rem`, height: `${MINI_BAR_SHELL_REM}rem` };
  const canMove = agentBarCanMove(area.width, barWidth, area.rem);
  const gripShown = bar && canMove;
  // A grip that unmounts mid-drag never sees pointerup, so the drag (and the iframe's pointer block) ends here.
  useEffect(() => {
    if (!gripShown) setDrag(undefined);
  }, [gripShown]);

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
    // pointerup carries the final pointer position; the rendered position can be one move behind.
    const final = event.type === 'pointerup'
      ? agentPositionAt(drag.startLeft + event.clientX - drag.startX, area.left, area.width, barWidth)
      : position;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDrag(undefined);
    setPosition(final);
    writeAgentPosition(dismissalStorage(), embedded, final);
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
        <div title={hint} className="flex h-full min-w-0 flex-1 items-center gap-1 pl-2 text-xs">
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

  const control = 'inline-flex h-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <aside
      role="complementary"
      aria-label="Blockbase agent"
      data-placement={placement}
      className={bar && (minimised || suspended) ? 'hidden' : PLACEMENT_CLASS[placement]}
      style={bar ? barStyle : undefined}
    >
      {gripShown ? (
        <div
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
          className={`${control} w-8 pointer-coarse:h-full pointer-coarse:w-11`}
        >
          <Minus aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </aside>
  );
}
