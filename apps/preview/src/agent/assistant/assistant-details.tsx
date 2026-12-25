// Adopted from catalog component cmp_ai-chats_arkitect-assistant, revision sha256:6eb19096e33beaea84252d0835e3a5871532e59602625002fac8d3d4447f7a0b (original/assistant-details.tsx); licence and attribution unknown in the catalog.
import { Check, Plus, Search, Trash2 } from 'lucide-react';
import { useAuiState } from '@assistant-ui/react';
import { isValidElement, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function ChatText() {
  const text = useAuiState(state => state.part.type === 'text' ? state.part.text : '');
  const role = useAuiState(state => state.message.role);
  return role === 'assistant' ? <ReactMarkdown skipHtml disallowedElements={['img']} remarkPlugins={markdownPlugins} components={markdownComponents}>{text}</ReactMarkdown> : <span>{text}</span>;
}

function linkProtocol(href: string | undefined) {
  if (!href) return undefined;
  try {
    return new URL(href).protocol;
  } catch {
    return undefined;
  }
}

const markdownPlugins = [remarkGfm];

const markdownComponents = {
  // A table is wider than the sidebar more often than not, so it scrolls sideways inside its own box.
  table({ children }: { children?: ReactNode }) {
    return <div className="ark-assistant__table" tabIndex={0} role="group" aria-label="Table"><table>{children}</table></div>;
  },
  pre({ children }: { children?: ReactNode }) {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children) &&
        children.type === 'code' && typeof children.props.children === 'string') {
      const language = children.props.className?.match(/(?:^|\s)language-(\S+)/)?.[1] ?? 'text';
      return <pre data-language={language}><code>{children.props.children}</code></pre>;
    }
    return <pre>{children}</pre>;
  },
  // Links leave the isolated iframe only as new tabs, and only for http and https; anything else stays plain text.
  a({ href, children }: { href?: string; children?: ReactNode }) {
    const protocol = linkProtocol(href);
    if (protocol !== 'http:' && protocol !== 'https:') return <span>{children}</span>;
    return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
  },
};

export type HistoryThread = { id: string; title: string };

export type ConversationHistoryProps = {
  id: string;
  onClose: () => void;
  threads: readonly HistoryThread[];
  currentId?: string;
  loading?: boolean;
  /** True while a turn runs; selecting, creating and deleting wait for it. */
  disabled?: boolean;
  error?: string;
  onSelect: (threadId: string) => void | Promise<void>;
  onDelete: (threadId: string) => void | Promise<void>;
  onNew: () => void | Promise<void>;
};

// The catalog ConversationList's compact rows, driven by the host's thread list through props.
export function ConversationHistory({ id, onClose, threads, currentId, loading, disabled, error, onSelect, onDelete, onNew }: ConversationHistoryProps) {
  const [query, setQuery] = useState('');
  const [switching, setSwitching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState<string>();
  const filter = query.trim().toLowerCase();
  const matches = threads
    .map(thread => ({ id: thread.id, title: thread.title || 'New thread' }))
    .filter(thread => thread.title.toLowerCase().includes(filter));
  const busy = switching || !!disabled;

  async function run(action: () => void | Promise<void>, close: boolean) {
    setSwitching(true);
    setFailed(false);
    try {
      await action();
      if (close) onClose();
    } catch {
      setFailed(true);
    } finally {
      setSwitching(false);
    }
  }

  return (
    <nav id={id} className="ark-assistant__history" aria-label="Threads" onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (confirming) setConfirming(undefined);
        else onClose();
      }
    }}>
      <div className="ark-assistant__history-actions">
        <label className="ark-assistant__history-search">
          <Search size={15} aria-hidden="true" />
          <input autoFocus type="search" aria-label="Search threads" placeholder="Search threads" value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <button type="button" aria-label="New thread" disabled={busy}
          onClick={() => void run(onNew, true)}><Plus size={15} aria-hidden="true" /> New thread</button>
      </div>
      {(failed || error) && <p role="alert">{error ?? 'Couldn’t open the thread. Try again.'}</p>}
      {loading ? <p role="status">Loading threads…</p> : matches.length ? (
        <ul>{matches.map(thread => (
          <li key={thread.id}>
            {confirming === thread.id ? (
              <div className="ark-assistant__confirm" role="group" aria-label={`Delete thread: ${thread.title}`}>
                <span>Delete this thread?</span>
                <button type="button" className="ark-assistant__danger" disabled={busy}
                  onClick={() => void run(async () => { setConfirming(undefined); await onDelete(thread.id); }, false)}>Delete</button>
                <button type="button" disabled={switching} onClick={() => setConfirming(undefined)}>Keep</button>
              </div>
            ) : (
              <>
                <button type="button" aria-current={thread.id === currentId ? 'true' : undefined} disabled={busy}
                  onClick={() => thread.id === currentId ? onClose() : void run(() => onSelect(thread.id), true)}>
                  <span>{thread.title}</span>
                  {thread.id === currentId && <Check size={15} aria-hidden="true" />}
                </button>
                <button type="button" className="ark-assistant__row-delete" aria-label={`Delete thread: ${thread.title}`}
                  title="Delete thread" disabled={busy} onClick={() => setConfirming(thread.id)}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </>
            )}
          </li>
        ))}</ul>
      ) : <p>{filter ? 'No matching threads.' : 'No saved threads yet.'}</p>}
    </nav>
  );
}
