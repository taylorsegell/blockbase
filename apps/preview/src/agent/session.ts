import type {
  AgentContextRequest, AgentSettingsView, AgentToolActivity, AgentTurnContext, DiagnosticsView, KeyStatusView, PersistenceState, Preference,
  PreferenceState, ProbeResult, StoredThread, ThreadDestination, ThreadReference, ThreadSummary,
} from '@blockbase/mcp/agent-host';

const SESSIONS = '/api/agent/v1/sessions';
const THREADS = '/api/agent/v1/threads';
const PREFERENCES = '/api/agent/v1/preferences';
const SETTINGS = '/api/agent/v1/settings';
const PROBE = '/api/agent/v1/probe';
const DIAGNOSTICS = '/api/agent/v1/diagnostics';

/** A failed request: `message` is the host's error code; `reason` is its fixed reason code when the host sends one. */
export class RequestError extends Error {
  constructor(code: string, readonly reason?: string) { super(code); }
}

export type AgentEvent = {
  seq: number;
  turnId: string;
} & (
  | { type: 'turn.context'; payload: AgentTurnContext }
  | { type: 'message.delta'; payload: { text: string } }
  | { type: 'tool.started' | 'tool.updated' | 'tool.finished'; payload: AgentToolActivity }
  | { type: 'turn.finished'; payload: { reason: 'completed' | 'cancelled' | 'failed' | 'disconnected' } }
);

export type AgentSession = { sessionId: string; token: string; persistence: PersistenceState; threadId?: string };

async function request(path: string, token: string, init: RequestInit = {}, root = SESSIONS) {
  const response = await fetch(root + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    const details = await response.json().catch(() => undefined);
    const reason = details?.error?.reason;
    throw new RequestError(details?.error?.code ?? 'connection_failed', typeof reason === 'string' ? reason : undefined);
  }
  return response;
}

export async function connect(token: string, adapterId: string, threadId?: string): Promise<AgentSession> {
  const response = await request('', token, { method: 'POST', body: JSON.stringify(threadId ? { adapterId, threadId } : { adapterId }) });
  return response.json();
}

/** Thread routes use the startup bearer; they are host-level, not session routes. */
export async function listThreads(token: string): Promise<{ persistence: PersistenceState; threads: ThreadSummary[] }> {
  const response = await request('', token, {}, THREADS);
  return response.json();
}

export type ThreadDetail = { thread: StoredThread; references: ThreadReference[]; destinations: ThreadDestination[] };

export async function getThread(token: string, threadId: string): Promise<ThreadDetail> {
  const response = await request(`/${encodeURIComponent(threadId)}`, token, {}, THREADS);
  return response.json();
}

export async function deleteThread(token: string, threadId: string) {
  await request(`/${encodeURIComponent(threadId)}`, token, { method: 'DELETE' }, THREADS);
}

/** Design preference routes use the startup bearer, like the thread routes. */
export async function listPreferences(token: string): Promise<{ persistence: PreferenceState; items: Preference[] }> {
  const response = await request('', token, {}, PREFERENCES);
  return response.json();
}

export async function createPreference(token: string, text: string): Promise<Preference> {
  const response = await request('', token, { method: 'POST', body: JSON.stringify({ text }) }, PREFERENCES);
  return response.json();
}

export async function updatePreference(token: string, id: string, text: string): Promise<Preference> {
  const response = await request(`/${encodeURIComponent(id)}`, token, { method: 'PATCH', body: JSON.stringify({ text }) }, PREFERENCES);
  return response.json();
}

export async function deletePreference(token: string, id: string) {
  await request(`/${encodeURIComponent(id)}`, token, { method: 'DELETE' }, PREFERENCES);
}

export async function resetPreferences(token: string) {
  await request('', token, { method: 'DELETE' }, PREFERENCES);
}

/** Settings, key, probe and diagnostics routes use the startup bearer. The key is never returned. */
export async function getSettings(token: string): Promise<AgentSettingsView> {
  const response = await request('', token, {}, SETTINGS);
  return response.json();
}

export async function patchSettings(token: string, patch: { model?: string | null; mode?: string | null; instructions?: string | null }): Promise<AgentSettingsView> {
  const response = await request('', token, { method: 'PATCH', body: JSON.stringify(patch) }, SETTINGS);
  return response.json();
}

export async function putKey(token: string, key: string): Promise<{ key: Pick<KeyStatusView, 'state' | 'last4'> }> {
  const response = await request('/key', token, { method: 'PUT', body: JSON.stringify({ key }) }, SETTINGS);
  return response.json();
}

export async function deleteKey(token: string) {
  await request('/key', token, { method: 'DELETE' }, SETTINGS);
}

export async function resetSettings(token: string) {
  await request('', token, { method: 'DELETE' }, SETTINGS);
}

export async function probe(token: string): Promise<ProbeResult> {
  const response = await request('', token, { method: 'POST', body: '{}' }, PROBE);
  return response.json();
}

export async function getDiagnostics(token: string): Promise<DiagnosticsView> {
  const response = await request('', token, {}, DIAGNOSTICS);
  return response.json();
}

/** Switches the model of an idle live session (session bearer). */
export async function setSessionModel(session: AgentSession, modelId: string): Promise<{ model: { current: string } }> {
  const response = await request(`/${session.sessionId}/model`, session.token, { method: 'POST', body: JSON.stringify({ modelId }) });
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

export async function editAction<T>(session: AgentSession, action: 'review' | 'apply' | 'cancel', proposalId: string): Promise<T> {
  const response = await request(`/${session.sessionId}/edit/${action}`, session.token, {
    method: 'POST', body: JSON.stringify({ proposalId }),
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
