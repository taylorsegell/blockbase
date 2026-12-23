import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { Settings2, SlidersHorizontal } from 'lucide-react';
import {
  RequestError, clearProject, close, connect, createPreference, deleteKey, deletePreference, deleteThread, getDiagnostics, getSettings, getThread,
  listPreferences, listThreads, patchSettings, probe, prompt, putKey, resetPreferences, resetSettings, setSessionModel, stop, updatePreference, watch,
  type AgentEvent, type AgentSession, type ReviewedProject,
} from './session';
import { ProjectContext } from './ProjectContext';
import { Adaptation } from './Adaptation';
import { CatalogEdit } from './CatalogEdit';
import {
  agentLayoutMessage, agentMiniPlaceholder, agentShortcutLabel, isAgentFocusMessage, type AgentLayoutMode, type CatalogAgentView,
} from '../lib/agent-dock.ts';
import type { AgentTurnContext, PersistenceState, ThreadDestination, ThreadReference, ThreadSummary } from '@blockbase/mcp/agent-host';
import { retryOnce } from './connect-retry.ts';
import { canReviewTurn, persistenceNotice, referenceMarker, restoreTurns, type Outcome, type Turn } from './thread-restore.ts';
import { mergeTool, turnQueue, turnsToMessages, type TurnQueue } from './assistant/turn-messages.ts';
import { useAgentRuntime, type AgentRuntimeHost } from './assistant/agent-runtime';
import { messageParts } from './assistant/message-parts';
import { BlockbaseAssistant, type BlockbaseAssistantProps } from './assistant/blockbase-assistant';
import { PreferencesView, type PreferenceApi } from './assistant/PreferencesView';
import { saveAsPreferenceDraft, usedLabel } from './assistant/preference-messages.ts';
import { SettingsView, type SettingsApi } from './assistant/SettingsView';
import { MODEL_TEXT, connectFailureMessage } from './assistant/settings-messages.ts';
import { randomKey } from '../lib/random-key.ts';
import './panel.css';

type Bootstrap = { token: string; parentOrigin: string; adapterId: string; destinations: Array<{ id: string; label: string }> };
type Pending = { key: string; id?: string; queue: TurnQueue<AgentEvent>; stopRequested?: boolean; resume?: () => void };
type Connection = 'idle' | 'connecting' | 'connected' | 'disconnected';
type Displayed = { key: string; seed: ThreadMessageLike[] };

const outcomeLabels: Record<Outcome, string> = {
  completed: 'Complete', cancelled: 'Stopped', failed: 'Turn failed', disconnected: 'Connection lost',
};
const connectionLabels: Record<Connection, string> = {
  idle: 'Ready', connecting: 'Connecting…', connected: 'Connected', disconnected: 'Disconnected',
};
const RESTORE_NOTICE = 'Earlier messages restored. The agent starts a fresh session.';
const IN_USE_NOTICE = 'That thread is open elsewhere. Started a new thread.';

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : undefined;
}

