import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { clearProject, close, connect, prompt, stop, watch, type AgentEvent, type AgentSession, type ReviewedProject } from './session';
import { ProjectContext } from './ProjectContext';
import { Adaptation } from './Adaptation';
import { ToolCall } from './ToolCall';
import { agentLayoutMessage, type CatalogAgentView } from '../lib/agent-dock.ts';
import type { AgentToolActivity, AgentTurnContext } from '@blockbase/mcp/agent-host';
import './panel.css';

type Bootstrap = { token: string; parentOrigin: string; adapterId: string; destinations: Array<{ id: string; label: string }> };
type Outcome = Extract<AgentEvent, { type: 'turn.finished' }>['payload']['reason'];
type Turn = { key: string; question: string; answer: string; tools: AgentToolActivity[]; context?: AgentTurnContext; outcome?: Outcome };
type Pending = { key: string; id?: string };
type Connection = 'idle' | 'connecting' | 'connected' | 'disconnected';

const outcomeLabels: Record<Outcome, string> = {
  completed: 'Complete', cancelled: 'Stopped', failed: 'Turn failed', disconnected: 'Connection lost',
};
const connectionLabels: Record<Connection, string> = {
  idle: 'Ready to connect', connecting: 'Connecting…', connected: 'Connected', disconnected: 'Disconnected',
};

