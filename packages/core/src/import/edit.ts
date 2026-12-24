import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CONTRACT_VERSION, parseComponentManifest, type CliWarning, type ComponentManifest, type SourceEnvelope } from '@blockbase/contracts';
import { rebuildIndex } from '../index/store.js';
import { inspectComponent } from '../search/service.js';
import { clearStaleLocks } from '../store/file-lock.js';
import { HISTORY_ERROR_CODES, HistoryError } from '../store/history/errors.js';
import { gitAvailable, historyDisabled, recordCatalogOperation } from '../store/history/git.js';
import { requireHistory, requireRestorePoint } from '../store/history/service.js';
import { StaleManifestError } from '../store/revisions/errors.js';
import { RevisionStore, type StoredComponentManifest } from '../store/revisions/store.js';
import { assertSafeRelativePath, revisionHash, sha256 } from './local.js';
import { packageName, staticImportSpecifiers } from './twentyfirst.js';

export const COMPONENT_EDIT_ERRORS = {
  EDIT_NOT_CURRENT: 'This is not the component\'s current revision. Open the current one and ask again.',
  EDIT_PATH_NOT_ALLOWED: 'Only existing text files in the selected component can be changed.',
  EDIT_TEXT_NOT_MATCHED: 'The text to replace was not found exactly once.',
  EDIT_NO_CHANGE: 'The proposed edit does not change anything.',
  EDIT_TOO_LARGE: 'The proposed edit is too large to review.',
  EDIT_SOURCE_INVALID: 'The component\'s stored files do not match its revision.',
  EDIT_HISTORY_UNAVAILABLE: 'Catalog history is unavailable, so this edit could not be undone. Nothing was changed.',
} as const;

export type ComponentEditErrorCode = keyof typeof COMPONENT_EDIT_ERRORS;

/** A refused edit. Nothing in the catalog was changed. */
export class ComponentEditError extends Error {
  constructor(readonly code: ComponentEditErrorCode, options?: ErrorOptions) {
    super(COMPONENT_EDIT_ERRORS[code], options);
    this.name = 'ComponentEditError';
  }
}

/** `old_text` must occur exactly once in the file when its turn comes. */
export type ComponentTextEdit = { path: string; old_text: string; new_text: string };
export type ComponentEditInput = { catalogRoot: string; componentId: string; revisionId: string; edits: ComponentTextEdit[] };
export type PreparedComponentEdit = {
  componentId: string;
  displayName: string;
  revisionId: string;
  files: Array<{ path: string; before: string; after: string }>;
};
export type AppliedComponentEdit = { componentId: string; previousRevisionId: string; revisionId: string; warnings: CliWarning[] };

const MAX_REVIEW_TEXT = 1_000_000;

type StoredSource = { manifest: ComponentManifest; files: Map<string, Buffer>; assets: Map<string, Buffer> };

