import { ArrowLeft } from 'lucide-react';
import { ArkitectScope } from './arkitect-scope';
import { categoryLabel } from './category-mark';
import { HairlineGrid } from './HairlineGrid';
import { useTheme } from './theme-provider';
import { arkitectMode } from '../lib/arkitect-mode';
import { tagPreview } from '../lib/brand-label';
import { tagKey, type TagSummary } from '../lib/tags';
import './arkitect-home.css';

type TagHomeProps = {
  tag: TagSummary;
  onOpen: (componentId: string, orderedIds: string[]) => void;
  /** Absent when the catalog cannot be changed. */
  onEdit?: (tag: TagSummary, opener: HTMLElement) => void;
};

export function TagHome({ tag, onOpen, onEdit }: TagHomeProps) {
  const { mode } = useTheme();
  const ark = arkitectMode();
  const { blocks, label } = tag;
  const unit = blocks.length === 1 ? 'block' : 'blocks';
  const ids = blocks.map((block) => block.componentId);

  const page = (
    <div className={`catalog-home ${ark ? 'ark-page' : 'min-h-full bg-background px-4 pb-16 pt-6 sm:px-10'}`}>
      <a href="#tags" className="gallery-back min-h-6">
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        All tags
      </a>
      {ark ? (
        <h1 tabIndex={-1} className="catalog-home-mast ark-mast">
          {label} <span className="tabular-nums" aria-label={`${blocks.length} ${unit}`}>{blocks.length}</span>
        </h1>
      ) : (
        <div className="catalog-home-mast flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 tabIndex={-1} className="min-w-0 break-words text-3xl font-semibold tracking-tight">{label}</h1>
          <p className="text-sm tabular-nums text-muted-foreground">{blocks.length} {unit}</p>
        </div>
      )}
      {onEdit ? (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={(event) => onEdit(tag, event.currentTarget)}
          className="mt-4 min-h-8 rounded-md border px-3 text-xs font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
        >
          Edit tag
        </button>
      ) : null}
      <HairlineGrid
        className="catalog-grid"
        showPreviewStage={ark}
        tiles={blocks.map((block) => ({
          key: block.componentId,
          previewId: block.componentId,
          meta: categoryLabel(block.category),
          title: block.displayName,
          // Every card here has this tag, so the caption names only the others.
          description: tagPreview(block.tags.filter((item) => tagKey(item) !== tag.key)),
          label: `Open ${block.displayName}`,
          onOpen: () => onOpen(block.componentId, ids),
        }))}
      />
    </div>
  );

  return ark ? <ArkitectScope theme={mode}>{page}</ArkitectScope> : page;
}
