/**
 * Camera plan for the destination picker (report 182a).
 *
 * The map may only use the part of the canvas that the HUD panels leave free. This module
 * turns the actor square + the candidate squares into a zoom and a camera centre that keep
 * all framed candidates (squares and their numbered pins) inside that free box.
 *
 * Pure and DOM-free so the fit can be unit-tested at phone and PC sizes.
 */

export interface MoveFrameBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MoveFramePoint {
  id: string;
  /** World offset from the actor square (wrap-adjusted). */
  dx: number;
  dy: number;
  /** Path length in squares; nearer squares are framed first. */
  steps: number;
  /** Tray order; breaks ties and is stable. */
  rank: number;
}

export interface MoveFrameViewport {
  w: number;
  h: number;
}

export interface MoveFrameInput {
  points: readonly MoveFramePoint[];
  free: MoveFrameBox;
  viewport: MoveFrameViewport;
  /** Absolute zoom bounds; the plan never leaves this band. */
  floor: number;
  cap: number;
  /**
   * Candidates that must stay on the map when possible (the pick / the recommendation).
   * If they cannot join the normal frame, the view may pull back to `wideFloor` for them.
   */
  primary?: readonly string[];
  /** Lower bound used only to keep the primary candidates on screen. */
  wideFloor?: number;
  /** Room above a square for its numbered pin (CSS px). */
  pinTop?: number;
  /** Room around a square for its ring (CSS px). */
  ring?: number;
  /** Room below a square for its label (CSS px). */
  padBottom?: number;
  /** Smallest world span used by the fit, so a lone close square does not over-zoom. */
  minSpan?: number;
}

export interface MoveFramePlan {
  zoom: number;
  /** Camera centre offset from the actor square (world units). */
  centerDx: number;
  centerDy: number;
  /** Candidate ids that fit in the free box, nearest first. */
  kept: string[];
  /** Candidate ids that could not fit at the floor zoom. */
  dropped: string[];
  /** Screen point of the actor square at the planned camera (CSS px in the viewport). */
  actorScreen: { x: number; y: number };
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function boundsOf(points: readonly MoveFramePoint[]): Bounds {
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const point of points) {
    minX = Math.min(minX, point.dx);
    maxX = Math.max(maxX, point.dx);
    minY = Math.min(minY, point.dy);
    maxY = Math.max(maxY, point.dy);
  }
  return { minX, maxX, minY, maxY };
}

/** Nearest first: path length, then tray order, then id so the plan is deterministic. */
export function compareMoveFramePoints(a: MoveFramePoint, b: MoveFramePoint): number {
  if (a.steps !== b.steps) return a.steps - b.steps;
  if (a.rank !== b.rank) return a.rank - b.rank;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function planCandidateFrame(input: MoveFrameInput): MoveFramePlan {
  const { free, viewport } = input;
  const pinTop = input.pinTop ?? 54;
  const ring = input.ring ?? 24;
  const padBottom = input.padBottom ?? 26;
  const minSpan = input.minSpan ?? 90;
  const side = Math.min(36, Math.max(16, free.w * 0.05));
  const usableX = free.x + side;
  const usableY = free.y + pinTop;
  const usableW = Math.max(40, free.w - side * 2);
  const usableH = Math.max(40, free.h - pinTop - padBottom);

  const fitW = Math.max(20, usableW - ring * 2);
  const fitH = Math.max(20, usableH - ring * 2);
  const fitAt = (list: readonly MoveFramePoint[]): number => {
    const b = boundsOf(list);
    const spanX = Math.max(minSpan, b.maxX - b.minX);
    const spanY = Math.max(minSpan, b.maxY - b.minY);
    return Math.min(fitW / spanX, fitH / spanY);
  };

  const sorted = [...input.points].sort(compareMoveFramePoints);
  const selectAt = (floor: number): MoveFramePoint[] => {
    if (sorted.length > 0 && fitAt(sorted) >= floor) return sorted;
    // Too far apart to show everything at a readable zoom: keep the actor and the nearest
    // candidates that still fit, and let the rest render as numbered edge badges. A candidate
    // that cannot fit even alone at the floor is dropped rather than pulling the view off it.
    const next: MoveFramePoint[] = [];
    for (const point of sorted) {
      if (fitAt([point]) < floor) continue;
      if (next.length > 0 && fitAt([...next, point]) < floor) continue;
      next.push(point);
    }
    return next;
  };

  let kept = selectAt(input.floor);
  let floorUsed = input.floor;
  const primary = (input.primary ?? [])
    .map((id) => sorted.find((point) => point.id === id))
    .filter((point): point is MoveFramePoint => point !== undefined);
  if (primary.length > 0 && !primary.every((point) => kept.includes(point))) {
    // The pick / recommendation would fall off the readable frame. The pick is the one the
    // player is confirming, so it must stay on the map even if the view has to pull back to
    // the camera floor; everything else (including the recommendation) may become an edge
    // badge. Add back any candidate that still fits at the wider bound.
    const wideFloor = Math.min(input.floor, input.wideFloor ?? input.floor);
    const must = primary[0];
    if (must && fitAt([must]) >= wideFloor) {
      kept = [must];
      floorUsed = wideFloor;
      for (const point of sorted) {
        if (point.id === must.id) continue;
        if (fitAt([...kept, point]) < wideFloor) continue;
        kept.push(point);
      }
    }
  }

  const zoom = kept.length === 0
    ? Math.min(input.cap, floorUsed)
    : Math.min(input.cap, Math.max(floorUsed, fitAt(kept)));
  const b = boundsOf(kept);
  const centerDxWorld = (b.minX + b.maxX) / 2;
  const centerDyWorld = (b.minY + b.maxY) / 2;
  const targetX = usableX + usableW / 2;
  const targetY = usableY + usableH / 2;
  const centerDx = centerDxWorld - (targetX - viewport.w / 2) / zoom;
  const centerDy = centerDyWorld - (targetY - viewport.h / 2) / zoom;
  const keptSet = new Set(kept.map((point) => point.id));
  return {
    zoom,
    centerDx,
    centerDy,
    kept: kept.map((point) => point.id),
    dropped: sorted.filter((point) => !keptSet.has(point.id)).map((point) => point.id),
    actorScreen: {
      x: viewport.w / 2 - centerDx * zoom,
      y: viewport.h / 2 - centerDy * zoom,
    },
  };
}


/**
 * Candidate ids the tray numbers on the map. The number is always the candidate's index in
 * the unfiltered list + 1, so filtering the tray never renumbers its cards. When a filter is
 * active, the filtered candidates become the numbered set (the map pins then match exactly
 * the cards the player can see); otherwise the first `limit` candidates are numbered and the
 * rest stay quiet dots.
 */
export function selectMoveFocusIds(
  options: readonly { nodeId: string }[],
  listed: readonly string[] | null,
  selected: string | null,
  recommended: string | null,
  limit = 10,
): Set<string> | null {
  if (!listed && options.length <= limit) return null;
  const listedSet = listed ? new Set(listed) : null;
  const pool = listedSet ? options.filter((option) => listedSet.has(option.nodeId)) : options;
  const focus = new Set<string>();
  for (const option of pool.slice(0, limit)) focus.add(option.nodeId);
  if (selected) focus.add(selected);
  if (recommended) focus.add(recommended);
  return focus;
}