/** Every regular file under `root` by its relative path. Anything else, such as a symlink, is refused. */
async function readTree(root: string, optional = false): Promise<Map<string, Buffer>> {
  const output = new Map<string, Buffer>();
  async function visit(path: string, name: string): Promise<void> {
    const info = await lstat(path);
    if (info.isDirectory()) {
      for (const entry of await readdir(path)) await visit(join(path, entry), name ? `${name}/${entry}` : entry);
    } else if (info.isFile() && name) output.set(name, await readFile(path));
    else throw new ComponentEditError('EDIT_SOURCE_INVALID');
  }
  try {
    await visit(root, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (!optional || output.size > 0) throw new ComponentEditError('EDIT_SOURCE_INVALID', { cause: error });
  }
  return output;
}

function envelopeFor(componentId: string, files: Map<string, Buffer>, assets: Map<string, Buffer>): SourceEnvelope {
  return {
    schemaVersion: CONTRACT_VERSION,
    sourceType: 'directory',
    files: [...files].map(([path, bytes]) => ({ path, content: bytes.toString('utf8'), contentHash: sha256(bytes) })),
    assets: [...assets].map(([path, bytes]) => ({ path, mediaType: 'application/octet-stream', contentHash: sha256(bytes) })),
    provenance: { sourceType: 'directory', locator: componentId },
  };
}

function assertEditablePath(path: string, files: Map<string, Buffer>): void {
  try {
    assertSafeRelativePath(path);
  } catch (error) {
    throw new ComponentEditError('EDIT_PATH_NOT_ALLOWED', { cause: error });
  }
  const bytes = files.get(path);
  if (!bytes || !Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) throw new ComponentEditError('EDIT_PATH_NOT_ALLOWED');
}

function assertIntegrity(revisionId: string, componentId: string, files: Map<string, Buffer>, assets: Map<string, Buffer>): void {
  let actual: string;
  try {
    actual = revisionHash(envelopeFor(componentId, files, assets));
  } catch (error) {
    throw new ComponentEditError('EDIT_SOURCE_INVALID', { cause: error });
  }
  if (actual !== revisionId) throw new ComponentEditError('EDIT_SOURCE_INVALID');
}

function replaceOnce(content: string, { old_text: oldText, new_text: newText }: ComponentTextEdit): string {
  const index = oldText ? content.indexOf(oldText) : -1;
  if (index === -1 || content.indexOf(oldText, index + 1) !== -1) throw new ComponentEditError('EDIT_TEXT_NOT_MATCHED');
  // Not String.replace, which would expand patterns such as `$&` in the new text.
  return content.slice(0, index) + newText + content.slice(index + oldText.length);
}

/** Checks the edit against the files on disk. The manifest comes from one read, so its version matches its content. */
async function prepare({ catalogRoot, componentId, revisionId, edits }: ComponentEditInput): Promise<PreparedComponentEdit & { source: StoredSource }> {
  const { packagePath } = await inspectComponent(catalogRoot, componentId);
  const manifest = parseComponentManifest(JSON.parse(await readFile(join(packagePath, 'component.json'), 'utf8')));
  if (manifest.currentRevision !== revisionId) throw new ComponentEditError('EDIT_NOT_CURRENT');
  if (historyDisabled() || !(await gitAvailable())) throw new ComponentEditError('EDIT_HISTORY_UNAVAILABLE');

  const revisionPath = join(packagePath, 'revisions', revisionId.replace(/^sha256:/, ''));
  const files = await readTree(join(revisionPath, 'original'));
  const assets = await readTree(join(revisionPath, 'assets'), true);
  for (const { path } of edits) assertEditablePath(path, files);
  assertIntegrity(revisionId, manifest.componentId, files, assets);

  const edited = new Map<string, string>();
  for (const edit of edits) edited.set(edit.path, replaceOnce(edited.get(edit.path) ?? files.get(edit.path)!.toString('utf8'), edit));
  const changed = [...edited]
    .map(([path, after]) => ({ path, before: files.get(path)!.toString('utf8'), after }))
    .filter(({ before, after }) => before !== after);
  if (changed.length === 0) throw new ComponentEditError('EDIT_NO_CHANGE');
  if (changed.reduce((size, { before, after }) => size + before.length + after.length, 0) > MAX_REVIEW_TEXT) throw new ComponentEditError('EDIT_TOO_LARGE');
  return { componentId: manifest.componentId, displayName: manifest.displayName, revisionId, files: changed, source: { manifest, files, assets } };
}

/** Works out an edit and refuses an invalid one. Writes nothing. */
export async function prepareComponentEdit(input: ComponentEditInput): Promise<PreparedComponentEdit> {
  const { source: _source, ...prepared } = await prepare(input);
  return prepared;
}

function importedPackages(files: Map<string, Buffer>): Set<string> {
  const scripts = [...files].filter(([path]) => /\.(?:[cm]?[jt]sx?)$/i.test(path));
  return new Set(scripts.flatMap(([, bytes]) => staticImportSpecifiers(bytes.toString('utf8')).map(packageName).filter((name): name is string => Boolean(name))));
}

/** The stored manifest, plus any package the edit starts importing. */
function editedManifest(manifest: ComponentManifest, before: Map<string, Buffer>, after: Map<string, Buffer>): ComponentManifest {
  const known = new Set([...importedPackages(before), ...manifest.dependencies.map(({ name }) => name)]);
  const added = [...importedPackages(after)].filter((name) => !known.has(name));
  return { ...manifest, dependencies: [...manifest.dependencies, ...added.map((name) => ({ name, range: '*', kind: 'runtime' as const }))] };
}

async function writeEdit(input: ComponentEditInput): Promise<AppliedComponentEdit & { name: string }> {
  await requireRestorePoint(input.catalogRoot);
  const { files: changed, componentId, revisionId: previousRevisionId, source } = await prepare(input);
  const files = new Map(source.files);
  for (const { path, after } of changed) files.set(path, Buffer.from(after, 'utf8'));
  const { revisionId } = await new RevisionStore({ catalogRoot: input.catalogRoot }).commit(
    { envelope: envelopeFor(componentId, files, source.assets), assetBytes: source.assets },
    editedManifest(source.manifest, source.files, files),
    { expectedRevision: previousRevisionId, expectedManifestVersion: (source.manifest as Partial<StoredComponentManifest>).manifestVersion ?? 1 },
  );
  await rebuildIndex({ catalogRoot: input.catalogRoot });
  return { componentId, previousRevisionId, revisionId, warnings: [], name: `${source.manifest.namespace}/${source.manifest.slug}` };
}

/** Saves an edit as a new revision with one history entry, or changes nothing. */
export async function applyComponentEdit(input: ComponentEditInput): Promise<AppliedComponentEdit> {
  const catalogRoot = resolve(input.catalogRoot);
  const edit = { ...input, catalogRoot };
  // Refused edits stop here, before anything that can create the history repository or add an entry.
  await prepare(edit);
  let recorded = false;
  try {
    await clearStaleLocks(catalogRoot);
    await requireHistory(catalogRoot);
    const { name: _name, ...applied } = await recordCatalogOperation(catalogRoot, {
      operation: 'component.edit',
      summary: ({ name, revisionId }) => `edit ${name}@${revisionId.slice('sha256:'.length, 'sha256:'.length + 8)}`,
      onCommit: () => { recorded = true; },
      recordsOutsideChanges: true,
    }, () => writeEdit(edit));
    if (recorded) return applied;
    return { ...applied, warnings: [{ code: 'HISTORY_NOT_RECORDED', message: 'The change was saved, but the catalog history could not record it, so undo may not reverse it.' }] };
  } catch (error) {
    if (error instanceof StaleManifestError) throw new ComponentEditError('EDIT_NOT_CURRENT', { cause: error });
    if (error instanceof HistoryError && ([HISTORY_ERROR_CODES.unavailable, HISTORY_ERROR_CODES.failed] as string[]).includes(error.code)) {
      throw new ComponentEditError('EDIT_HISTORY_UNAVAILABLE', { cause: error });
    }
    throw error;
  }
}
