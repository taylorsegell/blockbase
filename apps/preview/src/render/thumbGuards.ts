// Guards and readiness detection for a block rendered inside a hover preview
// frame (`/?frame=<id>&mode=thumb`). Used only by BlockFrame in thumb mode.

let installed = false;

type AudioContextCtor = typeof AudioContext;

function guardAudioContext(Base: AudioContextCtor): AudioContextCtor {
  return class GuardedAudioContext extends Base {
    constructor(...args: ConstructorParameters<AudioContextCtor>) {
      super(...args);
      void super.suspend().catch(() => undefined);
    }

    override resume(): Promise<void> {
      return Promise.resolve();
    }
  };
}

/**
 * Stop block code in a hover frame from taking focus or making sound: focus()
 * becomes a no-op, focus that still lands is blurred, media is muted before it
 * plays, and audio contexts stay suspended. Idempotent.
 */
export function installThumbGuards(): void {
  if (installed) return;
  installed = true;

  const noFocus = function focus() {};
  HTMLElement.prototype.focus = noFocus;
  SVGElement.prototype.focus = noFocus;
  document.addEventListener(
    'focusin',
    (event) => {
      const node = event.target;
      if (node instanceof HTMLElement || node instanceof SVGElement) node.blur();
    },
    true,
  );

  const originalPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function play(this: HTMLMediaElement) {
    this.muted = true;
    return originalPlay.call(this);
  };
  document.addEventListener(
    'play',
    (event) => {
      if (event.target instanceof HTMLMediaElement) event.target.muted = true;
    },
    true,
  );

  const win = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  if (win.AudioContext) win.AudioContext = guardAudioContext(win.AudioContext);
  if (win.webkitAudioContext) win.webkitAudioContext = guardAudioContext(win.webkitAudioContext);
}

type Verdict = 'loading' | 'failed' | 'ready';

/** What the first element child of `.preview-frame` says about the block. */
function judge(frame: Element | null): Verdict {
  const first = frame?.firstElementChild;
  if (!first) return 'loading';
  const text = (first.textContent ?? '').trim();
  if (first.getAttribute('role') === 'alert' && text.startsWith('This block failed to render')) return 'failed';
  if (first.tagName === 'P' && text.startsWith('Loading block')) return 'loading';
  return 'ready';
}

/**
 * Watch `.preview-frame` under `root` and post `failed` (GenericBlock's Failure)
 * or `ready` (the block itself, after two animation frames). Posts at most once.
 * Returns a disconnect function.
 */
export function watchThumbState(root: ParentNode, post: (state: 'ready' | 'failed') => void): () => void {
  let done = false;
  let waiting = false;
  let rafs: number[] = [];

  const finish = (state: 'ready' | 'failed') => {
    if (done) return;
    done = true;
    observer.disconnect();
    post(state);
  };

  const check = () => {
    if (done) return;
    const frame = root.querySelector('.preview-frame');
    const verdict = judge(frame);
    if (verdict === 'failed') {
      finish('failed');
    } else if (verdict === 'ready' && !waiting) {
      waiting = true;
      rafs.push(
        requestAnimationFrame(() => {
          rafs.push(
            requestAnimationFrame(() => {
              waiting = false;
              const again = judge(root.querySelector('.preview-frame'));
              if (again === 'ready') finish('ready');
              else if (again === 'failed') finish('failed');
            }),
          );
        }),
      );
    }
  };

  const observer = new MutationObserver(check);
  observer.observe(root.querySelector('.preview-frame') ?? root, { childList: true, subtree: true });
  check();

  return () => {
    done = true;
    observer.disconnect();
    for (const id of rafs) cancelAnimationFrame(id);
    rafs = [];
  };
}
