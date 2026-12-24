import { COMPONENT_EDIT_ERRORS } from '@blockbase/core';
import { z } from 'zod';

export const READ_TOOLS = ['search_components', 'get_component', 'get_component_package'] as const;
export const PROPOSAL_TOOLS = ['inspect_project', 'prepare_adaptation', 'propose_component_edit'] as const;
type ReadTool = (typeof READ_TOOLS)[number] | (typeof PROPOSAL_TOOLS)[number];
export const catalogRevisionSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

const componentIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/);
const referenceSchema = z.object({
  componentId: componentIdSchema,
  revisionId: catalogRevisionSchema,
  displayName: z.string().min(1).transform((name) => name.slice(0, 160)),
});
const searchSchema = z.object({ results: z.array(z.unknown()).max(50) });
const inspectionSchema = z.object({
  componentId: componentIdSchema,
  revisionId: catalogRevisionSchema,
  manifest: z.object({ displayName: z.string(), category: z.string(), framework: z.string(), currentRevision: catalogRevisionSchema }),
});
type CatalogReference = z.output<typeof referenceSchema>;

const ERROR_DETAILS = {
  COMPONENT_NOT_FOUND: 'No component matched that ID or alias.',
  REVISION_NOT_FOUND: 'That component revision was not found.',
  REVISION_PIN_MISMATCH: 'This turn is pinned to a different revision of the selected block.',
  COMPONENT_SELECTION_REQUIRED: 'That alias matches multiple components. Use an exact component ID.',
  INDEX_NOT_FOUND: 'The catalog index is unavailable.',
  INVALID_INPUT: 'The catalog tool received invalid parameters.',
  COMPONENT_NOT_SELECTED: 'Select a component on the catalog page first.',
  ...COMPONENT_EDIT_ERRORS,
  UNSUPPORTED_TOOL: 'The host denied permission for a tool outside the catalog read scope.',
} as const;

export type AgentToolActivity = {
  toolCallId: string;
  title?: ReadTool | 'unsupported';
  status?: string;
  input?: { query: string } | { id: string; revision?: string };
  result?:
    | { kind: 'search'; matches: CatalogReference[]; total: number }
    | { kind: 'component'; match: CatalogReference; category: string; framework: string; current: boolean }
    | { kind: 'adaptation'; bundleId: string }
    | { kind: 'edit'; proposalId: string; fileCount: number }
    | { kind: 'error'; message: string };
};

export function catalogToolName(title?: string): ReadTool | undefined {
  return [...READ_TOOLS, ...PROPOSAL_TOOLS].find((name) => title === name || title === `mcp__blockbase__${name}`);
}

const searchInput = z.object({ query: z.string().min(1).transform((query) => query.slice(0, 240)) });
const lookupInput = z.object({
  id: z.string().min(1).transform((id) => id.slice(0, 160)),
  revision: catalogRevisionSchema.optional().catch(undefined),
});

export function catalogToolInput(name: ReadTool, raw: unknown): AgentToolActivity['input'] {
  const parsed = (name === 'search_components' ? searchInput : lookupInput).safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function decodeResult(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && 'structuredContent' in raw && raw.structuredContent !== undefined) {
    return raw.structuredContent;
  }
  // An ACP adapter can forward the MCP text content rather than the original result object.
  if (Array.isArray(raw)) {
    const block = raw[0];
    if (block?.type !== 'text') return undefined;
    raw = block.text;
  }
  if (typeof raw !== 'string') return raw;
  if (raw.length > 512 * 1024) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function catalogToolError(code: unknown): AgentToolActivity['result'] {
  const message = typeof code === 'string' && Object.hasOwn(ERROR_DETAILS, code)
    ? ERROR_DETAILS[code as keyof typeof ERROR_DETAILS]
    : 'The catalog tool failed.';
  return { kind: 'error', message };
}

export function catalogToolResult(name: ReadTool, raw: unknown, failed: boolean): AgentToolActivity['result'] {
  const result = decodeResult(raw);
  if (failed) return catalogToolError(result);
  if (name === 'inspect_project') return undefined;
  if (name === 'prepare_adaptation') {
    const parsed = z.object({ bundleId: z.string().regex(/^bundle_[a-f0-9]{16}$/) }).safeParse(result);
    return parsed.success ? { kind: 'adaptation', bundleId: parsed.data.bundleId } : undefined;
  }
  if (name === 'propose_component_edit') {
    const parsed = z.object({ proposalId: z.string().regex(/^edit_[a-f0-9]{16}$/), fileCount: z.number().int().positive() }).safeParse(result);
    return parsed.success ? { kind: 'edit', ...parsed.data } : undefined;
  }
  if (name === 'search_components') {
    const parsed = searchSchema.safeParse(result);
    if (!parsed.success) return undefined;
    const matches = parsed.data.results.slice(0, 5).flatMap((item) => {
      const match = referenceSchema.safeParse(item);
      return match.success ? [match.data] : [];
    });
    return { kind: 'search', matches, total: parsed.data.results.length };
  }
  const parsed = inspectionSchema.safeParse(result);
  if (!parsed.success) return undefined;
  const { componentId, revisionId, manifest } = parsed.data;
  const match = referenceSchema.safeParse({ componentId, revisionId, displayName: manifest.displayName });
  if (!match.success) return undefined;
  return {
    kind: 'component',
    match: match.data,
    category: manifest.category.slice(0, 80),
    framework: manifest.framework.slice(0, 40),
    current: manifest.currentRevision === revisionId,
  };
}
