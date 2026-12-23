import { useState } from 'react';
import type { TagAudit, TagGroup } from '../library/types';

type TagSuggestionsProps = {
  audit: TagAudit;
  busy: boolean;
  onApply: (group: TagGroup, opener: HTMLElement) => void;
  onDismiss: (group: TagGroup) => void;
};

/** Enough to act on without pushing the tag list off the screen. */
const SHOWN_AT_FIRST = 5;

const buttonClass =
  'min-h-7 rounded-md border px-2.5 text-xs font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';

export function TagSuggestions({ audit, busy, onApply, onDismiss }: TagSuggestionsProps) {
  const [showAll, setShowAll] = useState(false);
  const likely = audit.groups.filter(({ confidence }) => confidence !== 'low');
  const possible = audit.groups.filter(({ confidence }) => confidence === 'low');
  if (audit.groups.length === 0) return null;

  const list = (groups: TagGroup[]) => (
    <ul className="tag-suggestions-list">
      {groups.map((group) => {
        const others = group.tags.filter(({ tag }) => tag !== group.kept.tag);
        const names = others.map(({ tag }) => tag).join(', ');
        return (
          <li key={group.tags.map(({ tag }) => tag).join('\n')} className="tag-suggestion">
            <div className="min-w-0">
              <p className="break-words text-sm">
                {others.map(({ tag, blocks }, index) => (
                  <span key={tag}>
                    {index > 0 ? ', ' : ''}
                    {tag} <span className="text-xs tabular-nums text-muted-foreground">{blocks}</span>
                  </span>
                ))}{' '}
                <span className="text-muted-foreground">into</span>{' '}
                <strong className="font-semibold">{group.kept.tag}</strong>{' '}
                <span className="text-xs tabular-nums text-muted-foreground">{group.kept.isNew ? 'new' : group.kept.blocks}</span>
              </p>
              <p className="text-xs text-muted-foreground">{group.reason}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              <button type="button" disabled={busy} aria-label={`Apply: merge ${names} into ${group.kept.tag}`} onClick={(event) => onApply(group, event.currentTarget)} className={buttonClass}>
                Apply
              </button>
              <button type="button" disabled={busy} aria-label={`Dismiss: ${names} into ${group.kept.tag}`} onClick={() => onDismiss(group)} className={`${buttonClass} border-transparent text-muted-foreground`}>
                Dismiss
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );

  return (
    <section aria-label="Tag suggestions" className="tag-suggestions">
      {likely.length > 0 ? (
        <>
          <h2 className="text-sm font-semibold">
            Likely duplicates <span className="font-normal tabular-nums text-muted-foreground">{likely.length}</span>
          </h2>
          {list(showAll ? likely : likely.slice(0, SHOWN_AT_FIRST))}
          {likely.length > SHOWN_AT_FIRST ? (
            <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)} className={`${buttonClass} justify-self-start`}>
              {showAll ? 'Show fewer' : `Show all ${likely.length}`}
            </button>
          ) : null}
        </>
      ) : null}
      {possible.length > 0 ? (
        <details>
          <summary className="min-h-7 cursor-pointer rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            Possible matches <span className="tabular-nums">{possible.length}</span>
          </summary>
          {list(possible)}
        </details>
      ) : null}
    </section>
  );
}
