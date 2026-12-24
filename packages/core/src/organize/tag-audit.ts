import { resolve } from 'node:path';
import { clearStaleLocks } from '../store/file-lock.js';
import { recordCatalogOperation } from '../store/history/git.js';
import { ORGANIZE_ERROR_CODES, OrganizeError } from './errors.js';
import { listCatalogComponents, readTaxonomy, type CatalogComponentRef, type TaxonomyFamily } from './service.js';
import type { TagCount } from './tag-change.js';
import { acquireTagRulesLock, dismissedGroup, isValidTag, readTagRules, resolveTagAlias, tagMatchKey, writeTagRules, type TagRules } from './tag-rules.js';

export type TagGroupKind = 'spelling' | 'plural' | 'word-order' | 'shared-stem';
export type TagConfidence = 'high' | 'medium' | 'low';

export type TagGroup = {
  kind: TagGroupKind;
  confidence: TagConfidence;
  /** `isNew` means no block has this spelling yet, so a merge has to create it. */
  kept: TagCount & { isNew: boolean };
  /** Every stored tag in the group, including the kept one. */
  tags: TagCount[];
  affectedBlocks: number;
  reason: string;
};

export type TagFinding = TagCount & { kept: string; reason: string };

export type TagAudit = {
  totals: { blocks: number; tags: number; groups: number; dismissedGroups: number };
  groups: TagGroup[];
  categoryEchoes: TagFinding[];
  remembered: TagFinding[];
  singleUse: TagFinding[];
};

type AuditedComponent = Pick<CatalogComponentRef, 'category' | 'tags'>;
/** `words` keeps the original words. `singular` is for comparing only: some forms are not real words, so it is never reported. */
type AuditedTag = { tag: string; blocks: Set<AuditedComponent>; words: string[]; singular: string[] };

const CONFIDENCE: Record<TagGroupKind, TagConfidence> = { spelling: 'high', plural: 'high', 'word-order': 'medium', 'shared-stem': 'low' };
const CONFIDENCE_ORDER: TagConfidence[] = ['high', 'medium', 'low'];
const REASONS: Record<Exclude<TagGroupKind, 'shared-stem'>, string> = {
  spelling: 'The same words, written differently.',
  plural: 'The same words, singular and plural.',
  'word-order': 'The same words in a different order.',
};

/** With one of these, another order means something else: `text-to-speech` is not `speech-to-text`. */
const DIRECTION_WORDS = new Set(['to', 'from', 'in', 'into', 'vs']);

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function wordsOf(value: string): string[] {
  return value.toLowerCase().split(/[\s\-_./\\]+/).filter(Boolean);
}

