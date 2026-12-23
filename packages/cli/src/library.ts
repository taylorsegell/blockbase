import { EXIT_CODES, type CliWarning, type ExitCode, type OperationName } from '@blockbase/contracts';
import {
  HistoryError,
  InboxError,
  MetadataConflictError,
  OrganizeError,
  RevisionStoreError,
  addCollectionSlug,
  addInboxPaste,
  addInboxPath,
  addTag,
  applyTagChange,
  auditTags,
  createCollection,
  deleteCollection,
  discardInboxItem,
  forgetTagAlias,
  importInboxItem,
  listCatalogHistory,
  listCollections,
  listFamilies,
  listInbox,
  listTagAliases,
  listTags,
  planTagChange,
  removeCollectionSlug,
  removeTag,
  reorderCollectionSlug,
  restoreCatalogComponent,
  setFamily,
  showInboxItem,
  undoCatalogChanges,
  type AppliedTagChange,
  type ImportExtras,
  type TagAlias,
  type TagAudit,
  type TagChange,
} from '@blockbase/core';
import { failure, success } from './output.js';

type LibraryArgs = {
  operation: OperationName;
  catalogRoot: string;
  source?: string;
  path?: string;
  entryPoint?: string;
  namespace?: string;
  slug?: string;
  displayName?: string;
  tag?: string;
  /** tag merge: the tags to merge, or `sourceNames` for all of the source names. */
  mergeTags?: string[];
  sourceNames?: boolean;
  into?: string;
  apply?: boolean;
  /** inbox add: the paste format given with --from. */
  from?: '21st';
  /** inbox import: provenance options and repeatable --tag values. */
  extras?: ImportExtras;
  id?: string;
  title?: string;
  family?: string;
  create: boolean;
  index?: number;
  steps?: number;
  to?: string;
  limit?: number;
  stdin?: string;
};

const RETRYABLE_CODES = ['STORE_LOCKED', 'STORE_STALE_MANIFEST', 'METADATA_CONFLICT'];
const CATALOG_WIDE_TAG_WRITES: OperationName[] = ['tag.merge', 'tag.rename', 'tag.delete', 'tag.forget'];

export function libraryExitCode(code: string): ExitCode {
  if (['HISTORY_UNAVAILABLE', 'HISTORY_FAILED', 'ORGANIZE_TAG_CHANGE_FAILED'].includes(code)) return EXIT_CODES.internal;
  if (code.endsWith('NOT_FOUND') || code === 'HISTORY_INVALID_REVISION') return EXIT_CODES.notFound;
  if (code.endsWith('AMBIGUOUS') || code.endsWith('DUPLICATE_COLLECTION') || ['ORGANIZE_TAG_CONFLICT', 'HISTORY_BUSY', 'HISTORY_NOTHING_TO_UNDO'].includes(code)) return EXIT_CODES.conflict;
  return code === 'ORGANIZE_INVALID_ARGUMENT' || code === 'HISTORY_INVALID_ARGUMENT' ? EXIT_CODES.usage : EXIT_CODES.invalidInput;
}

export function redirectWarnings(redirects: TagAlias[] = []): CliWarning[] {
  return redirects.map(({ from, to }) => ({ code: 'TAG_REDIRECTED', message: `Saved the tag ${JSON.stringify(from)} as ${JSON.stringify(to)}, because it was merged into it.` }));
}

export async function executeLibrary(args: LibraryArgs): Promise<{ exitCode: ExitCode; envelope: ReturnType<typeof success> | ReturnType<typeof failure> }> {
  try {
    if (args.operation === 'tag.merge' || args.operation === 'tag.rename' || args.operation === 'tag.delete') {
      const { warnings, ...data } = await changeTags(args);
      return { exitCode: EXIT_CODES.ok, envelope: success(args.operation, data, warnings) };
    }
    const data = await dispatch(args);
    const warnings: CliWarning[] = data && typeof data === 'object' && 'discarded' in data && data.discarded === false
      ? [{ code: 'INBOX_DISCARD_FAILED', message: 'The component was imported, and the inbox item is still parked.' }]
      : [];
    return { exitCode: EXIT_CODES.ok, envelope: success(args.operation, data, [...warnings, ...redirectWarnings(redirectsIn(data))]) };
  } catch (error) {
    if (error instanceof InboxError || error instanceof OrganizeError || error instanceof HistoryError) {
      return { exitCode: libraryExitCode(error.code), envelope: failure(args.operation, error.code, error.message, error.details) };
    }
    // Another program was writing, and nothing was changed: the same command can be run again.
    if (CATALOG_WIDE_TAG_WRITES.includes(args.operation) && (error instanceof RevisionStoreError || error instanceof MetadataConflictError) && RETRYABLE_CODES.includes(error.code)) {
      return { exitCode: EXIT_CODES.conflict, envelope: failure(args.operation, error.code, error.message, error.details) };
    }
    throw error;
  }
}

