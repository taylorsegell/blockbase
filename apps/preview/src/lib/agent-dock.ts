/**
 * The agent dock's layout contract, shared by the catalog page (host) and the agent iframe.
 * Pure: type-only imports, no browser globals, so Node's test runner can load it directly.
 */
import type { AgentContextRequest } from '@blockbase/mcp/agent-host';

/** What the catalog page tells the agent iframe about the current view. */
export type CatalogAgentView = { context: AgentContextRequest | null; displayName?: string };

/** `mini`: floating bar at the bottom. `sidebar`: right column (or full-screen overlay when narrow). */
export type AgentLayoutMode = 'mini' | 'sidebar';

/** Where the dock places the iframe. */
export type DockPlacement = 'bar' | 'column' | 'overlay';

export const AGENT_LAYOUT_TYPE = 'blockbase:agent-layout';

/** Narrowest viewport, in CSS px, where `sidebar` is a column rather than an overlay. */
export const DOCK_COLUMN_MIN_WIDTH = 900;

/**
 * Height of the mini bar's iframe, in rem. Measured from the assistant's mini card: about 7.6 rem
 * of card, 1.4 rem bottom inset, 1.15 rem shadow and 1.25 rem for one status line (11.4 rem total),
 * rounded up. The agent's mini card must fit inside it; the layout message carries no height.
 */
export const MINI_BAR_HEIGHT_REM = 12;

export type AgentLayoutMessage = { type: typeof AGENT_LAYOUT_TYPE; mode: AgentLayoutMode };

export function agentLayoutMessage(mode: AgentLayoutMode): AgentLayoutMessage {
  return { type: AGENT_LAYOUT_TYPE, mode };
}

/** Accepts exactly `{ type: "blockbase:agent-layout", mode: "mini" | "sidebar" }`; anything else is undefined. */
export function parseAgentLayoutMessage(data: unknown): AgentLayoutMode | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const keys = Object.keys(data);
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('mode')) return undefined;
  const { type, mode } = data as { type?: unknown; mode?: unknown };
  if (type !== AGENT_LAYOUT_TYPE) return undefined;
  return mode === 'mini' || mode === 'sidebar' ? mode : undefined;
}

export function dockPlacement(mode: AgentLayoutMode, viewportWidth: number): DockPlacement {
  if (mode === 'mini') return 'bar';
  return viewportWidth >= DOCK_COLUMN_MIN_WIDTH ? 'column' : 'overlay';
}
