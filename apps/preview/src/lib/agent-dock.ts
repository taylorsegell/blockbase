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
 * Height of the mini bar's iframe in rem, which is also the strip the page reserves for it:
 * the one-row card (about 2.5 rem with its 32 px controls) plus a .25 rem gutter below and
 * .2 rem of shadow room above, rounded up. The layout message carries no height, so the
 * iframe's mini card must fit inside this.
 */
export const MINI_BAR_HEIGHT_REM = 3;

/** The bar's shell (border, background, radius, shadow) inside the strip, and its gap above the strip's bottom. */
export const MINI_BAR_SHELL_REM = 2.5;
export const MINI_BAR_GAP_REM = 0.25;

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

/** Page-to-iframe request to focus the message box (`blockbase:agent-focus`). */
export const AGENT_FOCUS_TYPE = 'blockbase:agent-focus';

export type AgentFocusMessage = { type: typeof AGENT_FOCUS_TYPE };

export function agentFocusMessage(): AgentFocusMessage {
  return { type: AGENT_FOCUS_TYPE };
}

/** True only for exactly `{ type: "blockbase:agent-focus" }`; any extra key or other shape is rejected. */
export function isAgentFocusMessage(data: unknown): data is AgentFocusMessage {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (Object.keys(data).length !== 1) return false;
  return (data as { type?: unknown }).type === AGENT_FOCUS_TYPE;
}

/** The Alt+C hint in the platform's own wording: `⌥C` on Apple platforms, `Alt C` elsewhere. */
export function agentShortcutLabel(platform: string | undefined): string {
  return /mac|iphone|ipad|ipod/i.test(platform ?? '') ? '⌥C' : 'Alt C';
}

/** The mini bar's placeholder: names the selected block, else the catalog. */
export function agentMiniPlaceholder(view: CatalogAgentView | undefined): string {
  const context = view?.context;
  if (context?.view !== 'block') return 'Ask about the catalog…';
  return `Ask about ${view?.displayName || context.block.componentId}…`;
}

/** Least travel (rem) along the strip for the grip to be worth showing. */
export const AGENT_GRIP_MIN_TRAVEL_REM = 2.5;

/** True when the bar can move at least `AGENT_GRIP_MIN_TRAVEL_REM` along its area. */
export function agentBarCanMove(areaWidth: number, barWidth: number, rem: number): boolean {
  if (![areaWidth, barWidth, rem].every(Number.isFinite)) return false;
  return areaWidth - barWidth >= AGENT_GRIP_MIN_TRAVEL_REM * rem;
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

/** Bottom strip `main` reserves while the mini bar is shown. The bar sits inside it, so no inset is added. */
export const AGENT_BAR_CLEARANCE = `${MINI_BAR_HEIGHT_REM}rem`;

/** Widest the mini bar gets, in rem, including the host-drawn grip and minimise button. */
export const AGENT_BAR_MAX_WIDTH_REM = 22;

/** localStorage key for the bar's position along the strip: a fraction from `0` (left) to `1` (right). */
export const AGENT_POSITION_STORAGE_KEY = 'blocks-preview-agent-position';

/** localStorage key for "the user minimised the agent bar". Holds `'1'` (minimised) or `'0'`. */
export const AGENT_MINIMISED_STORAGE_KEY = 'blocks-preview-agent-minimised';

/** The default position: the right end of the strip. */
export const AGENT_DEFAULT_POSITION = 1;

/** Clamps any number into 0..1; anything non-finite becomes the default (right). */
export function clampAgentPosition(value: number): number {
  if (!Number.isFinite(value)) return AGENT_DEFAULT_POSITION;
  return Math.min(1, Math.max(0, value));
}

/** Strictly parses a stored position: a plain decimal between 0 and 1, else undefined. */
export function parseAgentPosition(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || !/^(?:0(?:\.\d{1,6})?|1(?:\.0{1,6})?)$/.test(raw)) return undefined;
  return Number(raw);
}

/** The stored position, or the default when absent, malformed, embedded or blocked. */
export function readAgentPosition(storage: DismissalStorage | undefined, embedded: boolean): number {
  if (embedded || !storage) return AGENT_DEFAULT_POSITION;
  try {
    return parseAgentPosition(storage.getItem(AGENT_POSITION_STORAGE_KEY)) ?? AGENT_DEFAULT_POSITION;
  } catch {
    return AGENT_DEFAULT_POSITION;
  }
}

/** Stores the clamped position rounded to three places. Never writes in embedded mode; blocked storage is ignored. */
export function writeAgentPosition(storage: DismissalStorage | undefined, embedded: boolean, value: number): void {
  if (embedded || !storage) return;
  try {
    storage.setItem(AGENT_POSITION_STORAGE_KEY, String(Math.round(clampAgentPosition(value) * 1000) / 1000));
  } catch {
    // Storage blocked: the position stays in memory for this page.
  }
}

/** True only when the `'1'` marker is stored. Embedded pages and blocked storage read as shown. */
export function readAgentMinimised(storage: DismissalStorage | undefined, embedded: boolean): boolean {
  if (embedded || !storage) return false;
  try {
    return storage.getItem(AGENT_MINIMISED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Stores `'1'` or `'0'`. Never writes in embedded mode; blocked storage is ignored. */
export function writeAgentMinimised(storage: DismissalStorage | undefined, embedded: boolean, minimised: boolean): void {
  if (embedded || !storage) return;
  try {
    storage.setItem(AGENT_MINIMISED_STORAGE_KEY, minimised ? '1' : '0');
  } catch {
    // Storage blocked: the choice stays in memory for this page.
  }
}

/** Left edge (px) of a bar `barWidth` wide at `position` along an area; never outside the area. */
export function agentBarLeft(position: number, areaLeft: number, areaWidth: number, barWidth: number): number {
  return areaLeft + clampAgentPosition(position) * Math.max(0, areaWidth - barWidth);
}

/** The position (0..1) that puts the bar's left edge at `left`, clamped to the area. */
export function agentPositionAt(left: number, areaLeft: number, areaWidth: number, barWidth: number): number {
  const travel = areaWidth - barWidth;
  return travel > 0 ? clampAgentPosition((left - areaLeft) / travel) : AGENT_DEFAULT_POSITION;
}
