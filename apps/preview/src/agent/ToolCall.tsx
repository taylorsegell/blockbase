import type { AgentToolActivity } from '@blockbase/mcp/agent-host';

const toolLabels = {
  search_components: 'Search catalog',
  get_component: 'Inspect component',
  get_component_package: 'Read component source',
  unsupported: 'Unsupported tool',
  inspect_project: 'Inspect destination',
  prepare_adaptation: 'Prepare adaptation',
  propose_component_edit: 'Propose component edit',
};

function PreviewLink({ catalogOrigin, component }: {
  catalogOrigin: string;
  component: { componentId: string; displayName: string; revisionId: string };
}) {
  return (
    <a
      href={`${catalogOrigin}/#block/${encodeURIComponent(component.componentId)}`}
      target="_parent"
      title={`Open the current preview for ${component.displayName}`}
    >
      {component.displayName}
    </a>
  );
}

function revisionLabel(revision: string) {
  return revision.slice('sha256:'.length, 'sha256:'.length + 8);
}

type Marker = (componentId: string, revisionId: string) => string | undefined;

function ReferenceMarker({ marker, component }: { marker?: Marker; component: { componentId: string; revisionId: string } }) {
  const label = marker?.(component.componentId, component.revisionId);
  return label ? <span className="reference-marker">{label}</span> : null;
}

export function ToolCall({ tool, catalogOrigin, marker }: { tool: AgentToolActivity; catalogOrigin: string; marker?: Marker }) {
  const { input, result, status = 'pending' } = tool;
  const label = tool.title ? toolLabels[tool.title] : 'Catalog tool';
  return (
    <li className="tool-call" aria-label={label}>
      <div className="tool-header"><strong>{label}</strong><span className="tool-status">{status.replaceAll('_', ' ')}</span></div>
      {input && ('query' in input
        ? <p className="tool-input">Query <span>{input.query}</span></p>
        : <p className="tool-input">ID or alias <span>{input.id}</span>{input.revision && <> · <code title={input.revision}>{revisionLabel(input.revision)}</code></>}</p>)}
      {result?.kind === 'search' && (
        result.total === 0 ? <p>No matches found.</p> : (
          <>
            <p className="tool-status">{result.matches.length < result.total ? `Showing ${result.matches.length} of ${result.total}` : result.total} {result.total === 1 ? 'match' : 'matches'}</p>
            <ul className="tool-matches">
              {result.matches.map((component) => (
                <li key={component.componentId}>
                  <PreviewLink catalogOrigin={catalogOrigin} component={component} />
                  <code title={component.revisionId}>{revisionLabel(component.revisionId)}</code>
                  <ReferenceMarker marker={marker} component={component} />
                </li>
              ))}
            </ul>
          </>
        )
      )}
      {result?.kind === 'component' && (
        <>
          <p><PreviewLink catalogOrigin={catalogOrigin} component={result.match} /> <ReferenceMarker marker={marker} component={result.match} /></p>
          <p className="tool-status">
            {result.framework} · {result.category} · <code title={result.match.revisionId}>{revisionLabel(result.match.revisionId)}</code>
          </p>
          {!result.current && <p className="tool-status">Link opens the current preview.</p>}
        </>
      )}
      {result?.kind === 'error' && <p className="tool-error">{result.message}</p>}
      {result?.kind === 'adaptation' && <p>Proposal ready for review.</p>}
      {result?.kind === 'edit' && <p>Proposed a change to {result.fileCount} {result.fileCount === 1 ? 'file' : 'files'}.</p>}
      {!result && status === 'completed' && tool.title !== 'inspect_project' && <p className="tool-status">Result details unavailable.</p>}
    </li>
  );
}
