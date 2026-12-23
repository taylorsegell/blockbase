import { readFile, rm } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { AI_PLACEMENT_TAGS, SOURCE_NAMES, isSourceName, type CliWarning } from '@blockbase/contracts';
import type { CommitStep } from '../import/types.js';
import { IndexError, INDEX_ERROR_CODES } from '../index/errors.js';
import { rebuildIndex } from '../index/store.js';
import { acquireMetadataLock, initialCatalogMetadata, metadataPathFor, readCatalogMetadata } from '../metadata/service.js';
import { clearStaleLocks } from '../store/file-lock.js';
import { recordCatalogOperation, runGit } from '../store/history/git.js';
import { requireHistory, requireRestorePoint } from '../store/history/service.js';
import { ManifestBatchError } from '../store/revisions/errors.js';
import { createRevisionStore } from '../store/revisions/store.js';
import { ORGANIZE_ERROR_CODES, OrganizeError } from './errors.js';
import { listCatalogComponents, resyncTagMetadata, type CatalogComponentRef } from './service.js';
import { acquireTagRulesLock, listAliases, normalizeTag, readTagRules, resolveTagAlias, tagMatchKey, tagRulesPathFor, withAliases, writeFileAtomically, writeTagRules, type TagAlias, type TagRules } from './tag-rules.js';

export type TagChange =
  | { kind: 'merge'; sources: string[]; target: string; create?: boolean }
  | { kind: 'rename'; source: string; target: string }
  | { kind: 'delete'; source: string }
  | { kind: 'merge-source-names'; target: string };

export type TagCount = { tag: string; blocks: number };

export type TagChangeComponent = { componentId: string; namespace: string; slug: string; before: string[]; after: string[] };

export type TagChangePlan = {
  kind: TagChange['kind'];
  /** One entry per stored spelling that will change. */
  sources: TagCount[];
  /** Absent for a delete. The count is taken before the change. */
  target?: TagCount;
  affectedBlocks: number;
  components: TagChangeComponent[];
  aliasesAdded: TagAlias[];
  aliasesRemoved: TagAlias[];
  warnings: CliWarning[];
};

/** `commit` is absent when one undo would not reverse exactly this change. */
export type AppliedTagChange = TagChangePlan & { commit?: string };

export type ApplyTagChangeOptions = {
  /** Test-only failure injection after each manifest write. */
  onCommitStep?: (step: CommitStep) => void;
};

type Computed = { plan: TagChangePlan; affected: CatalogComponentRef[]; rules: TagRules; aliases: Record<string, string> };

const quote = (tag: string) => JSON.stringify(tag);

function requestedSources(change: TagChange): string[] {
  if (change.kind === 'merge-source-names') return [];
  const keys = (change.kind === 'merge' ? change.sources : [change.source]).map(tagMatchKey);
  if (keys.length === 0) throw new OrganizeError(ORGANIZE_ERROR_CODES.invalidArgument, 'Name at least one tag to merge.');
  if (keys.some((key) => !key)) throw new OrganizeError(ORGANIZE_ERROR_CODES.invalidTag, 'A tag must not be empty.');
  return [...new Set(keys)];
}

function assertAllowed(change: TagChange, sources: string[], target: string | undefined, usage: Map<string, Set<string>>, rules: TagRules): void {
  if (target !== undefined) {
    const spellings = usage.get(target) ?? new Set<string>();
    if (sources.includes(target) && ![...spellings].some((tag) => tag !== target)) {
      throw new OrganizeError(ORGANIZE_ERROR_CODES.tagConflict, `${quote(target)} is already the tag being kept, so it cannot also be a source.`, { tag: target });
    }
    const remembered = resolveTagAlias(rules, target);
    if (remembered !== undefined) {
      throw new OrganizeError(ORGANIZE_ERROR_CODES.tagConflict, `${quote(target)} is remembered as an old wording of ${quote(remembered)}. Undo that change, or run \`blockbase tag forget ${target}\` first.`, { tag: target, keptTag: remembered });
    }
  }
  const missing = sources.find((source) => !usage.has(source));
  if (missing !== undefined) throw new OrganizeError(ORGANIZE_ERROR_CODES.tagNotFound, `No block has the tag ${quote(missing)}.`, { tag: missing });
  if (change.kind === 'merge' && !change.create && !usage.has(target as string)) {
    throw new OrganizeError(ORGANIZE_ERROR_CODES.tagNotFound, `No block has the tag ${quote(target as string)}. Pass --create to merge into a new tag.`, { tag: target });
  }
  if (change.kind === 'rename' && !sources.includes(target as string) && usage.has(target as string)) {
    throw new OrganizeError(ORGANIZE_ERROR_CODES.tagConflict, `${quote(target as string)} is already on a block. Merge the tags instead.`, { tag: target });
  }
}

