import {
  ChevronDown,
  ChevronUp,
  Ellipsis,
  Star,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Collection } from '../library/types';
import type { CatalogEntry as BlockEntry } from '../library/types';
import { BlockHandoff } from './BlockHandoff';
import { categoryLabel } from './category-mark';
import { HairlineGrid } from './HairlineGrid';
import { tagLabels } from '../lib/brand-label';
import { ArkitectScope } from './arkitect-scope';
import './arkitect-home.css';
import { useTheme } from './theme-provider';
import { arkitectMode } from '../lib/arkitect-mode';

type CollectionHomeProps = {
  collection: Collection;
  blocks: BlockEntry[];
  writable: boolean;
  editingMembership: boolean;
  onOpen: (componentId: string, orderedIds: string[]) => void;
  onMove: (slug: string, direction: 'up' | 'down') => void;
  onRemoveSlug: (block: BlockEntry) => void;
  onDelete?: () => void;
  tabs?: ReactNode;
};

const CARD_SIZES = ['Small', 'Medium', 'Large'] as const;
const FAVORITES_CARD_SIZE_KEY = 'blockbase:favorites-card-size';

function CollectionTags({ tags }: { tags: string[] }) {
  const labels = tagLabels(tags);
  const visible = labels.slice(0, 3);
  const remaining = labels.slice(visible.length);

  return (
    <>
      {visible.map((label) => <span key={label} className="collection-tag">{label}</span>)}
      {remaining.length > 0 ? (
        <span className="collection-tag-count tabular-nums" title={remaining.join(', ')}>
          +{remaining.length}
        </span>
      ) : null}
    </>
  );
}

export function CollectionHome({
  collection,
  blocks,
  writable,
  editingMembership,
  onOpen,
  onMove,
  onRemoveSlug,
  onDelete,
  tabs,
}: CollectionHomeProps) {
  const isFavorites = collection.id === 'favorites';
  const { mode } = useTheme();
  const ark = arkitectMode();
  const hasBlocks = blocks.length > 0;
  const [cardSize, setCardSize] = useState(() => {
    const saved = window.sessionStorage.getItem(FAVORITES_CARD_SIZE_KEY);
    return CARD_SIZES.find((size) => size === saved) ?? 'Medium';
  });
  const gridRef = useRef<HTMLUListElement>(null);
  const [columns, setColumns] = useState<number | null>(null);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!isFavorites || !hasBlocks || !grid) return;

    const updateColumns = () => {
      const tracks = getComputedStyle(grid).gridTemplateColumns;
      setColumns(tracks === 'none' ? null : tracks.trim().split(/\s+/).length);
    };
    updateColumns();
    const observer = new ResizeObserver(updateColumns);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [cardSize, hasBlocks, isFavorites]);

  const page = (
    <div className={`catalog-home ${ark ? 'ark-page' : 'min-h-full bg-background px-4 pb-16 pt-6 sm:px-10'}${isFavorites ? ' favorites-layout' : ''}`}>
      {tabs ? <div className="mb-8">{tabs}</div> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {ark ? (
          <h1 className="ark-mast min-w-0">
            {collection.title} <span className="tabular-nums" aria-label={`${blocks.length} ${blocks.length === 1 ? 'block' : 'blocks'}`}>{blocks.length}</span>
          </h1>
        ) : (
          <>
            <h1 className="min-w-0 break-words text-3xl font-semibold tracking-tight">{collection.title}</h1>
            <p className="text-sm tabular-nums text-muted-foreground">
              {blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}
            </p>
          </>
        )}
        {isFavorites ? (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {hasBlocks ? (
              <span role="status" className="text-xs whitespace-nowrap tabular-nums text-muted-foreground">
                {columns === null ? '' : `${columns} ${columns === 1 ? 'column' : 'columns'}`}
              </span>
            ) : null}
            <div role="group" aria-label="Card size" className="inline-flex gap-0.5 rounded-md border p-0.5">
              {CARD_SIZES.map((size) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={cardSize === size}
                  onClick={() => {
                    setCardSize(size);
                    window.sessionStorage.setItem(FAVORITES_CARD_SIZE_KEY, size);
                  }}
                  className="rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:text-foreground"
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {writable && !collection.reserved && onDelete ? (
          <button
            type="button"
            onClick={onDelete}
            className="mb-0.5 ml-auto inline-flex h-8 items-center rounded-md border px-3 text-[0.6875rem] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Delete collection
          </button>
        ) : null}
      </div>

      {blocks.length === 0 ? (
        <div className="kit-empty">
          <Star className="kit-empty-mark" strokeWidth={1.25} aria-hidden="true" />
          <p className="kit-empty-copy">
            {collection.id === 'favorites'
              ? 'Star a block from its preview. It lands here as a shortlist you can open without hunting the tree.'
              : 'Open a block, then add it with “Manage collections” in the preview header. This collection stays empty until you do.'}
          </p>
        </div>
      ) : (
        <HairlineGrid
          ref={isFavorites ? gridRef : undefined}
          className={`collection-grid${isFavorites ? ` favorites-grid favorites-grid-${cardSize.toLowerCase()}` : ''}`}
          showPreviewStage={ark || (isFavorites && cardSize === 'Large')}
          tiles={blocks.map((block, index) => ({
            key: block.componentId,
            previewId: block.componentId,
            meta: categoryLabel(block.category),
            title: block.displayName,
            description: block.tags.length ? <CollectionTags tags={block.tags} /> : null,
            label: `Open ${block.displayName}`,
            onOpen: () => onOpen(block.componentId, blocks.map((item) => item.componentId)),
            tools: (
              <>
                <BlockHandoff compact block={block} />
                {writable ? (
                  <>
                    <button
                      type="button"
                      aria-label={`Move ${block.displayName} up`}
                      disabled={editingMembership || index === 0}
                      onClick={() => onMove(block.slug, 'up')}
                      className="hairline-tool"
                    >
                      <ChevronUp className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${block.displayName} down`}
                      disabled={editingMembership || index === blocks.length - 1}
                      onClick={() => onMove(block.slug, 'down')}
                      className="hairline-tool"
                    >
                      <ChevronDown className="size-3.5" />
                    </button>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger
                        className="hairline-tool collection-card-menu-trigger"
                        aria-label={`Actions for ${block.displayName}`}
                        disabled={editingMembership}
                      >
                        <Ellipsis aria-hidden="true" className="size-3.5" />
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="end"
                          sideOffset={6}
                          className="z-50 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
                        >
                          <DropdownMenu.Item
                            onSelect={() => onRemoveSlug(block)}
                            className="cursor-pointer rounded-sm px-2.5 py-2 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                          >
                            Remove from {collection.title}
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </>
                ) : null}
              </>
            ),
          }))}
        />
      )}
    </div>
  );

  return ark ? <ArkitectScope theme={mode}>{page}</ArkitectScope> : page;
}