async function changeTags(args: LibraryArgs): Promise<AppliedTagChange & { applied: boolean }> {
  const change: TagChange = args.operation === 'tag.delete'
    ? { kind: 'delete', source: required(args.source, 'a tag') }
    : args.operation === 'tag.rename'
      ? { kind: 'rename', source: required(args.source, 'a tag'), target: required(args.into, '--into') }
      : args.sourceNames
        ? { kind: 'merge-source-names', target: required(args.into, '--into') }
        : { kind: 'merge', sources: args.mergeTags ?? [], target: required(args.into, '--into'), create: args.create };
  return args.apply
    ? { applied: true, ...await applyTagChange(args.catalogRoot, change) }
    : { applied: false, ...await planTagChange(args.catalogRoot, change) };
}

function redirectsIn(data: unknown): TagAlias[] {
  const { redirected, tagRedirects } = (data ?? {}) as { redirected?: TagAlias; tagRedirects?: TagAlias[] };
  return redirected ? [redirected] : tagRedirects ?? [];
}

async function dispatch(args: LibraryArgs): Promise<unknown> {
  const root = args.catalogRoot;
  switch (args.operation) {
    case 'inbox.add':
      if (args.stdin !== undefined) return addInboxPaste({ catalogRoot: root, content: args.stdin, label: args.displayName, entryPoint: args.entryPoint, ...(args.from ? { from: args.from } : {}) });
      if (!args.path) throw new InboxError('INBOX_INVALID_PATH', 'inbox add requires --path or a stdin paste.');
      return addInboxPath({ catalogRoot: root, sourcePath: args.path, label: args.displayName, entryPoint: args.entryPoint });
    case 'inbox.list':
      return { items: await listInbox(root) };
    case 'inbox.show':
      return showInboxItem(root, required(args.source, 'an inbox id'));
    case 'inbox.import': {
      const result = await importInboxItem(root, required(args.source, 'an inbox id'), {
        namespace: args.namespace,
        slug: args.slug,
        displayName: args.displayName,
        entryPoint: args.entryPoint,
        ...(args.extras ? { extras: args.extras } : {}),
      });
      const imported = result.imported;
      const data = {
        inboxId: result.item.id,
        discarded: result.discarded,
        revisionId: imported.revisionId,
        packagePath: imported.packagePath,
        manifest: imported.manifest,
        ...(imported.tagRedirects ? { tagRedirects: imported.tagRedirects } : {}),
      };
      // Same summaries as `import - --from 21st`, so the agent can report rewrites, warnings and suspicions.
      if ('reading' in imported) {
        return {
          ...data,
          paste: {
            format: imported.reading.format,
            files: imported.reading.files.map((file) => ({ path: file.path, role: file.role })),
            entryPoint: imported.reading.entryPoint,
            authorHint: imported.reading.authorHint ?? null,
            suspicions: imported.reading.suspicions,
            normalizations: imported.reading.normalizations,
            rawPastePath: imported.rawPastePath,
            warnings: imported.warnings,
          },
          demo: imported.demo,
        };
      }
      return imported.demo ? { ...data, demo: imported.demo } : data;
    }
    case 'inbox.discard':
      return discardInboxItem(root, required(args.source, 'an inbox id'));
    case 'tag.add':
      return addTag(root, required(args.source, 'a component id or slug'), required(args.tag, '--tag'));
    case 'tag.remove':
      return removeTag(root, required(args.source, 'a component id or slug'), required(args.tag, '--tag'));
    case 'tag.list':
      return listTags(root, args.source);
    case 'tag.audit':
      return auditTags(root);
    case 'tag.aliases':
      return listTagAliases(root);
    case 'tag.forget':
      return forgetTagAlias(root, required(args.source, 'an old wording'));
    case 'collection.create':
      return createCollection(root, required(args.id, '--id'), required(args.title, '--title'));
    case 'collection.add':
      return addCollectionSlug(root, required(args.id, '--id'), required(args.slug, '--slug'));
    case 'collection.remove':
      return removeCollectionSlug(root, required(args.id, '--id'), required(args.slug, '--slug'));
    case 'collection.reorder':
      return reorderCollectionSlug(root, required(args.id, '--id'), required(args.slug, '--slug'), args.index ?? Number.NaN);
    case 'collection.delete':
      return deleteCollection(root, required(args.id, '--id'));
    case 'collection.list':
      return listCollections(root);
    case 'family.set':
      return setFamily(root, required(args.source, 'a component id or slug'), required(args.family, '--family'), { name: args.displayName, create: args.create });
    case 'family.list':
      return listFamilies(root);
    case 'history.list':
      return listCatalogHistory(root, { component: args.source, limit: args.limit });
    case 'history.undo':
      return undoCatalogChanges(root, { steps: args.steps, to: args.to });
    case 'history.restore':
      return restoreCatalogComponent(root, required(args.source, 'a component id or slug'), required(args.to, '--to'));
    default:
      throw new Error(`Unsupported library operation '${args.operation}'.`);
  }
}

