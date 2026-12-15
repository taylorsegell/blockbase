import { useEffect, useRef, useState } from 'react';
import {
  AGENT_BAR_CLEARANCE,
  MINI_BAR_HEIGHT_REM,
  SIDEBAR_COLUMN_MIN_WIDTH,
  dockPlacement,
  parseAgentLayoutMessage,
  readAgentDismissed,
  writeAgentDismissed,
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
  bar: 'fixed bottom-4 left-1/2 z-40 w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 bg-transparent',
  column: 'relative h-dvh w-[clamp(20rem,28vw,26rem)] shrink-0 border-l bg-background',
  overlay: 'fixed inset-0 z-50 bg-background',
};

/**
 * Hosts the isolated agent iframe on the catalog page: a bar at the bottom (mini), a right
 * column (sidebar), or a full-screen overlay (sidebar on a narrow viewport). The iframe picks
 * the mode with a strict layout message; the host only changes classes, so the iframe never
 * moves in the DOM and never reloads. Only the Dismiss marker is persisted (never when embedded).
 * Hidden when another app embeds the catalog: the panel's frame-ancestors policy blocks it there.
 */
export function AgentDock({ view, dark }: { view: CatalogAgentView; dark: boolean }) {
  const [url, setUrl] = useState<string | null>();
  const [mode, setMode] = useState<AgentLayoutMode>('mini');
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [embedded] = useState(() => parseEmbeddedParams(window.location.search).embedded);
  const [dismissed, setDismissed] = useState(() => readAgentDismissed(dismissalStorage(), embedded));
  const frame = useRef<HTMLIFrameElement>(null);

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

  const barShown = url === null ? !dismissed : Boolean(url) && dockPlacement(mode, viewportWidth) === 'bar';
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

  if (url === undefined || (url === null && dismissed)) return null;

  if (url === null) {
    return (
      <aside role="complementary" aria-label="Blockbase agent" className={PLACEMENT_CLASS.bar}>
        <div className="space-y-2 rounded-xl border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-md">
          <p role="status" className="font-medium">Agent host unavailable</p>
          <p className="text-xs text-muted-foreground">Start the catalog with BLOCKBASE_AGENT_CONFIG, then try again.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void discover()} className="rounded-md border px-3 py-1.5 text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Retry connection
            </button>
            <button type="button" onClick={() => {
              writeAgentDismissed(dismissalStorage(), embedded);
              setDismissed(true);
            }} className="rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Dismiss
            </button>
          </div>
        </div>
      </aside>
    );
  }

  const placement = dockPlacement(mode, viewportWidth);
  return (
    <aside
      role="complementary"
      aria-label="Blockbase agent"
      data-placement={placement}
      className={PLACEMENT_CLASS[placement]}
      style={placement === 'bar' ? { height: `${MINI_BAR_HEIGHT_REM}rem` } : undefined}
    >
      <iframe
        ref={frame}
        title="Blockbase agent conversation"
        src={url}
        referrerPolicy="origin"
        onLoad={updateContext}
        className="block h-full w-full border-0 bg-transparent"
      />
    </aside>
  );
}