function nextAliases(change: TagChange, sources: string[], target: string | undefined, current: Record<string, string>): Record<string, string> {
  // A deleted tag's old wordings go with it; otherwise one of them would bring the tag back.
  if (target === undefined) return Object.fromEntries(Object.entries(current).filter(([, to]) => !sources.includes(to)));
  return withAliases(current, change.kind === 'merge-source-names' ? [...sources, ...SOURCE_NAMES] : sources, target);
}

function planWarnings(sources: string[], target: string | undefined, removed: TagAlias[], aliases: Record<string, string>): CliWarning[] {
  const warnings: CliWarning[] = [];
  const placement = AI_PLACEMENT_TAGS.filter((tag) => sources.includes(tag) || tag === target);
  if (placement.length > 0) {
    warnings.push({ code: 'TAG_AFFECTS_PLACEMENT', message: `${placement.map(quote).join(', ')} decides where AI chat blocks appear, so some blocks may move to another section.` });
  }
  for (const { from, to } of removed) {
    if (target !== undefined && aliases[from] === target && !sources.includes(to)) {
      warnings.push({ code: 'TAG_ALIAS_REPOINTED', message: `${quote(from)} was remembered as ${quote(to)}. It will point to ${quote(target)} instead.` });
    }
  }
  return warnings;
}

/** `tags` with every match replaced by the target, or dropped for a delete, or undefined when nothing matches. */
function changedTags(tags: string[], sources: string[], target: string | undefined): string[] | undefined {
  const matches = (tag: string) => tag !== target && sources.includes(tagMatchKey(tag));
  if (!tags.some(matches)) return undefined;
  if (target === undefined) return tags.filter((tag) => !matches(tag));
  // Another spelling of the target would leave the block carrying it twice.
  return [...new Set(tags.map((tag) => (matches(tag) || tagMatchKey(tag) === target ? target : tag)))];
}