function AgentPanel({ config }: { config: Bootstrap }) {
  const [connection, setConnection] = useState<Connection>('idle');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [view, setView] = useState<CatalogAgentView>();
  const [includeDetails, setIncludeDetails] = useState(true);
  const [destinationId, setDestinationId] = useState('');
  const [attachment, setAttachment] = useState<ReviewedProject>();
  const [error, setError] = useState<string>();
  const [awaitingRetry, setAwaitingRetry] = useState(false);
  const [activity, setActivity] = useState<'sending' | 'running' | 'stopping'>();
  const [mode, setMode] = useState<AgentLayoutMode>('mini');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [persistence, setPersistence] = useState<PersistenceState>('on');
  const [currentThreadId, setCurrentThreadId] = useState<string>();
  const [references, setReferences] = useState<ThreadReference[]>([]);
  const [destinationStatus, setDestinationStatus] = useState<ThreadDestination[]>([]);
  const [restoredNotice, setRestoredNotice] = useState(false);
  const [inUseNotice, setInUseNotice] = useState(false);
  const [displayed, setDisplayed] = useState<Displayed>(() => ({ key: randomKey(), seed: [] }));
  // The Design preferences view replaces the transcript in sidebar mode while open.
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferenceDraft, setPreferenceDraft] = useState<string>();
  const preferencesButton = useRef<HTMLButtonElement>(null);
  // Settings and Design preferences share the panel view slot; at most one is open.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [instructionsOn, setInstructionsOn] = useState(false);
  const [modelNotice, setModelNotice] = useState<string>();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const sessionRef = useRef<AgentSession | undefined>(undefined);
  const pendingRef = useRef<Pending | undefined>(undefined);
  const connectingRef = useRef(false);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const retryRef = useRef<(question: string) => void>(undefined);
  const focusRef = useRef<() => void>(undefined);

  useEffect(() => {
    const updateView = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== config.parentOrigin) return;
      if (isAgentFocusMessage(event.data)) {
        focusRef.current?.();
        return;
      }
      if (event.data?.type !== 'blockbase:agent-view') return;
      setView(event.data.view);
      document.documentElement.dataset.mode = event.data.dark === false ? 'light' : 'dark';
    };
    const release = () => {
      controllerRef.current?.abort();
      // Closes the live adapter session only; the stored thread stays for the next load.
      if (sessionRef.current) void close(sessionRef.current).catch(() => undefined);
    };
    window.addEventListener('message', updateView);
    window.parent.postMessage({ type: 'blockbase:agent-ready' }, config.parentOrigin);
    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('message', updateView);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [config.parentOrigin]);

  const changeMode = useCallback((next: AgentLayoutMode) => {
    // The mini bar has no transcript: the view closes and an unsaved draft is dropped.
    if (next === 'mini') {
      setPreferencesOpen(false);
      setSettingsOpen(false);
      setPreferenceDraft(undefined);
    }
    document.documentElement.dataset.agentLayout = next;
    window.parent.postMessage(agentLayoutMessage(next), config.parentOrigin);
    setMode(next);
  }, [config.parentOrigin]);

  // The host learns the starting mode once the iframe is ready; every later change posts from `changeMode`.
  useEffect(() => {
    document.documentElement.dataset.agentLayout = 'mini';
    window.parent.postMessage(agentLayoutMessage('mini'), config.parentOrigin);
  }, [config.parentOrigin]);

  function patchTurn(key: string, patch: (turn: Turn) => Turn) {
    setTurns((previous) => previous.map((turn) => turn.key === key ? patch(turn) : turn));
  }

  async function refreshThreads() {
    try {
      const list = await listThreads(config.token);
      setThreads(list.threads);
      setPersistence(list.persistence);
      return list;
    } catch {
      return undefined;
    }
  }

  function finish(outcome: Outcome) {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = undefined;
    setActivity(undefined);
    patchTurn(current.key, (turn) => ({ ...turn, outcome }));
    current.queue.push({ seq: 0, turnId: current.id ?? '', type: 'turn.finished', payload: { reason: outcome } });
    current.queue.close();
    // The host writes the turn before publishing `turn.finished`, so the list now includes it and the notice is current.
    void refreshThreads();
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
    current.queue.push(event);
    if (event.type === 'message.delta') {
      const text = event.payload.text;
      patchTurn(current.key, (turn) => ({ ...turn, answer: turn.answer + text }));
      return;
    }
    const update = event.payload;
    patchTurn(current.key, (turn) => ({ ...turn, tools: mergeTool(turn.tools, update) }));
  }

  /** Abort the watch and forget the session before closing it, so the watch never runs its disconnected path (E15). */
  async function closeLive() {
    const session = sessionRef.current;
    controllerRef.current?.abort();
    controllerRef.current = undefined;
    sessionRef.current = undefined;
    const pending = pendingRef.current;
    pendingRef.current = undefined;
    pending?.queue.close();
    setActivity(undefined);
    setAttachment(undefined);
    setConnection('idle');
    if (session) await close(session).catch(() => undefined);
  }

  /** Shows `threadId`'s stored turns (or an empty new thread) without a session; the next send connects to it. */
  async function showThread(threadId?: string) {
    let restored: Turn[] = [];
    let detail: Awaited<ReturnType<typeof getThread>> | undefined;
    setError(undefined);
    if (threadId) {
      try {
        detail = await getThread(config.token, threadId);
        restored = restoreTurns(detail.thread, detail.references);
      } catch {
        setError('Earlier messages could not be loaded. New messages still go to this thread.');
      }
    }
    setTurns(restored);
    setReferences(detail?.references ?? []);
    setDestinationStatus(detail?.destinations ?? []);
    setDisplayed({ key: threadId ?? randomKey(), seed: turnsToMessages(restored) });
    setPreferenceDraft(undefined);
    setCurrentThreadId(threadId);
    setRestoredNotice(restored.length > 0);
  }

  /** Starts the live session for the displayed thread and its event watch. */
  function attach(session: AgentSession) {
    sessionRef.current = session;
    const controller = new AbortController();
    controllerRef.current = controller;
    setCurrentThreadId(session.threadId);
    setPersistence(session.persistence);
    setConnection('connected');
    void watch(session, controller.signal, apply)
      .catch(() => undefined)
      .finally(() => {
        if (controller.signal.aborted || sessionRef.current !== session) return;
        sessionRef.current = undefined;
        finish('disconnected');
        setConnection('disconnected');
        setAttachment(undefined);
        setError('The session ended. Your next message starts a new session.');
        void close(session).catch(() => undefined);
      });
  }

  /**
   * Lazy connect for a held turn. A cold adapter gets one automatic retry; after that the turn waits for the
   * notice's Retry (or Stop). A refused thread attach falls back to a new thread once.
   */
  async function connectForTurn(current: Pending, threadId: string | undefined) {
    connectingRef.current = true;
    try {
      while (!current.stopRequested) {
        setConnection('connecting');
        setError(undefined);
        try {
          const session = await retryOnce(() => connect(config.token, config.adapterId, threadId));
          if (threadId && session.threadId !== threadId) setInUseNotice(true);
          return session;
        } catch (reason) {
          const code = errorCode(reason);
          if (threadId && (code === 'thread_not_found' || code === 'thread_in_use')) {
            setInUseNotice(code === 'thread_in_use');
            threadId = undefined;
            continue;
          }
          setConnection('disconnected');
          setError(connectFailureMessage(code, reason instanceof RequestError ? reason.reason : undefined));
          await new Promise<void>((resolve) => {
            current.resume = resolve;
            setAwaitingRetry(true);
          });
          setAwaitingRetry(false);
          current.resume = undefined;
        }
      }
      return undefined;
    } finally {
      connectingRef.current = false;
    }
  }

  // Thread routes use the startup bearer, so the list and the latest thread show before any session.
  useEffect(() => {
    setThreadsLoading(true);
    void refreshThreads().then((list) => list?.threads[0] && showThread(list.threads[0].id)).finally(() => setThreadsLoading(false));
  }, []);

  /** Select, New and delete-current: any live session closes, then the transcript changes (C7b). */
  async function switchTo(threadId: string | undefined) {
    if (pendingRef.current || connectingRef.current) return;
    connectingRef.current = true;
    setInUseNotice(false);
    try {
      await closeLive();
      await showThread(threadId);
    } finally {
      connectingRef.current = false;
    }
  }

  async function removeThread(threadId: string) {
    if (pendingRef.current || connectingRef.current) return;
    if (threadId === currentThreadId) {
      connectingRef.current = true;
      try {
        await closeLive();
        await deleteThread(config.token, threadId).catch((reason) => {
          if (errorCode(reason) !== 'thread_not_found') setError('Could not delete the thread. Try again.');
        });
        await showThread(undefined);
      } finally {
        connectingRef.current = false;
      }
    } else {
      try {
        await deleteThread(config.token, threadId);
      } catch (reason) {
        if (errorCode(reason) !== 'thread_not_found') {
          await refreshThreads();
          throw reason;
        }
      }
    }
    await refreshThreads();
  }

  async function startTurn(question: string) {
    // Sending closes the preferences view so the answer is visible.
    setPreferencesOpen(false);
    setPreferenceDraft(undefined);
    setSettingsOpen(false);
    const key = randomKey();
    setTurns((previous) => [...previous, { key, question, answer: '', tools: [] }]);
    setRestoredNotice(false);
    setInUseNotice(false);
    if (!question || pendingRef.current || connectingRef.current || !view?.context) {
      patchTurn(key, (turn) => ({ ...turn, outcome: 'failed' }));
      return { turnKey: key };
    }
    const context = {
      ...view.context,
      ...(!includeDetails && { details: undefined }),
      ...(view.context.view === 'block' && destinationId && {
        destinationId,
        ...(attachment?.destinationId === destinationId && { projectAttachmentId: attachment.id }),
      }),
    };
    const current: Pending = { key, queue: turnQueue<AgentEvent>() };
    pendingRef.current = current;
    setActivity('sending');
    setError(undefined);
    // Lazy connect: the typed message stays as the pending user message while the session starts.
    const session = sessionRef.current ?? await connectForTurn(current, currentThreadId);
    if (pendingRef.current !== current) return { turnKey: key, events: current.queue };
    if (!session) {
      finish('cancelled');
      return { turnKey: key, events: current.queue };
    }
    if (!sessionRef.current) attach(session);
    try {
      const { turnId } = await prompt(session, key, question, context);
      setAttachment((stored) => stored === attachment ? undefined : stored);
      if (pendingRef.current === current) {
        current.id = turnId;
        setActivity('running');
        if (current.stopRequested) void cancel(key);
      }
    } catch (reason) {
      if (pendingRef.current === current) {
        finish('failed');
        if (errorCode(reason) === 'project_context_expired') {
          setAttachment(undefined);
          setError('Review the project context again before attaching it.');
        } else {
          setError(errorCode(reason) === 'selected_revision_unavailable'
            ? 'The selected revision is unavailable. Refresh the catalog or choose another block, then retry.'
            : 'Could not submit the turn. Try the message again.');
        }
      }
    }
    return { turnKey: key, events: current.queue };
  }

  async function cancel(turnKey: string) {
    const current = pendingRef.current;
    const session = sessionRef.current;
    if (!current || current.key !== turnKey) return;
    if (!current.id || !session) {
      // A held turn (still connecting or waiting for Retry) stops before it is ever submitted.
      current.stopRequested = true;
      current.resume?.();
      return;
    }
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

  const hostRef = useRef<AgentRuntimeHost>({ startTurn, cancel });
  useLayoutEffect(() => {
    hostRef.current = { startTurn, cancel };
  });

  const last = turns.at(-1);
  const selection = view?.context?.view === 'block' ? view.context.block : undefined;
  const destination = config.destinations.find(({ id }) => id === destinationId);
  const canReview = !activity && !!last && canReviewTurn(last) && last.outcome === 'completed' && last.context?.view === 'block'
    && last.context.block.componentId === selection?.componentId && last.context.block.revisionId === selection?.revisionId
    && last.context.destinationId === destinationId && last.tools.some((tool) => tool.result?.kind === 'adaptation');
  // Tied to the turn's own component, not the current selection: approving an edit moves the selection to the new revision.
  const editResult = !activity && last && canReviewTurn(last) && last.outcome === 'completed' && last.context?.view === 'block'
    ? last.tools.filter((tool) => tool.result?.kind === 'edit').at(-1)?.result : undefined;
  const proposalId = editResult?.kind === 'edit' ? editResult.proposalId : undefined;
  const canRetry = !!last?.outcome && last.outcome !== 'completed' && !!view?.context && !activity;

  const marker = useCallback((componentId: string, revisionId: string) => {
    const reference = references.find((entry) => entry.componentId === componentId && entry.revisionId === revisionId);
    return reference ? referenceMarker(reference) : undefined;
  }, [references]);
  const partComponents = useMemo(() => messageParts(config.parentOrigin, marker), [config.parentOrigin, marker]);
  const turnKeys = useMemo(() => turns.map((turn) => turn.key), [turns]);
  const turnsByKey = useMemo(() => new Map(turns.map((turn) => [turn.key, turn])), [turns]);

  const preferenceApi = useMemo<PreferenceApi>(() => ({
    list: () => listPreferences(config.token),
    create: (text) => createPreference(config.token, text),
    update: (id, text) => updatePreference(config.token, id, text),
    remove: (id) => deletePreference(config.token, id),
    reset: () => resetPreferences(config.token),
  }), [config.token]);

  const openPreferences = useCallback((draft?: string) => {
    if (mode !== 'sidebar') changeMode('sidebar');
    setPreferenceDraft(draft);
    setSettingsOpen(false);
    setPreferencesOpen(true);
  }, [mode, changeMode]);

  const settingsApi = useMemo<SettingsApi>(() => ({
    get: () => getSettings(config.token),
    patch: (patch) => patchSettings(config.token, patch),
    putKey: (key) => putKey(config.token, key),
    deleteKey: () => deleteKey(config.token),
    reset: () => resetSettings(config.token),
    probe: () => probe(config.token),
    diagnostics: () => getDiagnostics(config.token),
  }), [config.token]);

  // The badge reflects saved instructions from the first load, before Settings is ever opened.
  useEffect(() => {
    void getSettings(config.token).then((view) => setInstructionsOn(!!view.settings.instructions)).catch(() => undefined);
  }, [config.token]);

  const openSettings = useCallback(() => {
    if (mode !== 'sidebar') changeMode('sidebar');
    setPreferencesOpen(false);
    setPreferenceDraft(undefined);
    setModelNotice(undefined);
    setSettingsOpen(true);
  }, [mode, changeMode]);

  /** A new default model also switches an idle live session; during a turn it applies to the next conversation. */
  const switchLiveModel = useCallback((modelId: string) => {
    const session = sessionRef.current;
    if (!session) return;
    if (pendingRef.current) {
      setModelNotice(MODEL_TEXT.liveRefused);
      return;
    }
    void setSessionModel(session, modelId).then(() => setModelNotice(undefined)).catch(() => setModelNotice(MODEL_TEXT.liveRefused));
  }, []);

  const messageExtras = useCallback<NonNullable<BlockbaseAssistantProps['messageExtras']>>((turnKey, role) => {
    const turn = turnKey ? turnsByKey.get(turnKey) : undefined;
    if (!turn) return null;
    if (role === 'user') {
      const used = turn.context?.preferences ?? [];
      const restoredCount = turn.restored && !used.length ? turn.preferenceCount ?? 0 : 0;
      return (
        <>
          {turn.context ? <TurnContext context={turn.context} marker={marker} destinations={destinationStatus} /> : null}
          {used.length > 0 && (
            <details className="turn-context preferences-used" aria-label="Design preferences used">
              <summary>{usedLabel(used.length, false)}</summary>
              <ul>{used.map((note) => <li key={note.id}>{note.text}</li>)}</ul>
            </details>
          )}
          {restoredCount > 0 && <p className="turn-context preferences-used">{usedLabel(restoredCount, true)}</p>}
          {turn.question && (
            <button type="button" className="save-preference" onClick={() => openPreferences(saveAsPreferenceDraft(turn.question))}>
              Save as preference
            </button>
          )}
        </>
      );
    }
    const failed = turn.outcome === 'failed' || turn.outcome === 'disconnected';
    const retry = canRetry && turn === last;
    if (!failed && !retry) return null;
    return (
      <div className="message-footer">
        {failed && turn.outcome ? <span className="outcome">{outcomeLabels[turn.outcome]}</span> : null}
        {retry ? <button className="secondary" type="button" onClick={() => retryRef.current?.(turn.question)}>Retry message</button> : null}
      </div>
    );
  }, [turnsByKey, marker, destinationStatus, canRetry, last, openPreferences]);

  const notice = persistenceNotice(persistence);
  const notices: ReactNode[] = [
    connection === 'connecting' ? <p key="connecting" className="notice">Connecting…</p> : null,
    error ? (
      <p key="error" className="error">
        {error}
        {awaitingRetry && <button type="button" className="text-button" onClick={() => pendingRef.current?.resume?.()}>Retry</button>}
      </p>
    ) : null,
    restoredNotice ? <p key="restored" className="notice" role="status">{RESTORE_NOTICE}</p> : null,
    inUseNotice ? <p key="in-use" className="notice" role="status">{IN_USE_NOTICE}</p> : null,
    notice ? <p key="persistence" className="notice" role="status">{notice}</p> : null,
  ].filter(Boolean);

  const accessory = (
    <>
      {proposalId && last && sessionRef.current && (
        <CatalogEdit key={`edit-${last.key}`} session={sessionRef.current} proposalId={proposalId} />
      )}
      {canReview && selection && destination && sessionRef.current && (
        <Adaptation key={last.key} session={sessionRef.current} block={selection} destination={destination} ready={canReview} />
      )}
      {connection === 'connected' && destination && selection && sessionRef.current && !activity && (
        <ProjectContext key={destination.id} session={sessionRef.current} destinationId={destination.id}
          attached={attachment} onAttach={setAttachment} />
      )}
    </>
  );

  const composerOptions = (
    <>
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
    </>
  );

  const disabledReason = view?.context === null ? 'Choose a block or return to Catalog.' : 'Waiting for catalog selection…';
  const threadTitle = threads.find(({ id }) => id === currentThreadId)?.title;
  const shortcutLabel = useMemo(() => {
    const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
    return agentShortcutLabel(data?.platform || navigator.platform);
  }, []);

  return (
    <>
      <AssistantSurface
        key={displayed.key}
        host={hostRef}
        seed={displayed.seed}
        retryRef={retryRef}
        focusRef={focusRef}
        mode={mode}
        onModeChange={changeMode}
        suggestions={['Find a pricing table', 'What does this block depend on?']}
        statusLabel={<>
          <span className="connection" role="status" data-state={connection}><span className="indicator" aria-hidden="true" />{connectionLabels[connection]}</span>
          {instructionsOn && <span className="connection instructions-badge">Instructions on</span>}
        </>}
        context={selection ? <>Viewing {view.displayName ?? selection.componentId} · <Revision value={selection.revisionId} /></>
          : view?.context === null ? 'Selected block unavailable. Choose a block or return to Catalog.'
          : view ? 'No block selected' : 'Waiting for catalog selection…'}
        threadTitle={threadTitle}
        history={{
          threads, currentId: currentThreadId, loading: threadsLoading, disabled: !!activity || connection === 'connecting',
          onSelect: (id) => switchTo(id),
          onNew: () => switchTo(undefined),
          onDelete: (id) => removeThread(id),
        }}
        notices={notices.length ? notices : undefined}
        accessory={accessory}
        headerActions={(<>
          <button type="button" ref={settingsButton} aria-label="Settings" title="Settings"
            aria-pressed={settingsOpen} onClick={() => settingsOpen ? setSettingsOpen(false) : openSettings()}>
            <Settings2 size={16} aria-hidden="true" />
          </button>
          <button type="button" ref={preferencesButton} aria-label="Design preferences" title="Design preferences"
            aria-pressed={preferencesOpen} onClick={() => preferencesOpen ? setPreferencesOpen(false) : openPreferences()}>
            <SlidersHorizontal size={16} aria-hidden="true" />
          </button>
        </>)}
        panelView={settingsOpen && mode === 'sidebar' ? (
          <SettingsView api={settingsApi} busy={!!activity} returnFocus={settingsButton} modelNotice={modelNotice}
            onModelChange={switchLiveModel} onChange={(view) => setInstructionsOn(!!view.settings.instructions)}
            onClose={() => setSettingsOpen(false)} />
        ) : preferencesOpen && mode === 'sidebar' ? (
          <PreferencesView api={preferenceApi} initialDraft={preferenceDraft} returnFocus={preferencesButton}
            onClose={() => {
              setPreferencesOpen(false);
              setPreferenceDraft(undefined);
            }} />
        ) : undefined}
        messageExtras={messageExtras}
        turnKeys={turnKeys}
        partComponents={partComponents}
        composerOptions={composerOptions}
        disabled={!view?.context}
        disabledReason={disabledReason}
        miniPlaceholder={agentMiniPlaceholder(view)}
        shortcutLabel={shortcutLabel}
        connectionIssue={connection === 'connecting' ? 'connecting' : connection === 'disconnected' ? 'disconnected' : error ? 'attention' : undefined}
        showGenerating={connection === 'connected'}
      />
      <div className="sr-only" role="status">{activity ? 'Agent turn in progress' : last?.outcome ? outcomeLabels[last.outcome] : ''}</div>
    </>
  );
}

