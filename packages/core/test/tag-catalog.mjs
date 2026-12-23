// Builds small temporary catalogs with known tags for the tag tests.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { CONTRACT_VERSION, stableStringify } from '../../contracts/dist/index.js';
import { importSource } from '../dist/import/index.js';
import { rebuildIndex } from '../dist/index/index.js';
import { listCatalogComponents, resyncTagMetadata } from '../dist/organize/index.js';
import { ensureCatalogHistory, runGit } from '../dist/store/history/index.js';

export const manifestPath = (root, slug) => join(root, 'components/local', slug, 'component.json');

export async function writeTags(root, slug, tags, extra = {}) {
  const path = manifestPath(root, slug);
  await writeFile(path, stableStringify({ ...JSON.parse(await readFile(path, 'utf8')), tags, ...extra }));
}

export const writeRules = (root, aliases, dismissed = []) => writeFile(join(root, 'tags.json'), stableStringify({ schemaVersion: CONTRACT_VERSION, aliases, dismissed }));

/** `blocks` maps a slug to its tags, or to `{ tags, category }`. Without `history`, no repository is left behind. */
export async function tagCatalog(blocks, { history = true, aliases } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'blockbase-tags-'));
  const source = await mkdtemp(join(tmpdir(), 'blockbase-tags-source-'));
  const previous = process.env.BLOCKBASE_HISTORY;
  process.env.BLOCKBASE_HISTORY = 'off';
  try {
    for (const [slug, value] of Object.entries(blocks)) {
      const { tags, ...extra } = Array.isArray(value) ? { tags: value } : value;
      const name = slug.replace(/(?:^|-)(\w)/g, (_, letter) => letter.toUpperCase());
      const path = join(source, `${name}.tsx`);
      await writeFile(path, `export function ${name}() { return <div data-block="${slug}">${name}</div>; }\n`);
      await importSource(path, { catalogRoot: root, namespace: 'local', slug, displayName: name });
      await writeTags(root, slug, tags, extra);
    }
    if (aliases) await writeRules(root, aliases);
    await resyncTagMetadata(root);
    await rebuildIndex({ catalogRoot: root });
  } finally {
    if (previous === undefined) delete process.env.BLOCKBASE_HISTORY;
    else process.env.BLOCKBASE_HISTORY = previous;
    await rm(source, { recursive: true, force: true });
  }
  if (history) await ensureCatalogHistory(root);
  return root;
}

export async function tagsBySlug(root) {
  return Object.fromEntries((await listCatalogComponents(root)).map(({ slug, tags }) => [slug, tags]).sort(([left], [right]) => (left < right ? -1 : 1)));
}

/** The hash of every catalog file, plus the current commit. The repository folder is left out because reading history may touch it. */
export async function snapshot(root, { except = [] } = {}) {
  const files = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(root, path);
    if (!entry.isFile() || name.startsWith('.git/') || except.includes(name)) continue;
    files[name] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return { files, head: await head(root) };
}

export async function head(root) {
  const result = await runGit(root, ['rev-parse', 'HEAD']);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

export async function locksIn(root) {
  return (await readdir(root, { recursive: true })).filter((path) => path.endsWith('.lock') && !path.startsWith('.git'));
}

export const removeCatalog = (root) => rm(root, { recursive: true, force: true });
