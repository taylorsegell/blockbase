import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { AgentSettingsView, DiagnosticsView, ProbeResult } from '@blockbase/mcp/agent-host';
import {
  CONFIRM, CREDENTIAL_PRIORITY, CREDENTIAL_PRIORITY_NOTES, DIAGNOSTICS_NOTE, INSTRUCTION_LIMIT, MODEL_TEXT, PASS_THROUGH_NOTE, PERMISSION_TEXT,
  PROBE_DURATION_NOTE, REVIEW_BEFORE_SHARING, SETTINGS_DURING_TURN, SIGN_IN_HINT, canSaveInstructions, connectionLabel, connectionReason,
  COPY_FEEDBACK, COPY_FEEDBACK_MS, keySaveFailure, UNSAVED_INSTRUCTIONS, adapterModeLabel, instructionCounter, instructionRejection, keyStatusText, settingRejection, type ConnectionView,
} from './settings-messages.ts';
import { copyText } from './copy-text.ts';
import './settings-view.css';

/** The settings routes, already bound to the startup bearer by the panel. The view never calls the network itself. */
export type SettingsApi = {
  get(): Promise<AgentSettingsView>;
  patch(patch: { model?: string | null; mode?: string | null; instructions?: string | null }): Promise<AgentSettingsView>;
  putKey(key: string): Promise<unknown>;
  deleteKey(): Promise<void>;
  reset(): Promise<void>;
  probe(): Promise<ProbeResult>;
  diagnostics(): Promise<DiagnosticsView>;
};

type Props = {
  api: SettingsApi;
  /** True while a turn runs: changes are still allowed and apply to the next message. */
  busy?: boolean;
  /** Called after the default model changes, so the panel can switch an idle live session. */
  onModelChange?: (modelId: string) => void;
  /** A line from the panel about the live switch (for example, "applies to the next conversation"). */
  modelNotice?: string;
  /** Called after any save, so the panel can refresh its "Instructions on" badge. */
  onChange?: (settings: AgentSettingsView) => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
};

const MODE_NAMES: Record<string, string> = { default: 'Manual', acceptEdits: 'Accept edits', plan: 'Plan' };
const ADAPTER_MODE = '__adapter__';

function failure(error: unknown): { code?: string; reason?: string } {
  if (!(error instanceof Error)) return {};
  const reason = (error as Error & { reason?: unknown }).reason;
  return { code: error.message, reason: typeof reason === 'string' ? reason : undefined };
}

