// Sea and sky decorations for the world map: engraved ships, gulls, puffy clouds, a
// compass rose and a sea-serpent flourish.
//
// Placement is deterministic from the world grid, so the same patch of ocean always gets
// the same ship and QA screenshots are stable.  Spots are built once and only the handful
// inside the viewport is blitted per frame; each sprite was cut and colour-checked at build
// time, so the frame path is a plain `drawImage` with no filtering or allocation.
//
// They are drawn between the ocean backdrop and the land layer: land, routes, pedestals and
// labels are painted afterwards, so decoration can never cover a station, a route or a name.
// A spot's whole footprint must be open water, which also keeps clouds from being sliced in
// half by a coastline.

import { MAP_H, MAP_W } from '../core/geo';
import type { Camera } from './camera';

export type SeaDecorKind =
  | 'ship' | 'steamer' | 'rowboat' | 'gulls'
  | 'cloud' | 'cloud_small' | 'compass' | 'serpent';

interface Spot {
  x: number;
  y: number;
  kind: SeaDecorKind;
  /** Authored world width; the screen width is clamped so a close-up cannot fill the screen. */
  world: number;
  flip: boolean;
  alpha: number;
}

const GRID = MAP_W / 44; // ~186 world units between candidate cells
const SALT = 'sea-decor-v1';

// `world` is the width at zoom 1; `min`/`max` clamp the screen width. Clouds are kept
// under ~130 px and opaque enough that their cream reads as paper on the sea instead of a
// grey smudge; gulls need ~34 px or their two wing strokes vanish.
const SHAPE: Record<SeaDecorKind, { world: number; min: number; max: number; alpha: number; deep: number }> = {
  ship:     { world: 74, min: 40, max: 92, alpha: 0.95, deep: 44 },
  steamer:  { world: 86, min: 46, max: 104, alpha: 0.95, deep: 48 },
  rowboat:  { world: 46, min: 28, max: 54, alpha: 0.92, deep: 18 },
  gulls:    { world: 78, min: 58, max: 84, alpha: 0.96, deep: 30 },
  cloud:    { world: 104, min: 56, max: 118, alpha: 0.7, deep: 56 },
  cloud_small: { world: 74, min: 44, max: 92, alpha: 0.72, deep: 38 },
  compass:  { world: 96, min: 56, max: 108, alpha: 0.7, deep: 82 },
  serpent:  { world: 104, min: 60, max: 124, alpha: 0.82, deep: 78 },
};

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function unit(key: string): number {
  return (hash(`${SALT}:${key}`) % 10000) / 10000;
}

type LandTest = (x: number, y: number) => boolean;

function wrappedX(x: number): number {
  return ((x % MAP_W) + MAP_W) % MAP_W;
}

/** True when a disc of radius r around (x, y) is entirely sea. */
function openWater(isLand: LandTest, x: number, y: number, r: number): boolean {
  if (isLand(wrappedX(x), y)) return false;
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    if (isLand(wrappedX(x + Math.cos(a) * r), y + Math.sin(a) * r)) return false;
  }
  return true;
}

function pickKind(r: number, nearCoast: boolean): SeaDecorKind {
  if (nearCoast) {
    if (r < 0.34) return 'rowboat';
    if (r < 0.52) return 'gulls';
    if (r < 0.7) return 'ship';
    if (r < 0.86) return 'cloud_small';
    return 'steamer';
  }
  if (r < 0.3) return 'cloud';
  if (r < 0.44) return 'cloud_small';
  if (r < 0.58) return 'gulls';
  if (r < 0.7) return 'ship';
  if (r < 0.8) return 'steamer';
  if (r < 0.86) return 'ship';
  if (r < 0.92) return 'serpent';
  return 'compass';
}

export class SeaDecor {
  private spots: Spot[] | null = null;
  private readonly cache = new Map<string, HTMLImageElement>();
  /** Sprites blitted by the last `draw`; QA reads it to prove the culling still works. */
  lastBlits = 0;

