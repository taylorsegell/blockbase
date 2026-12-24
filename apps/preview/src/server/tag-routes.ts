import * as core from '@blockbase/core';

type TagRouteRequest = {
  catalogRoot: string;
  method: string;
  path: string;
  readBody: () => Promise<Record<string, unknown>>;
  resetCache: () => void;
  /** Runs a change so that open pages reload once, after it is done. */
  asOneChange: <T>(run: () => Promise<T>) => Promise<T>;
};

const matchKey = (tag: string) => tag.trim().toLowerCase();

function invalid(message: string): core.OrganizeError {
  return new core.OrganizeError('ORGANIZE_INVALID_ARGUMENT', message);
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${name} must be a non-empty string.`);
  return value;
}

function textList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw invalid(`${name} must be a list of tags.`);
  return value.map((item) => text(item, name));
}

function readChange(value: unknown): core.TagChange {
  const change = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  switch (change.kind) {
    case 'merge':
      return { kind: 'merge', sources: textList(change.sources, 'sources'), target: text(change.target, 'target'), create: change.create === true };
    case 'rename':
      return { kind: 'rename', source: text(change.source, 'source'), target: text(change.target, 'target') };
    case 'delete':
      return { kind: 'delete', source: text(change.source, 'source') };
    case 'merge-source-names':
      return { kind: 'merge-source-names', target: text(change.target, 'target') };
    default:
      throw invalid('change.kind must be merge, rename, delete, or merge-source-names.');
  }
}

/** The result of a catalog-wide tag route, or undefined when the path is not one. */
export async function handleTagRoute({ catalogRoot, method, path, readBody, resetCache, asOneChange }: TagRouteRequest): Promise<object | undefined> {
  if (method === 'GET' && path === '/api/tags/audit') return core.auditTags(catalogRoot);
  if (method !== 'POST') return undefined;
  const write = <T>(run: () => Promise<T>): Promise<T> => asOneChange(async () => {
    try {
      return await run();
    } finally {
      // Even a failed change wrote and restored files, which the cache may have read in between.
      resetCache();
    }
  });
  if (path === '/api/tags/change') {
    const body = await readBody();
    if (typeof body.apply !== 'boolean') throw invalid('apply must be true or false.');
    const change = readChange(body.change);
    return body.apply ? write(() => core.applyTagChange(catalogRoot, change)) : core.planTagChange(catalogRoot, change);
  }
  if (path === '/api/tags/dismiss') {
    const tags = textList((await readBody()).tags, 'tags');
    return write(() => core.dismissTagSuggestion(catalogRoot, tags));
  }
  if (path === '/api/tags/undo') {
    const expectHead = text((await readBody()).commit, 'commit');
    return write(() => core.undoCatalogChanges(catalogRoot, { steps: 1, expectHead }));
  }
  return undefined;
}

/**
 * Makes a block's tags match the list the page sent. A page opened before a merge still sends the old
 * wording, so the list is resolved first; otherwise the kept tag would look like one to remove.
 */
export async function saveBlockTags(catalogRoot: string, input: string, tags: string[]): Promise<core.TagAlias[]> {
  const aliases = new Map((await core.listTagAliases(catalogRoot)).aliases.map(({ from, to }) => [from, to]));
  const redirects = new Map<string, string>();
  const wanted = new Set<string>();
  for (const key of tags.map(matchKey).filter(Boolean)) {
    const kept = aliases.get(key);
    if (kept !== undefined) redirects.set(key, kept);
    wanted.add(kept ?? key);
  }
  const block = core.resolveCatalogComponent(await core.listCatalogComponents(catalogRoot), input);
  const stored = new Set(block.tags.map(matchKey));
  for (const tag of wanted) if (!stored.has(tag)) await core.addTag(catalogRoot, block.componentId, tag);
  for (const tag of stored) if (!wanted.has(tag)) await core.removeTag(catalogRoot, block.componentId, tag);
  return [...redirects].map(([from, to]) => ({ from, to }));
}
