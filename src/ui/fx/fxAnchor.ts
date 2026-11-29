/**
 * Anchor and geometry helpers shared by every effect.
 *
 * The board lives on a canvas; `MapView.screenPositionOf*` returns canvas-relative CSS px,
 * so the game screen supplies those points through {@link createFxAnchors}, which translates
 * them to viewport px. DOM anchors (a property row in the purchase sheet) are resolved here
 * instead, because every slice needs the same clamping/overlap rules.
 */

import type { FxAnchorSource, FxPoint, FxRect } from './fxTypes';

/** The slice of `MapView` anchors need. Kept structural so tests need no renderer. */
export interface FxMapLike {
  screenPositionOf(playerId: number): { x: number; y: number } | null;
  screenPositionOfNode(nodeId: string): { x: number; y: number; visible?: boolean } | null;
}

export interface FxAnchorOptions {
  map: () => FxMapLike | null;
  canvas: () => HTMLCanvasElement | null;
  shake?: (strength: number) => void;
}

export function rectOf(el: Element | null | undefined): FxRect | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
}

export function viewportRect(): FxRect {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const height = typeof window !== 'undefined' ? window.innerHeight : 0;
  return { left: 0, top: 0, right: width, bottom: height, width, height };
}

interface SafeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Reading the resolved env() insets costs a style recalc; one read per layout change is enough. */
let cachedInsets: SafeInsets | null = null;

function safeInset(): SafeInsets {
  if (typeof document === 'undefined') return { top: 0, bottom: 0, left: 0, right: 0 };
  if (cachedInsets) return cachedInsets;
  const css = getComputedStyle(document.documentElement);
  const read = (name: string): number => {
    const value = Number.parseFloat(css.getPropertyValue(name));
    return Number.isFinite(value) ? value : 0;
  };
  cachedInsets = {
    top: read('--safe-top'),
    bottom: read('--safe-bottom'),
    left: read('--safe-left'),
    right: read('--safe-right'),
  };
  window.addEventListener('resize', () => { cachedInsets = null; }, { passive: true });
  window.addEventListener('orientationchange', () => { cachedInsets = null; }, { passive: true });
  return cachedInsets;
}

/** Viewport minus the notch/home-indicator insets, with a small breathing margin. */
export function safeViewportRect(margin = 8): FxRect {
  const viewport = viewportRect();
  const inset = safeInset();
  const left = inset.left + margin;
  const top = inset.top + margin;
  const right = viewport.right - inset.right - margin;
  const bottom = viewport.bottom - inset.bottom - margin;
  return { left, top, right, bottom, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/** The message window's box while it is actually painted; effects must not cover it. */
export function messageRect(): FxRect | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector<HTMLElement>('.msgwin');
  if (!el || el.hidden) return null;
  return visibleRectOf(el);
}

export function visibleRectOf(el: Element | null | undefined): FxRect | null {
  if (!el || !(el instanceof HTMLElement) || el.hidden) return null;
  // One rect read: `display:none` yields a zero box, and the cue path must stay under 4 ms.
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
}

export function overlapsRect(a: FxRect, b: FxRect, pad = 0): boolean {
  return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
}

export function inflateRect(rect: FxRect, pad: number): FxRect {
  return {
    left: rect.left - pad,
    top: rect.top - pad,
    right: rect.right + pad,
    bottom: rect.bottom + pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };
}

export function clampPointTo(point: FxPoint, bounds: FxRect, margin = 0): FxPoint {
  return {
    x: Math.min(Math.max(point.x, bounds.left + margin), bounds.right - margin),
    y: Math.min(Math.max(point.y, bounds.top + margin), bounds.bottom - margin),
  };
}

/** Shifts `rect` down so it no longer overlaps `blocker`; returns the same rect when clear. */
export function moveOutOf(rect: FxRect, blocker: FxRect | null, gap = 6): FxRect {
  if (!blocker || !overlapsRect(rect, blocker, gap)) return rect;
  const shift = blocker.bottom + gap - rect.top;
  return { ...rect, top: rect.top + shift, bottom: rect.bottom + shift };
}

/** ID selector-safe lookup for a property's buy button / row, without asking citySheet to change. */
export function propertyRowFor(propertyId: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(propertyId)
    : propertyId.replace(/["\\]/g, '\\$&');
  const button = document.querySelector<HTMLElement>(`[data-property-id="${escaped}"]`);
  const row = button?.closest<HTMLElement>('.property-row');
  if (row) return row;
  // After the sheet has re-rendered, the button is gone but the freshly bought row is marked.
  return document.querySelector<HTMLElement>('.property-row.just-bought');
}

/** The largest visible `.modal-panel`; purchase effects fall back to its top edge. */
export function modalPanelRect(): FxRect | null {
  if (typeof document === 'undefined') return null;
  let best: FxRect | null = null;
  for (const panel of document.querySelectorAll<HTMLElement>('.modal-panel')) {
    const rect = visibleRectOf(panel);
    if (!rect) continue;
    if (!best || rect.width * rect.height > best.width * best.height) best = rect;
  }
  return best;
}

/** Card / badge box centred on a point, kept inside `bounds`. */
export function boxAround(point: FxPoint, width: number, height: number, bounds: FxRect): FxRect {
  const halfW = width / 2;
  const halfH = height / 2;
  const left = Math.min(Math.max(point.x - halfW, bounds.left), Math.max(bounds.left, bounds.right - width));
  const top = Math.min(Math.max(point.y - halfH, bounds.top), Math.max(bounds.top, bounds.bottom - height));
  return { left, top, right: left + width, bottom: top + height, width, height };
}

/**
 * Builds the anchor source the director hands to cue renderers. The map/canvas are read
 * lazily because the director is constructed before `GameScreen.initMap()` finishes.
 */
export function createFxAnchors(options: FxAnchorOptions): FxAnchorSource {
  const toViewport = (point: { x: number; y: number } | null): FxPoint | null => {
    const canvas = options.canvas();
    if (!canvas || !point) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    return { x: rect.left + point.x, y: rect.top + point.y };
  };

  const onCanvas = (point: FxPoint | null): FxPoint | null => {
    if (!point) return null;
    const rect = options.canvas()?.getBoundingClientRect();
    if (!rect) return null;
    if (point.x < rect.left - 24 || point.x > rect.right + 24) return null;
    if (point.y < rect.top - 24 || point.y > rect.bottom + 24) return null;
    return point;
  };

  return {
    playerPoint(playerId: number): FxPoint | null {
      const map = options.map();
      return map ? onCanvas(toViewport(map.screenPositionOf(playerId))) : null;
    },
    nodePoint(nodeId: string): FxPoint | null {
      const map = options.map();
      if (!map) return null;
      const point = map.screenPositionOfNode(nodeId);
      if (!point || point.visible === false) return null;
      return onCanvas(toViewport(point));
    },
    canvasRect(): FxRect | null {
      return rectOf(options.canvas());
    },
    safeRect(): FxRect {
      return safeViewportRect();
    },
    messageRect,
    shake(strength: number): void {
      options.shake?.(strength);
    },
  };
}