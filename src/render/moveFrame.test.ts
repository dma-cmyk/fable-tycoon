import { describe, expect, it } from 'vitest';
import {
  compareMoveFramePoints,
  planCandidateFrame,
  selectMoveFocusIds,
  type MoveFrameInput,
  type MoveFramePlan,
  type MoveFramePoint,
} from './moveFrame';

const PHONE = { w: 390, h: 844 };
const PHONE_FREE = { x: 6, y: 130, w: 378, h: 477 };
const PC = { w: 1280, h: 800 };
const PC_FREE = { x: 0, y: 80, w: 1280, h: 350 };
const RING = 24;
const PIN_TOP = 54;
const PAD_BOTTOM = 26;

function input(points: MoveFramePoint[], over: Partial<MoveFrameInput> = {}): MoveFrameInput {
  return {
    points,
    free: PHONE_FREE,
    viewport: PHONE,
    floor: 0.9,
    cap: 1.875,
    ring: RING,
    pinTop: PIN_TOP,
    padBottom: PAD_BOTTOM,
    ...over,
  };
}

function screenOf(dx: number, dy: number, plan: { zoom: number; centerDx: number; centerDy: number }, viewport = PHONE) {
  return {
    x: viewport.w / 2 + (dx - plan.centerDx) * plan.zoom,
    y: viewport.h / 2 + (dy - plan.centerDy) * plan.zoom,
  };
}

function expectFramed(
  point: { dx: number; dy: number },
  plan: MoveFramePlan,
  free = PHONE_FREE,
  viewport = PHONE,
) {
  const screen = screenOf(point.dx, point.dy, plan, viewport);
  expect(screen.x).toBeGreaterThanOrEqual(free.x + RING - 0.5);
  expect(screen.x).toBeLessThanOrEqual(free.x + free.w - RING + 0.5);
  // The numbered pin sits above the square; `pinTop` already reserves that band.
  expect(screen.y - PIN_TOP).toBeGreaterThanOrEqual(free.y + RING - 0.5);
  expect(screen.y).toBeLessThanOrEqual(free.y + free.h - PAD_BOTTOM - RING + 0.5);
}