export function SettingsView({ api, busy: turnRunning, onModelChange, modelNotice, onChange, onClose, returnFocus }: Props) {
  const [settings, setSettings] = useState<AgentSettingsView>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [diagnostics, setDiagnostics] = useState<string | null>(null);
  const [instructions, setInstructions] = useState('');
  const [writing, setWriting] = useState(false);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<'removeKey' | 'reset'>();
  const [keyEditing, setKeyEditing] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState('');
  const diagnosticsField = useRef<HTMLTextAreaElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  // An unsaved instructions draft survives every other action; only save, clear and reset replace it.
  const [discardArmed, setDiscardArmed] = useState(false);
  const savedInstructions = useRef('');
  const draft = useRef('');
  const heading = useRef<HTMLHeadingElement>(null);
  const keyField = useRef<HTMLInputElement>(null);
  const ids = { heading: useId(), model: useId(), mode: useId(), key: useId(), instructions: useId(), counter: useId() };

  function editInstructions(text: string) {
    draft.current = text;
    setInstructions(text);
    setDiscardArmed(false);
  }

  /** Shows fresh settings. The instructions field follows them only when forced or when it holds no unsaved edit. */
  function show(next: AgentSettingsView, replaceDraft = false) {
    const dirty = draft.current !== savedInstructions.current;
    savedInstructions.current = next.settings.instructions ?? '';
    setSettings(next);
    if (replaceDraft || !dirty) editInstructions(savedInstructions.current);
    onChange?.(next);
  }

  async function load() {
    try {
      show(await api.get());
      setLoadFailed(false);
      const stored = await api.diagnostics().catch(() => undefined);
      if (stored) setDiagnostics(stored.diagnostics);
    } catch {
      setLoadFailed(true);
    }
  }

  useEffect(() => {
    heading.current?.focus();
    void load();
    // `api` is stable for the panel's lifetime; load once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Copy with fallbacks; the readonly textarea holds the same text, so selecting it serves both fallbacks. */
  async function copyDiagnostics(text: string) {
    const select = () => {
      const field = diagnosticsField.current;
      if (!field) return false;
      field.focus();
      field.select();
      return true;
    };
    const outcome = await copyText(text, {
      clipboard: navigator.clipboard?.writeText ? (value) => navigator.clipboard.writeText(value) : undefined,
      execCopy: () => select() && document.execCommand('copy'),
      selectForManualCopy: () => { select(); },
    });
    setCopyFeedback(COPY_FEEDBACK[outcome]);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopyFeedback(''), COPY_FEEDBACK_MS);
  }

  function close() {
    onClose();
    requestAnimationFrame(() => returnFocus.current?.focus());
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    // Escape in the instructions field only leaves the field; the draft stays.
    if (event.target instanceof HTMLTextAreaElement) {
      event.target.blur();
      heading.current?.focus();
      return;
    }
    // Closing with an unsaved draft asks first: a second Escape (or Back) discards it.
    if (draft.current !== savedInstructions.current && !discardArmed) {
      setDiscardArmed(true);
      return;
    }
    close();
  }

  /** One write at a time; a rejection shows its sentence in that section only. */
  async function write(section: string, task: () => Promise<void>) {
    setWriting(true);
    setMessages((previous) => ({ ...previous, [section]: '' }));
    try {
      await task();
      return true;
    } catch (error) {
      const { code, reason } = failure(error);
      const text = section === 'instructions' && code === 'settings_rejected' ? instructionRejection(reason)
        : section === 'key' ? keySaveFailure(code, reason)
        : settingRejection(code, reason);
      setMessages((previous) => ({ ...previous, [section]: text }));
      return false;
    } finally {
      setWriting(false);
    }
  }

  async function testConnection() {
    setChecking(true);
    try {
      const result = await api.probe();
      setDiagnostics(result.diagnostics);
      show(await api.get());
    } catch {
      setMessages((previous) => ({ ...previous, connection: 'Test connection could not run. Try again.' }));
    } finally {
      setChecking(false);
    }
  }

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = keyField.current;
    if (!field?.value) return;
    // The value is read from the field at submit and cleared at once; it is never kept in React state.
    const value = field.value;
    field.value = '';
    if (await write('key', async () => { await api.putKey(value); })) {
      setKeyEditing(false);
      show(await api.get());
    }
  }

  if (loadFailed || !settings) {
    return (
      <section className="ark-settings" aria-labelledby={ids.heading} onKeyDown={onKeyDown}>
        <button type="button" className="ark-preferences__back" onClick={close}><ArrowLeft size={15} aria-hidden="true" /> Back to conversation</button>
        <h2 id={ids.heading} ref={heading} tabIndex={-1}>Settings</h2>
        {loadFailed ? (
          <>
            <p className="ark-settings__alert" role="alert">Settings could not be loaded.</p>
            <button type="button" className="ark-preferences__button" onClick={() => void load()}>Try again</button>
          </>
        ) : <p className="ark-settings__quiet" role="status">Loading settings…</p>}
      </section>
    );
  }

  const off = settings.persistence === 'off';
  const connection: ConnectionView = checking ? { state: 'checking' } : settings.connection;
  const models = settings.capabilities?.models;
  const modes = settings.capabilities?.modes;
  const counter = instructionCounter(instructions);
  const key = settings.key;
  // With no saved mode, the adapter keeps its own starting mode, which may be outside the three offered (owner decision pending).
  const currentMode = settings.capabilities?.currentMode ?? null;
  const adapterMode = !settings.settings.mode && currentMode && !modes?.some(({ id }) => id === currentMode) ? currentMode : undefined;
  const modeValue = settings.settings.mode ?? (adapterMode !== undefined ? ADAPTER_MODE : currentMode ?? '');

  return (
    <section className="ark-settings" aria-labelledby={ids.heading} onKeyDown={onKeyDown}>
      <button type="button" className="ark-preferences__back" onClick={() => {
        if (draft.current !== savedInstructions.current && !discardArmed) setDiscardArmed(true);
        else close();
      }}><ArrowLeft size={15} aria-hidden="true" /> Back to conversation</button>
      <h2 id={ids.heading} ref={heading} tabIndex={-1}>Settings</h2>
      {discardArmed && <p className="ark-settings__alert" role="alert">{UNSAVED_INSTRUCTIONS}</p>}
      {turnRunning && <p className="ark-settings__quiet" role="status">{SETTINGS_DURING_TURN}</p>}
      {off && <p className="ark-settings__quiet" role="status">{settingRejection('persistence_off', undefined)}</p>}

      <section className="ark-settings__section" aria-label="Agent and connection">
        <h3>Agent</h3>
        <p className="ark-settings__state" data-state={connection.state}>
          <span className="ark-settings__dot" aria-hidden="true" /> {connectionLabel(connection)}
        </p>
        {connection.state === 'failed' && <p className="ark-settings__quiet">{connectionReason(connection.reason)}</p>}
        <p className="ark-settings__quiet">{SIGN_IN_HINT}</p>
        <button type="button" className="ark-preferences__button" data-primary="" disabled={checking} onClick={() => void testConnection()}>
          {checking ? 'Testing…' : 'Test connection'}
        </button>
        <p className="ark-settings__quiet">{PROBE_DURATION_NOTE}</p>
        <p className="ark-settings__alert" role="alert">{messages.connection}</p>
        {diagnostics && (
          <details className="ark-settings__diagnostics">
            <summary>Diagnostics</summary>
            <p className="ark-settings__review">{REVIEW_BEFORE_SHARING}</p>
            <p className="ark-settings__quiet">{DIAGNOSTICS_NOTE}</p>
            <button type="button" className="ark-preferences__button" onClick={() => void copyDiagnostics(diagnostics)}>Copy</button>
            <span className="ark-settings__quiet" role="status" aria-live="polite">{copyFeedback}</span>
            <textarea ref={diagnosticsField} className="ark-settings__diagnostics-text" readOnly rows={8} value={diagnostics}
              aria-label="Diagnostics" spellCheck={false} />
          </details>
        )}
      </section>

      <section className="ark-settings__section" aria-label="Model">
        <h3><label htmlFor={ids.model}>Model</label></h3>
        {models === undefined ? (
          <p className="ark-settings__quiet">{MODEL_TEXT.unknown}</p>
        ) : models === null ? (
          <select id={ids.model} disabled><option>{MODEL_TEXT.noOption}</option></select>
        ) : (
          <select id={ids.model} value={settings.settings.model ?? models.current ?? ''} disabled={writing || off}
            onChange={(event) => {
              const model = event.target.value;
              void write('model', async () => {
                show(await api.patch({ model }));
                onModelChange?.(model);
              });
            }}>
            {models.options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
        <p className="ark-settings__quiet">{MODEL_TEXT.scope} {models ? MODEL_TEXT.scopeLive : ''}</p>
        {modelNotice && <p className="ark-settings__quiet" role="status">{modelNotice}</p>}
        <p className="ark-settings__alert" role="alert">{messages.model}</p>
      </section>

      <section className="ark-settings__section" aria-label="Permission mode">
        <h3><label htmlFor={ids.mode}>Permission mode</label></h3>
        {modes?.length ? (
          <select id={ids.mode} value={modeValue} disabled={writing || off}
            onChange={(event) => {
              const mode = event.target.value;
              void write('mode', async () => show(await api.patch({ mode })));
            }}>
            {adapterMode !== undefined && <option value={ADAPTER_MODE} disabled>{adapterModeLabel(adapterMode)}</option>}
            {modes.map(({ id }) => <option key={id} value={id}>{MODE_NAMES[id] ?? id}</option>)}
          </select>
        ) : <p className="ark-settings__quiet">{MODEL_TEXT.unknown}</p>}
        <p className="ark-settings__quiet">{PERMISSION_TEXT}</p>
        <p className="ark-settings__alert" role="alert">{messages.mode}</p>
      </section>

      <section className="ark-settings__section" aria-label="API key">
        <h3>API key</h3>
        <p className="ark-settings__quiet" role="status">{keyStatusText(key)}</p>
        {key.environment && <p className="ark-settings__quiet">{PASS_THROUGH_NOTE}</p>}
        <p className="ark-settings__quiet">{CREDENTIAL_PRIORITY_NOTES[CREDENTIAL_PRIORITY]}</p>
        {key.state !== 'unavailable' && (key.state === 'none' || keyEditing) && (
          <form className="ark-settings__row" onSubmit={(event) => void saveKey(event)}>
            <label className="ark-assistant__sr" htmlFor={ids.key}>API key</label>
            <input id={ids.key} ref={keyField} type="password" autoComplete="new-password" spellCheck={false} />
            <button type="submit" className="ark-preferences__button" data-primary="" disabled={writing}>Save</button>
          </form>
        )}
        {(key.state === 'saved' || key.reason === 'insecure_permissions' || (key.state === 'unavailable' && key.present)) && !keyEditing && (
          <span className="ark-preferences__actions">
            {key.state === 'saved' && <button type="button" className="ark-preferences__button" disabled={writing} onClick={() => setKeyEditing(true)}>Replace</button>}
            <button type="button" className="ark-preferences__button" disabled={writing} onClick={() => setConfirm('removeKey')}>Remove</button>
          </span>
        )}
        {confirm === 'removeKey' && (
          <div className="ark-preferences__confirm" role="group" aria-label="Confirm remove key">
            <p>{CONFIRM.removeKey}</p>
            <span className="ark-preferences__actions">
              <button type="button" className="ark-preferences__button" onClick={() => setConfirm(undefined)}>Keep it</button>
              <button type="button" className="ark-preferences__button" data-danger="" disabled={writing} onClick={() => void write('key', async () => {
                await api.deleteKey();
                setConfirm(undefined);
                show(await api.get());
              })}>Remove key</button>
            </span>
          </div>
        )}
        <p className="ark-settings__alert" role="alert">{messages.key}</p>
      </section>

      <section className="ark-settings__section" aria-label="Custom instructions">
        <h3><label htmlFor={ids.instructions}>Custom instructions</label></h3>
        <p className="ark-settings__quiet">Sent with every message in this project, separately from design preferences. Line breaks are kept.</p>
        <textarea id={ids.instructions} rows={6} value={instructions} disabled={off} aria-describedby={ids.counter}
          onChange={(event) => editInstructions(event.target.value)} />
        <div className="ark-preferences__row">
          <span id={ids.counter} className="ark-preferences__counter" data-over={counter.over || undefined}>{counter.label}</span>
          <span className="ark-preferences__actions">
            <button type="button" className="ark-preferences__button" disabled={writing || off || !settings.settings.instructions}
              onClick={() => void write('instructions', async () => show(await api.patch({ instructions: null }), true))}>Clear</button>
            <button type="button" className="ark-preferences__button" data-primary="" disabled={writing || off || !canSaveInstructions(instructions)}
              onClick={() => void write('instructions', async () => show(await api.patch({ instructions }), true))}>Save</button>
          </span>
        </div>
        <p className="ark-settings__quiet">Limit: {INSTRUCTION_LIMIT.toLocaleString('en-US')} characters.</p>
        <p className="ark-settings__alert" role="alert">{messages.instructions}</p>
      </section>

      <section className="ark-settings__section" aria-label="Reset">
        {confirm === 'reset' ? (
          <div className="ark-preferences__confirm" role="group" aria-label="Confirm reset settings">
            <p>{CONFIRM.resetSettings}</p>
            <span className="ark-preferences__actions">
              <button type="button" className="ark-preferences__button" onClick={() => setConfirm(undefined)}>Keep them</button>
              <button type="button" className="ark-preferences__button" data-danger="" disabled={writing} onClick={() => void write('reset', async () => {
                await api.reset();
                setConfirm(undefined);
                show(await api.get(), true);
              })}>Reset settings</button>
            </span>
          </div>
        ) : (
          <button type="button" className="ark-preferences__button ark-preferences__reset" disabled={writing || off} onClick={() => setConfirm('reset')}>Reset settings</button>
        )}
        <p className="ark-settings__alert" role="alert">{messages.reset}</p>
      </section>
    </section>
  );
}