function required(value: string | undefined, label: string): string {
  if (!value) throw new OrganizeError('ORGANIZE_INVALID_ARGUMENT', `${label} is required.`);
  return value;
}

const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;
const quote = (tag: string) => JSON.stringify(tag);
const lines = (entries: string[]) => entries.map((entry) => `${entry}\n`).join('');

/** Readable output for the catalog-wide tag commands. Warnings are printed separately. */
export function tagSummary(operation: OperationName, data: unknown, warnings: CliWarning[], next: { apply: string; undo: string }): string {
  if (operation === 'tag.audit') return auditSummary(data as TagAudit);
  if (operation === 'tag.aliases') {
    const { aliases } = data as { aliases: TagAlias[] };
    return lines([...aliases.map(({ from, to }) => `${from} -> ${to}`), `Remembered wordings: ${aliases.length}`]);
  }
  if (operation === 'tag.forget') {
    const { removed } = data as { removed: TagAlias };
    return lines([`${quote(removed.from)} no longer redirects to ${quote(removed.to)}. Blocks keep their tags.`]);
  }
  const plan = data as Omit<AppliedTagChange, 'warnings'> & { applied: boolean };
  const target = plan.target ? ` into ${quote(plan.target.tag)}` : '';
  const verb = plan.kind === 'delete' ? 'delete' : plan.kind === 'rename' ? 'rename' : 'merge';
  if (plan.applied) {
    const undo = warnings.some(({ code }) => code === 'HISTORY_NOT_RECORDED') ? [] : [`Undo with: ${next.undo}`];
    return lines([`${verb[0].toUpperCase()}${verb.slice(1)}d ${count(plan.sources.length, 'tag')}${target} on ${count(plan.affectedBlocks, 'block')}.`, ...undo]);
  }
  return lines([
    `Preview: ${verb} ${count(plan.sources.length, 'tag')}${target} on ${count(plan.affectedBlocks, 'block')}`,
    ...plan.sources.map(({ tag, blocks }) => `  ${tag}  ${count(blocks, 'block')}`),
    ...(plan.target ? [`  ${plan.target.tag}  ${count(plan.target.blocks, 'block')} now, kept`] : []),
    ...(plan.aliasesRemoved.length > 0 ? ['No longer remembered:', ...plan.aliasesRemoved.map(({ from, to }) => `  ${from} -> ${to}`)] : []),
    ...(plan.aliasesAdded.length > 0 ? ['Will be remembered:', ...plan.aliasesAdded.map(({ from, to }) => `  ${from} -> ${to}`)] : []),
    'Nothing was changed.',
    `Apply with: ${next.apply}`,
  ]);
}

function auditSummary(audit: TagAudit): string {
  const findings = (title: string, entries: Array<{ tag: string; blocks: number; kept: string }>) =>
    entries.length === 0 ? [] : [`${title}:`, ...entries.map(({ tag, blocks, kept }) => `  ${tag}${kept === tag ? '' : ` -> ${kept}`}  ${count(blocks, 'block')}`)];
  return lines([
    ...(['high', 'medium', 'low'] as const).flatMap((confidence) => {
      const groups = audit.groups.filter((group) => group.confidence === confidence);
      return groups.length === 0 ? [] : [
        `Likely duplicates, ${confidence} confidence:`,
        ...groups.map(({ kept, tags, reason }) => `  keep ${kept.tag}${kept.isNew ? ' (new)' : ''}: ${tags.map(({ tag, blocks }) => `${tag} (${blocks})`).join(', ')}. ${reason}`),
      ];
    }),
    ...findings('Tags that repeat the category', audit.categoryEchoes),
    ...findings('Old wordings still in use', audit.remembered),
    ...findings('Tags on one block only', audit.singleUse),
    `Tag audit: ${count(audit.totals.tags, 'tag')} on ${count(audit.totals.blocks, 'block')}, ${count(audit.totals.groups, 'group')}, ${audit.totals.dismissedGroups} dismissed. Nothing was changed.`,
  ]);
}