async function compute(catalogRoot: string, change: TagChange): Promise<Computed> {
  const components = await listCatalogComponents(catalogRoot);
  const rules = await readTagRules(catalogRoot);
  const usage = new Map<string, Set<string>>();
  for (const { tags } of components) {
    for (const tag of tags) usage.set(tagMatchKey(tag), (usage.get(tagMatchKey(tag)) ?? new Set()).add(tag));
  }
  const target = change.kind === 'delete' ? undefined : normalizeTag(change.target);
  const sources = change.kind === 'merge-source-names'
    ? [...usage].filter(([key, spellings]) => isSourceName(key) && (key !== target || [...spellings].some((tag) => tag !== target))).map(([key]) => key)
    : requestedSources(change);
  assertAllowed(change, sources, target, usage, rules);

  const affected: CatalogComponentRef[] = [];
  const planned: TagChangeComponent[] = [];
  const counts = new Map<string, number>();
  for (const component of components) {
    const after = changedTags(component.tags, sources, target);
    if (!after) continue;
    affected.push(component);
    planned.push({ componentId: component.componentId, namespace: component.namespace, slug: component.slug, before: [...component.tags], after });
    for (const tag of new Set(component.tags)) {
      if (tag !== target && sources.includes(tagMatchKey(tag))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }

  const aliases = nextAliases(change, sources, target, rules.aliases);
  const aliasesAdded = listAliases(aliases).filter(({ from, to }) => rules.aliases[from] !== to);
  const aliasesRemoved = listAliases(rules.aliases).filter(({ from, to }) => aliases[from] !== to);
  if (affected.length === 0 && aliasesAdded.length === 0) throw new OrganizeError(ORGANIZE_ERROR_CODES.tagNotFound, 'No block has a source name left to merge.', { target });
  const plan: TagChangePlan = {
    kind: change.kind,
    sources: [...counts].map(([tag, blocks]) => ({ tag, blocks })).sort((left, right) => (left.tag < right.tag ? -1 : 1)),
    ...(target === undefined ? {} : { target: { tag: target, blocks: components.filter(({ tags }) => tags.some((tag) => tagMatchKey(tag) === target)).length } }),
    affectedBlocks: affected.length,
    components: planned,
    aliasesAdded,
    aliasesRemoved,
    warnings: planWarnings(sources, target, aliasesRemoved, aliases),
  };
  return { plan, affected, rules, aliases };
}

/** Works out a change and refuses an invalid one. Creates no file, lock, commit or repository. */
export async function planTagChange(catalogRoot: string, change: TagChange): Promise<TagChangePlan> {
  return (await compute(resolve(catalogRoot), change)).plan;
}

async function readOptional(path: string): Promise<Uint8Array | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isInvalidManifest(error: unknown): error is IndexError {
  return error instanceof IndexError && error.code === INDEX_ERROR_CODES.manifestInvalid;
}

function rulesChanged(plan: TagChangePlan): boolean {
  return plan.aliasesAdded.length > 0 || plan.aliasesRemoved.length > 0;
}

async function writeChange(root: string, change: TagChange, options: ApplyTagChangeOptions): Promise<TagChangePlan> {
  const releaseRules = await acquireTagRulesLock(root);
  let indexProblem: unknown;
  try {
    const { plan, affected, rules, aliases } = await compute(root, change);
    const updates = affected.map((component, index) => ({ namespace: component.namespace, slug: component.slug, manifest: { ...component.manifest, tags: plan.components[index].after }, expected: component.manifest }));
    await createRevisionStore({ catalogRoot: root, onCommitStep: options.onCommitStep }).updateManifests(updates, {
      prepare: async () => {
        const release = await acquireMetadataLock(root);
        try {
          await readCatalogMetadata(root, initialCatalogMetadata({}, [], new Set()));
          await requireRestorePoint(root);
          const originals: Array<[string, Uint8Array | undefined]> = [];
          for (const path of [tagRulesPathFor(root), metadataPathFor(root)]) originals.push([path, await readOptional(path)]);
          const restore = async () => {
            const problems: string[] = [];
            for (const [path, bytes] of originals) {
              await (bytes ? writeFileAtomically(path, bytes) : rm(path, { force: true })).catch((error: unknown) => problems.push(errorMessage(error)));
            }
            await rebuildIndex({ catalogRoot: root }).catch((error: unknown) => { indexProblem = error; });
            if (problems.length > 0) throw new Error(problems.join(' '));
          };
          return { restore, release };
        } catch (error) {
          await release();
          throw error;
        }
      },
      finalize: async () => {
        if (rulesChanged(plan)) await writeTagRules(root, { ...rules, aliases });
        await resyncTagMetadata(root, { lockHeld: true });
        await rebuildIndex({ catalogRoot: root });
      },
    });
    return plan;
  } catch (error) {
    if (!(error instanceof ManifestBatchError)) throw error;
    const { cause, restoreProblems } = error.details as { cause: string; restoreProblems: string[] };
    const outcome = restoreProblems.length > 0 ? 'Some files could not be put back; see the details.' : 'Every file was put back.';
    // An invalid manifest stops every rebuild before it touches the index, so running another one would not help.
    const index = indexProblem && !isInvalidManifest(indexProblem) ? ' The search index could not be rebuilt; run `blockbase catalog rebuild`.' : '';
    const { cause: reason, ...manifest } = isInvalidManifest(error.cause) ? error.cause.details : {};
    throw new OrganizeError(ORGANIZE_ERROR_CODES.tagChangeFailed, `The tag change failed: ${cause} ${outcome}${index}`, { ...manifest, ...(reason ? { reason } : {}), cause, restoreProblems, ...(indexProblem ? { indexProblem: errorMessage(indexProblem) } : {}) });
  } finally {
    // A lock folder that cannot be removed must not hide the result or the first error.
    await releaseRules().catch(() => undefined);
  }
}

/** Why one undo would not reverse exactly this change, or undefined when the commit holds it and nothing else. */
async function commitMismatch(root: string, plan: TagChangePlan, commit: string | undefined): Promise<'missing' | 'extra' | undefined> {
  if (!commit) return 'missing';
  const listed = await runGit(root, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', commit]);
  if (listed.code !== 0) return 'missing';
  const files = new Set(listed.stdout.split('\0').filter(Boolean));
  const store = createRevisionStore(root);
  const expected = plan.components.map(({ namespace, slug }) => `${relative(root, store.packagePath(namespace, slug)).split(sep).join('/')}/component.json`);
  if (rulesChanged(plan)) expected.push('tags.json');
  if (expected.some((path) => !files.has(path))) return 'missing';
  const known = new Set([...expected, 'metadata.json']);
  return [...files].some((path) => !known.has(path)) ? 'extra' : undefined;
}

const MISMATCH_MESSAGES = {
  missing: 'The change was saved, but the catalog history does not hold all of it as one entry, so one undo may not reverse the whole change.',
  extra: 'The change was saved, but its history entry also holds a change made by another program, so an undo would reverse that too.',
};

function changeSummary(change: TagChange, plan: TagChangePlan): string {
  const blocks = `(${plan.affectedBlocks} ${plan.affectedBlocks === 1 ? 'block' : 'blocks'})`;
  const sources = plan.sources.map(({ tag }) => tag).join(', ');
  if (change.kind === 'delete') return `tag delete ${sources} ${blocks}`;
  if (change.kind === 'merge-source-names') return `tag merge source names → ${plan.target?.tag} ${blocks}`;
  return `tag ${change.kind} ${sources} → ${plan.target?.tag} ${blocks}`;
}

/** Applies a change to every affected block as one history entry, or changes nothing. */
export async function applyTagChange(catalogRoot: string, change: TagChange, options: ApplyTagChangeOptions = {}): Promise<AppliedTagChange> {
  const root = resolve(catalogRoot);
  await planTagChange(root, change);
  await clearStaleLocks(root);
  await requireHistory(root);
  let commit: string | undefined;
  const operation = change.kind === 'merge-source-names' ? 'tag.merge' : `tag.${change.kind}`;
  const plan = await recordCatalogOperation<TagChangePlan>(root, { operation, summary: (result) => changeSummary(change, result), onCommit: (recorded) => { commit = recorded; }, recordsOutsideChanges: true }, () => writeChange(root, change, options));
  const mismatch = await commitMismatch(root, plan, commit);
  if (mismatch) return { ...plan, warnings: [...plan.warnings, { code: 'HISTORY_NOT_RECORDED', message: MISMATCH_MESSAGES[mismatch] }] };
  return { ...plan, commit };
}

export async function listTagAliases(catalogRoot: string): Promise<{ aliases: TagAlias[] }> {
  return { aliases: listAliases((await readTagRules(catalogRoot)).aliases) };
}

/** Removes one remembered wording. Blocks keep the tags they have. */
export async function forgetTagAlias(catalogRoot: string, old: string): Promise<{ removed: TagAlias; aliases: TagAlias[] }> {
  const root = resolve(catalogRoot);
  const from = tagMatchKey(old);
  const remembered = (rules: TagRules): string => {
    const to = resolveTagAlias(rules, from);
    if (to === undefined) throw new OrganizeError(ORGANIZE_ERROR_CODES.tagNotFound, `${quote(from)} is not a remembered wording.`, { tag: from });
    return to;
  };
  remembered(await readTagRules(root));
  await clearStaleLocks(root);
  return recordCatalogOperation<{ removed: TagAlias; aliases: TagAlias[] }>(root, { operation: 'tag.forget', summary: ({ removed }) => `tag forget ${removed.from} → ${removed.to}` }, async () => {
    const release = await acquireTagRulesLock(root);
    try {
      const rules = await readTagRules(root);
      const to = remembered(rules);
      const aliases = Object.fromEntries(Object.entries(rules.aliases).filter(([key]) => key !== from));
      await writeTagRules(root, { ...rules, aliases });
      return { removed: { from, to }, aliases: listAliases(aliases) };
    } finally {
      await release();
    }
  });
}
