import { useCallback, useEffect, useRef, useState } from 'react';
import { applyTagChange, dismissTagGroup, fetchTagAudit, undoTagChange } from '../library/api';
import type { CatalogEntry, TagAlias, TagAudit, TagChange, TagGroup } from '../library/types';

export type TagNotice = {
  message: string;
  /** The history entry Undo reverses. Without it there is no Undo button. */
  commit?: string;
  /** Page to return to after Undo. */
  undoHash?: string;
};

type TagTidyOptions = {
  /** The audit is only loaded while a tag page is open. */
  active: boolean;
  entries: CatalogEntry[] | null;
  refresh: () => Promise<void>;
};

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed.';
}

function doneMessage(change: TagChange, blocks: number) {
  if (change.kind === 'delete') return `Deleted ${change.source} from ${plural(blocks, 'block')}.`;
  if (change.kind === 'rename') return `Renamed ${change.source} to ${change.target} on ${plural(blocks, 'block')}.`;
  const sources = change.kind === 'merge' ? change.sources : ['the source names'];
  return `Merged ${sources.length > 3 ? plural(sources.length, 'tag') : sources.join(', ')} into ${change.target} on ${plural(blocks, 'block')}.`;
}

/** The audit, the catalog-wide tag changes, and the notice that follows one. */
export function useTagTidy({ active, entries, refresh }: TagTidyOptions) {
  const [audit, setAudit] = useState<TagAudit>();
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<TagNotice | null>(null);
  const latestAudit = useRef(0);

  const loadAudit = useCallback(async () => {
    const request = (latestAudit.current += 1);
    try {
      const next = await fetchTagAudit();
      if (request !== latestAudit.current) return;
      setSupported(next !== undefined);
      setAudit(next);
    } catch {
      // Suggestions are extra: the tag list works without them.
      if (request === latestAudit.current) setAudit(undefined);
    }
  }, []);

  useEffect(() => {
    if (active && entries) void loadAudit();
  }, [active, entries, loadAudit]);

  /** Applies a change and reloads the catalog. Throws, so the dialog can show the error beside what was typed; the notice shows it if the dialog is gone. */
  const apply = useCallback(
    async (change: TagChange, undoHash?: string) => {
      setBusy(true);
      try {
        const result = await applyTagChange(change);
        await refresh();
        const unrecorded = result.warnings.find(({ code }) => code === 'HISTORY_NOT_RECORDED');
        const message = doneMessage(change, result.affectedBlocks);
        setNotice({ message: unrecorded ? `${message} ${unrecorded.message}` : message, commit: result.commit, undoHash });
      } catch (error) {
        setNotice({ message: `Could not change the tags. ${errorMessage(error)}` });
        throw error;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  /** Returns true once the change is reversed. */
  const undo = useCallback(async () => {
    if (!notice?.commit) return false;
    setBusy(true);
    try {
      await undoTagChange(notice.commit);
      await refresh();
      setNotice({ message: 'Undone. The tags are back as they were.' });
      return true;
    } catch (error) {
      setNotice({ ...notice, message: `Could not undo. ${errorMessage(error)}` });
      return false;
    } finally {
      setBusy(false);
    }
  }, [notice, refresh]);

  const dismiss = useCallback(
    async (group: TagGroup) => {
      setBusy(true);
      try {
        await dismissTagGroup(group.tags.map(({ tag }) => tag));
        await loadAudit();
        setNotice({ message: 'Suggestion dismissed.' });
      } catch (error) {
        setNotice({ message: `Could not dismiss the suggestion. ${errorMessage(error)}` });
      } finally {
        setBusy(false);
      }
    },
    [loadAudit],
  );

  const showRedirects = useCallback((redirects: TagAlias[]) => {
    setNotice({ message: redirects.map(({ from, to }) => `Saved as ${to}. ${from} was merged into it.`).join(' ') });
  }, []);

  const clearNotice = useCallback(() => setNotice(null), []);

  return { audit, supported, busy, notice, apply, undo, dismiss, showRedirects, clearNotice };
}
