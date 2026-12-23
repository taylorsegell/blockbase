import { useState } from 'react';
import type { AdaptationOutcome, AdaptationReview, AgentContextRequest } from '@blockbase/mcp/agent-host';
import { adaptationAction, type AgentSession } from './session';

type Block = Extract<AgentContextRequest, { view: 'block' }>['block'];
type Destination = { id: string; label: string };

export function Diff({ before, after }: { before: string; after: string }) {
  const oldLines = before ? before.split('\n') : [];
  const newLines = after ? after.split('\n') : [];
  let start = 0;
  while (start < oldLines.length && oldLines[start] === newLines[start]) start += 1;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return (
    <pre className="adaptation-diff">
      {oldLines.slice(Math.max(0, start - 2), start).map((line, i) => <span key={`before-${i}`}> {line}</span>)}
      {oldLines.slice(start, oldEnd).map((line, i) => <span className="diff-remove" key={`remove-${i}`}>−{line}</span>)}
      {newLines.slice(start, newEnd).map((line, i) => <span className="diff-add" key={`add-${i}`}>+{line}</span>)}
      {newLines.slice(newEnd, newEnd + 2).map((line, i) => <span key={`after-${i}`}> {line}</span>)}
    </pre>
  );
}

export function Adaptation({ session, block, destination, ready }: {
  session: AgentSession; block: Block; destination: Destination; ready: boolean;
}) {
  const [review, setReview] = useState<AdaptationReview>();
  const [result, setResult] = useState<AdaptationOutcome>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function act(action: 'review' | 'apply' | 'cancel') {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (action === 'review') {
        setReview(await adaptationAction<AdaptationReview>(session, action, destination.id, block));
      } else if (review) {
        if (action === 'apply') setResult(await adaptationAction<AdaptationOutcome>(session, action, destination.id, block, review.id));
        else await adaptationAction(session, action, destination.id, block, review.id);
        setReview(undefined);
      }
    } catch (reason) {
      setReview(undefined);
      setError(reason instanceof Error && reason.message === 'apply_failed_check_files'
        ? 'Apply could not finish. Check the destination for partial changes.'
        : 'The proposal is unavailable or changed. Ask the agent to prepare it again.');
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;
  return (
    <section className="adaptation" aria-label="Adaptation review">
      {result ? (
        <>
          <p role="status">{result.status === 'passed' ? 'Applied and verified' : 'Applied. Validation needs attention.'}</p>
          <ul>{result.files.map((file) => <li key={file}>{file}</li>)}</ul>
          {result.checks.map((check) => <p key={check.command}>{check.command} · {check.status}</p>)}
          {result.previewUrl && <a href={result.previewUrl} target="_blank" rel="noreferrer">Open adapted preview</a>}
        </>
      ) : review ? (
        <>
          <p className="adaptation-label">{review.destination.label} · {review.block.revisionId.slice(7, 15)}</p>
          {review.files.map((file) => (
            <details key={file.path}>
              <summary>{file.operation} {file.path}</summary>
              <Diff before={file.before} after={file.after} />
              <details><summary>Full proposed file</summary><pre>{file.after}</pre></details>
            </details>
          ))}
          {review.collisions.map((item) => <p key={item}>Collision or replacement · {item}</p>)}
          {review.dependencies.add.map((item) => <p key={item.name}>Dependency · {item.name} {item.range}</p>)}
          {[...review.warnings, ...review.residuals, ...review.dependencies.conflicts].map((item, index) => <p key={index}>{item}</p>)}
          {review.checks.length > 0 && <p>After apply · {review.checks.join(', ')}</p>}
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void act('cancel')}>Cancel review</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void act('apply')}>Approve and apply</button>
          </div>
        </>
      ) : (
        <button type="button" disabled={busy || !!error} onClick={() => void act('review')}>Preview adaptation</button>
      )}
      {error && <p role="alert" className="tool-error">{error}</p>}
    </section>
  );
}
