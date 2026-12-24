import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { handoffText } from '@blockbase/contracts';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  LayoutDashboard,
  Library,
  MessageSquare,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Search,
  Sun,
  Tag,
} from 'lucide-react';
import blockbaseLogo from './blockbase-logo.svg';
import { useTheme } from '@/components/theme-provider';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { CatalogHome } from './components/CatalogHome';
import { CollectionsHome } from './components/CollectionsHome';
import { CollectionHome } from './components/CollectionHome';
import { CollectionTabs } from './components/CollectionTabs';
import { BlockCollectionControls } from './components/BlockCollectionControls';
import { TagsHome } from './components/TagsHome';
import { TagHome } from './components/TagHome';
import { TagDialog, type TagDialogRequest } from './components/TagDialog';
import { TagSuggestions } from './components/TagSuggestions';
import { TagEditor } from './components/TagEditor';
import { BlockHandoff, copyHandoff } from './components/BlockHandoff';
import { ArkitectScope } from './components/arkitect-scope';
import { ComponentShowcase } from './components/ComponentShowcase';
import { CommandPalette, type PaletteItem } from './components/CommandPalette';
import { AgentDock } from './components/AgentDock';
import type { CatalogAgentView } from './lib/agent-dock';
import {
  SidebarFolder,
  SidebarFooter,
  SidebarGroup,
  SidebarIdentity,
  SidebarItem,
  SidebarKbd,
  SidebarLeaf,
} from './components/SidebarNav';
import { categoryLabel, categoryMark } from './components/category-mark';
import { GenericBlock } from './render/GenericBlock';
import { PreviewFrame } from './render/PreviewFrame';
import { useLibrary } from './library/useLibrary';
import { useHashRoute } from './hooks/useHashRoute';
import { useTagTidy } from './hooks/useTagTidy';
import { usePreviewLightbox } from './hooks/usePreviewLightbox';
import { frameSrc } from './lib/lightbox-url';
import { PreviewLightbox } from './components/PreviewLightbox';
import {
  EAGLE_EYE_AVATAR_CATEGORY,
  bucketHeading,
  bucketKey,
  bucketOf,
  compareBuckets,
  placeEntry,
  sectionKey,
} from './lib/buckets';
import { brandLabel } from './lib/brand-label';
import { blockSearchText, filterBlocks } from './lib/block-filter.ts';
import { groupChange, summarizeTags, tagFromRoute, tagHash, type TagSort } from './lib/tags';
import type { CatalogEntry, Collection, TagChange } from './library/types';
import './index.css';
import './styles/jarvis-preview.css';
import './styles/themes/index.css';

type PreviewView = 'catalog' | 'collections' | 'collection' | 'tags' | 'tag';
type RemovedCollectionCard = {
  collectionId: string;
  collectionTitle: string;
  slug: string;
  name: string;
  index: number;
  restoreError?: 'add' | 'reorder';
};

type PreviewRoute = {
  view: PreviewView;
  /** componentId (or a bare slug from an older link); resolved against the fetched catalog. */
  blockRef: string;
  collectionId: string;
  category: string;
  /** Normalized tag key (see `tagKey`). */
  tag: string;
  /** Home-page bucket (brick, build, ...) to focus; unknown ids fall back to all buckets. */
  bucket: string;
};

const NO_ROUTE = { blockRef: '', collectionId: '', category: '', tag: '', bucket: '' };
const AI_AVATARS_KEY = sectionKey('ai', 'avatars');
/** Tags the command palette lists before anything is typed; search reaches the rest. */
const PALETTE_TOP_TAGS = 8;

// These blocks use the full viewport or interact with the document itself.
const FRAMED_PREVIEW_IDS = new Set([
  'cmp_local_elias',
  'cmp_local_kiln-pixel-heat-hero',
  'cmp_scroll-areas_smooth-scroll',
]);

