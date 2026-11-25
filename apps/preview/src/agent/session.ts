import type { AgentContextRequest, AgentToolActivity, AgentTurnContext } from '@blockbase/mcp/agent-host';

const SESSIONS = '/api/agent/v1/sessions';

export type AgentEvent = {
  seq: number;
  turnId: string;
} & (
  | { type: 'turn.context'; payload: AgentTurnContext }
  | { type: 'message.delta'; payload: { text: string } }
  | { type: 'tool.started' | 'tool.updated' | 'tool.finished'; payload: AgentToolActivity }
  | { type: 'turn.finished'; payload: { reason: 'completed' | 'cancelled' | 'failed' | 'disconnected' } }
);

export type AgentSession = { sessionId: string; token: string };

async function request(path: string, token: string, init: RequestInit = {}) {
  const response = await fetch(SESSIONS + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    const details = await response.json().catch(() => undefined);
    throw new Error(details?.error?.code ?? 'connection_failed');
  }
  return response;
}

export async function connect(token: string, adapterId: string): Promise<AgentSession> {
  const response = await request('', token, { method: 'POST', body: JSON.stringify({ adapterId }) });
  return response.json();
}

export async function prompt(session: AgentSession, clientTurnId: string, text: string, context: AgentContextRequest): Promise<{ turnId: string }> {
  const response = await request(`/${session.sessionId}/turns`, session.token, {
    method: 'POST',
    body: JSON.stringify({ clientTurnId, text, context }),
  });
  return response.json();
}

export async function stop(session: AgentSession, turnId: string) {
  await request(`/${session.sessionId}/turns/${turnId}/cancel`, session.token, { method: 'POST' });
}

export function close(session: AgentSession) {
  return request(`/${session.sessionId}`, session.token, { method: 'DELETE', keepalive: true });
}

export async function watch(
  session: AgentSession,
  signal: AbortSignal,
  onEvent: (event: AgentEvent) => void,
) {
  let seq = 0;
  for (let attempt = 0; attempt < 2 && !signal.aborted; attempt += 1) {
    try {
      const response = await request(`/${session.sessionId}/events`, session.token, {
        signal,
        headers: { 'Last-Event-ID': String(seq) },
      });
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            if (!data) continue;
            const event: AgentEvent = JSON.parse(data.slice(6));
            if (event.seq <= seq) continue;
            seq = event.seq;
            onEvent(event);
          }
        }
      } finally {
        reader.releaseLock();
      }
      return;
    } catch (error) {
      if (signal.aborted) return;
      if (attempt || (error instanceof Error && error.message === 'replay_expired')) throw error;
    }
  }
}

export async function adaptationAction<T>(
  session: AgentSession,
  action: 'review' | 'apply' | 'cancel',
  destinationId: string,
  block: Extract<AgentContextRequest, { view: 'block' }>['block'],
  reviewId?: string,
): Promise<T> {
  const response = await request(`/${session.sessionId}/adaptation/${action}`, session.token, {
    method: 'POST', body: JSON.stringify({ destinationId, block, reviewId }),
  });
  return response.json();
}

export type ReviewedProject = { id: string; destinationId: string; project: import('@blockbase/mcp/agent-host').ProjectAttachment };

export async function previewProject(session: AgentSession, destinationId: string, signal: AbortSignal): Promise<ReviewedProject> {
  const response = await request(`/${session.sessionId}/project-context`, session.token, {
    method: 'POST', body: JSON.stringify({ destinationId }), signal,
  });
  return response.json();
}

export async function clearProject(session: AgentSession, reviewId: string) {
  await request(`/${session.sessionId}/project-context/${encodeURIComponent(reviewId)}`, session.token, { method: 'DELETE' });
}
