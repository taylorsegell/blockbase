import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Centers a block, unless the block has no width of its own. Fill-the-container blocks
 * (chat shells, app frames) lay out with absolute children and `height: 100%`, so in a
 * centering flex row they collapse to 0px wide. Those get the full frame width instead.
 */
export function PreviewFrame({ blockKey, children }: { blockKey: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [bleed, setBleed] = useState(false);

  useEffect(() => {
    setBleed(false);
    const frame = ref.current;
    if (!frame) return;
    const check = () => {
      const root = frame.firstElementChild;
      if (!root) return;
      const { width, height } = root.getBoundingClientRect();
      // Sticky per block: once bled, the root is 100% wide and the check would undo itself.
      if (width < 1 && height > 0) setBleed(true);
    };
    const resize = new ResizeObserver(check);
    const mutation = new MutationObserver(() => {
      resize.disconnect();
      if (frame.firstElementChild) resize.observe(frame.firstElementChild);
      check();
    });
    mutation.observe(frame, { childList: true });
    if (frame.firstElementChild) resize.observe(frame.firstElementChild);
    check();
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [blockKey]);

  return (
    <div ref={ref} className={bleed ? 'preview-frame preview-frame-bleed' : 'preview-frame'}>
      {children}
    </div>
  );
}