// Does not need the catalog: block refs are resolved after the fetch.
function routeFromHash(): PreviewRoute {
  const raw = window.location.hash.replace(/^#\/?/, '');
  if (!raw || raw === 'home') return { view: 'catalog', ...NO_ROUTE };
  if (raw === 'collections') return { view: 'collections', ...NO_ROUTE };
  if (raw === 'tags') return { view: 'tags', ...NO_ROUTE };
  if (raw.startsWith('tag/')) return { view: 'tag', ...NO_ROUTE, tag: tagFromRoute(raw) };
  if (raw.startsWith('collection/')) {
    return { view: 'collection', ...NO_ROUTE, collectionId: decodeURIComponent(raw.slice('collection/'.length)) };
  }
  if (raw.startsWith('category/')) {
    return { view: 'catalog', ...NO_ROUTE, category: decodeURIComponent(raw.slice('category/'.length)) };
  }
  if (raw.startsWith('bucket/')) {
    return { view: 'catalog', ...NO_ROUTE, bucket: decodeURIComponent(raw.slice('bucket/'.length)) };
  }
  if (raw.startsWith('block/')) {
    return { view: 'catalog', ...NO_ROUTE, blockRef: decodeURIComponent(raw.slice('block/'.length)) };
  }
  return { view: 'catalog', ...NO_ROUTE, blockRef: decodeURIComponent(raw) };
}

function goHome() {
  window.location.hash = 'home';
}

function openCatalog() {
  goHome();
}

function openCollections() {
  window.location.hash = 'collections';
}

function openTags() {
  window.location.hash = 'tags';
}

function openBlock(componentId: string) {
  window.location.hash = `block/${encodeURIComponent(componentId)}`;
}

function openCategory(id: string) {
  window.location.hash = `category/${encodeURIComponent(id)}`;
}

function openBucket(id: string) {
  window.location.hash = `bucket/${encodeURIComponent(id)}`;
}

function openCollection(id: string) {
  window.location.hash = `collection/${encodeURIComponent(id)}`;
}

function slugifyCollectionId(title: string) {
  return (
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'collection'
  );
}

function tabClass(selected: boolean) {
  return `h-7 rounded-[5px] px-2 text-[0.6875rem] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
    selected
      ? 'bg-background text-foreground shadow-sm'
      : 'text-muted-foreground hover:text-foreground'
  }`;
}

const SHOW_SIDEBAR_BUTTON_ID = 'preview-show-sidebar';
const HIDE_SIDEBAR_BUTTON_ID = 'preview-hide-sidebar';
/** Just past the sidebar group's 300ms open transition. */
const SIDEBAR_REVEAL_MS = 340;
const PAGE_LINK_CLASS =
  'inline-flex min-h-6 items-center gap-1 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/** Scrolls only the sidebar, never the page, and only when the current row is out of view. */
function revealCurrentRow(scroller: HTMLElement | null) {
  const row = scroller?.querySelector('[aria-current="page"]');
  if (!scroller || !row) return;
  const view = scroller.getBoundingClientRect();
  const { top, bottom, height } = row.getBoundingClientRect();
  if (!height) return;
  if (top < view.top) scroller.scrollTop -= view.top - top + 8;
  else if (bottom > view.bottom) scroller.scrollTop += bottom - view.bottom + 8;
}

export function App() {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [tagQuery, setTagQuery] = useState('');
  const [tagSort, setTagSort] = useState<TagSort>('count');
  const { route, scrollRef, push: pushRoute } = useHashRoute(routeFromHash);
  const sidebarScrollRef = useRef<HTMLDivElement>(null);
  // On phones the rail stacks above the stage; start it closed so the catalog leads.
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !window.matchMedia('(max-width: 767px)').matches,
  );
  const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>({});
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [collectionDraft, setCollectionDraft] = useState('');
  const [removedCard, setRemovedCard] = useState<RemovedCollectionCard | null>(null);
  const [restoreAgent, setRestoreAgent] = useState<() => void>();
  const showAgentButton = useRef<HTMLButtonElement>(null);
  // Set only when the user pressed Minimise, so focus lands on Show agent once it has rendered.
  const focusShowAgent = useRef(false);
  // Set only by the user's Hide/Show sidebar actions, so focus follows the toggle they pressed.
  const sidebarFocusTarget = useRef<string | null>(null);
  const [editingMembership, setEditingMembership] = useState(false);
  const undoRemovalRef = useRef<HTMLButtonElement>(null);
  const { colorTheme, mode, setMode } = useTheme();
  const dark = mode === 'dark';
  const { entries, state, error, saveTags, collectionOp, refresh } = useLibrary();
  const tagTidy = useTagTidy({ active: route.view === 'tags' || route.view === 'tag', entries, refresh });
  const [tagDialog, setTagDialog] = useState<TagDialogRequest | null>(null);
  const tagOpener = useRef<HTMLElement | null>(null);
  const catalogBlocks = useMemo(() => (entries ?? []).map(placeEntry), [entries]);
  const loading = entries === null;
  const known = useMemo(() => new Set(catalogBlocks.map((b) => b.componentId)), [catalogBlocks]);
  const entriesById = useMemo(() => new Map(catalogBlocks.map((b) => [b.componentId, b])), [catalogBlocks]);
  const writable = !loading;
  const view = route.view;
  const active = useMemo(
    () =>
      route.blockRef
        ? catalogBlocks.find(
            (entry) => entry.componentId === route.blockRef || entry.slug === route.blockRef,
          )
        : undefined,
    [catalogBlocks, route.blockRef],
  );
  const atHome = view === 'catalog' && !active;
  const atCollections = view === 'collections';

  useEffect(() => {
    if (!active) return;
    const bucket = bucketOf(active);
    setSectionOpen((open) => ({
      ...open,
      [bucketKey(bucket)]: true,
      [sectionKey(bucket, active.category)]: true,
      ...(active.category === EAGLE_EYE_AVATAR_CATEGORY ? { [AI_AVATARS_KEY]: true } : {}),
    }));
  }, [active]);

  useEffect(() => {
    if (!route.bucket) return;
    setSectionOpen((open) => ({ ...open, [bucketKey(route.bucket)]: true }));
  }, [route.bucket]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      event.preventDefault();
      setSidebarOpen(true);
      window.requestAnimationFrame(() => searchRef.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const filtered = useMemo(
    () => filterBlocks(catalogBlocks, { query }),
    [catalogBlocks, query],
  );

  // Bucket first (brick, build, creation, others, imported), then category
  // alphabetically inside each bucket; sections are keyed `bucket:category`.
  const groupBlocks = useCallback((list: CatalogEntry[]) => {
    const groups = list.reduce<Record<string, CatalogEntry[]>>((acc, block) => {
      const key = sectionKey(bucketOf(block), block.category);
      (acc[key] ??= []).push(block);
      return acc;
    }, {});

    return Object.entries(groups)
      .map(([key, categoryBlocks]) => {
        const split = key.indexOf(':');
        const bucket = key.slice(0, split);
        const category = key.slice(split + 1);
        return {
          key,
          bucket,
          category,
          label: categoryLabel(category),
          blocks: [...categoryBlocks].sort((a, b) => a.displayName.localeCompare(b.displayName)),
        };
      })
      .sort((a, b) => compareBuckets(a.bucket, b.bucket) || a.label.localeCompare(b.label));
  }, []);
  const grouped = useMemo(() => groupBlocks(filtered), [filtered, groupBlocks]);
  const homeShelves = useMemo(() => groupBlocks(catalogBlocks), [catalogBlocks, groupBlocks]);
  // The sidebar row for the open category page, inside its (first) bucket.
  const currentSection = route.category
    ? homeShelves.find((shelf) => shelf.category === route.category)?.key
    : undefined;
  useEffect(() => {
    if (!currentSection) return;
    const bucket = currentSection.slice(0, currentSection.indexOf(':'));
    setSectionOpen((open) => ({
      ...open,
      [bucketKey(bucket)]: true,
      ...(route.category === EAGLE_EYE_AVATAR_CATEGORY ? { [AI_AVATARS_KEY]: true } : {}),
    }));
  }, [currentSection, route.category]);
  useEffect(() => {
    if (!currentSection || !sidebarOpen) return;
    const reveal = () => revealCurrentRow(sidebarScrollRef.current);
    const frame = window.requestAnimationFrame(reveal);
    // Once more after a collapsed group has finished opening.
    const timer = window.setTimeout(reveal, SIDEBAR_REVEAL_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [currentSection, sidebarOpen]);
  const groupedBuckets = useMemo(
    () => [...new Set(grouped.map((group) => group.bucket))].sort(compareBuckets),
    [grouped],
  );
  const filtering = query.trim().length > 0;
  const anySectionOpen =
    groupedBuckets.some((bucket) => sectionOpen[bucketKey(bucket)] ?? true) ||
    grouped.some(({ key }) => sectionOpen[key] ?? filtering);
  const favorites = state.collections.find((collection) => collection.id === 'favorites');
  const starred = Boolean(active && favorites?.slugs.includes(active.slug));
  const collections = useMemo(
    () => state.collections.map((collection) => ({ ...collection, title: brandLabel(collection.title) })),
    [state.collections],
  );
  const sidebarCollections = useMemo(() => {
    const pinned = collections.filter((collection) => collection.id === 'favorites');
    const rest = collections
      .filter((collection) => collection.id !== 'favorites')
      .sort((a, b) => a.title.localeCompare(b.title));
    return [...pinned, ...rest];
  }, [collections]);
  const blockNames = useMemo(
    () => new Map(catalogBlocks.map((block) => [block.slug, block.displayName])),
    [catalogBlocks],
  );
  const activeCollection = collections.find(
    (collection) => collection.id === route.collectionId,
  );
  const collectionBlocks = useMemo(() => {
    if (!activeCollection) return [];
    return activeCollection.slugs.flatMap((item) => {
      const block = catalogBlocks.find((entry) => entry.slug === item);
      return block ? [block] : [];
    });
  }, [activeCollection, catalogBlocks]);
  const tags = useMemo(() => summarizeTags(catalogBlocks), [catalogBlocks]);
  const activeTag = route.tag ? tags.find((tag) => tag.key === route.tag) : undefined;
  /** A category's blocks in the order its page lists them. */
  const categoryBlocksOf = (category: string) =>
    catalogBlocks
      .filter((block) => block.category === category)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const siblings = active ? categoryBlocksOf(active.category) : [];
  const activeAt = siblings.findIndex((block) => block.componentId === active?.componentId);
  const previousBlock = siblings[activeAt - 1];
  const nextBlock = siblings[activeAt + 1];
  // Lightbox order for a fresh tab or shared link: the hash route's unfiltered list.
  const getFallbackIds = () => {
    const current = routeFromHash();
    if (current.view === 'collection') {
      const collection = state.collections.find((item) => item.id === current.collectionId);
      if (!collection) return [];
      return collection.slugs.flatMap((item) => {
        const block = catalogBlocks.find((entry) => entry.slug === item);
        return block ? [block.componentId] : [];
      });
    }
    if (current.view === 'tag') {
      return tags.find((tag) => tag.key === current.tag)?.blocks.map((block) => block.componentId) ?? [];
    }
    if (current.view === 'catalog' && current.category) {
      return categoryBlocksOf(current.category).map((block) => block.componentId);
    }
    return [];
  };
  const lightbox = usePreviewLightbox({ ready: !loading, known, getFallbackIds });
  const openLightbox = (componentId: string, orderedIds: string[]) =>
    lightbox.open(componentId, orderedIds, `Open ${entriesById.get(componentId)?.displayName ?? ''}`);
  /** Open a block the way its card does: on its category page, with that page's neighbors. */
  const previewBlock = (block: CatalogEntry) => {
    if (route.category !== block.category) pushRoute(`#category/${encodeURIComponent(block.category)}`);
    openLightbox(block.componentId, categoryBlocksOf(block.category).map((item) => item.componentId));
  };
  const showCollectionsNav = view === 'collections' || view === 'collection';
  const showTags = view === 'tags' || view === 'tag';
  const agentView = useMemo<CatalogAgentView>(() => {
    const details = { theme: `${colorTheme}-${mode}`, collectionId: activeCollection?.id };
    if (active) return {
      displayName: active.displayName,
      context: {
        view: 'block',
        block: { componentId: active.componentId, revisionId: active.revisionId },
        details: { ...details, preview: active.hasDemo ? 'demo' : 'component' },
      },
    };
    // The agent contract has no tag views; to it these pages are the catalog.
    const agentPage = view === 'tags' || view === 'tag' ? 'catalog' : view;
    return { context: route.blockRef ? null : { view: agentPage, details } };
  }, [active, activeCollection?.id, colorTheme, mode, route.blockRef, view]);


  const isSectionOpen = (key: string) => sectionOpen[key] ?? filtering;

  const isBucketOpen = (bucket: string) =>
    filtering || (sectionOpen[bucketKey(bucket)] ?? true);

  const setSectionExpanded = (key: string, expanded: boolean) => {
    setSectionOpen((current) => ({ ...current, [key]: expanded }));
  };

  const collapseAll = () => {
    setSectionOpen({
      ...Object.fromEntries(groupedBuckets.map((bucket) => [bucketKey(bucket), false])),
      ...Object.fromEntries(grouped.map(({ key }) => [key, false])),
      [AI_AVATARS_KEY]: false,
    });
  };

  const toggleFavorite = useCallback(async (block: CatalogEntry) => {
    if (!favorites || !writable) return false;
    return collectionOp({
      op: favorites.slugs.includes(block.slug) ? 'remove' : 'add',
      id: 'favorites',
      slug: block.slug,
    });
  }, [collectionOp, favorites, writable]);

  const moveCollectionSlug = useCallback(
    (itemSlug: string, direction: 'up' | 'down') => {
      if (!activeCollection || !writable) return;
      const visible = collectionBlocks.map((block) => block.slug);
      const at = visible.indexOf(itemSlug);
      const neighbor = visible[direction === 'up' ? at - 1 : at + 1];
      if (at < 0 || neighbor === undefined) return;
      void collectionOp({
        op: 'reorder',
        id: activeCollection.id,
        slug: itemSlug,
        index: activeCollection.slugs.indexOf(neighbor),
      });
    },
    [activeCollection, collectionBlocks, collectionOp, writable],
  );

  const removeCollectionSlug = useCallback(
    async (block: CatalogEntry) => {
      if (!activeCollection || !writable || editingMembership) return;
      const index = activeCollection.slugs.indexOf(block.slug);
      if (index < 0) return;
      setEditingMembership(true);
      const saved = await collectionOp({ op: 'remove', id: activeCollection.id, slug: block.slug });
      if (saved) {
        tagTidy.clearNotice();
        setRemovedCard({
          collectionId: activeCollection.id,
          collectionTitle: activeCollection.title,
          slug: block.slug,
          name: block.displayName,
          index,
        });
      }
      setEditingMembership(false);
    },
    [activeCollection, collectionOp, editingMembership, tagTidy.clearNotice, writable],
  );

  const undoCollectionRemoval = async () => {
    if (!removedCard || editingMembership) return;
    const { collectionId: id, slug, index } = removedCard;
    setEditingMembership(true);
    const added = await collectionOp({ op: 'add', id, slug });
    const reordered = added && await collectionOp({ op: 'reorder', id, slug, index });
    setRemovedCard(reordered ? null : { ...removedCard, restoreError: added ? 'reorder' : 'add' });
    setEditingMembership(false);
  };

  useEffect(() => {
    if (removedCard && !editingMembership && document.activeElement === document.body) {
      undoRemovalRef.current?.focus({ preventScroll: true });
    }
  }, [editingMembership, removedCard]);

  const canEditTags = writable && tagTidy.supported;

  const openTagDialog = (request: TagDialogRequest, opener: HTMLElement) => {
    tagOpener.current = opener;
    setTagDialog(request);
  };

  /** Back to the button that opened the dialog, or to the page heading when its row is gone. */
  const restoreTagFocus = () => {
    window.requestAnimationFrame(() => {
      const opener = tagOpener.current;
      const target = opener?.isConnected ? opener : document.querySelector<HTMLElement>('main h1');
      target?.focus({ preventScroll: true });
    });
  };

  const closeTagDialog = () => {
    setTagDialog(null);
    restoreTagFocus();
  };

  const applyTagEdit = async (change: TagChange) => {
    const page = route.tag ? window.location.hash : undefined;
    await tagTidy.apply(change, page);
    setRemovedCard(null);
    if (page) pushRoute(change.kind === 'delete' ? '#tags' : tagHash(change.target));
    closeTagDialog();
  };

  const undoTagEdit = async () => {
    const page = tagTidy.notice?.undoHash;
    if (!await tagTidy.undo()) return;
    if (page && window.location.hash !== page) pushRoute(page);
    restoreTagFocus();
  };

  const startCreateCollection = useCallback(() => {
    setCreatingCollection(true);
    setCollectionDraft('');
  }, []);

  const cancelCreateCollection = useCallback(() => {
    setCreatingCollection(false);
    setCollectionDraft('');
  }, []);

  const createNamedCollection = useCallback(async () => {
    const title = collectionDraft.trim();
    if (!title || !writable) return;
    const id = slugifyCollectionId(title);
    const saved = await collectionOp({ op: 'create', id, title });
    if (saved) {
      setCreatingCollection(false);
      setCollectionDraft('');
      openCollection(id);
    }
  }, [collectionDraft, collectionOp, writable]);

  const changeCollectionMembership = useCallback(
    (block: CatalogEntry, value: string) => {
      if (!writable) return;
      const [action, collectionId] = value.split(':');
      if ((action !== 'add' && action !== 'remove') || !collectionId) return;
      void collectionOp({ op: action, id: collectionId, slug: block.slug });
    },
    [collectionOp, writable],
  );

  const deleteNamedCollection = useCallback(async () => {
    if (!writable || !activeCollection || activeCollection.reserved) return;
    if (!window.confirm(`Delete ${activeCollection.title}?`)) return;
    const saved = await collectionOp({ op: 'delete', id: activeCollection.id });
    if (saved) openCatalog();
  }, [activeCollection, collectionOp, writable]);

  const paletteItems: PaletteItem[] = [
    { id: 'open-home', group: 'Actions', label: 'Home', run: goHome },
    { id: 'open-collections', group: 'Actions', label: 'Open collections', run: openCollections },
    { id: 'open-tags', group: 'Actions', label: 'Open tags', run: openTags },
  ];
  if (active) {
    paletteItems.push(
      {
        id: 'copy-id', group: 'Actions', label: 'Copy block ID', detail: active.displayName,
        run: async () => await copyHandoff(active.componentId) ? 'Copied block ID' : 'Copy failed',
      },
      {
        id: 'copy-commands', group: 'Actions', label: 'Copy commands', detail: active.displayName,
        run: async () => await copyHandoff(handoffText(active), active.componentId) ? 'Copied commands' : 'Copy failed',
      },
    );
    if (writable && favorites) {
      const label = starred ? 'Remove from Favorites' : 'Add to Favorites';
      paletteItems.push({
        id: 'toggle-favorite', group: 'Actions', label, detail: active.displayName,
        run: async () => await toggleFavorite(active)
          ? starred ? 'Removed from Favorites' : 'Added to Favorites'
          : 'Could not update Favorites',
      });
    }
  }
  for (const shelf of homeShelves) {
    paletteItems.push({
      id: `category-${shelf.key}`, group: 'Categories', label: shelf.label,
      detail: `${bucketHeading(shelf.bucket)} · ${shelf.blocks.length} ${shelf.blocks.length === 1 ? 'block' : 'blocks'}`,
      keywords: `${shelf.category} ${bucketHeading(shelf.bucket)}`, run: () => openCategory(shelf.category),
    });
  }
  tags.forEach((tag, index) => {
    paletteItems.push({
      id: `tag-${encodeURIComponent(tag.key)}`, group: 'Tags', label: tag.label,
      detail: `${tag.blocks.length} ${tag.blocks.length === 1 ? 'block' : 'blocks'}`,
      searchOnly: index >= PALETTE_TOP_TAGS, run: () => { window.location.hash = tagHash(tag.key); },
    });
  });
  for (const collection of sidebarCollections) {
    paletteItems.push({
      id: `collection-${collection.id}`, group: 'Collections', label: collection.title,
      keywords: collection.id, run: () => openCollection(collection.id),
    });
  }
  for (const block of catalogBlocks) {
    paletteItems.push({
      id: `block-${block.componentId}`, group: 'Blocks', label: block.displayName,
      detail: `${categoryLabel(block.category)} · ${brandLabel(block.namespace)} · ${block.slug}`,
      keywords: `${blockSearchText(block)} ${block.componentId}`, run: () => previewBlock(block),
      openPage: () => openBlock(block.componentId),
    });
  }

  function toggleSidebar(open: boolean) {
    sidebarFocusTarget.current = open ? HIDE_SIDEBAR_BUTTON_ID : SHOW_SIDEBAR_BUTTON_ID;
    setSidebarOpen(open);
  }

  useEffect(() => {
    if (!restoreAgent || !focusShowAgent.current) return;
    focusShowAgent.current = false;
    showAgentButton.current?.focus();
  }, [restoreAgent]);

  useEffect(() => {
    const target = sidebarFocusTarget.current;
    if (!target) return;
    sidebarFocusTarget.current = null;
    document.getElementById(target)?.focus();
  }, [sidebarOpen]);

  const workspaceHeader = (
    <header className="shrink-0 border-b bg-background px-4 py-3 sm:px-8">
      <div className="flex min-h-8 flex-wrap items-center gap-3">
        {!sidebarOpen && (
          <button
            id={SHOW_SIDEBAR_BUTTON_ID}
            type="button"
            onClick={() => toggleSidebar(true)}
            aria-controls="preview-catalog"
            aria-expanded="false"
            aria-label="Show catalog sidebar"
            title="Show sidebar"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:size-8"
          >
            <PanelLeft className="size-3.5" />
          </button>
        )}
        {!sidebarOpen && (
          <button
            type="button"
            onClick={goHome}
            aria-label="Blocks home"
            className="inline-flex items-center gap-2 rounded-sm px-1 text-[0.9375rem] leading-none font-semibold tracking-[-0.02em] hover:text-brand focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <img src={blockbaseLogo} alt="" className="size-7 shrink-0" />
            Blocks
          </button>
        )}
        <nav
          aria-label="Workspace"
          className="flex items-center gap-0.5 rounded-md border bg-muted/60 p-0.5"
        >
          <button
            type="button"
            aria-current={view === 'catalog' ? 'page' : undefined}
            className={tabClass(view === 'catalog')}
            onClick={openCatalog}
          >
            Catalog
          </button>
          <button
            type="button"
            aria-current={
              view === 'collections' || view === 'collection' ? 'page' : undefined
            }
            className={tabClass(view === 'collections' || view === 'collection')}
            onClick={openCollections}
          >
            Collections
          </button>
          <button
            type="button"
            aria-current={showTags ? 'page' : undefined}
            className={tabClass(showTags)}
            onClick={openTags}
          >
            Tags
          </button>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {restoreAgent ? (
            <button
              ref={showAgentButton}
              type="button"
              onClick={restoreAgent}
              aria-label="Show agent"
              title="Show agent"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center gap-1.5 rounded-md border text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:w-auto md:px-2.5"
            >
              <MessageSquare aria-hidden className="size-3.5" />
              <span className="hidden md:inline">Agent</span>
            </button>
          ) : null}
          <CommandPalette items={paletteItems} />
          <ThemeSwitcher />
          <button
            type="button"
            onClick={() => setMode(dark ? 'light' : 'dark')}
            aria-label={`Switch to ${dark ? 'light' : 'dark'} appearance`}
            title={`Switch to ${dark ? 'light' : 'dark'} appearance`}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </button>
        </div>
      </div>
    </header>
  );

  return (
    <div className="preview-shell relative flex h-dvh overflow-hidden">
      <aside
        id="preview-catalog"
        hidden={!sidebarOpen}
        className={`preview-sidebar relative flex w-[17.5rem] shrink-0 flex-col ${
          sidebarOpen ? '' : 'hidden'
        }`}
      >
        <div className="px-3 pt-3">
          {sidebarOpen && (
            <SidebarIdentity
              markSrc={blockbaseLogo}
              title="Blocks"
              detail={loading ? 'Loading catalog…' : `${catalogBlocks.length} blocks · ${homeShelves.length} categories`}
              onClick={goHome}
            />
          )}
        </div>
        <div id="sidebar-catalog-panel" className="flex min-h-0 flex-1 flex-col">
          <div className="px-3">
            {!showCollectionsNav ? (
              <label className="sidebar-nav-row group mt-2 flex items-center gap-2.5 rounded-[6px] px-2.5 py-[7px] text-muted-foreground transition-colors focus-within:bg-foreground/5 focus-within:text-foreground hover:bg-foreground/5">
                <Search aria-hidden={true} strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground/80" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="Filter sidebar"
                  placeholder="Filter sidebar"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                />
                <SidebarKbd>/</SidebarKbd>
              </label>
            ) : null}
            <div className="mt-0.5 flex flex-col gap-0.5">
              <SidebarItem
                icon={LayoutDashboard}
                title="Home"
                active={atHome && !route.category}
                onSelect={goHome}
              />
              <SidebarItem
                icon={Library}
                title="Collections"
                badge={state.collections.length}
                active={view === 'collections'}
                onSelect={openCollections}
              />
              <SidebarItem
                icon={Tag}
                title="Tags"
                badge={tags.length}
                active={showTags}
                onSelect={openTags}
              />
            </div>
          </div>
          <div ref={sidebarScrollRef} className="mt-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pb-4">
            {showCollectionsNav ? (
              <SidebarGroup heading="Collections">
                <CollectionTabs
                  collections={sidebarCollections}
                  activeId={view === 'collection' ? route.collectionId : 'all'}
                  includeAll={view === 'collection'}
                  writable={writable}
                  creating={false}
                  draft={collectionDraft}
                  onDraftChange={setCollectionDraft}
                  onSelectAll={openCollections}
                  onSelect={openCollection}
                  onStartCreate={startCreateCollection}
                  onCancelCreate={cancelCreateCollection}
                  onSubmitCreate={() => void createNamedCollection()}
                  showCreate={false}
                />
              </SidebarGroup>
            ) : loading ? null : filtered.length === 0 ? (
              <div className="flex flex-col items-start gap-2 px-2.5 py-6 text-[13px] text-muted-foreground">
                <p>No blocks match that filter.</p>
                {query.trim() ? (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="rounded-md border px-2.5 py-1 text-xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Clear search
                  </button>
                ) : null}
              </div>
            ) : (
              <nav aria-label="Block catalog" className="flex flex-col gap-4">
                {groupedBuckets.map((bucket) => {
                  const sections = grouped.filter((group) => group.bucket === bucket);
                  const bucketCount = sections.reduce((sum, group) => sum + group.blocks.length, 0);

                  return (
                    <SidebarGroup
                      key={bucketKey(bucket)}
                      heading={bucketHeading(bucket)}
                      count={bucketCount}
                      expanded={isBucketOpen(bucket)}
                      onExpandedChange={(expanded) => setSectionExpanded(bucketKey(bucket), expanded)}
                    >
                      {sections.map(({ key, category, label, blocks: categoryBlocks }) => {
                        const isEagleEye = category === EAGLE_EYE_AVATAR_CATEGORY;
                        const folder = (
                          <SidebarFolder
                            key={key}
                            icon={categoryMark(category)}
                            title={label}
                            badge={categoryBlocks.length}
                            expanded={isSectionOpen(key)}
                            onExpandedChange={(expanded) => setSectionExpanded(key, expanded)}
                            active={key === currentSection}
                            onSelect={() => openCategory(category)}
                          >
                            {categoryBlocks.map((block) => (
                              <SidebarLeaf
                                key={block.componentId}
                                title={block.displayName}
                                active={active?.componentId === block.componentId}
                                onSelect={() => openBlock(block.componentId)}
                              />
                            ))}
                          </SidebarFolder>
                        );
                        return isEagleEye ? (
                          <SidebarFolder
                            key={AI_AVATARS_KEY}
                            icon={categoryMark('ai-avatars')}
                            title="Avatars"
                            badge={categoryBlocks.length}
                            expanded={isSectionOpen(AI_AVATARS_KEY)}
                            onExpandedChange={(expanded) => setSectionExpanded(AI_AVATARS_KEY, expanded)}
                          >
                            <div className="relative ms-5">{folder}</div>
                          </SidebarFolder>
                        ) : folder;
                      })}
                    </SidebarGroup>
                  );
                })}
              </nav>
            )}
          </div>
        </div>
        <SidebarFooter>
          {!showCollectionsNav ? (
            <SidebarItem
              icon={ChevronsDownUp}
              title="Collapse all"
              disabled={!anySectionOpen}
              onSelect={collapseAll}
            />
          ) : null}
          <SidebarItem id={HIDE_SIDEBAR_BUTTON_ID} icon={PanelLeftClose} title="Hide sidebar" onSelect={() => toggleSidebar(false)} />
        </SidebarFooter>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        {error ? (
          <p className="border-b px-8 py-2 text-xs text-rose-600 sm:px-10 dark:text-rose-400">
            {error}
          </p>
        ) : null}
        {loading ? (
          <>
            {workspaceHeader}
            <p className="px-8 py-10 text-sm text-muted-foreground sm:px-10">Loading catalog…</p>
          </>
        ) : atHome ? (
          <>
            {workspaceHeader}
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-background">
              <CatalogHome
                total={catalogBlocks.length}
                shelves={homeShelves}
                categoryId={route.category}
                bucketId={route.bucket}
                onOpen={openLightbox}
                onOpenCategory={openCategory}
                onBack={openCatalog}
                onOpenBucket={openBucket}
                onShowAll={goHome}
              />
            </div>
          </>
        ) : atCollections ? (
          <>
            {workspaceHeader}
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-background">
              <CollectionsHome
                collections={sidebarCollections}
                blockNames={blockNames}
                writable={writable}
                creating={creatingCollection}
                draft={collectionDraft}
                onDraftChange={setCollectionDraft}
                onStartCreate={startCreateCollection}
                onCancelCreate={cancelCreateCollection}
                onSubmitCreate={() => void createNamedCollection()}
                onOpen={openCollection}
              />
            </div>
          </>
        ) : active ? (
          <>
            {workspaceHeader}
            <div className="showcase-scope showcase-header">
              <ArkitectScope theme={mode}>
                <header className="shrink-0 border-b bg-background px-4 py-6 sm:px-10">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[0.8125rem]">
                    <nav aria-label="Breadcrumb" className="min-w-0">
                      <ol className="flex flex-wrap items-center gap-x-2">
                        <li>
                          <a href="#home" className={PAGE_LINK_CLASS}>Catalog</a>
                        </li>
                        <li className="flex items-center gap-x-2">
                          <span aria-hidden="true" className="text-muted-foreground">/</span>
                          <a href={`#category/${encodeURIComponent(active.category)}`} className={PAGE_LINK_CLASS}>
                            {categoryLabel(active.category)}
                          </a>
                        </li>
                        <li className="flex min-w-0 items-center gap-x-2">
                          <span aria-hidden="true" className="text-muted-foreground">/</span>
                          <span aria-current="page" className="min-w-0 break-words">{active.displayName}</span>
                        </li>
                      </ol>
                    </nav>
                    {previousBlock || nextBlock ? (
                      <nav aria-label={`Blocks in ${categoryLabel(active.category)}`} className="flex items-center gap-4">
                        {previousBlock ? (
                          <a
                            href={`#block/${encodeURIComponent(previousBlock.componentId)}`}
                            aria-label={`Previous block: ${previousBlock.displayName}`}
                            title={previousBlock.displayName}
                            className={PAGE_LINK_CLASS}
                          >
                            <ChevronLeft aria-hidden="true" className="size-3.5" />
                            Previous
                          </a>
                        ) : null}
                        {nextBlock ? (
                          <a
                            href={`#block/${encodeURIComponent(nextBlock.componentId)}`}
                            aria-label={`Next block: ${nextBlock.displayName}`}
                            title={nextBlock.displayName}
                            className={PAGE_LINK_CLASS}
                          >
                            Next
                            <ChevronRight aria-hidden="true" className="size-3.5" />
                          </a>
                        ) : null}
                      </nav>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                    <h2 className="min-w-0 truncate text-xl leading-tight font-semibold tracking-[-0.02em]">
                      {active.displayName}
                    </h2>
                    <div className="flex min-w-0 items-center gap-2">
                      <BlockCollectionControls
                        block={active}
                        collections={collections}
                        writable={writable}
                        onToggleFavorite={(block) => void toggleFavorite(block)}
                        onChangeMembership={changeCollectionMembership}
                      />
                      <span
                        className="inline-flex size-8 min-w-fit min-h-8 items-center justify-center rounded-md border px-2 font-mono text-[0.6875rem] text-muted-foreground"
                        style={{ boxSizing: 'border-box' }}
                      >
                        {brandLabel(active.namespace)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-3">
                    <BlockHandoff key={active.componentId} block={active} />
                  </div>
                  <TagEditor
                    tags={active.tags}
                    disabled={!writable}
                    onChange={(tags) => {
                      void saveTags(active.componentId, tags, (redirects) => {
                        setRemovedCard(null);
                        tagTidy.showRedirects(redirects);
                      });
                    }}
                  />
                </header>
              </ArkitectScope>
            </div>
            <ComponentShowcase key={active.componentId} entry={active}>
              {FRAMED_PREVIEW_IDS.has(active.componentId) ? (
                <iframe
                  key={`${active.componentId}:${active.revisionId}:${active.hasDemo}`}
                  className="min-h-0 w-full flex-1 border-0"
                  src={frameSrc(window.location, active.componentId, 'page')}
                  title={`${active.displayName} preview`}
                />
              ) : (
                <div ref={scrollRef} className="preview-canvas min-h-0 flex-1 overflow-auto">
                  <div
                    className="preview-stage flex min-h-full px-4 py-8 sm:px-8 sm:py-10"
                    data-jarvis-preview={active.category === 'jarvis' && active.slug !== 'jarvis-chat-shell' ? '' : undefined}
                  >
                    <PreviewFrame blockKey={`${active.componentId}:${active.revisionId}:${active.hasDemo}`}>
                      <GenericBlock key={`${active.componentId}:${active.revisionId}:${active.hasDemo}`} entry={active} />
                    </PreviewFrame>
                  </div>
                </div>
              )}
            </ComponentShowcase>
          </>
        ) : view === 'tags' ? (
          <>
            {workspaceHeader}
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-background">
              <TagsHome
                tags={tags}
                query={tagQuery}
                sort={tagSort}
                onQueryChange={setTagQuery}
                onSortChange={setTagSort}
                onEdit={canEditTags ? (tag, opener) => openTagDialog({ tag }, opener) : undefined}
                suggestions={canEditTags && tagTidy.audit ? (
                  <TagSuggestions
                    audit={tagTidy.audit}
                    busy={tagTidy.busy}
                    onApply={(group, opener) => openTagDialog({ change: groupChange(group) }, opener)}
                    onDismiss={(group) => {
                      setRemovedCard(null);
                      tagOpener.current = null;
                      void tagTidy.dismiss(group).then(restoreTagFocus);
                    }}
                  />
                ) : undefined}
              />
            </div>
          </>
        ) : view === 'tag' ? (
          <>
            {workspaceHeader}
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-background">
              {activeTag ? (
                <TagHome
                  key={activeTag.key}
                  tag={activeTag}
                  onOpen={openLightbox}
                  onEdit={canEditTags ? (tag, opener) => openTagDialog({ tag }, opener) : undefined}
                />
              ) : (
                <div className="catalog-home min-h-full bg-background px-8 pb-16 pt-6 sm:px-10">
                  <h1 className="text-xl font-semibold tracking-[-0.02em]">Tag not found</h1>
                  <a
                    href="#tags"
                    className="mt-6 inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    Back to all tags
                  </a>
                </div>
              )}
            </div>
          </>
        ) : view === 'collection' ? (
          <>
            {workspaceHeader}
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-background">
              {activeCollection ? (
                <CollectionHome
                  collection={activeCollection}
                  blocks={collectionBlocks}
                  writable={writable}
                  editingMembership={editingMembership}
                  onOpen={openLightbox}
                  onMove={moveCollectionSlug}
                  onRemoveSlug={removeCollectionSlug}
                  onDelete={deleteNamedCollection}
                />
              ) : (
                <div className="catalog-home min-h-full bg-background px-8 pb-16 pt-6 sm:px-10">
                  <p className="text-xl font-semibold tracking-[-0.02em]">
                    Collection not found
                  </p>
                  <button
                    type="button"
                    onClick={goHome}
                    className="mt-6 inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium transition-colors hover:bg-accent"
                  >
                    Back to catalog
                  </button>
                </div>
              )}
            </div>
          </>
        ) : null}
      </main>
      {removedCard ? (
        <div className="preview-toast fixed inset-x-4 z-50 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-md sm:left-auto sm:max-w-md">
          <span role="status" className="min-w-0 break-words">
            {removedCard.restoreError === 'reorder'
              ? `Restored ${removedCard.name}. Its position could not be restored.`
              : removedCard.restoreError === 'add'
                ? `Could not restore ${removedCard.name}.`
                : `Removed ${removedCard.name} from ${removedCard.collectionTitle}.`}
          </span>
          <button
            ref={undoRemovalRef}
            type="button"
            disabled={editingMembership}
            onClick={() => void undoCollectionRemoval()}
            className="rounded-md border px-2.5 py-1 font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          >
            {removedCard.restoreError ? 'Retry' : 'Undo'}
          </button>
          <button
            type="button"
            disabled={editingMembership}
            onClick={() => setRemovedCard(null)}
            className="rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          >
            Dismiss
          </button>
        </div>
      ) : tagTidy.notice ? (
        <div className="preview-toast fixed inset-x-4 z-50 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-md sm:left-auto sm:max-w-md">
          <span role="status" className="min-w-0 break-words">{tagTidy.notice.message}</span>
          {tagTidy.notice.commit ? (
            <button
              type="button"
              disabled={tagTidy.busy}
              onClick={() => void undoTagEdit()}
              className="rounded-md border px-2.5 py-1 font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              Undo
            </button>
          ) : null}
          <button
            type="button"
            disabled={tagTidy.busy}
            onClick={tagTidy.clearNotice}
            className="rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {tagDialog ? (
        <TagDialog request={tagDialog} tags={tags} busy={tagTidy.busy} onApply={applyTagEdit} onClose={closeTagDialog} />
      ) : null}
      {lightbox.openId && entriesById.get(lightbox.openId) ? (
        <PreviewLightbox
          entriesById={entriesById}
          collections={collections}
          writable={writable}
          error={error}
          onToggleFavorite={(block) => void toggleFavorite(block)}
          onChangeMembership={changeCollectionMembership}
          openId={lightbox.openId}
          order={lightbox.order}
          onStep={lightbox.step}
          onClose={lightbox.close}
          opener={lightbox.opener}
        />
      ) : null}
      <AgentDock view={agentView} dark={dark} suspended={!!(lightbox.openId && entriesById.get(lightbox.openId))} onRestoreChange={(restore, focus) => {
          focusShowAgent.current = focus;
          setRestoreAgent(() => restore);
        }} />
    </div>
  );
}
