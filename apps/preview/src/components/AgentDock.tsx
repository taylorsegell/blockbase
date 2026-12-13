import { useEffect, useRef, useState } from 'react';
import {
  DOCK_COLUMN_MIN_WIDTH,
  MINI_BAR_HEIGHT_REM,
  dockPlacement,
  parseAgentLayoutMessage,
  type AgentLayoutMode,
  type CatalogAgentView,
  type DockPlacement,
} from '@/lib/agent-dock';

const placementClasses: Record<DockPlacement, string> = {
  bar: 'fixed bottom-4 left-1/2 z-40 w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 bg-transparent',
  column: 'relative h-dvh w-[clamp(20rem,28vw,26rem)] shrink-0 border-l bg-background',
  overlay: 'fixed inset-0 z-50 bg-background',
};

/**
 * Hosts the isolated agent iframe on the catalog page: a floating bar at the bottom (mini) or a
 * right column (sidebar; a full-screen overlay on narrow viewports). One wrapper and one iframe
 * stay in place; a mode change only swaps classes, because moving an iframe reloads it.
 */
export function AgentDock({ view, dark }: { view: CatalogAgentView; dark: boolean }) {
  const [url, setUrl] = useState<string | null>();
  const [mode, setMode] = useState<AgentLayoutMode>('mini');
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [dismissed, setDismissed] = useState(false);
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
    const controller = new AbortController();
    void discover(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${DOCK_COLUMN_MIN_WIDTH}px)`);
    // Re-read the width whenever the viewport crosses the column breakpoint.
    const update = () => setViewportWidth(window.innerWidth);
    update();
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

  if (url === undefined) return null;

  if (!url) {
    if (dismissed) return null;
    return (
      <div role="complementary" aria-label="Blockbase agent" className={placementClasses.bar}>
        <div className="space-y-2 rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-md">
          <p role="status" className="font-medium">Agent host unavailable</p>
          <p className="text-xs text-muted-foreground">Start the catalog with BLOCKBASE_AGENT_CONFIG, then try again.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void discover()} className="rounded-md border px-3 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring">
              Retry connection
            </button>
            <button type="button" onClick={() => setDismissed(true)} className="rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              Dismiss
            </button>
          </div>
        </div>
      </div>
    );
  }

  const placement = dockPlacement(mode, viewportWidth);
  return (
    <div
      role="complementary"
      aria-label="Blockbase agent"
      data-placement={placement}
      className={placementClasses[placement]}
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
    </div>
  );
}
