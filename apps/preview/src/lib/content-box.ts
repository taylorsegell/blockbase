import type { ContentBox } from './hover-preview';

/** Elements that draw something themselves, whatever their background. */
const DRAWN = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'IFRAME', 'OBJECT', 'INPUT', 'TEXTAREA', 'SELECT', 'PROGRESS', 'METER']);
/** Past this many elements a block is not a small one; skip the measurement. */
const MAX_ELEMENTS = 4000;
const SETTLE_MIN_MS = 900;
const SETTLE_MAX_MS = 3000;

type Edges = { left: number; top: number; right: number; bottom: number };

const TRANSPARENT = /^(transparent|rgba\(.*,\s*0\)|.*\/\s*0\))$/;

function intersect(a: Edges, b: Edges): Edges {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

/**
 * The box around what a preview document actually shows: text, drawn elements and painted
 * surfaces, clipped to its viewport. Layout wrappers and plain full-viewport backgrounds do not
 * count. Null when nothing is visible, or the document cannot be read.
 */
export function measureContentBox(frame: HTMLIFrameElement | null): ContentBox | null {
  try {
    const doc = frame?.contentDocument;
    const win = doc?.defaultView;
    const root = doc?.querySelector('.preview-frame');
    if (!doc || !win || !root) return null;

    const viewport: Edges = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
    const pageColor = win.getComputedStyle(doc.body).backgroundColor;
    const range = doc.createRange();
    let union: Edges | null = null;
    let visited = 0;

    const add = (rect: Edges, clip: Edges) => {
      const seen = intersect(rect, clip);
      if (seen.right - seen.left < 1 || seen.bottom - seen.top < 1) return;
      union = union
        ? {
            left: Math.min(union.left, seen.left),
            top: Math.min(union.top, seen.top),
            right: Math.max(union.right, seen.right),
            bottom: Math.max(union.bottom, seen.bottom),
          }
        : seen;
    };

    const visit = (element: Element, outerClip: Edges): boolean => {
      if (++visited > MAX_ELEMENTS) return false;
      const style = win.getComputedStyle(element);
      if (style.display === 'none' || Number(style.opacity) < 0.05) return true;
      const rect = element.getBoundingClientRect();
      const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible';
      // Screen-reader-only text: a 1px clipped box.
      if (clips && rect.width <= 1 && rect.height <= 1) return true;
      const own = style.position === 'fixed' ? viewport : outerClip;
      const shown = style.visibility === 'visible';

      if (DRAWN.has(element.tagName.toUpperCase())) {
        if (shown) add(rect, own);
        return true;
      }
      if (shown && paints(style, pageColor, rect, viewport)) add(rect, own);

      const clip = clips ? intersect(own, rect) : own;
      for (const node of element.childNodes) {
        if (node.nodeType === 3) {
          if (!shown || !node.nodeValue?.trim()) continue;
          range.selectNodeContents(node);
          add(range.getBoundingClientRect(), clip);
        } else if (node.nodeType === 1 && !visit(node as Element, clip)) {
          return false;
        }
      }
      return true;
    };

    for (const child of root.children) if (!visit(child, viewport)) return null;
    if (!union) return null;
    const { left, top, right, bottom } = union as Edges;
    return { x: left, y: top, width: right - left, height: bottom - top };
  } catch {
    return null;
  }
}

/** Whether an element's own box is visible: a border, a shadow, an image or a fill of its own. */
function paints(style: CSSStyleDeclaration, pageColor: string, rect: DOMRect, viewport: Edges): boolean {
  if (style.backgroundImage !== 'none') return true;
  const fillsViewport = rect.width >= viewport.right * 0.95 && rect.height >= viewport.bottom * 0.95;
  if (fillsViewport) return false;
  if (!TRANSPARENT.test(style.backgroundColor) && style.backgroundColor !== pageColor) return true;
  if (style.boxShadow !== 'none') return true;
  return (['Top', 'Right', 'Bottom', 'Left'] as const).some(
    (side) => parseFloat(style[`border${side}Width`]) > 0 && !TRANSPARENT.test(style[`border${side}Color`]),
  );
}

/** Calls `done` once, after fonts, images and entrance motion have settled. Returns a cancel function. */
export function onceSettled(frame: HTMLIFrameElement | null, done: () => void): () => void {
  let cancelled = false;
  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  const assets = async () => {
    const doc = frame?.contentDocument;
    if (!doc) return;
    const images = [...doc.images].filter((image) => !image.complete);
    await Promise.all([
      doc.fonts.ready,
      ...images.map((image) => new Promise<void>((resolve) => {
        image.addEventListener('load', () => resolve(), { once: true });
        image.addEventListener('error', () => resolve(), { once: true });
      })),
    ]);
  };
  void Promise.race([
    Promise.all([wait(SETTLE_MIN_MS), assets().catch(() => undefined)]),
    wait(SETTLE_MAX_MS),
  ]).then(() => {
    if (!cancelled) done();
  });
  return () => {
    cancelled = true;
  };
}
