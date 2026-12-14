/**
 * The agent layout contract shared by the catalog page (host dock) and the agent iframe.
 * Pure and import-free at runtime so Node's test runner and both bundles can load it.
 */
import type { AgentContextRequest } from '@blockbase/mcp/agent-host';

/** What the catalog page tells the agent iframe about the current view (`blockbase:agent-view`). */
export type CatalogAgentView = { context: AgentContextRequest | null; displayName?: string };

/** `mini`: floating bar at the bottom of the page. `sidebar`: right column (overlay when narrow). */
export type AgentLayoutMode = 'mini' | 'sidebar';

/** Where the dock draws the iframe for a mode at a viewport width. */
export type DockPlacement = 'bar' | 'column' | 'overlay';

export const AGENT_LAYOUT_TYPE = 'blockbase:agent-layout';

export type AgentLayoutMessage = { type: typeof AGENT_LAYOUT_TYPE; mode: AgentLayoutMode };

/** Viewport width (px) from which `sidebar` is a column instead of a full-screen overlay. */
export const SIDEBAR_COLUMN_MIN_WIDTH = 900;

/**
 * Height of the mini bar's iframe in rem: the one-row card (about 2.3 rem) plus its .5 rem
 * bottom inset and .5 rem of shadow room above, rounded up. Kept tight so the transparent iframe
 * eats as few catalog clicks as possible.
 * The layout message carries no height, so the iframe's mini card must fit inside this.
 */
export const MINI_BAR_HEIGHT_REM = 3.5;

export function agentLayoutMessage(mode: AgentLayoutMode): AgentLayoutMessage {
  return { type: AGENT_LAYOUT_TYPE, mode };
}

/** Returns the mode only for exactly `{ type: "blockbase:agent-layout", mode }`; anything else is undefined. */
export function parseAgentLayoutMessage(data: unknown): AgentLayoutMode | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  if (Object.keys(data).length !== 2) return undefined;
  const { type, mode } = data as { type?: unknown; mode?: unknown };
  if (type !== AGENT_LAYOUT_TYPE) return undefined;
  return mode === 'mini' || mode === 'sidebar' ? mode : undefined;
}

export function dockPlacement(mode: AgentLayoutMode, viewportWidth: number): DockPlacement {
  if (mode === 'mini') return 'bar';
  return viewportWidth >= SIDEBAR_COLUMN_MIN_WIDTH ? 'column' : 'overlay';
}

/** localStorage key for "the user dismissed the agent-unavailable card". Holds only `'1'`. */
export const AGENT_DISMISSED_STORAGE_KEY = 'blocks-preview-agent-dismissed';

/** The storage subset the dismissal helpers need (localStorage in the browser). */
export type DismissalStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** True only when the marker is stored. Embedded pages and blocked storage read as not dismissed. */
export function readAgentDismissed(storage: DismissalStorage | undefined, embedded: boolean): boolean {
  if (embedded || !storage) return false;
  try {
    return storage.getItem(AGENT_DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Stores the `'1'` marker. Never writes in embedded mode; blocked storage is ignored. */
export function writeAgentDismissed(storage: DismissalStorage | undefined, embedded: boolean): void {
  if (embedded || !storage) return;
  try {
    storage.setItem(AGENT_DISMISSED_STORAGE_KEY, '1');
  } catch {
    // Storage blocked: the dismissal stays in memory for this page.
  }
}

/** Bottom space the page keeps clear while the mini bar is shown (bar height plus its 1 rem inset). */
export const AGENT_BAR_CLEARANCE = `${MINI_BAR_HEIGHT_REM + 1}rem`;
