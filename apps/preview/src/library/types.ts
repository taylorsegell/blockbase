import type { AppliedTagChange, TagAlias, TagAudit, TagChange, TagChangePlan, TagGroup } from '@blockbase/core';

export type { AppliedTagChange, TagAlias, TagAudit, TagChange, TagChangePlan, TagGroup };

export type CatalogEntry = {
  componentId: string;
  namespace: string;
  slug: string;
  displayName: string;
  category: string;
  tags: string[];
  bucket: string | null;
  entryPoint: string | null;
  revisionId: string;
  hasDemo: boolean;
};

/** Every source file of one component, with paths relative to its source folder. */
export type ComponentFiles = {
  componentId: string;
  revisionId: string;
  entryPoint: string | null;
  files: { path: string; content: string }[];
  demo: { path: 'demo.tsx'; content: string } | null;
};

export type Collection = {
  id: string;
  title: string;
  reserved: boolean;
  slugs: string[];
};

export type Family = { slug: string; name: string };

export type CatalogPayload = { entries: CatalogEntry[]; families: Family[] };

export type LibraryState = {
  tagsBySlug: Record<string, string[]>;
  collections: Collection[];
  metadataVersion: number;
};
