import { useEffect, useState } from 'react';
import { Check, ClipboardCopy, Copy, X } from 'lucide-react';
import { handoffText, type HandoffTarget } from '@blockbase/contracts';
import { sendHandoffToHost } from '../lib/hostHandoff';

export type BlockHandoffTarget = HandoffTarget;

type BlockHandoffProps = {
  block: BlockHandoffTarget;
  compact?: boolean;
};

/** Plain http pages are not secure contexts, so fall back to execCommand, which must run inside the click. */
function copyWithTextarea(text: string): boolean {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.position = 'fixed';
  textarea.style.top = '-1000px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  previous?.focus();
  return ok;
}

export function writeClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => copyWithTextarea(text),
    );
  }
  return Promise.resolve(copyWithTextarea(text));
}

export function copyHandoff(text: string, hostComponentId?: string): Promise<boolean> {
  if (hostComponentId && sendHandoffToHost(hostComponentId)) return Promise.resolve(true);
  return writeClipboard(text);
}

export function CopyButton({
  label,
  copiedLabel,
  text,
  compact,
  icon,
  hostComponentId,
  className,
}: {
  label: string;
  copiedLabel: string;
  text: string;
  compact?: boolean;
  icon: 'id' | 'prompt';
  /** When set, ask the hosting editor to copy the handoff first; fall back to the clipboard. */
  hostComponentId?: string;
  /** Replaces the default look. */
  className?: string;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copied = status === 'copied';
  const failed = status === 'failed';

  useEffect(() => {
    if (status === 'idle') return;
    const timer = window.setTimeout(() => setStatus('idle'), 1600);
    return () => window.clearTimeout(timer);
  }, [status]);

  const shownLabel = failed ? 'Copy failed' : copied ? copiedLabel : label;
  const ButtonIcon = failed ? X : copied ? Check : icon === 'id' ? Copy : ClipboardCopy;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          void copyHandoff(text, hostComponentId).then((ok) => setStatus(ok ? 'copied' : 'failed'));
        }}
        aria-label={label}
        title={shownLabel}
        className={className ?? [
          'inline-flex shrink-0 items-center justify-center rounded-md border transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          compact ? 'size-7 text-muted-foreground hover:bg-accent' : 'h-8 gap-1.5 whitespace-nowrap px-2.5 text-xs font-medium hover:bg-foreground/10',
          !compact && (icon === 'id' ? 'text-muted-foreground' : 'bg-foreground/5 text-foreground'),
        ].filter(Boolean).join(' ')}
      >
        <ButtonIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {compact ? null : (
          <span aria-hidden="true" className="grid text-left">
            <span className="invisible col-start-1 row-start-1">{label}</span>
            <span className="col-start-1 row-start-1">{failed ? 'Failed' : copied ? 'Copied' : label}</span>
          </span>
        )}
      </button>
      <span role="status" className="sr-only">{status === 'idle' ? '' : shownLabel}</span>
    </>
  );
}

export function BlockHandoff({ block, compact = false }: BlockHandoffProps) {
  const id = block.componentId;
  const prompt = handoffText(block);

  return (
    <div className={compact ? 'block-handoff-compact flex items-center gap-1.5' : 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2'}>
      {compact ? null : (
        <code title={id} className="min-w-0 max-w-full truncate font-mono text-xs text-muted-foreground">
          {id}
        </code>
      )}
      <div className={compact ? 'flex items-center gap-1.5' : 'flex flex-wrap items-center gap-2'}>
        <CopyButton
          compact={compact}
          icon="id"
          label="Copy ID"
          copiedLabel="Copied ID"
          text={id}
        />
        <CopyButton
          compact={compact}
          icon="prompt"
          label="Copy commands"
          copiedLabel="Copied commands"
          text={prompt}
          hostComponentId={id}
        />
      </div>
    </div>
  );
}
