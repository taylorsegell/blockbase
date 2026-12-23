import { Star } from 'lucide-react';
import type { CatalogEntry, Collection } from '../library/types';

type Props = {
  block: CatalogEntry;
  collections: Collection[];
  writable: boolean;
  onToggleFavorite: (block: CatalogEntry) => void;
  /** `value` is `add:<collectionId>` or `remove:<collectionId>`. */
  onChangeMembership: (block: CatalogEntry, value: string) => void;
  /** Replaces the block page's control look (the lightbox header sits on a dark scrim). */
  controlClassName?: string;
  /** Shortcut that toggles the favorite where this is shown. */
  favoriteShortcut?: string;
};

const PAGE_CONTROL =
  'h-8 rounded-md border bg-background text-[0.6875rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/** Favorite toggle and collection menu for one block, on the block page and in the lightbox. */
export function BlockCollectionControls({
  block,
  collections,
  writable,
  onToggleFavorite,
  onChangeMembership,
  controlClassName = PAGE_CONTROL,
  favoriteShortcut,
}: Props) {
  const starred = collections.some((collection) => collection.id === 'favorites' && collection.slugs.includes(block.slug));
  const label = starred ? 'Remove from favorites' : 'Add to favorites';

  return (
    <>
      <button
        type="button"
        onClick={() => onToggleFavorite(block)}
        disabled={!writable}
        aria-pressed={starred}
        aria-label={label}
        aria-keyshortcuts={favoriteShortcut}
        title={favoriteShortcut ? `${label} (${favoriteShortcut})` : label}
        className={`${controlClassName} inline-flex aspect-square shrink-0 items-center justify-center p-0 disabled:pointer-events-none disabled:opacity-40`}
      >
        <Star aria-hidden="true" className={`size-3.5 ${starred ? 'fill-current' : ''}`} />
      </button>
      <select
        aria-label="Manage collections"
        value=""
        disabled={!writable}
        onChange={(event) => onChangeMembership(block, event.target.value)}
        className={`${controlClassName} min-w-0 max-w-[11rem] px-2 disabled:pointer-events-none disabled:opacity-40`}
      >
        <option value="" disabled>
          Manage collections…
        </option>
        {collections.map((collection) => {
          const member = collection.slugs.includes(block.slug);
          return (
            <option key={collection.id} value={`${member ? 'remove' : 'add'}:${collection.id}`}>
              {member ? `Remove from ${collection.title}` : `Add to ${collection.title}`}
            </option>
          );
        })}
      </select>
    </>
  );
}