  get count(): number {
    return this.spots?.length ?? 0;
  }

  /** Build the deterministic field once; `isLand` is the land layer's polygon test. */
  private build(isLand: LandTest): Spot[] {
    const out: Spot[] = [];
    let n = 0;
    const margin = GRID * 0.55;
    for (let gy = margin; gy < MAP_H - margin; gy += GRID) {
      for (let gx = margin; gx < MAP_W - margin; gx += GRID) {
        n += 1;
        const occupancy = unit(`occ:${n}`);
        // 50 % of cells carry a mark, which is the density of M_pc.png's sea while each
        // frame still blits only the handful inside the viewport (measured ~0.07 ms per
        // sprite at SO-53C 4x CPU throttle).
        if (occupancy > 0.5) continue;
        const x = gx + (unit(`x:${n}`) - 0.5) * GRID * 0.86;
        const y = gy + (unit(`y:${n}`) - 0.5) * GRID * 0.86;
        if (isLand(wrappedX(x), y)) continue;
        // Near a coast the mix tilts toward small boats and gulls; in open water toward
        // ships, clouds and the occasional flourish.
        let nearCoast = false;
        for (let i = 0; i < 4; i += 1) {
          const a = (i / 4) * Math.PI * 2;
          if (isLand(wrappedX(x + Math.cos(a) * 58), y + Math.sin(a) * 58)) {
            nearCoast = true;
            break;
          }
        }
        const kind = pickKind(unit(`kind:${n}`), nearCoast);
        const shape = SHAPE[kind];
        if (!openWater(isLand, x, y, shape.deep)) continue;
        out.push({
          x,
          y,
          kind,
          world: shape.world,
          flip: unit(`flip:${n}`) < 0.5,
          alpha: shape.alpha,
        });
      }
    }
    return out;
  }

  /**
   * Draw every decoration inside the viewport. The map raster and all interactive layers sit
   * above this call, so these never cover stations, routes, labels or tokens.
   */
  draw(
    ctx: CanvasRenderingContext2D,
    cam: Camera,
    sea: Map<string, HTMLImageElement> | undefined,
    isLand: LandTest,
  ): void {
    if (!sea || sea.size === 0) return;
    // Overview already reads as a printed map; at that scale ships and clouds would be
    // screen-fixed specks, so the flourishes only belong to the play zooms.
    if (cam.zoom < 0.6) return;
    if (!this.spots) this.spots = this.build(isLand);
    this.lastBlits = 0;
    // The map loads its art deferred; cache the successfully decoded sprites so a spot with
    // a not-yet-ready image simply skips this frame instead of looking it up each time.
    if (this.cache.size !== sea.size) {
      this.cache.clear();
      for (const [kind, img] of sea) if (img.complete && img.naturalWidth > 0) this.cache.set(kind, img);
    }
    if (this.cache.size === 0) return;
    const margin = 180;
    for (const s of this.spots) {
      const img = this.cache.get(s.kind);
      if (!img) continue;
      const sx = cam.screenX(s.x);
      const sy = cam.screenY(s.y);
      if (sx < -margin || sx > cam.vw + margin || sy < -margin || sy > cam.vh + margin) continue;
      const shape = SHAPE[s.kind];
      const w = Math.min(shape.max, Math.max(shape.min, s.world * cam.zoom));
      const h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
      ctx.save();
      ctx.globalAlpha = s.alpha;
      ctx.translate(sx, sy);
      if (s.flip) ctx.scale(-1, 1);
      // Boats sit on their hull; clouds and gulls hang from their centre.
      const lift = s.kind === 'ship' || s.kind === 'steamer' || s.kind === 'rowboat' ? h * 0.55 : h * 0.5;
      ctx.drawImage(img, -w / 2, -lift, w, h);
      ctx.restore();
      this.lastBlits += 1;
    }
  }
}
