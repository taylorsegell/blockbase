import { useEffect, useRef, useState } from 'react';
import { clearProject, previewProject, type AgentSession, type ReviewedProject } from './session';

export function ProjectContext({ session, destinationId, attached, onAttach }: {
  session: AgentSession;
  destinationId: string;
  attached?: ReviewedProject;
  onAttach: (review?: ReviewedProject) => void;
}) {
  const [review, setReview] = useState<ReviewedProject>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function preview() {
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(false);
    try {
      setReview(await previewProject(session, destinationId, request.signal));
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function clear() {
    const current = attached ?? review;
    setReview(undefined);
    onAttach(undefined);
    if (current) void clearProject(session, current.id).catch(() => undefined);
  }

  // A review is cleared when attached so consumption cannot revive its one-use ID.
  const shown = attached ?? review;
  return (
    <section className="project-context" aria-label="Project context">
      {shown ? (
        <>
          <p role="status">{attached ? 'Project context attached to next turn' : 'Project context to share'}</p>
          <pre aria-label="Exact project context">{JSON.stringify(shown.project, null, 2)}</pre>
          <div className="actions">
            <button type="button" onClick={clear}>{attached ? 'Remove attachment' : 'Dismiss context'}</button>
            {!attached && <button type="button" className="primary" onClick={() => {
              onAttach(review);
              setReview(undefined);
            }}>Attach to next turn</button>}
          </div>
        </>
      ) : (
        <button type="button" onClick={() => void preview()} disabled={busy}>{busy ? 'Preparing project context…' : 'Review project context'}</button>
      )}
      {error && <p role="alert">Project context could not be prepared. Try again.</p>}
    </section>
  );
}
