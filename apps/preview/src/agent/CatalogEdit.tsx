import { useEffect, useState } from 'react';
import type { AgentEditErrorCode, AgentEditOutcome, AgentEditReview } from '@blockbase/mcp/agent-host';
import { Diff } from './Adaptation';
import { editAction, type AgentSession } from './session';

const MESSAGES: Record<AgentEditErrorCode, string> = {
  EDIT_NOT_CURRENT: 'This is not the component’s current revision. Open the current one and ask again.',
  EDIT_PATH_NOT_ALLOWED: 'Only existing text files in the selected component can be changed.',
  EDIT_TEXT_NOT_MATCHED: 'The text to replace was not found exactly once.',
  EDIT_NO_CHANGE: 'The proposed edit does not change anything.',
  EDIT_TOO_LARGE: 'The proposed edit is too large to review.',
  EDIT_SOURCE_INVALID: 'The component’s stored files do not match its revision.',
  EDIT_HISTORY_UNAVAILABLE: 'Catalog history is unavailable, so this edit could not be undone. Nothing was changed.',
  edit_failed_check_component: 'Saving could not finish. Check the component’s current revision before you try again.',
};

function messageFor(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code as AgentEditErrorCode] : 'The proposal is unavailable. Ask the agent to propose it again.';
}

const shortRevision = (revisionId: string) => revisionId.slice('sha256:'.length, 'sha256:'.length + 8);

/** Shows the agent's proposed edit. Only "Approve and save" writes to the catalog. */
export function CatalogEdit({ session, proposalId }: { session: AgentSession; proposalId: string }) {
  const [review, setReview] = useState<AgentEditReview>();
  const [saved, setSaved] = useState<AgentEditOutcome>();
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void editAction<AgentEditReview>(session, 'review', proposalId).then(
      (loaded) => { if (current) setReview(loaded); },
      (reason) => { if (current) setError(messageFor(reason)); },
    );
    return () => { current = false; };
  }, [session, proposalId]);

  async function decide(action: 'apply' | 'cancel') {
    if (busy) return;
    setBusy(true);
    try {
      if (action === 'apply') setSaved(await editAction<AgentEditOutcome>(session, action, proposalId));
      else {
        await editAction(session, action, proposalId);
        setRejected(true);
      }
    } catch (reason) {
      setError(messageFor(reason));
    } finally {
      setReview(undefined);
      setBusy(false);
    }
  }

  return (
    <section className="adaptation" aria-label="Component edit review">
      {saved ? (
        <>
          <p role="status">Saved as revision {shortRevision(saved.revisionId)}. Run <code>blockbase history undo</code> to reverse it.</p>
          {saved.warnings.map((warning) => <p key={warning.code}>{warning.message}</p>)}
        </>
      ) : review ? (
        <>
          <p className="adaptation-label">{review.displayName} · {shortRevision(review.revisionId)}</p>
          {review.files.map((file) => (
            <details key={file.path} open>
              <summary>{file.path}</summary>
              <Diff before={file.before} after={file.after} />
            </details>
          ))}
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void decide('cancel')}>Reject</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void decide('apply')}>Approve and save</button>
          </div>
        </>
      ) : rejected ? <p role="status">Rejected. Nothing was changed.</p>
        : !error && <p>Loading the proposed change…</p>}
      {error && <p role="alert" className="tool-error">{error}</p>}
    </section>
  );
}