function AgentPanel({ config }: { config: Bootstrap }) {
  const [connection, setConnection] = useState<Connection>('idle');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [view, setView] = useState<CatalogAgentView>();
  const [includeDetails, setIncludeDetails] = useState(true);
  const [destinationId, setDestinationId] = useState('');
  const [attachment, setAttachment] = useState<ReviewedProject>();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string>();
  const [activity, setActivity] = useState<'sending' | 'running' | 'stopping'>();
  const sessionRef = useRef<AgentSession | undefined>(undefined);
  const pendingRef = useRef<Pending | undefined>(undefined);
  const connectingRef = useRef(false);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const followHistory = useRef(true);
  const history = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const updateView = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== config.parentOrigin || event.data?.type !== 'blockbase:agent-view') return;
      setView(event.data.view);
      document.documentElement.dataset.mode = event.data.dark === false ? 'light' : 'dark';
    };
    const release = () => {
      controllerRef.current?.abort();
      if (sessionRef.current) void close(sessionRef.current).catch(() => undefined);
    };
    window.addEventListener('message', updateView);
    window.parent.postMessage({ type: 'blockbase:agent-ready' }, config.parentOrigin);
    window.parent.postMessage(agentLayoutMessage('sidebar'), config.parentOrigin);
    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('message', updateView);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [config.parentOrigin]);

  useEffect(() => {
    if (!history.current || !followHistory.current) return;
    history.current.scrollTop = history.current.scrollHeight;
  }, [turns]);

  function patchTurn(key: string, patch: (turn: Turn) => Turn) {
    setTurns((previous) => previous.map((turn) => turn.key === key ? patch(turn) : turn));
  }

  function finish(outcome: Outcome) {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = undefined;
    setActivity(undefined);
    patchTurn(current.key, (turn) => ({ ...turn, outcome }));
  }

  function apply(event: AgentEvent) {
    const current = pendingRef.current;
    if (!current || (current.id && current.id !== event.turnId)) return;
    current.id = event.turnId;
    if (event.type === 'turn.context') {
      patchTurn(current.key, (turn) => ({ ...turn, context: event.payload }));
      return;
    }
    if (event.type === 'turn.finished') {
      finish(event.payload.reason);
      return;
    }
    if (event.type === 'message.delta') {
      const text = event.payload.text;
      patchTurn(current.key, (turn) => ({ ...turn, answer: turn.answer + text }));
      return;
    }

    const update = event.payload;
    patchTurn(current.key, (turn) => {
      const found = turn.tools.some((tool) => tool.toolCallId === update.toolCallId);
      return {
        ...turn,
        tools: found
          ? turn.tools.map((tool) => tool.toolCallId === update.toolCallId ? { ...tool, ...update } : tool)
          : [...turn.tools, update],
      };
    });
  }

  async function establish() {
    if (sessionRef.current || connectingRef.current) return;
    connectingRef.current = true;
    setConnection('connecting');
    setError(undefined);
    try {
      const session = await connect(config.token, config.adapterId);
      sessionRef.current = session;
      const controller = new AbortController();
      controllerRef.current = controller;
      setConnection('connected');
      void watch(session, controller.signal, apply)
        .catch(() => undefined)
        .finally(() => {
          if (controller.signal.aborted || sessionRef.current !== session) return;
          sessionRef.current = undefined;
          finish('disconnected');
          setConnection('disconnected');
          setAttachment(undefined);
          setError('The session ended. Reconnect to continue in a new session.');
          void close(session).catch(() => undefined);
        });
      requestAnimationFrame(() => composer.current?.focus());
    } catch {
      setConnection('disconnected');
      setError('Could not start the agent. Check that the adapter is installed and signed in, then reconnect.');
    } finally {
      connectingRef.current = false;
    }
  }

  async function send(question: string) {
    const session = sessionRef.current;
    if (!session || !question || pendingRef.current || !view?.context) return;
    const context = {
      ...view.context,
      ...(!includeDetails && { details: undefined }),
      ...(view.context.view === 'block' && destinationId && {
        destinationId,
        ...(attachment?.destinationId === destinationId && { projectAttachmentId: attachment.id }),
      }),
    };
    const current: Pending = { key: crypto.randomUUID() };
    pendingRef.current = current;
    setActivity('sending');
    setDraft('');
    setError(undefined);
    followHistory.current = true;
    setTurns((previous) => [...previous, { key: current.key, question, answer: '', tools: [] }]);
    try {
      const { turnId } = await prompt(session, current.key, question, context);
      setAttachment((stored) => stored === attachment ? undefined : stored);
      if (pendingRef.current === current) {
        current.id = turnId;
        setActivity('running');
      }
    } catch (error) {
      if (pendingRef.current === current) {
        finish('failed');
        if (error instanceof Error && error.message === 'project_context_expired') {
          setAttachment(undefined);
          setDraft(question);
          setError('Review the project context again before attaching it.');
          return;
        }
        setError(error instanceof Error && error.message === 'selected_revision_unavailable'
          ? 'The selected revision is unavailable. Refresh the catalog or choose another block, then retry.'
          : 'Could not submit the turn. Try the message again.');
      }
    }
  }

  async function cancel() {
    const current = pendingRef.current;
    const session = sessionRef.current;
    if (!current?.id || !session || activity !== 'running') return;
    setActivity('stopping');
    setError(undefined);
    try {
      await stop(session, current.id);
    } catch {
      if (pendingRef.current === current) {
        setActivity('running');
        setError('Could not stop the turn. Try Stop again.');
      }
    }
  }

  const last = turns.at(-1);
  const canRetry = last?.outcome && last.outcome !== 'completed' && view?.context;
  const selection = view?.context?.view === 'block' ? view.context.block : undefined;
  const destination = config.destinations.find(({ id }) => id === destinationId);
  const canReview = !activity && last?.outcome === 'completed' && last.context?.view === 'block'
    && last.context.block.componentId === selection?.componentId && last.context.block.revisionId === selection?.revisionId
    && last.context.destinationId === destinationId && last.tools.some((tool) => tool.result?.kind === 'adaptation');
  return (
    <main className="agent">
      <header className="agent-header">
        <div className="connection" role="status" data-state={connection}>
          <span className="indicator" aria-hidden="true" />{connectionLabels[connection]}
        </div>
        <p className="context">
          {selection ? <>Viewing <strong>{view.displayName ?? selection.componentId}</strong> · <Revision value={selection.revisionId} /></>
            : view?.context === null ? 'Selected block unavailable. Choose a block or return to Catalog.'
            : view ? 'No block selected' : 'Waiting for catalog selection…'}
        </p>
      </header>

      {error ? <p className="error" role="alert">{error}</p> : null}
      <div className="history" role="log" aria-label="Conversation" aria-live="off" ref={history} tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          followHistory.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        }}
      >
        {!turns.length && connection === 'connected' ? <p className="hint">Ask about a component in the catalog.</p> : null}
        {turns.map((turn) => (
          <section className="turn" aria-label="Turn" key={turn.key}>
            <p className="question">{turn.question}</p>
            {turn.context && <TurnContext context={turn.context} />}
            {turn.tools.length ? (
              <ul className="tools" aria-label="Catalog tool activity">
                {turn.tools.map((tool) => (
                  <ToolCall key={tool.toolCallId} tool={tool} catalogOrigin={config.parentOrigin} />
                ))}
              </ul>
            ) : null}
            {turn.answer ? <p className="answer">{turn.answer}</p> : null}
            {turn.outcome && turn.outcome !== 'completed' ? <p className="outcome">{outcomeLabels[turn.outcome]}</p> : null}
          </section>
        ))}
      </div>
      {canReview && selection && destination && sessionRef.current && (
        <Adaptation key={last.key} session={sessionRef.current} block={selection} destination={destination} ready={canReview} />
      )}
      {connection === 'connected' && destination && selection && sessionRef.current && !activity && (
        <ProjectContext key={destination.id} session={sessionRef.current} destinationId={destination.id}
          attached={attachment} onAttach={setAttachment} />
      )}
      <div className="sr-only" role="status">{activity ? 'Agent turn in progress' : last?.outcome ? outcomeLabels[last.outcome] : ''}</div>
      {connection !== 'connected' ? (
        <button className="primary" type="button" onClick={() => void establish()} disabled={connection === 'connecting'}>
          {connection === 'connecting' ? 'Connecting…' : connection === 'disconnected' ? 'Reconnect' : 'Connect agent'}
        </button>
      ) : (
        <form className="composer" onSubmit={(event: FormEvent) => { event.preventDefault(); void send(draft.trim()); }}>
          <textarea ref={composer} aria-label="Message" placeholder="Ask the agent…" value={draft}
            onChange={(event) => setDraft(event.target.value)} maxLength={16_384} rows={3}
          />
          {config.destinations.length > 0 && selection && (
            <label className="view-details">
              Destination
              <select value={destinationId} onChange={(event) => {
                const session = sessionRef.current;
                if (session && attachment) void clearProject(session, attachment.id).catch(() => undefined);
                setAttachment(undefined);
                setDestinationId(event.target.value);
              }}>
                <option value="">Choose project</option>
                {config.destinations.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          )}
          <label className="view-details">
            <input type="checkbox" checked={includeDetails} onChange={(event) => setIncludeDetails(event.target.checked)} />
            Include view details
          </label>
          <div className="actions">
            {canRetry && !activity && !draft ? (
              <button className="secondary" type="button" onClick={() => void send(last.question)}>Retry message</button>
            ) : null}
            {activity ? (
              <button className="stop" type="button" onClick={() => void cancel()} disabled={activity !== 'running'}>
                {activity === 'sending' ? 'Sending…' : activity === 'stopping' ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button className="primary" type="submit" disabled={!draft.trim() || !view?.context}>Send</button>
            )}
          </div>
        </form>
      )}
    </main>
  );
}

function Revision({ value }: { value: string }) {
  return <code title={value}>{value.slice('sha256:'.length, 'sha256:'.length + 8)}</code>;
}

function TurnContext({ context }: { context: AgentTurnContext }) {
  const { details } = context;
  const viewDetails = [context.destinationLabel, ...(details ? [
    details.preview && `${details.preview} preview`,
    details.collectionId && `Collection ${details.collectionId}`,
    details.theme,
    context.workspace && 'Configured workspace',
  ] : [])].filter(Boolean).join(' · ');
  return (
    <div className="turn-context" aria-label="Context used">
      <p>{context.view === 'block'
        ? <>{context.displayName ?? context.block.componentId} · <Revision value={context.block.revisionId} /></>
        : 'No block selected'}</p>
      {viewDetails && <p>{viewDetails}</p>}
      {context.project && <details><summary>Shared project context</summary><pre>{JSON.stringify(context.project, null, 2)}</pre></details>}
    </div>
  );
}

const meta = document.querySelector<HTMLMetaElement>('meta[name="blockbase-agent"]')!;
const config: Bootstrap = JSON.parse(meta.content);
meta.remove();
createRoot(document.getElementById('root')!).render(<AgentPanel config={config} />);
