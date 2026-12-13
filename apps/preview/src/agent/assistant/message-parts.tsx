import type { ToolCallMessagePartProps } from '@assistant-ui/react';
import type { AgentToolActivity } from '@blockbase/mcp/agent-host';
import { ToolCall } from '../ToolCall';
import { ChatText } from './assistant-details';

/** Returns the marker label for a stored reference, or none for a live or current one. */
export type ReferenceMarker = (componentId: string, revisionId: string) => string | undefined;

/**
 * The `components` object for `MessagePrimitive.Parts`: markdown text, and every catalog tool rendered as the
 * existing tool card. `ToolCall` renders an `<li>`, so the fallback wraps it in a list.
 */
export function messageParts(catalogOrigin: string, marker?: ReferenceMarker) {
  function ToolPart({ toolCallId, toolName, args, result, artifact }: ToolCallMessagePartProps) {
    const tool: AgentToolActivity = (artifact as AgentToolActivity | undefined) ?? {
      toolCallId, ...(toolName !== 'catalog_tool' && { title: toolName as AgentToolActivity['title'] }),
      input: args as AgentToolActivity['input'], result: result as AgentToolActivity['result'],
    };
    return (
      <ul className="tools" aria-label="Catalog tool activity">
        <ToolCall tool={tool} catalogOrigin={catalogOrigin} marker={marker} />
      </ul>
    );
  }
  return { Text: ChatText, tools: { Fallback: ToolPart } };
}
