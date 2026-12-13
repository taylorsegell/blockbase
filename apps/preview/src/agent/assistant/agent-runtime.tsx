import { useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from '@assistant-ui/react';
import { useMemo, type RefObject } from 'react';
import type { AgentToolActivity } from '@blockbase/mcp/agent-host';
import type { AgentEvent } from '../session';
import { assistantContent, mergeTool, outcomeToStatus, type TurnMessageData } from './turn-messages.ts';

/** One submitted turn: its panel key and the host events for it, or no events when the turn was refused. */
export type AgentTurnHandle = { turnKey: string; events?: AsyncIterable<AgentEvent> };

/**
 * What the panel owns and the runtime calls into. `main.tsx` keeps the session, the watch stream and the
 * turn list; the runtime only turns a composer submit into a host turn and streams its events back.
 */
export type AgentRuntimeHost = {
  startTurn(text: string): Promise<AgentTurnHandle>;
  cancel(turnKey: string): Promise<void>;
};

function userText(message: ChatModelAdapterMessage | undefined) {
  if (message?.role !== 'user') return '';
  return message.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n').trim();
}

type ChatModelAdapterMessage = Parameters<ChatModelAdapter['run']>[0]['messages'][number];

/**
 * The props-driven runtime (C0 decision): a local runtime whose model adapter forwards each turn to the
 * agent host. Mount it under a React `key` equal to the displayed thread id, so switching threads starts
 * a fresh runtime seeded with that thread's restored messages.
 */
export function useAgentRuntime(host: RefObject<AgentRuntimeHost>, initialMessages: readonly ThreadMessageLike[]) {
  const model = useMemo<ChatModelAdapter>(() => ({
    async *run({ messages, abortSignal }) {
      const handle = await host.current.startTurn(userText(messages.at(-1)));
      const custom: TurnMessageData = { turnKey: handle.turnKey, restored: false };
      if (!handle.events) {
        yield { content: [], status: outcomeToStatus('failed'), metadata: { custom } };
        return;
      }
      const onAbort = () => void host.current.cancel(handle.turnKey);
      abortSignal.addEventListener('abort', onAbort, { once: true });
      let turn: { answer: string; tools: AgentToolActivity[] } = { answer: '', tools: [] };
      try {
        for await (const event of handle.events) {
          if (event.type === 'turn.finished') {
            yield { content: assistantContent(turn), status: outcomeToStatus(event.payload.reason), metadata: { custom } };
            return;
          }
          if (event.type === 'message.delta') turn = { ...turn, answer: turn.answer + event.payload.text };
          else if (event.type !== 'turn.context') turn = { ...turn, tools: mergeTool(turn.tools, event.payload) };
          else continue;
          yield { content: assistantContent(turn), metadata: { custom } };
        }
      } finally {
        abortSignal.removeEventListener('abort', onAbort);
      }
    },
  }), [host]);
  return useLocalRuntime(model, { initialMessages });
}