describe('planCandidateFrame', () => {
  it('frames a few nearby candidates at a readable zoom and keeps every ring inside the free box', () => {
    const points: MoveFramePoint[] = [
      { id: 'a', dx: 90, dy: -40, steps: 1, rank: 0 },
      { id: 'b', dx: 160, dy: 70, steps: 2, rank: 1 },
      { id: 'c', dx: -120, dy: 110, steps: 3, rank: 2 },
    ];
    const plan = planCandidateFrame(input(points));
    expect(plan.kept).toHaveLength(3);
    expect(plan.zoom).toBeLessThanOrEqual(1.875 + 1e-9);
    expect(plan.zoom).toBeGreaterThanOrEqual(0.9 - 1e-9);
    for (const point of points) expectFramed(point, plan);
    // The actor square itself stays inside the free box too.
    expectFramed({ dx: 0, dy: 0 }, plan);
  });

  it('pulls back only to the floor for a crowded set and drops the far squares instead of leaving them under the HUD', () => {
    const points: MoveFramePoint[] = Array.from({ length: 40 }, (_, index) => ({
      id: `p${index}`,
      dx: Math.cos(index * 0.7) * (120 + index * 55),
      dy: Math.sin(index * 0.7) * (90 + index * 40),
      steps: index + 1,
      rank: index,
    }));
    const plan = planCandidateFrame(input(points));
    expect(plan.kept.length).toBeLessThan(points.length);
    expect(plan.dropped.length).toBeGreaterThan(0);
    expect(plan.zoom).toBeGreaterThanOrEqual(0.9 - 1e-9);
    expect(plan.zoom).toBeLessThanOrEqual(1.875 + 1e-9);
    const keptPoints = points.filter((point) => plan.kept.includes(point.id));
    for (const point of keptPoints) expectFramed(point, plan);
    expectFramed({ dx: 0, dy: 0 }, plan);
    // The nearest square is never the one dropped for distance.
    expect(plan.kept).toContain('p0');
  });

  it('keeps the actor centred when every candidate is too far for the readable floor', () => {
    const plan = planCandidateFrame(input([{ id: 'far', dx: 6000, dy: 0, steps: 6, rank: 0 }]));
    expect(plan.kept).toEqual([]);
    expect(plan.dropped).toEqual(['far']);
    expect(plan.zoom).toBeCloseTo(0.9, 6);
    const actor = screenOf(0, 0, plan);
    expect(actor.x).toBeCloseTo(PHONE_FREE.x + PHONE_FREE.w / 2, 6);
    expect(actor.y).toBeCloseTo(PHONE_FREE.y + PIN_TOP + (PHONE_FREE.h - PIN_TOP - PAD_BOTTOM) / 2, 6);
  });

  it('keeps the picked square on screen by pulling back only to the wide bound', () => {
    const points: MoveFramePoint[] = [
      { id: 'near', dx: 420, dy: 0, steps: 1, rank: 0 },
      { id: 'opposite', dx: -500, dy: 100, steps: 1, rank: 1 },
    ];
    const plan = planCandidateFrame(input(points, { primary: ['near'], wideFloor: 0.5 }));
    expect(plan.kept).toContain('near');
    expect(plan.kept).not.toContain('opposite');
    expect(plan.zoom).toBeGreaterThanOrEqual(0.5 - 1e-9);
    expectFramed({ dx: 420, dy: 0 }, plan);
  });

  it('keeps the selected square even when the recommendation cannot join it', () => {
    const points: MoveFramePoint[] = [
      { id: 'selected', dx: 4000, dy: 0, steps: 6, rank: 0 },
      { id: 'recommended', dx: -4000, dy: 0, steps: 6, rank: 1 },
    ];
    const plan = planCandidateFrame(input(points, { primary: ['selected', 'recommended'], wideFloor: 0.05 }));
    expect(plan.kept).toContain('selected');
    expect(plan.kept).not.toContain('recommended');
    expect(plan.zoom).toBeGreaterThanOrEqual(0.05 - 1e-9);
    expectFramed({ dx: 4000, dy: 0 }, plan);
  });

  it('does not zoom in past the cap for a lone square next to the actor', () => {
    const plan = planCandidateFrame(input([{ id: 'a', dx: 20, dy: 10, steps: 1, rank: 0 }]));
    expect(plan.kept).toEqual(['a']);
    expect(plan.zoom).toBeCloseTo(1.875, 6);
    expectFramed({ dx: 20, dy: 10 }, plan);
  });

  it('places the candidate bounding box in the centre of the usable free box', () => {
    const points: MoveFramePoint[] = [
      { id: 'a', dx: 100, dy: 50, steps: 2, rank: 0 },
      { id: 'b', dx: -60, dy: -40, steps: 2, rank: 1 },
    ];
    const plan = planCandidateFrame(input(points));
    expect(plan.kept).toHaveLength(2);
    const center = screenOf(20, 5, plan);
    const usableW = PHONE_FREE.w - Math.min(36, Math.max(16, PHONE_FREE.w * 0.05)) * 2;
    const usableH = PHONE_FREE.h - PIN_TOP - PAD_BOTTOM;
    expect(center.x).toBeCloseTo(PHONE_FREE.x + (PHONE_FREE.w - usableW) / 2 + usableW / 2, 6);
    expect(center.y).toBeCloseTo(PHONE_FREE.y + PIN_TOP + usableH / 2, 6);
  });

  it('fits all candidates on a wide PC board without over-zooming', () => {
    const points: MoveFramePoint[] = Array.from({ length: 12 }, (_, index) => ({
      id: `p${index}`,
      dx: (index % 4) * 180 - 270,
      dy: Math.floor(index / 4) * 80 - 80,
      steps: index + 1,
      rank: index,
    }));
    const plan = planCandidateFrame(input(points, { free: PC_FREE, viewport: PC, floor: 0.9, cap: 1.875 }));
    expect(plan.kept).toHaveLength(points.length);
    for (const point of points) expectFramed(point, plan, PC_FREE, PC);
  });

  it('orders nearest-first deterministically', () => {
    const a: MoveFramePoint = { id: 'b', dx: 10, dy: 0, steps: 2, rank: 0 };
    const b: MoveFramePoint = { id: 'a', dx: 10, dy: 0, steps: 2, rank: 0 };
    const c: MoveFramePoint = { id: 'c', dx: 10, dy: 0, steps: 1, rank: 9 };
    expect([a, b, c].sort(compareMoveFramePoints).map((point) => point.id)).toEqual(['c', 'a', 'b']);
  });
});


describe('selectMoveFocusIds', () => {
  const options = Array.from({ length: 14 }, (_, index) => ({ nodeId: `n${index + 1}` }));

  it('numbers the first ten candidates when there is no filter', () => {
    const focus = selectMoveFocusIds(options, null, null, null, 10);
    expect(focus).not.toBeNull();
    expect([...focus!]).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10']);
  });

  it('keeps every candidate when the set is small enough', () => {
    expect(selectMoveFocusIds(options.slice(0, 8), null, null, null, 10)).toBeNull();
  });

  it('uses the filtered candidates, keeping their original order and numbers', () => {
    const focus = selectMoveFocusIds(options, ['n6', 'n2', 'n9', 'n12'], 'n12', 'n6', 10);
    expect([...focus!]).toEqual(['n2', 'n6', 'n9', 'n12']);
  });

  it('caps a large filtered set and still adds the pick and recommendation', () => {
    const listed = options.map((option) => option.nodeId);
    const focus = selectMoveFocusIds(options, listed, 'n13', 'n14', 4);
    expect([...focus!]).toEqual(['n1', 'n2', 'n3', 'n4', 'n13', 'n14']);
  });

  it('returns a focus set even when a filter leaves fewer candidates than the limit', () => {
    const focus = selectMoveFocusIds(options, ['n3'], null, null, 10);
    expect([...focus!]).toEqual(['n3']);
  });
});
