import type { AppliedTagChange, CatalogPayload, Collection, ComponentFiles, LibraryState, TagAlias, TagAudit, TagChange, TagChangePlan } from './types';

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || res.statusText);
  return body as T;
}

function post(path: string, body: unknown) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function fetchCatalog(): Promise<CatalogPayload> {
  return parse<CatalogPayload>(await fetch('/api/catalog'));
}

export async function fetchLibraryState(): Promise<LibraryState> {
  return parse<LibraryState>(await fetch('/api/state'));
}

export async function fetchComponentFiles(componentId: string): Promise<ComponentFiles> {
  return parse<ComponentFiles>(await fetch(`/api/components/${encodeURIComponent(componentId)}/files`));
}

export async function postTags(componentId: string, tags: string[]): Promise<{ state: LibraryState; redirects: TagAlias[] }> {
  // A server started before tags could be merged sends no redirects.
  const { redirects = [], ...state } = await parse<LibraryState & { redirects?: TagAlias[] }>(await post('/api/tags', { componentId, tags }));
  return { state, redirects };
}

/** Undefined when the server is older than this page and has no tag tools. */
export async function fetchTagAudit(): Promise<TagAudit | undefined> {
  const res = await fetch('/api/tags/audit');
  return res.status === 404 ? undefined : parse<TagAudit>(res);
}

export async function previewTagChange(change: TagChange): Promise<TagChangePlan> {
  return parse<TagChangePlan>(await post('/api/tags/change', { change, apply: false }));
}

export async function applyTagChange(change: TagChange): Promise<AppliedTagChange> {
  return parse<AppliedTagChange>(await post('/api/tags/change', { change, apply: true }));
}

export async function dismissTagGroup(tags: string[]): Promise<void> {
  await parse(await post('/api/tags/dismiss', { tags }));
}

export async function undoTagChange(commit: string): Promise<void> {
  await parse(await post('/api/tags/undo', { commit }));
}

export type CollectionOp =
  | { op: 'create'; id: string; title: string }
  | { op: 'add' | 'remove'; id: string; slug: string }
  | { op: 'reorder'; id: string; slug: string; index: number }
  | { op: 'delete'; id: string };

export async function postCollection(op: CollectionOp): Promise<Collection[]> {
  const body = await parse<{ collections: Collection[] }>(await post('/api/collections', op));
  return body.collections;
}