/** Keyed by the displayed thread: a new key starts a fresh runtime seeded with that thread's restored messages. */
function AssistantSurface({ host, seed, retryRef, ...props }: Omit<BlockbaseAssistantProps, 'runtime'> & {
  host: RefObject<AgentRuntimeHost>;
  seed: readonly ThreadMessageLike[];
  retryRef: RefObject<((question: string) => void) | undefined>;
}) {
  const runtime = useAgentRuntime(host, seed);
  useEffect(() => {
    retryRef.current = (question) => runtime.thread.append({ role: 'user', content: [{ type: 'text', text: question }] });
    return () => { retryRef.current = undefined; };
  }, [runtime, retryRef]);
  return <BlockbaseAssistant runtime={runtime} {...props} />;
}

function Revision({ value }: { value: string }) {
  return <code title={value}>{value.slice('sha256:'.length, 'sha256:'.length + 8)}</code>;
}

function TurnContext({ context, marker, destinations }: {
  context: AgentTurnContext;
  marker: (componentId: string, revisionId: string) => string | undefined;
  destinations: readonly ThreadDestination[];
}) {
  const { details } = context;
  const viewDetails = [context.destinationLabel, ...(details ? [
    details.preview && `${details.preview} preview`,
    details.collectionId && `Collection ${details.collectionId}`,
    details.theme,
    context.workspace && 'Configured workspace',
  ] : [])].filter(Boolean).join(' · ');
  const blockMarker = context.view === 'block' ? marker(context.block.componentId, context.block.revisionId) : undefined;
  const destinationUnavailable = context.view === 'block' && context.destinationId
    && destinations.some(({ id, status }) => id === context.destinationId && status === 'unavailable');
  return (
    <details className="turn-context" aria-label="Context used">
      <summary>Context used</summary>
      <p>{context.view === 'block'
        ? <>{context.displayName ?? context.block.componentId} · <Revision value={context.block.revisionId} />{blockMarker && <span className="reference-marker">{blockMarker}</span>}</>
        : 'No block selected'}</p>
      {viewDetails && <p>{viewDetails}</p>}
      {destinationUnavailable && <p><span className="reference-marker">Destination unavailable</span></p>}
      {context.project && <details><summary>Shared project context</summary><pre>{JSON.stringify(context.project, null, 2)}</pre></details>}
    </details>
  );
}

document.documentElement.dataset.agentLayout = 'mini';
const meta = document.querySelector<HTMLMetaElement>('meta[name="blockbase-agent"]')!;
const config: Bootstrap = JSON.parse(meta.content);
meta.remove();
createRoot(document.getElementById('root')!).render(<AgentPanel config={config} />);
