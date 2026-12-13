import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { Preference, PreferenceState } from '@blockbase/mcp/agent-host';
import { PREFERENCE_LIMIT, UNAVAILABLE_MESSAGE, canSubmit, rejectionMessage, remainingCharacters } from './preference-messages.ts';

/** The five preference routes, already bound to the startup bearer by the panel. The view never calls the network itself. */
export type PreferenceApi = {
  list(): Promise<{ persistence: PreferenceState; items: Preference[] }>;
  create(text: string): Promise<Preference>;
  update(id: string, text: string): Promise<Preference>;
  remove(id: string): Promise<void>;
  reset(): Promise<void>;
};

type Props = {
  api: PreferenceApi;
  /** Prefill for the add field ("Save as preference"); never submitted automatically. */
  initialDraft?: string;
  /** Back and Escape. */
  onClose: () => void;
  /** Receives focus when the view closes (the header button). */
  returnFocus: RefObject<HTMLButtonElement | null>;
};

type Status = 'loading' | 'on' | 'off' | 'failed';
const LOAD_FAILED = 'Preferences could not be loaded. Try again.';
const RESET_NOTE = 'Earlier replies or messages that quoted a preference stay in saved threads until the thread is deleted.';

function failure(error: unknown): { code?: string; reason?: string } {
  if (!(error instanceof Error)) return {};
  const reason = (error as Error & { reason?: unknown }).reason;
  return { code: error.message, reason: typeof reason === 'string' ? reason : undefined };
}

function Counter({ text, id }: { text: string; id: string }) {
  const used = PREFERENCE_LIMIT - remainingCharacters(text);
  return <span id={id} className="ark-preferences__counter" data-over={used > PREFERENCE_LIMIT || undefined}>{used} / {PREFERENCE_LIMIT}</span>;
}

