/**
 * Copy with a fallback. The panel runs in a cross-origin iframe without `clipboard-write`, so the async
 * clipboard usually rejects there. Erasable TypeScript with injected effects, so Node tests need no DOM.
 */
export type CopyEffects = {
  /** `navigator.clipboard.writeText`, when present. */
  clipboard?: (text: string) => Promise<void>;
  /** Selects the text in a textarea and runs `document.execCommand('copy')`; true when it copied. */
  execCopy: (text: string) => boolean;
  /** Leaves the text selected so the user can press Cmd or Ctrl+C. */
  selectForManualCopy: (text: string) => void;
};

export type CopyOutcome = 'copied' | 'manual';
/** A clipboard call that never settles must not block the fallbacks. */
export const CLIPBOARD_TIMEOUT_MS = 1000;

/** Never rejects: every failure ends in the manual-copy outcome with the text selected. */
export async function copyText(text: string, effects: CopyEffects, timeoutMs = CLIPBOARD_TIMEOUT_MS): Promise<CopyOutcome> {
  try {
    if (effects.clipboard) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('clipboard_timeout')), timeoutMs); });
      try {
        await Promise.race([effects.clipboard(text), timeout]);
      } finally {
        clearTimeout(timer);
      }
      return 'copied';
    }
  } catch {
    // Falls through to the selection fallback.
  }
  try {
    if (effects.execCopy(text)) return 'copied';
  } catch {
    // Falls through to the manual hint.
  }
  try {
    effects.selectForManualCopy(text);
  } catch {
    // Nothing more can be done; the hint still tells the user what to do.
  }
  return 'manual';
}
