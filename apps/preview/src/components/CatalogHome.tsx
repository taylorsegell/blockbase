import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Layers, Tag, ToyBrick } from 'lucide-react';
import { ArkitectHome } from './ArkitectHome';
import { ArkitectScope } from './arkitect-scope';
import './arkitect-home.css';
import { useTheme } from './theme-provider';
import { HairlineGrid, type HairlineTile } from './HairlineGrid';
import { FilterBar, type Filter, type FilterFieldDef } from './chrome/FilterBar';
import type { CatalogEntry as BlockEntry } from '../library/types';
import { categoryLabel } from './category-mark';
import { bucketHeading, compareBuckets } from '../lib/buckets';
import { brandLabel, tagLabels, tagPreview } from '../lib/brand-label';

type Shelf = {
  bucket: string;
  category: string;
  label: string;
  blocks: BlockEntry[];
};

type CatalogHomeProps = {
  total: number;
  shelves: Shelf[];
  categoryId: string;
  /** Bucket to focus on landing (`#bucket/<id>`); unknown ids show every bucket. */
  bucketId?: string;
  onOpen: (componentId: string, orderedIds: string[]) => void;
  onOpenCategory: (id: string) => void;
  onBack: () => void;
  onOpenBucket: (id: string) => void;
  onShowAll: () => void;
};

function tokenMatch(operator: string, selected: string[], candidate: string) {
  const hit = selected.includes(candidate);
  if (operator === 'is_not' || operator === 'is_none') return !hit;
  return hit;
}

function blockMatches(block: BlockEntry, filters: Filter[]) {
  for (const filter of filters) {
    if (!filter.values.length) continue;
    if (filter.field === 'component') {
      if (!tokenMatch(filter.operator, filter.values, block.componentId)) return false;
    }
    if (filter.field === 'tag') {
      const any = block.tags.some((tag) => filter.values.includes(brandLabel(tag)));
      if (filter.operator === 'is_not' || filter.operator === 'is_none') {
        if (any) return false;
      } else if (!any) {
        return false;
      }
    }
    if (filter.field === 'bucket') {
      if (!tokenMatch(filter.operator, filter.values, block.bucket ?? '')) return false;
    }
  }
  return true;
}

function bucketLabel(bucket: string | null) {
  return bucket ? bucketHeading(bucket) : '';
}

function blockTile(block: BlockEntry, onOpen: () => void): HairlineTile {
  return {
    key: block.componentId,
    previewId: block.componentId,
    // No bucket line: every card in a category would repeat it.
    meta: '',
    title: block.displayName,
    description: block.tags.length ? tagPreview(block.tags) : categoryLabel(block.category),
    label: `Open ${block.displayName}`,
    onOpen,
  };
}

