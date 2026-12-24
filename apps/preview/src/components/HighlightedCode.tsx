import { Fragment, memo } from 'react';

// Ported from Arkitect UI's highlighted-code.tsx. The colouring is approximate and works one line at a time.
const TOKENS =
  /(\/\/.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b(?:import|from|export|function|return|const|let|type|interface|if|else|true|false|undefined|null)\b|<\/?[A-Z][\w.]*|[a-zA-Z_$][\w$-]*(?==))/g;
const KEYWORD = /^(?:import|from|export|function|return|const|let|type|interface|if|else|true|false|undefined|null)$/;

/** Undefined leaves the text in the code area's own colour. */
function tokenClass(token: string): string | undefined {
  if (token.startsWith('//')) return 'code-comment';
  if (/^["'`]/.test(token)) return 'code-strong';
  if (/^<\/?[A-Z]/.test(token)) return 'code-tag';
  if (KEYWORD.test(token)) return 'code-keyword';
  if (/^[a-zA-Z_$][\w$-]*$/.test(token)) return 'code-strong';
  return undefined;
}

/** Spans stay inline and every line break stays text, so the element's text always equals `code`. */
export const HighlightedCode = memo(function HighlightedCode({ code }: { code: string }) {
  return code.split('\n').map((line, lineIndex) => (
    <Fragment key={lineIndex}>
      {lineIndex > 0 ? '\n' : null}
      {line.split(TOKENS).filter(Boolean).map((part, partIndex) => {
        const className = tokenClass(part);
        return className ? <span key={partIndex} className={className}>{part}</span> : part;
      })}
    </Fragment>
  ));
});
