import { Plus } from 'lucide-react';
import type { Collection } from '../library/types';
import { HairlineGrid } from './HairlineGrid';
import { ArkitectScope } from './arkitect-scope';
import { ArkitectButton } from './arkitect-ui/primitives/button';
import { ArkitectInput } from './arkitect-ui/primitives/input';
import './arkitect-home.css';
import { useTheme } from './theme-provider';

type CollectionsHomeProps = {
  collections: Collection[];
  /** displayName by slug, for each collection's preview line. */
  blockNames: Map<string, string>;
  writable: boolean;
  creating: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onStartCreate: () => void;
  onCancelCreate: () => void;
  onSubmitCreate: () => void;
  onOpen: (id: string) => void;
};

function namePreview(names: string[], limit = 3) {
  const shown = names.slice(0, limit).join(', ');
  return names.length > limit ? `${shown} +${names.length - limit}` : shown;
}

export function CollectionsHome({
  collections,
  blockNames,
  writable,
  creating,
  draft,
  onDraftChange,
  onStartCreate,
  onCancelCreate,
  onSubmitCreate,
  onOpen,
}: CollectionsHomeProps) {
  const { mode } = useTheme();
  const count = collections.length;
  const grid = (
    <HairlineGrid
      className="catalog-grid"
      tiles={collections.map((collection) => {
        const count = collection.slugs.length;
        const names = collection.slugs.flatMap((slug) => blockNames.get(slug) ?? []);
        return {
          key: collection.id,
          meta: `${count} ${count === 1 ? 'block' : 'blocks'}`,
          title: collection.title,
          description: names.length ? namePreview(names) : 'Nothing saved yet',
          label: `${collection.title}, ${count} ${count === 1 ? 'block' : 'blocks'}`,
          onOpen: () => onOpen(collection.id),
        };
      })}
    />
  );

  return (
    <ArkitectScope theme={mode}>
      <div className="catalog-home ark-page">
        <div className="catalog-home-mast flex flex-wrap items-center justify-between gap-3">
          <h1 className="ark-mast">
            Collections <span className="tabular-nums">{count}</span>
          </h1>
          {writable ? (
            <ArkitectButton size="sm" variant="outline" onClick={onStartCreate} disabled={creating}>
              <Plus aria-hidden="true" />
              New collection
            </ArkitectButton>
          ) : null}
        </div>

        {creating ? (
          <form
            className="ark-create"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmitCreate();
            }}
          >
            <label htmlFor="new-collection-name">Collection name</label>
            <div className="flex max-w-md items-center gap-2">
              <ArkitectInput
                id="new-collection-name"
                autoFocus
                inputSize="sm"
                variant="inset"
                value={draft}
                onChange={(event) => onDraftChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    onCancelCreate();
                  }
                }}
                placeholder="Name"
              />
              <ArkitectButton type="submit" size="sm" variant="accent" disabled={!draft.trim()}>
                Add
              </ArkitectButton>
              <ArkitectButton type="button" size="sm" variant="ghost" onClick={onCancelCreate}>
                Cancel
              </ArkitectButton>
            </div>
          </form>
        ) : null}

        {grid}
      </div>
    </ArkitectScope>
  );
}
