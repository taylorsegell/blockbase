import type { CatalogEntry } from '../library/types.ts';
import { brandLabel, tagLabels } from './brand-label.ts';

type FilterableBlock = Pick<CatalogEntry, 'slug' | 'displayName' | 'category' | 'bucket' | 'namespace' | 'tags'>;

export type BlockFilter = { query: string; tag?: string };

/** Text a free-form query is matched against (also used for command-palette keywords). */
export function blockSearchText(block: FilterableBlock): string {
  return [
    block.slug, block.displayName, block.category, block.bucket ?? '',
    brandLabel(block.namespace), ...block.tags, ...tagLabels(block.tags),
  ].join(' ');
}

/** Exact, case-insensitive match against the block's real tags (never its name or labels). */
export function matchesTag(block: Pick<CatalogEntry, 'tags'>, tag: string): boolean {
  const wanted = tag.trim().toLowerCase();
  if (!wanted) return true;
  return block.tags.some((candidate) => candidate.toLowerCase() === wanted);
}

/** Tag filter and text query combined by intersection; an empty filter returns the input list. */
export function filterBlocks<T extends FilterableBlock>(blocks: T[], { query, tag }: BlockFilter): T[] {
  const q = query.trim().toLowerCase();
  const wanted = tag?.trim() ?? '';
  if (!q && !wanted) return blocks;
  return blocks.filter((block) =>
    (!wanted || matchesTag(block, wanted)) && (!q || blockSearchText(block).toLowerCase().includes(q)));
}
