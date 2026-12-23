import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Box, CornerDownLeft, Layers, Library, Search, Tag, Terminal } from 'lucide-react';

export type PaletteItem = {
  id: string;
  label: string;
  detail?: string;
  keywords?: string;
  group: 'Actions' | 'Categories' | 'Tags' | 'Collections' | 'Blocks';
  /** Listed only once something is typed. */
  searchOnly?: boolean;
  run: () => void | Promise<string>;
  /** Cmd or Ctrl with Enter or a click opens the item's full page instead. */
  openPage?: () => void;
};

const groups = [
  { label: 'Actions', icon: Terminal },
  { label: 'Categories', icon: Layers },
  { label: 'Tags', icon: Tag },
  { label: 'Collections', icon: Library },
  { label: 'Blocks', icon: Box },
] as const;

export function CommandPalette({ items }: { items: PaletteItem[] }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<number>(undefined);
  const id = useId();
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const shortcut = `${modifier} K`;

  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = items.filter((item) => {
    if (item.searchOnly && !terms.length) return false;
    const text = [item.label, item.keywords].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const results = groups.flatMap(({ label }) => matches.filter((item) => item.group === label));
  const active = results[Math.min(selected, results.length - 1)];
  const optionId = (item: PaletteItem) => `${id}-${item.id}`;

  const close = useCallback(() => {
    dialogRef.current?.close();
    const opener = openerRef.current;
    if (opener?.isConnected && opener !== document.body) opener.focus();
    else triggerRef.current?.focus();
  }, []);

  const open = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setSelected(0);
    dialog.showModal();
    inputRef.current?.focus();
    if (listRef.current) listRef.current.scrollTop = 0;
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          event.altKey || event.shiftKey || event.metaKey === event.ctrlKey ||
          event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (dialogRef.current?.open) close();
      else open();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, open]);

  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  function activate(item: PaletteItem, fullPage: boolean) {
    close();
    const outcome = fullPage && item.openPage ? item.openPage() : item.run();
    if (outcome) {
      void outcome.then((message) => {
        window.clearTimeout(noticeTimer.current);
        setNotice(message);
        noticeTimer.current = window.setTimeout(() => setNotice(''), 2500);
      });
    }
  }

  function onInputKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !active) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      activate(active, event.metaKey || event.ctrlKey);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = (results.indexOf(active) + step + results.length) % results.length;
      setSelected(index);
      document.getElementById(optionId(results[index]!))?.scrollIntoView({ block: 'nearest' });
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={open}
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        className="inline-flex h-8 shrink-0 items-center gap-2 rounded-md border px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Search aria-hidden="true" className="size-3.5" />
        <span>Search</span>
        <kbd aria-hidden="true" className="hidden rounded border px-1 font-mono text-[10px] sm:inline">{shortcut}</kbd>
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={`${id}-title`}
        onCancel={(event) => { event.preventDefault(); close(); }}
        onClick={(event) => { if (event.target === event.currentTarget) close(); }}
        className="fixed inset-x-0 top-[min(14vh,7rem)] mx-auto my-0 w-[calc(100%_-_2rem)] max-w-lg overflow-visible rounded-xl border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/55"
      >
        <section className="overflow-hidden rounded-xl">
          <h2 id={`${id}-title`} className="sr-only">Catalog command palette</h2>
          <div className="flex items-center gap-3 border-b px-4">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              role="combobox"
              aria-label="Search blocks, categories, tags, collections, and actions"
              aria-autocomplete="list"
              aria-controls={`${id}-results`}
              aria-expanded="true"
              aria-activedescendant={active ? optionId(active) : undefined}
              placeholder="Search blocks, categories, tags, collections, and actions"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelected(0);
                if (listRef.current) listRef.current.scrollTop = 0;
              }}
              onKeyDown={onInputKey}
              className="h-14 min-w-0 flex-1 text-ellipsis bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            <button type="button" aria-label="Close command palette" onClick={close}
              className="rounded border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
              Esc
            </button>
          </div>
          <div ref={listRef} id={`${id}-results`} role="listbox" aria-label="Search results"
            className="max-h-[min(54dvh,24rem)] overflow-y-auto p-2">
            {groups.map(({ label, icon: Icon }) => {
              const groupItems = results.filter((item) => item.group === label);
              if (!groupItems.length) return null;
              return (
                <div key={label} role="group" aria-label={label} className="mb-2 last:mb-0">
                  <div aria-hidden="true" className="px-2.5 py-1.5 text-xs font-medium text-muted-foreground">{label}</div>
                  {groupItems.map((item) => (
                    <div key={item.id} id={optionId(item)} role="option" aria-selected={item === active}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => activate(item, event.metaKey || event.ctrlKey)}
                      className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm hover:bg-muted aria-selected:bg-accent aria-selected:text-accent-foreground">
                      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.detail && <span className="max-w-[45%] truncate text-xs text-muted-foreground">{item.detail}</span>}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
          {!results.length && <p role="status" className="px-4 pb-5 text-sm text-muted-foreground">No matching blocks, categories, tags, collections, or actions.</p>}
          <div className="flex items-center justify-end gap-4 border-t px-4 py-2.5 text-xs text-muted-foreground">
            <span className="flex items-center gap-1"><ArrowUp aria-hidden="true" className="size-3" /><ArrowDown aria-hidden="true" className="size-3" /> Move</span>
            <span className="flex items-center gap-1"><CornerDownLeft aria-hidden="true" className="size-3" /> Select</span>
            <span className="flex items-center gap-1"><span>{modifier}</span><CornerDownLeft aria-hidden="true" className="size-3" /> Open block page</span>
          </div>
        </section>
      </dialog>
      <div role="status" className={notice ? 'fixed right-4 bottom-4 z-50 rounded-md border bg-background px-3 py-2 text-xs text-foreground shadow-md' : 'sr-only'}>
        {notice}
      </div>
    </>
  );
}
