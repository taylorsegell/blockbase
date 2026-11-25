import { useEffect, useRef, useState } from 'react';
import type { AgentContextRequest } from '@blockbase/mcp/agent-host';

export type CatalogAgentView = { context: AgentContextRequest | null; displayName?: string };

export function SidebarAgent({ selected, view, dark }: { selected: boolean; view: CatalogAgentView; dark: boolean }) {
  const [url, setUrl] = useState<string | null>();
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

  function updateContext() {
    if (url) frame.current?.contentWindow?.postMessage({ type: 'blockbase:agent-view', view, dark }, new URL(url).origin);
  }
  useEffect(() => {
    if (!url) return;
    const origin = new URL(url).origin;
    function restoreContext(event: MessageEvent) {
      if (event.source === frame.current?.contentWindow && event.origin === origin && event.data?.type === 'blockbase:agent-ready') {
        updateContext();
      }
    }
    window.addEventListener('message', restoreContext);
    updateContext();
    return () => window.removeEventListener('message', restoreContext);
  }, [url, view, dark, selected]);

  return (
    <section
      id="sidebar-agent-panel"
      role="tabpanel"
      aria-labelledby="sidebar-agent-tab"
      hidden={!selected}
      className={selected ? 'mt-3 flex min-h-0 flex-1 flex-col px-3' : 'hidden'}
    >
      {url ? (
        <iframe
          ref={frame}
          title="Blockbase agent conversation"
          src={url}
          referrerPolicy="origin"
          onLoad={updateContext}
          className="min-h-0 w-full flex-1 border-0"
        />
      ) : (
        <div className="space-y-3 px-2 py-2 text-sm">
          {url === undefined ? <p role="status">Checking for an agent host…</p> : (
            <>
              <p role="status" className="font-medium">Agent host unavailable</p>
              <p className="text-xs text-muted-foreground">Start the catalog with BLOCKBASE_AGENT_CONFIG, then try again.</p>
              <button type="button" onClick={() => void discover()} className="rounded-md border px-3 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring">
                Retry connection
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