export function PreferencesView({ api, initialDraft, onClose, returnFocus }: Props) {
  const [status, setStatus] = useState<Status>('loading');
  const [items, setItems] = useState<Preference[]>([]);
  const [draft, setDraft] = useState(initialDraft ?? '');
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useRef<HTMLElement>(null);
  const addField = useRef<HTMLTextAreaElement>(null);
  const headingId = useId();
  const addId = useId();
  const addCounterId = useId();
  const editCounterId = useId();

  async function load() {
    setStatus('loading');
    try {
      const list = await api.list();
      setItems(list.items);
      setStatus(list.persistence === 'on' ? 'on' : 'off');
      setMessage('');
    } catch {
      setStatus('failed');
      setMessage(LOAD_FAILED);
    }
  }

  useEffect(() => {
    heading.current?.focus();
    void load();
    // `api` is stable for the panel's lifetime; load once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!initialDraft) return;
    setDraft(initialDraft);
    addField.current?.focus();
  }, [initialDraft]);

  /** Ends inline editing and puts focus back on that note's Edit button. */
  function stopEditing(id: string) {
    setEditing(undefined);
    requestAnimationFrame(() => section.current?.querySelector<HTMLButtonElement>(`[data-edit="${id}"]`)?.focus());
  }

  function close() {
    onClose();
    // The view unmounts on close; the header button stays.
    requestAnimationFrame(() => returnFocus.current?.focus());
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    // Handled here, so the assistant does not also collapse to the bar.
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  /** Runs one write; a rejection shows its sentence and a persistence-off answer hides the add field. */
  async function write(task: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setMessage('');
    try {
      await task();
      return true;
    } catch (error) {
      const { code, reason } = failure(error);
      if (code === 'persistence_off') {
        setStatus('off');
        setItems([]);
      } else if (code === 'preference_not_found') {
        await load();
      } else {
        setMessage(rejectionMessage(code === 'preference_rejected' ? reason : undefined));
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (!canSubmit(draft)) return;
    const saved = await write(async () => {
      const item = await api.create(draft);
      setItems((previous) => [...previous, item]);
    });
    if (saved) {
      setDraft('');
      addField.current?.focus();
    }
  }

  async function saveEdit() {
    if (!editing || !canSubmit(editing.text)) return;
    const { id, text } = editing;
    if (await write(async () => {
      const item = await api.update(id, text);
      setItems((previous) => previous.map((entry) => entry.id === id ? item : entry));
    })) stopEditing(id);
  }

  async function forget(id: string) {
    await write(async () => {
      await api.remove(id);
      setItems((previous) => previous.filter((entry) => entry.id !== id));
    });
  }

  async function resetAll() {
    if (await write(async () => {
      await api.reset();
      setItems([]);
    })) setConfirmReset(false);
  }

  // Newest edits first, as the host selects them.
  const ordered = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));

  return (
    <section className="ark-preferences" ref={section} aria-labelledby={headingId} onKeyDown={onKeyDown}>
      <button type="button" className="ark-preferences__back" onClick={close}>
        <ArrowLeft size={15} aria-hidden="true" /> Back to conversation
      </button>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Design preferences</h2>
      <p className="ark-preferences__intro">
        Notes you approve here go with each message in this project, newest first and at most five at a time. The agent never saves them.
      </p>

      {status === 'loading' && <p className="ark-preferences__quiet" role="status">Loading preferences…</p>}
      {status === 'off' && <p className="ark-preferences__quiet" role="status">{UNAVAILABLE_MESSAGE}</p>}
      <p className="ark-preferences__alert" role="alert">{message}</p>
      {status === 'failed' && <button type="button" className="ark-preferences__button" onClick={() => void load()}>Try again</button>}

      {status === 'on' && (
        <form className="ark-preferences__add" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <label htmlFor={addId}>New preference</label>
          <textarea id={addId} ref={addField} rows={2} value={draft} aria-describedby={addCounterId}
            placeholder="For example: Use the shared 8px spacing scale."
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void add();
              }
            }} />
          <div className="ark-preferences__row">
            <Counter text={draft} id={addCounterId} />
            <button type="submit" className="ark-preferences__button" data-primary="" disabled={busy || !canSubmit(draft)}>Add</button>
          </div>
        </form>
      )}

      {status === 'on' && (ordered.length ? (
        <ul className="ark-preferences__list" aria-label="Saved preferences">
          {ordered.map((item) => (
            <li key={item.id} className="ark-preferences__item">
              {editing?.id === item.id ? (
                <form onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
                  <label className="ark-assistant__sr" htmlFor={`${addId}-${item.id}`}>Edit preference</label>
                  <textarea id={`${addId}-${item.id}`} rows={2} value={editing.text} autoFocus aria-describedby={editCounterId}
                    onChange={(event) => setEditing({ id: item.id, text: event.target.value })} />
                  <div className="ark-preferences__row">
                    <Counter text={editing.text} id={editCounterId} />
                    <span className="ark-preferences__actions">
                      <button type="button" className="ark-preferences__button" onClick={() => stopEditing(item.id)}>Cancel</button>
                      <button type="submit" className="ark-preferences__button" data-primary="" disabled={busy || !canSubmit(editing.text)}>Save</button>
                    </span>
                  </div>
                </form>
              ) : (
                <>
                  <p className="ark-preferences__text">{item.text}</p>
                  <span className="ark-preferences__actions">
                    <button type="button" className="ark-preferences__button" data-edit={item.id} disabled={busy} aria-label={`Edit preference: ${item.text}`}
                      onClick={() => setEditing({ id: item.id, text: item.text })}>Edit</button>
                    <button type="button" className="ark-preferences__button" disabled={busy} aria-label={`Forget preference: ${item.text}`}
                      onClick={() => void forget(item.id)}>Forget</button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="ark-preferences__quiet">No preferences yet.</p>)}

      {status === 'on' && ordered.length > 0 && (confirmReset ? (
        <div className="ark-preferences__confirm" role="group" aria-label="Confirm reset">
          <p>{ordered.length === 1 ? 'Forget this preference?' : `Forget all ${ordered.length} preferences?`} {RESET_NOTE}</p>
          <span className="ark-preferences__actions">
            <button type="button" className="ark-preferences__button" onClick={() => setConfirmReset(false)}>Keep them</button>
            <button type="button" className="ark-preferences__button" data-danger="" disabled={busy} onClick={() => void resetAll()}>Forget all</button>
          </span>
        </div>
      ) : (
        <button type="button" className="ark-preferences__button ark-preferences__reset" disabled={busy} onClick={() => setConfirmReset(true)}>Reset all</button>
      ))}
    </section>
  );
}
