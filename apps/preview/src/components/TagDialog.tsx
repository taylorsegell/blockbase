import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { previewTagChange } from '../library/api';
import type { TagChange, TagChangePlan } from '../library/types';
import { distinctTags, filterTags, mergeChange, renameChange, tagKey, type TagSummary } from '../lib/tags';

/** Opened from a tag it starts with the choice of action; opened from a suggestion it goes straight to the confirm step. */
export type TagDialogRequest = { tag: TagSummary } | { change: TagChange };

type TagDialogProps = {
  request: TagDialogRequest;
  tags: TagSummary[];
  busy: boolean;
  onApply: (change: TagChange) => Promise<void>;
  onClose: () => void;
};

type Step = 'choose' | 'rename' | 'merge' | 'confirm';

const TITLES = { merge: 'Merge tags', 'merge-source-names': 'Merge tags', rename: 'Rename tag', delete: 'Delete tag' } as const;
const MATCHES_SHOWN = 8;

const plainButton =
  'min-h-9 rounded-md border px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';
const mainButton =
  'min-h-9 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50';
const listButton =
  'flex min-h-9 w-full items-baseline justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';
const inputClass =
  'h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring';

const blockCount = (count: number) => `${count} ${count === 1 ? 'block' : 'blocks'}`;

