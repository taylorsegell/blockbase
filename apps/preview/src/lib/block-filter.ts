import type { CatalogEntry } from '../library/types.ts';
import { brandLabel, tagLabels } from './brand-label.ts';

export type BlockFilter = { query: string; tag?: string };

/** The text a free-text query searches: names, category, namespace label and tags. */
export function blockSearchText(block: CatalogEntry): string {
  return [
    block.slug, block.displayName, block.category, block.bucket ?? '',
    brandLabel(block.namespace), ...block.tags, ...tagLabels(block.tags),
  ].join(' ');
}

/** Exact, case-insensitive match against the block's own tags only. */
export function matchesTag(block: CatalogEntry, tag: string): boolean {
  const wanted = tag.toLowerCase();
  return block.tags.some((candidate) => candidate.toLowerCase() === wanted);
}

/** Tag filter and text query combined by intersection; no filter returns the input array. */
export function filterBlocks<T extends CatalogEntry>(blocks: T[], { query, tag }: BlockFilter): T[] {
  const q = query.trim().toLowerCase();
  if (!q && !tag) return blocks;
  return blocks.filter((block) =>
    (!tag || matchesTag(block, tag)) && (!q || blockSearchText(block).toLowerCase().includes(q)));
}
