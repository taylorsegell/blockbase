import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, X } from 'lucide-react';
import { fetchComponentFiles } from '../library/api';
import type { CatalogEntry, ComponentFiles } from '../library/types';
import { writeClipboard } from './BlockHandoff';
import { HighlightedCode } from './HighlightedCode';

type SourceFile = { key: string; label: string; content: string };

/** The demo has its own key, because a source file may also be called demo.tsx. */
function sourceFiles({ files, demo }: ComponentFiles): SourceFile[] {
  const list = files.map(({ path, content }) => ({ key: `file:${path}`, label: path, content }));
  return demo ? [...list, { key: 'demo', label: `${demo.path} (demo)`, content: demo.content }] : list;
}

const RE_EXPORT = /export\s+(?:type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])(\.{1,2}(?:\/[^'"]*)?)\2\s*;?/g;

/** The path to show first: the entry point, or the main file behind it when it only re-exports siblings. */
function mainPath({ entryPoint, files }: ComponentFiles): string | null {
  const contents = new Map(files.map(({ path, content }) => [path, content]));
  const seen = new Set<string>();
  let current = entryPoint;
  while (current !== null && seen.size < 5) {
    seen.add(current);
    const code = (contents.get(current) ?? '').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    const exports = [...code.matchAll(RE_EXPORT)];
    if (exports.length === 0 || code.replace(RE_EXPORT, '').trim()) break;
    const [, , , specifier] = exports.find(([, names]) => /[{,]\s*default\b/.test(names)) ?? exports[0];
    const parts = current.split('/').slice(0, -1);
    for (const part of specifier.split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const base = parts.join('/');
    const extensions = ['.tsx', '.jsx', '.ts', '.js'];
    const next = [base, ...extensions.map((extension) => base + extension), ...extensions.map((extension) => [...parts, `index${extension}`].join('/'))]
      .find((path) => contents.has(path));
    if (!next || seen.has(next)) break;
    current = next;
  }
  return current;
}

const baseName = (file: SourceFile) => (file.key === 'demo' ? 'demo.tsx' : file.label.split('/').pop() ?? file.label);

function downloadFile(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FileActions({ file }: { file: SourceFile }) {
  const [copy, setCopy] = useState<{ ok: boolean } | null>(null);
  const name = baseName(file);

  useEffect(() => {
    if (!copy) return;
    const timer = window.setTimeout(() => setCopy(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copy]);

  const CopyIcon = !copy ? Copy : copy.ok ? Check : X;
  return (
    <div className="source-actions">
      <span role="status" className="source-status">
        {!copy ? '' : copy.ok ? `Copied ${name}` : "Couldn't copy the file."}
      </span>
      <button
        type="button"
        aria-label="Copy file"
        title="Copy file"
        className="showcase-button showcase-icon-button"
        onClick={() => void writeClipboard(file.content).then((ok) => setCopy({ ok }))}
      >
        <CopyIcon aria-hidden="true" className="size-4" />
      </button>
      <button
        type="button"
        aria-label="Download file"
        title="Download file"
        className="showcase-button showcase-icon-button"
        onClick={() => downloadFile(name, file.content)}
      >
        <Download aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

type SourcePanelProps = {
  entry: CatalogEntry;
  /** The file picked earlier on this page, or null before any pick. */
  selected: string | null;
  onSelect: (key: string) => void;
};

/** The component's source, read-only. Mounted only while the code side shows, so each flip reads the current files. */
export function SourcePanel({ entry: { componentId, revisionId, hasDemo }, selected, onSelect }: SourcePanelProps) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ request: string; files: ComponentFiles | null } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const request = `${componentId}:${revisionId}:${hasDemo}:${attempt}`;

  useEffect(() => {
    let current = true;
    fetchComponentFiles(componentId).then(
      (files) => { if (current) setResult({ request, files }); },
      () => { if (current) setResult({ request, files: null }); },
    );
    return () => { current = false; };
  }, [componentId, request]);

  // A result for an older request counts as loading, so old code can never be read or copied.
  const loaded = result?.request === request ? result : null;
  const files = loaded?.files ? sourceFiles(loaded.files) : [];
  const firstPath = loaded?.files ? mainPath(loaded.files) : null;
  const file = files.find(({ key }) => key === selected)
    ?? files.find(({ key }) => key === `file:${firstPath}`)
    ?? files[0];

  return (
    <section ref={panel} tabIndex={-1} aria-label="Component code" className="source-panel">
      {!loaded ? (
        <p role="status" className="source-message">Loading code</p>
      ) : !loaded.files ? (
        <div className="source-message">
          <p role="alert">Couldn't load the code.</p>
          <button
            type="button"
            className="showcase-button"
            onClick={() => {
              // The button goes away, so keep keyboard focus inside the panel.
              panel.current?.focus();
              setAttempt((value) => value + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : !file ? (
        <p className="source-message">This component has no source files.</p>
      ) : (
        <>
          <div className="source-head">
            <span className="source-name" title={file.label}>{file.label}</span>
            <FileActions key={file.key} file={file} />
          </div>
          {files.length > 1 ? (
            <div role="group" aria-label="Component files" className="source-files">
              {files.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === file.key}
                  className="source-file"
                  onClick={() => onSelect(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          <pre key={file.key} tabIndex={0} role="region" aria-label="Source code" className="source-code">
            <HighlightedCode code={file.content} />
          </pre>
        </>
      )}
    </section>
  );
}
