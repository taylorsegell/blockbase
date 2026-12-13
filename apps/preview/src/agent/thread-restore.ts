/**
 * Pure mapping from a stored thread to the panel's turns, plus the restore-related labels.
 * Erasable TypeScript only, so Node's test runner can import it directly.
 */
import type { AgentToolActivity, AgentTurnContext, PersistenceState, StoredThread, ThreadReference } from '@blockbase/mcp/agent-host';

export type Outcome = 'completed' | 'cancelled' | 'failed' | 'disconnected';

/** One question and its answer as the panel shows it. Restored turns come from the host's thread store. */
export type Turn = {
  key: string;
  question: string;
  answer: string;
  tools: AgentToolActivity[];
  context?: AgentTurnContext;
  outcome?: Outcome;
  restored?: boolean;
  preferenceCount?: number;
};

export function restoreTurns(thread: StoredThread, _references: readonly ThreadReference[]): Turn[] {
  return thread.turns.map((turn) => ({
    key: turn.id,
    question: turn.text,
    answer: turn.assistantText,
    tools: turn.tools,
    ...(turn.context && { context: turn.context }),
    outcome: turn.reason,
    restored: true,
    ...(turn.preferenceCount !== undefined && { preferenceCount: turn.preferenceCount }),
  }));
}

/** Adaptation proposals and project attachments belong to one live session, so a restored turn is never reviewable. */
export function canReviewTurn(turn: Turn): boolean {
  return !turn.restored;
}

export function referenceMarker(reference: Pick<ThreadReference, 'status'>): string | undefined {
  if (reference.status === 'stale') return 'Newer revision in catalog';
  if (reference.status === 'unavailable') return 'Revision unavailable';
  return undefined;
}

export function persistenceNotice(persistence: PersistenceState): string | undefined {
  if (persistence === 'off') return 'Conversations are not being saved, so this thread will not return after a restart.';
  if (persistence === 'full') return 'Saving has stopped because a storage limit was reached. New messages will not return after a restart.';
  return undefined;
}
