// Tag pages: aggregation, order and routes. Erasable TypeScript only, so `node --test`
// can load this file directly.
import type { CatalogEntry, TagChange, TagGroup } from '../library/types.ts';
import { brandLabel } from './brand-label.ts';

type TaggedBlock = Pick<CatalogEntry, 'displayName' | 'category' | 'tags'>;

export type TagSort = 'count' | 'name';

export type TagSummary<T extends TaggedBlock = CatalogEntry> = {
  key: string;
  label: string;
  /** The exact wordings on the blocks. A change names these, because the label may not be a stored tag. */
  stored: string[];
  /** Every block with the tag, by name: the order its page and the lightbox use. */
  blocks: T[];
  /** Category ids the tag spans, most blocks first. */
  categories: string[];
};

/** One key per tag as it is shown: tags that share a label share a page. */
export function tagKey(tag: string): string {
  return brandLabel(tag.trim()).toLowerCase();
}

export function tagHash(tag: string): string {
  return `#tag/${encodeURIComponent(tagKey(tag))}`;
}

/** The tag key in a `tag/<encoded tag>` route; a malformed escape is read as typed. */
export function tagFromRoute(raw: string): string {
  const value = raw.slice('tag/'.length);
  try {
    return tagKey(decodeURIComponent(value));
  } catch {
    return tagKey(value);
  }
}

const byName = (a: string, b: string) => a.localeCompare(b);

/** Every tag in the catalog, most used first, then by name. */
export function summarizeTags<T extends TaggedBlock>(blocks: T[]): TagSummary<T>[] {
  const found = new Map<string, { label: string; stored: Set<string>; blocks: Set<T> }>();
  for (const block of blocks) {
    for (const tag of block.tags) {
      const key = tagKey(tag);
      if (!key) continue;
      const entry = found.get(key) ?? { label: brandLabel(tag.trim()), stored: new Set<string>(), blocks: new Set<T>() };
      entry.stored.add(tag);
      entry.blocks.add(block);
      found.set(key, entry);
    }
  }
  const summaries = [...found].map(([key, { label, stored, blocks: tagged }]) => {
    const counts = new Map<string, number>();
    for (const { category } of tagged) counts.set(category, (counts.get(category) ?? 0) + 1);
    return {
      key,
      label,
      stored: [...stored].sort(),
      blocks: [...tagged].sort((a, b) => byName(a.displayName, b.displayName)),
      categories: [...counts].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).map(([category]) => category),
    };
  });
  return sortTags(summaries, 'count');
}

export function sortTags<T extends TaggedBlock>(tags: TagSummary<T>[], sort: TagSort): TagSummary<T>[] {
  return [...tags].sort((a, b) =>
    (sort === 'count' ? b.blocks.length - a.blocks.length : 0) || byName(a.label, b.label));
}

/** Tags whose name contains the query, ignoring case. */
export function filterTags<T extends TaggedBlock>(tags: TagSummary<T>[], query: string): TagSummary<T>[] {
  const wanted = query.trim().toLowerCase();
  return wanted ? tags.filter((tag) => tag.label.toLowerCase().includes(wanted)) : tags;
}

type StoredTag = Pick<TagSummary, 'key' | 'stored'>;

const matchKey = (tag: string) => tag.trim().toLowerCase();

/** The different tags a row stands for. "Hero" and "hero" are one; the source names under "Arkitect" are several. */
export function distinctTags(tag: StoredTag): string[] {
  return [...new Set(tag.stored.map(matchKey))];
}

export function renameChange(tag: StoredTag, name: string): TagChange {
  const target = matchKey(name);
  if (distinctTags(tag).length === 1) return { kind: 'rename', source: tag.stored[0]!, target };
  return { kind: 'merge', sources: tag.stored.filter((stored) => stored !== target), target, create: true };
}

export function mergeChange(tag: StoredTag, into: StoredTag): TagChange {
  const target = into.key.replace(/\s+/g, '-');
  // A row stored only as "Logo Grid" has no wording that can be kept, so its own blocks move to the new one too.
  const sources = target === into.key ? tag.stored : [...tag.stored, ...into.stored];
  // Only a row for several wordings, or without the kept one, may need a new tag. For any other row, a missing tag means the page is out of date.
  const wordings = distinctTags(into);
  return { kind: 'merge', sources: sources.filter((stored) => stored !== target), target, create: wordings.length > 1 || !wordings.includes(target) };
}

export function groupChange({ kept, tags }: TagGroup): TagChange {
  return { kind: 'merge', sources: tags.map(({ tag }) => tag).filter((tag) => tag !== kept.tag), target: kept.tag, create: kept.isNew };
}