export function singularWord(word: string): string {
  if (word.length <= 3 || word.endsWith('ss')) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(?:ss|sh|ch|x|z)es$/.test(word) || /.{3}oes$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

const singularKey = (value: string) => wordsOf(value).map(singularWord).join('-');

function groupBy<T>(values: T[], keyOf: (value: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const value of values) groups.set(keyOf(value), [...(groups.get(keyOf(value)) ?? []), value]);
  return [...groups.values()];
}

/** Best tag to keep first. */
function keepOrder(rules: TagRules): (left: AuditedTag, right: AuditedTag) => number {
  const isSingular = (entry: AuditedTag) => entry.words.join('-') === entry.singular.join('-');
  return (left, right) =>
    Number(isValidTag(right.tag)) - Number(isValidTag(left.tag))
    || Number(resolveTagAlias(rules, left.tag) !== undefined) - Number(resolveTagAlias(rules, right.tag) !== undefined)
    || right.blocks.size - left.blocks.size
    || Number(isSingular(right)) - Number(isSingular(left))
    || left.tag.length - right.tag.length
    || compareText(left.tag, right.tag);
}

function buildGroup(kind: TagGroupKind, members: AuditedTag[], rules: TagRules, reason: string): TagGroup {
  const [best] = [...members].sort(keepOrder(rules));
  const spelled = best.words.join('-');
  const kept = isValidTag(best.tag) ? best.tag : resolveTagAlias(rules, spelled) ?? spelled;
  const stored = members.find((member) => member.tag === kept);
  return {
    kind,
    confidence: CONFIDENCE[kind],
    kept: { tag: kept, blocks: stored?.blocks.size ?? 0, isNew: !stored },
    tags: members.map(({ tag, blocks }) => ({ tag, blocks: blocks.size })).sort((left, right) => right.blocks - left.blocks || compareText(left.tag, right.tag)),
    affectedBlocks: new Set(members.filter((member) => member !== stored).flatMap(({ blocks }) => [...blocks])).size,
    reason,
  };
}

/** The three rules nest: tags spelled alike are also alike once singular, and again in any order. The loosest one needed names the group. */
function strongKind(members: AuditedTag[]): Exclude<TagGroupKind, 'shared-stem'> {
  if (new Set(members.map(({ words }) => words.join('-'))).size === 1) return 'spelling';
  return new Set(members.map(({ singular }) => singular.join('-'))).size === 1 ? 'plural' : 'word-order';
}

function isDismissed(rules: TagRules, group: AuditedTag[][]): boolean {
  return rules.dismissed.some((dismissed) => group.every((spellings) => spellings.some(({ tag }) => dismissed.includes(tagMatchKey(tag)))));
}

function findGroups(tags: AuditedTag[], rules: TagRules): { groups: TagGroup[]; dismissedGroups: number } {
  const found: Array<{ group: TagGroup; hidden: boolean }> = [];
  const families = groupBy(tags.filter(({ words }) => words.length > 0), ({ words, singular }) => (words.some((word) => DIRECTION_WORDS.has(word)) ? singular : [...singular].sort()).join('-'));
  // One tag stands for each stronger group in the shared-stem rule, so its tags are not repeated there.
  const standIns: Array<{ entry: AuditedTag; family: AuditedTag[] }> = [];
  for (const family of families) {
    if (family.length === 1) {
      standIns.push({ entry: family[0], family });
      continue;
    }
    const kind = strongKind(family);
    const group = buildGroup(kind, family, rules, REASONS[kind]);
    const entry = family.find(({ tag }) => tag === group.kept.tag);
    if (entry) standIns.push({ entry, family });
    found.push({ group, hidden: isDismissed(rules, family.map((member) => [member])) });
  }
  for (const stem of standIns.filter(({ entry }) => entry.words.length === 1)) {
    const members = [stem, ...standIns.filter(({ entry }) => entry.words.length === 2 && entry.singular.includes(stem.entry.singular[0]))];
    if (members.length === 1) continue;
    found.push({
      group: buildGroup('shared-stem', members.map(({ entry }) => entry), rules, `They share the word ${JSON.stringify(stem.entry.words[0])}.`),
      // Any spelling counts here: a changed block count can change which one stands in for its group.
      hidden: isDismissed(rules, members.map(({ family }) => family)),
    });
  }
  const groups = found.filter(({ hidden }) => !hidden).map(({ group }) => group).sort((left, right) =>
    CONFIDENCE_ORDER.indexOf(left.confidence) - CONFIDENCE_ORDER.indexOf(right.confidence)
    || right.affectedBlocks - left.affectedBlocks
    || compareText(left.kept.tag, right.kept.tag)
    || compareText(left.tags.map(({ tag }) => tag).join('\0'), right.tags.map(({ tag }) => tag).join('\0')));
  return { groups, dismissedGroups: found.length - groups.length };
}

function findCategoryEchoes(components: AuditedComponent[], families: TaxonomyFamily[]): TagFinding[] {
  const names = new Map(families.map(({ slug, name }) => [slug, name]));
  const found = new Map<string, TagFinding>();
  for (const { category, tags } of components) {
    const echoes = [category, names.get(category) ?? category].map(singularKey);
    for (const tag of new Set(tags)) {
      const key = singularKey(tag);
      if (!key || !echoes.includes(key)) continue;
      const id = `${tag}\0${category}`;
      found.set(id, { tag, blocks: (found.get(id)?.blocks ?? 0) + 1, kept: category, reason: `It repeats the category ${JSON.stringify(category)} of its own blocks.` });
    }
  }
  return [...found.values()].sort((left, right) => right.blocks - left.blocks || compareText(left.tag, right.tag) || compareText(left.kept, right.kept));
}

/** Finds likely duplicates and other untidy tags. The same input always gives the same output. */
export function auditTagList(components: AuditedComponent[], families: TaxonomyFamily[], rules: TagRules): TagAudit {
  const found = new Map<string, AuditedTag>();
  for (const component of components) {
    for (const tag of component.tags) {
      const words = wordsOf(tag);
      const entry = found.get(tag) ?? { tag, blocks: new Set(), words, singular: words.map(singularWord) };
      entry.blocks.add(component);
      found.set(tag, entry);
    }
  }
  const tags = [...found.values()].sort((left, right) => compareText(left.tag, right.tag));
  const { groups, dismissedGroups } = findGroups(tags, rules);
  return {
    totals: { blocks: components.length, tags: tags.length, groups: groups.length, dismissedGroups },
    groups,
    categoryEchoes: findCategoryEchoes(components, families),
    remembered: tags.flatMap(({ tag, blocks }) => {
      const kept = resolveTagAlias(rules, tag);
      return kept === undefined ? [] : [{ tag, blocks: blocks.size, kept, reason: `It is remembered as an old wording of ${JSON.stringify(kept)}.` }];
    }),
    singleUse: groupBy(tags, ({ tag }) => tagMatchKey(tag))
      .filter((spellings) => new Set(spellings.flatMap(({ blocks }) => [...blocks])).size === 1)
      .flatMap((spellings) => spellings.map(({ tag }) => ({ tag, blocks: 1, kept: tag, reason: 'Only one block has it.' }))),
  };
}

/** Read-only. */
export async function auditTags(catalogRoot: string): Promise<TagAudit> {
  const root = resolve(catalogRoot);
  return auditTagList(await listCatalogComponents(root), (await readTaxonomy(root)).families, await readTagRules(root));
}

/** Hides a suggested group for as long as it holds no tag outside this list. */
export async function dismissTagSuggestion(catalogRoot: string, tags: string[]): Promise<{ dismissed: string[] }> {
  const root = resolve(catalogRoot);
  const dismissed = dismissedGroup(tags);
  if (dismissed.length === 0 || dismissed.includes('')) throw new OrganizeError(ORGANIZE_ERROR_CODES.invalidArgument, 'Name the tags of the suggestion to dismiss.', { tags });
  await readTagRules(root);
  await clearStaleLocks(root);
  return recordCatalogOperation<{ dismissed: string[] }>(root, { operation: 'tag.dismiss', summary: () => `tag dismiss ${dismissed.join(', ')}` }, async () => {
    const release = await acquireTagRulesLock(root);
    try {
      const rules = await readTagRules(root);
      if (!rules.dismissed.some((group) => dismissed.every((tag) => group.includes(tag)))) {
        const others = rules.dismissed.filter((group) => !group.every((tag) => dismissed.includes(tag)));
        await writeTagRules(root, { ...rules, dismissed: [...others, dismissed].sort((left, right) => compareText(left.join('\0'), right.join('\0'))) });
      }
      return { dismissed };
    } finally {
      await release();
    }
  });
}