export function CatalogHome({
  total,
  shelves,
  categoryId,
  bucketId,
  onOpen,
  onOpenCategory,
  onBack,
  onOpenBucket,
  onShowAll,
}: CatalogHomeProps) {
  const [filters, setFilters] = useState<Filter[]>([]);
  const { mode } = useTheme();
  const active = useMemo(() => {
    if (!categoryId) return undefined;
    const matches = shelves.filter((shelf) => shelf.category === categoryId);
    if (!matches.length) return undefined;
    const seen = new Set<string>();
    const blocks = matches.flatMap((shelf) => shelf.blocks).filter((block) => {
      if (seen.has(block.componentId)) return false;
      seen.add(block.componentId);
      return true;
    });
    return {
      category: categoryId,
      label: matches[0].label,
      bucket: matches[0].bucket,
      blocks,
    };
  }, [categoryId, shelves]);

  useEffect(() => {
    setFilters([]);
  }, [categoryId]);

  // Only the category view has a filter bar; home filters by bucket chips.
  const fields = useMemo<FilterFieldDef[]>(() => {
    if (!active) return [];
    const isAny = [
      { value: 'is', label: 'is' },
      { value: 'is_not', label: 'is not' },
      { value: 'is_any', label: 'is any of', multi: true },
    ];
    const buckets = [
      ...new Map(
        shelves.flatMap((shelf) =>
          shelf.blocks.flatMap((block) => (block.bucket ? [[block.bucket, bucketLabel(block.bucket)] as const] : [])),
        ),
      ),
    ].sort((a, b) => a[1].localeCompare(b[1]));

    const tags = tagLabels(active.blocks.flatMap((block) => block.tags)).sort();
    return [
      {
        id: 'component',
        label: 'Component',
        icon: <ToyBrick className="size-3.5" />,
        operators: isAny,
        loadOptions: async (query) => {
          const q = query.trim().toLowerCase();
          return active.blocks
            .map((block) => ({ value: block.componentId, label: block.displayName }))
            .filter((option) => !q || option.label.toLowerCase().includes(q));
        },
      },
      {
        id: 'tag',
        label: 'Tag',
        icon: <Tag className="size-3.5" />,
        operators: [
          { value: 'is_any', label: 'is any of', multi: true },
          { value: 'is_none', label: 'is none of', multi: true },
        ],
        options: tags.map((tag) => ({ value: tag, label: tag })),
      },
      ...(buckets.length
        ? [
            {
              id: 'bucket',
              label: 'Bucket',
              icon: <Layers className="size-3.5" />,
              operators: isAny,
              options: buckets.map(([value, label]) => ({ value, label })),
            },
          ]
        : []),
    ];
  }, [active, shelves]);

  const bucketGroups = useMemo(() => {
    const sorted = [...shelves].sort((a, b) => a.label.localeCompare(b.label));
    return [...new Set(sorted.map((shelf) => shelf.bucket))].sort(compareBuckets).map((id) => {
      const items = sorted.filter((shelf) => shelf.bucket === id);
      const blockCount = items.reduce((sum, shelf) => sum + shelf.blocks.length, 0);
      return { id, label: bucketHeading(id), items, blockCount };
    });
  }, [shelves]);

  const bucketKnown = Boolean(bucketId) && bucketGroups.some((group) => group.id === bucketId);

  // The hash is the source of truth: `#bucket/<id>` focuses a known bucket, `#home` shows all.
  const bucket = bucketKnown ? bucketId! : null;

  const siblings = active ? (bucketGroups.find((group) => group.id === active.bucket)?.items ?? []) : [];

  const visibleBlocks = useMemo(() => {
    if (!active) return [];
    return active.blocks
      .filter((block) => blockMatches(block, filters))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [active, filters]);

  if (!categoryId) {
    return (
      <ArkitectHome
        total={total}
        groups={bucketGroups}
        bucket={bucket}
        onSelect={(id) => id ? onOpenBucket(id) : onShowAll()}
        onOpenCategory={onOpenCategory}
      />
    );
  }

  const page = (
    <div className="catalog-home ark-page">
      <button type="button" onClick={onBack} className="gallery-back">
        <ArrowLeft className="size-3.5" />
        All categories
      </button>

      <h1 className="catalog-home-mast ark-mast">
        {active?.label ?? 'Category'} <span className="tabular-nums">{active?.blocks.length ?? 0}</span>
      </h1>

      {active && siblings.length > 1 ? (
        <nav className="category-siblings" aria-label={`Categories in ${bucketHeading(active.bucket)}`}>
          {siblings.map(({ category, label }) =>
            category === active.category ? (
              <span key={category} aria-current="page" className="category-sibling">{label}</span>
            ) : (
              <a key={category} href={`#category/${encodeURIComponent(category)}`} className="category-sibling">{label}</a>
            ),
          )}
        </nav>
      ) : null}

      <div className="catalog-filter-bar">
        <FilterBar
          fields={fields}
          value={filters}
          onChange={setFilters}
          aria-label="Component filters"
        />
      </div>

      {!active ? (
        <p className="gallery-empty">No category matches that filter.</p>
      ) : visibleBlocks.length === 0 ? (
        <p className="gallery-empty">No components match that filter.</p>
      ) : (
        <HairlineGrid
          className="catalog-grid"
          showPreviewStage
          tiles={visibleBlocks.map((block) => blockTile(block, () => onOpen(block.componentId, visibleBlocks.map((item) => item.componentId))))}
        />
      )}
    </div>
  );

  return <ArkitectScope theme={mode}>{page}</ArkitectScope>;
}
