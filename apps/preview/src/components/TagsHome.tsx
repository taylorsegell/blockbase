import { useRef, type ReactNode } from 'react';
import { Pencil, Search } from 'lucide-react';
import { ArkitectScope } from './arkitect-scope';
import { ArkitectButton } from './arkitect-ui/primitives/button';
import { ArkitectInput } from './arkitect-ui/primitives/input';
import { categoryLabel } from './category-mark';
import { useTheme } from './theme-provider';
import { arkitectMode } from '../lib/arkitect-mode';
import { filterTags, sortTags, tagHash, type TagSort, type TagSummary } from '../lib/tags';
import './arkitect-home.css';

type TagsHomeProps = {
  tags: TagSummary[];
  /** Held by the app, so coming back from a tag finds the list as it was left. */
  query: string;
  sort: TagSort;
  onQueryChange: (value: string) => void;
  onSortChange: (value: TagSort) => void;
  suggestions?: ReactNode;
  /** Absent when the catalog cannot be changed. */
  onEdit?: (tag: TagSummary, opener: HTMLElement) => void;
};

const SORTS: { value: TagSort; label: string }[] = [
  { value: 'count', label: 'Most used' },
  { value: 'name', label: 'A–Z' },
];

function categoryPreview(categories: string[], limit = 2) {
  const shown = categories.slice(0, limit).map(categoryLabel).join(', ');
  return categories.length > limit ? `${shown} +${categories.length - limit}` : shown;
}

export function TagsHome({ tags, query, sort, onQueryChange, onSortChange, suggestions, onEdit }: TagsHomeProps) {
  const { mode } = useTheme();
  const ark = arkitectMode();
  const controls = useRef<HTMLDivElement>(null);
  const shown = sortTags(filterTags(tags, query), sort);
  const clear = () => {
    onQueryChange('');
    controls.current?.querySelector('input')?.focus();
  };

  const page = (
    <div className={`catalog-home ${ark ? 'ark-page' : 'min-h-full bg-background px-4 pb-16 pt-6 sm:px-10'}`}>
      {ark ? (
        <h1 tabIndex={-1} className="catalog-home-mast ark-mast">
          Tags <span className="tabular-nums">{tags.length}</span>
        </h1>
      ) : (
        <h1 tabIndex={-1} className="catalog-home-mast flex items-end gap-3">
          <span className="catalog-home-total tabular-nums text-foreground">{tags.length}</span>{' '}
          <span className="catalog-home-unit text-muted-foreground">{tags.length === 1 ? 'tag' : 'tags'}</span>
        </h1>
      )}

      {tags.length === 0 ? (
        <p className="gallery-empty">No tags yet.</p>
      ) : (
        <>
          {suggestions}
          <div ref={controls} className="tag-controls">
            <div className="tag-filter">
              {ark ? (
                <ArkitectInput
                  icon={<Search aria-hidden="true" />}
                  inputSize="sm"
                  variant="inset"
                  aria-label="Filter tags"
                  placeholder="Filter tags"
                  value={query}
                  onChange={(event) => onQueryChange(event.target.value)}
                />
              ) : (
                <input
                  aria-label="Filter tags"
                  placeholder="Filter tags"
                  value={query}
                  onChange={(event) => onQueryChange(event.target.value)}
                  className="h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring"
                />
              )}
            </div>
            <div role="group" aria-label="Sort tags" className="inline-flex gap-0.5 rounded-md border p-0.5">
              {SORTS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={sort === value}
                  onClick={() => onSortChange(value)}
                  className="min-h-7 rounded px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:text-foreground"
                >
                  {label}
                </button>
              ))}
            </div>
            <p role="status" className="text-xs tabular-nums text-muted-foreground">
              {query.trim() ? `${shown.length} of ${tags.length} tags` : ''}
            </p>
          </div>

          {shown.length === 0 ? (
            <div className="gallery-empty flex flex-col items-start gap-3">
              <p className="max-w-full break-words">No tags match “{query.trim()}”.</p>
              {ark ? (
                <ArkitectButton size="sm" variant="outline" onClick={clear}>Clear</ArkitectButton>
              ) : (
                <button
                  type="button"
                  onClick={clear}
                  className="inline-flex h-8 items-center rounded-md border px-3 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  Clear
                </button>
              )}
            </div>
          ) : (
            <ul className="tag-list">
              {shown.map((tag) => {
                const { key, label, blocks, categories } = tag;
                return (
                <li key={key} data-editable={onEdit ? '' : undefined}>
                  <a href={tagHash(key)} className="tag-row">
                    <span className="tag-row-name">{label}</span>{' '}
                    <span className="tag-row-count tabular-nums">
                      {blocks.length}
                      <span className="sr-only">{blocks.length === 1 ? ' block' : ' blocks'}</span>
                    </span>{' '}
                    <span className="tag-row-detail">{categoryPreview(categories)}</span>
                  </a>
                  {onEdit ? (
                    <button type="button" aria-label={`Edit tag ${label}`} aria-haspopup="dialog" onClick={(event) => onEdit(tag, event.currentTarget)} className="tag-row-edit">
                      <Pencil aria-hidden="true" className="size-3.5" />
                    </button>
                  ) : null}
                </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );

  return ark ? <ArkitectScope theme={mode}>{page}</ArkitectScope> : page;
}
