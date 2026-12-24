// The revision store imports this file, so it may only import contracts, error files and the lock.
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CONTRACT_VERSION, stableStringify } from '@blockbase/contracts';
import { acquireFolderLock } from '../store/file-lock.js';
import { ORGANIZE_ERROR_CODES, OrganizeError } from './errors.js';

export type TagRules = {
  schemaVersion: typeof CONTRACT_VERSION;
  /** Old wording to kept tag. Keys are lowercase, and no value is also a key. */
  aliases: Record<string, string>;
  /** Suggested groups the user dismissed, each a sorted list of tags. */
  dismissed: string[][];
};

export type TagAlias = { from: string; to: string };

export function tagRulesPathFor(catalogRoot: string): string {
  return join(resolve(catalogRoot), 'tags.json');
}

/** Two tags are the same tag when their keys are equal. */
export function tagMatchKey(tag: string): string {
  return tag.trim().toLowerCase();
}

export function isValidTag(tag: string): boolean {
  return tag.length > 0 && tag === tagMatchKey(tag) && !/\s/.test(tag);
}

export function normalizeTag(tag: string): string {
  const value = tagMatchKey(tag);
  if (!isValidTag(value)) throw new OrganizeError(ORGANIZE_ERROR_CODES.invalidTag, 'A tag must be a single non-empty token.', { tag });
  return value;
}

export function emptyTagRules(): TagRules {
  return { schemaVersion: CONTRACT_VERSION, aliases: {}, dismissed: [] };
}

function parseTagRules(text: string, path: string): TagRules {
  const invalid = (reason: string) => new OrganizeError(ORGANIZE_ERROR_CODES.invalidTagRules, `tags.json is not valid: ${reason}`, { path });
  let value: Partial<TagRules> | null;
  try {
    value = JSON.parse(text) as Partial<TagRules> | null;
  } catch {
    throw invalid('it is not JSON.');
  }
  if (!value || typeof value !== 'object' || value.schemaVersion !== CONTRACT_VERSION) throw invalid(`schemaVersion must be '${CONTRACT_VERSION}'.`);
  const { aliases, dismissed } = value;
  if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) throw invalid('aliases must be an object.');
  if (!Array.isArray(dismissed)) throw invalid('dismissed must be a list.');
  for (const [from, to] of Object.entries(aliases)) {
    if (!from || from !== tagMatchKey(from)) throw invalid(`the old wording ${JSON.stringify(from)} must be lowercase and trimmed.`);
    if (typeof to !== 'string' || !isValidTag(to)) throw invalid(`${JSON.stringify(from)} must point to a valid tag.`);
    if (Object.hasOwn(aliases, to)) throw invalid(`${JSON.stringify(from)} points to ${JSON.stringify(to)}, which is itself an old wording.`);
  }
  for (const group of dismissed) {
    if (!Array.isArray(group) || group.length === 0 || group.some((tag) => typeof tag !== 'string' || !tagMatchKey(tag))) throw invalid('each dismissed group must be a list of tags.');
  }
  return { schemaVersion: CONTRACT_VERSION, aliases: { ...aliases }, dismissed: dismissed.map(dismissedGroup) };
}

/** A missing file means no merges and no dismissals; a malformed one is an error, never silently replaced. */
export async function readTagRules(catalogRoot: string): Promise<TagRules> {
  const path = tagRulesPathFor(catalogRoot);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyTagRules();
    throw error;
  }
  return parseTagRules(text, path);
}

/** Replaces one catalog file in a single step, so a reader never sees half of it. */
export async function writeFileAtomically(path: string, contents: Uint8Array | string): Promise<void> {
  const temporary = `${path}.tmp-${randomUUID()}`;
  try {
    const handle = await open(temporary, 'w');
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function writeTagRules(catalogRoot: string, rules: TagRules): Promise<void> {
  return writeFileAtomically(tagRulesPathFor(catalogRoot), stableStringify(rules));
}

/** Takes the `tags.json` lock; the caller must call the returned function to release it. */
export function acquireTagRulesLock(catalogRoot: string): Promise<() => Promise<void>> {
  return acquireFolderLock(tagRulesPathFor(catalogRoot), 'tags.json is busy; retry the change.');
}

/** The kept tag for a remembered old wording, or undefined when the tag is not remembered. */
export function resolveTagAlias(rules: TagRules, tag: string): string | undefined {
  const key = tagMatchKey(tag);
  return Object.hasOwn(rules.aliases, key) ? rules.aliases[key] : undefined;
}

/** Swaps remembered wordings for their kept tags, storing each kept tag once. All other tags stay exactly as given. */
export function redirectTags(rules: TagRules, tags: string[]): { tags: string[]; redirects: TagAlias[] } {
  const redirects = tags.flatMap((from) => {
    const to = resolveTagAlias(rules, from);
    return to === undefined ? [] : [{ from, to }];
  });
  const kept = new Set(redirects.map(({ to }) => to));
  const result: string[] = [];
  for (const tag of tags) {
    const key = tagMatchKey(tag);
    const next = resolveTagAlias(rules, tag) ?? (kept.has(key) ? key : tag);
    if (!kept.has(next) || !result.includes(next)) result.push(next);
  }
  return { tags: result, redirects };
}

export function listAliases(aliases: Record<string, string>): TagAlias[] {
  return Object.entries(aliases)
    .map(([from, to]) => ({ from, to }))
    .sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
}

/** Points every source at the target, along with older wordings that pointed at a source, so no chain is stored. */
export function withAliases(aliases: Record<string, string>, sources: string[], target: string): Record<string, string> {
  const moved = new Set(sources.map(tagMatchKey).filter((key) => key !== target));
  return Object.fromEntries([
    ...Object.entries(aliases).map(([from, to]) => [from, moved.has(to) ? target : to] as const),
    ...[...moved].map((from) => [from, target] as const),
  ]);
}

export function dismissedGroup(tags: string[]): string[] {
  return [...new Set(tags.map(tagMatchKey))].sort();
}
