/**
 * Pure mapping from the panel's turns to assistant-ui thread messages, and the small event queue
 * the runtime adapter reads host events from. Erasable TypeScript only (Node's test runner imports it).
 */
import type { MessageStatus, ThreadMessageLike, ToolCallMessagePart } from '@assistant-ui/react';
import type { AgentToolActivity } from '@blockbase/mcp/agent-host';
import type { Outcome, Turn } from '../thread-restore.ts';

/** Custom data carried on every mapped message, read back by the message extras. */
export type TurnMessageData = { turnKey: string; restored: boolean };

/** One tool-call part per merged activity. The full activity rides along as the UI artifact. */
export function activityToToolPart(activity: AgentToolActivity): ToolCallMessagePart {
  const args = (activity.input ?? {}) as ToolCallMessagePart['args'];
  return {
    type: 'tool-call',
    toolCallId: activity.toolCallId,
    toolName: activity.title ?? 'catalog_tool',
    args,
    argsText: JSON.stringify(args),
    ...(activity.result !== undefined && { result: activity.result, isError: activity.result.kind === 'error' }),
    artifact: activity,
  };
}

export function outcomeToStatus(outcome: Outcome | undefined): MessageStatus {
  if (outcome === 'completed') return { type: 'complete', reason: 'stop' };
  if (outcome === 'cancelled') return { type: 'incomplete', reason: 'cancelled' };
  if (outcome === 'failed' || outcome === 'disconnected') return { type: 'incomplete', reason: 'error' };
  return { type: 'running' };
}

/** Tool parts first, in order, then one cumulative text part (none when the answer is empty). */
export function assistantContent(turn: Pick<Turn, 'answer' | 'tools'>): ToolCallMessagePart[] | Array<ToolCallMessagePart | { type: 'text'; text: string }> {
  const tools = turn.tools.map(activityToToolPart);
  return turn.answer ? [...tools, { type: 'text', text: turn.answer }] : tools;
}

export function turnsToMessages(turns: readonly Turn[]): ThreadMessageLike[] {
  return turns.flatMap((turn): ThreadMessageLike[] => {
    const custom: TurnMessageData = { turnKey: turn.key, restored: !!turn.restored };
    return [
      { id: `${turn.key}:user`, role: 'user', content: [{ type: 'text', text: turn.question }], metadata: { custom } },
      { id: `${turn.key}:assistant`, role: 'assistant', content: assistantContent(turn), status: outcomeToStatus(turn.outcome), metadata: { custom } },
    ];
  });
}

/** Merges one tool event into a turn's tool list by `toolCallId` (later fields win), as the host stores it. */
export function mergeTool(tools: readonly AgentToolActivity[], update: AgentToolActivity): AgentToolActivity[] {
  return tools.some((tool) => tool.toolCallId === update.toolCallId)
    ? tools.map((tool) => tool.toolCallId === update.toolCallId ? { ...tool, ...update } : tool)
    : [...tools, update];
}

export type TurnQueue<T> = AsyncIterable<T> & { push(item: T): void; close(): void };

/** A pushable async queue: items arrive in order whether the consumer started early or late; pushes after `close()` are ignored. */
export function turnQueue<T>(): TurnQueue<T> {
  const items: T[] = [];
  let closed = false;
  let wake: (() => void) | undefined;
  const notify = () => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };
  return {
    push(item) {
      if (closed) return;
      items.push(item);
      notify();
    },
    close() {
      closed = true;
      notify();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (items.length) {
          yield items.shift() as T;
          continue;
        }
        if (closed) return;
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    },
  };
}
