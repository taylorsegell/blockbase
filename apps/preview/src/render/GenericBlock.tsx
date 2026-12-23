import { Component, useEffect, useState, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import * as initialCatalog from 'virtual:blockbase-catalog';
import type { CatalogEntry } from '../library/types';
import { JarvisButtonPreview, JarvisComposerPreview } from './JarvisPreviews';

type Loaded = { Block: ComponentType<any>; isDemo: boolean } | { error: Error };

/** Plain function components, plus the objects `forwardRef`, `memo` and `lazy` return. */
function isComponent(value: unknown): value is ComponentType<any> {
  if (typeof value === 'function') return true;
  return typeof value === 'object' && value !== null && typeof (value as { $$typeof?: unknown }).$$typeof === 'symbol';
}

function pickExport(mod: Record<string, unknown>, displayName: string): ComponentType<any> | undefined {
  const named = mod[displayName];
  if (isComponent(named)) return named;
  if (isComponent(mod.default)) return mod.default;
  return Object.values(mod).find(isComponent);
}

function Failure({ error, entry }: { error: Error; entry: CatalogEntry }) {
  return (
    <div role="alert" className="max-w-xl rounded-md border border-rose-500/40 bg-rose-500/5 p-4 text-sm">
      <p className="font-medium text-rose-600 dark:text-rose-400">This block failed to render.</p>
      <p className="mt-2 break-words">{error.message}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[0.6875rem] text-muted-foreground">
        <dt>componentId</dt>
        <dd className="break-all">{entry.componentId}</dd>
        <dt>entry</dt>
        <dd className="break-all">{entry.entryPoint ?? 'none found'}</dd>
      </dl>
    </div>
  );
}

class Boundary extends Component<{ entry: CatalogEntry; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {}
  componentDidUpdate(prev: { entry: CatalogEntry }) {
    if (prev.entry.componentId !== this.props.entry.componentId && this.state.error) this.setState({ error: null });
  }
  render() {
    return this.state.error ? <Failure error={this.state.error} entry={this.props.entry} /> : this.props.children;
  }
}

/** The revision of each component this page was last asked to show. */
const shownRevisions = new Map<string, string>();

/**
 * Leaves only the shown revision's stylesheets of a component on. Vite marks each style element with its
 * source path. The others are turned off, not removed: the browser never runs a loaded module again, so a
 * removed stylesheet would stay missing when an undo returns to its revision.
 */
function applyShownRevisionStyles({ componentId, namespace, slug }: CatalogEntry) {
  const revisions = `/components/${namespace}/${slug}/revisions/`;
  const shown = `${revisions}${shownRevisions.get(componentId)?.replace(/^sha256:/, '')}/`;
  for (const style of document.querySelectorAll<HTMLStyleElement>('style[data-vite-dev-id]')) {
    const file = style.dataset.viteDevId ?? '';
    if (file.includes(revisions)) style.disabled = !file.includes(shown);
  }
}

export function GenericBlock({ entry }: { entry: CatalogEntry }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    shownRevisions.set(entry.componentId, entry.revisionId);
    async function loadBlock() {
      let catalog = initialCatalog;
      if (!catalog.entries.some(({ componentId, revisionId, hasDemo }) =>
        componentId === entry.componentId && revisionId === entry.revisionId && hasDemo === entry.hasDemo)) {
        // The catalog watcher invalidates this Vite module before publishing updated entries.
        // Bypass the browser's module cache when an already-open page sees a new revision.
        const url = `/@id/__x00__virtual:blockbase-catalog?t=${Date.now()}`;
        catalog = await import(/* @vite-ignore */ url);
        const selected = catalog.entries.find(({ componentId }) => componentId === entry.componentId);
        if (selected?.revisionId !== entry.revisionId || selected.hasDemo !== entry.hasDemo) {
          throw new Error('The selected preview revision is unavailable.');
        }
      }
      const demo = catalog.demos[entry.componentId];
      const load = demo ?? catalog.loaders[entry.componentId];
      if (!load) throw new Error(entry.entryPoint
        ? 'No loader is registered for this component yet.'
        : 'No entry point could be determined for this component.');
      const exports = await load() as Record<string, unknown>;
      // Runs even when cancelled, because a slow older revision can attach its styles after the newer one.
      applyShownRevisionStyles(entry);
      // A demo's default export already supplies the props, so it is rendered as-is.
      const Block = demo ? (isComponent(exports.default) ? exports.default : undefined) : pickExport(exports, entry.displayName);
      if (!Block) throw new Error(demo ? 'demo.tsx has no default export.' : 'The entry module exports no component.');
      if (!cancelled) setLoaded({ Block, isDemo: Boolean(demo) });
    }
    void loadBlock().catch((error: unknown) => {
      if (!cancelled) setLoaded({ error: error instanceof Error ? error : new Error(String(error)) });
    });
    return () => { cancelled = true; };
  }, [entry.componentId, entry.displayName, entry.entryPoint, entry.hasDemo, entry.revisionId]);

  if (!loaded) return <p className="text-sm text-muted-foreground">Loading block…</p>;
  if ('error' in loaded) return <Failure error={loaded.error} entry={entry} />;
  const { Block, isDemo } = loaded;
  const Preview = entry.slug === 'jarvis-button' ? JarvisButtonPreview : JarvisComposerPreview;
  const useJarvisPreview = !isDemo && entry.category === 'jarvis'
    && (entry.slug === 'jarvis-button' || entry.slug === 'jarvis-composer');
  return (
    <Boundary entry={entry}>
      {useJarvisPreview ? <Preview Block={Block} /> : <Block />}
    </Boundary>
  );
}