export function TagDialog({ request, tags, busy, onApply, onClose }: TagDialogProps) {
  const tag = 'tag' in request ? request.tag : undefined;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [step, setStep] = useState<Step>(tag ? 'choose' : 'confirm');
  const [from, setFrom] = useState<Step>('choose');
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [change, setChange] = useState<TagChange | undefined>('change' in request ? request.change : undefined);
  const [plan, setPlan] = useState<TagChangePlan>();
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, [step]);

  useEffect(() => {
    if (step !== 'confirm' || !change) return;
    let current = true;
    setPlan(undefined);
    previewTagChange(change).then(
      (next) => { if (current) setPlan(next); },
      (reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : 'The preview failed.'); },
    );
    return () => { current = false; };
  }, [change, step]);

  /** A running change finishes on its own, so the dialog stays until it has an answer. */
  const close = () => { if (!busy) onClose(); };

  /** The browser can close a dialog without asking, for example on a second Escape. A running change opens it again. */
  const closed = () => {
    if (busy) dialogRef.current?.showModal();
    else onClose();
  };

  const goTo = (next: Step) => {
    setError('');
    setStep(next);
  };

  const confirm = (next: TagChange) => {
    setFrom(step);
    setChange(next);
    goTo('confirm');
  };

  const apply = async () => {
    if (!change || !plan || busy) return;
    setError('');
    try {
      await onApply(change);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The change failed.');
    }
  };

  const typed = name.trim();
  const taken = tag && typed ? tags.find((other) => other.key === tagKey(typed) && other.key !== tag.key) : undefined;
  const severalTags = tag !== undefined && distinctTags(tag).length > 1;
  const matches = tag ? filterTags(tags.filter((other) => other.key !== tag.key), query) : [];

  const submitName = (event: FormEvent) => {
    event.preventDefault();
    if (tag && typed && !taken) confirm(renameChange(tag, typed));
  };

  const back = (to: Step) => (
    <button type="button" disabled={busy} onClick={() => goTo(to)} className={plainButton}>Back</button>
  );
  const cancel = <button type="button" disabled={busy} onClick={close} className={plainButton}>Cancel</button>;
  const buttons = (children: ReactNode) => <div className="mt-5 flex flex-wrap justify-end gap-2">{children}</div>;

  let title = tag ? `Edit tag ${tag.label}` : 'Merge tags';
  let content: ReactNode;
  if (step === 'choose' && tag) {
    content = (
      <>
        <p className="mb-2 text-sm text-muted-foreground">
          On {blockCount(tag.blocks.length)}.
          {severalTags ? ` This row stands for ${tag.stored.join(', ')}.` : ''}
        </p>
        <button type="button" data-first onClick={() => goTo('rename')} className={listButton}>Rename</button>
        <button type="button" onClick={() => goTo('merge')} className={listButton}>Merge into another tag</button>
        <button
          type="button"
          disabled={severalTags}
          aria-describedby={severalTags ? `${id}-delete` : undefined}
          onClick={() => confirm({ kind: 'delete', source: tag.stored[0]! })}
          className={`${listButton} text-destructive`}
        >
          Delete
        </button>
        {severalTags ? (
          <p id={`${id}-delete`} className="px-2.5 text-xs text-muted-foreground">Rename the row to one tag first, then delete that tag.</p>
        ) : null}
        {buttons(cancel)}
      </>
    );
  } else if (step === 'rename' && tag) {
    title = `Rename ${tag.label}`;
    content = (
      <form onSubmit={submitName}>
        <label htmlFor={`${id}-name`} className="mb-1.5 block text-sm">New name</label>
        <input
          id={`${id}-name`}
          data-first
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-describedby={taken ? `${id}-taken` : undefined}
          className={inputClass}
        />
        {taken ? (
          <div id={`${id}-taken`} role="status" className="mt-3 text-sm">
            <p>{taken.label} is already a tag on {blockCount(taken.blocks.length)}.</p>
            <button type="button" onClick={() => confirm(mergeChange(tag, taken))} className={`${plainButton} mt-2`}>
              Merge into {taken.label} instead
            </button>
          </div>
        ) : null}
        {buttons(<>{back('choose')}<button type="submit" disabled={!typed || taken !== undefined} className={mainButton}>Continue</button></>)}
      </form>
    );
  } else if (step === 'merge' && tag) {
    title = `Merge ${tag.label} into`;
    content = (
      <>
        <label htmlFor={`${id}-target`} className="mb-1.5 block text-sm">Tag to keep</label>
        <input id={`${id}-target`} data-first autoComplete="off" value={query} onChange={(event) => setQuery(event.target.value)} className={inputClass} />
        <ul aria-label="Matching tags" className="mt-2 max-h-[40dvh] overflow-y-auto">
          {matches.slice(0, MATCHES_SHOWN).map((other) => (
            <li key={other.key}>
              <button type="button" onClick={() => confirm(mergeChange(tag, other))} className={listButton}>
                <span className="min-w-0 break-words">{other.label}</span>{' '}
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{blockCount(other.blocks.length)}</span>
              </button>
            </li>
          ))}
        </ul>
        <p role="status" className="mt-1 px-2.5 text-xs text-muted-foreground">
          {matches.length === 0 ? 'No tags match.' : matches.length > MATCHES_SHOWN ? `Type to narrow down ${matches.length} tags.` : ''}
        </p>
        {buttons(back('choose'))}
      </>
    );
  } else if (change) {
    title = TITLES[change.kind];
    content = (
      <>
        <div aria-live="polite">
          {plan ? (
            <>
              <p className="text-sm">
                {change.kind === 'delete' ? 'Removes ' : change.kind === 'rename' ? 'Renames ' : 'Merges '}
                {plan.sources.map(({ tag: source, blocks }, index) => (
                  <span key={source}>
                    {index > 0 ? ', ' : ''}<strong className="break-words font-semibold">{source}</strong> ({blockCount(blocks)})
                  </span>
                ))}
                {plan.target ? (
                  <>
                    {change.kind === 'rename' ? ' to ' : ' into '}
                    <strong className="break-words font-semibold">{plan.target.tag}</strong>
                    {plan.target.blocks > 0 ? ` (${blockCount(plan.target.blocks)})` : ''}
                  </>
                ) : null}
                .
              </p>
              <p className="mt-2 text-sm">This changes {blockCount(plan.affectedBlocks)}.</p>
              {plan.aliasesAdded.length > 0 && plan.target ? (
                <p className="mt-2 text-sm text-muted-foreground">A block saved with an old name later will get {plan.target.tag}.</p>
              ) : null}
              {change.kind === 'delete' && plan.aliasesRemoved.length > 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">These old names are forgotten too: {plan.aliasesRemoved.map(({ from: old }) => old).join(', ')}.</p>
              ) : null}
              {plan.warnings.map(({ code, message }) => (
                <p key={message} data-code={code} className="mt-3 rounded-md border px-3 py-2 text-sm">{message}</p>
              ))}
            </>
          ) : error ? null : (
            <p className="text-sm text-muted-foreground">Checking which blocks change…</p>
          )}
        </div>
        {buttons(
          <>
            {tag ? back(from) : null}
            <button type="button" data-first disabled={busy} onClick={close} className={plainButton}>Cancel</button>
            <button type="button" disabled={!plan || busy} onClick={() => void apply()} className={mainButton}>
              {busy ? 'Working…' : TITLES[change.kind]}
            </button>
          </>,
        )}
      </>
    );
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClose={closed}
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
      className="fixed inset-x-0 top-[min(14vh,7rem)] mx-auto my-0 max-h-[80dvh] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-xl border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/55"
    >
      <section className="p-5">
        <h2 id={`${id}-title`} className="mb-3 break-words text-base font-semibold">{title}</h2>
        {content}
        {error ? <p role="alert" className="mt-4 break-words text-sm text-rose-600 dark:text-rose-400">{error}</p> : null}
      </section>
    </dialog>
  );
}
