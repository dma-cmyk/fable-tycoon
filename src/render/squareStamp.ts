// Ink-outlined square stamps for the hand-coloured map (report 121 send-back).
//
// The board squares used to be glossy 3-D webp gems (`public/assets/tiles/*.webp`). On the
// paper map they read as the "AI look": saturated blue/red with specular highlights. These
// stamps are the map's own art instead: an ink ring, a flat hand-tint fill from the shared
// `gemColors` palette and one ink glyph per kind, so the square type is readable at phone
// size without any gloss.
//
// Stamps are cached per (kind, size): the map asks for one size per zoom bucket, so this is
// a handful of small canvases for the whole session.

import type { SquareKind } from '../core/types';

/** Stamped glyph per square kind. Ink only, no colour. */
const GLYPHS: Record<SquareKind, string> = {
  blue: '＋',
  red: '−',
  yellow: '？',
  news: '！',
  shop: '店',
  warp: '↻',
  portal: '↯',
  city: '駅',
};

const INK = '#2b2118';
const PAPER = '#f3e9d2';

interface StampStyle {
  light: string;
  main: string;
  dark: string;
  edge: string;
}

/**
 * Draws one stamp centred on (0, 0) with the current transform. `size` is the full width in
 * the same units as the transform.
 */
export function drawSquareStamp(
  ctx: CanvasRenderingContext2D,
  kind: SquareKind,
  size: number,
  style: StampStyle,
): void {
  const r = size * 0.5;
  const ring = Math.max(1, size * 0.072);
  ctx.save();
  // Paper under-disc: the stamp is printed on a scrap of the sheet, which is what keeps it
  // readable over dark terrain without a glow.
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = PAPER;
  ctx.fill();
  // Hand tint: flat fill, no gradient, no highlight.
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
  ctx.fillStyle = style.main;
  ctx.fill();
  ctx.strokeStyle = style.dark;
  ctx.lineWidth = Math.max(0.8, size * 0.045);
  ctx.stroke();
  // Ink ring: the engraved outline of the stamp.
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.strokeStyle = INK;
  ctx.lineWidth = ring;
  ctx.stroke();
  // Ink glyph, sized to stay legible at 20 px on a phone.
  const glyph = GLYPHS[kind] ?? '';
  if (glyph) {
    ctx.font = `800 ${Math.round(size * 0.56)}px "M PLUS Rounded 1c", "Hiragino Maru Gothic ProN", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = INK;
    // A hair of optical centring: these glyphs sit slightly high in their em box.
    ctx.fillText(glyph, 0, size * 0.02);
  }
  ctx.restore();
}

interface CachedStamp {
  canvas: HTMLCanvasElement;
  style: string;
}

const cache = new Map<string, CachedStamp>();

/**
 * A stamp rendered once at `px` device pixels, ready to be blitted 1:1.
 *
 * `styleKey` folds the palette into the cache key so a re-themed square cannot keep the old
 * stamp. Rotation and glow are deliberately absent: the map draws these many times per frame
 * and the whole point is to stay flat and cheap.
 */
export function squareStampCanvas(kind: SquareKind, px: number, style: StampStyle): HTMLCanvasElement {
  const size = Math.max(8, Math.round(px));
  const styleKey = `${style.main}|${style.dark}`;
  const key = `${kind}:${size}:${styleKey}`;
  const hit = cache.get(key);
  if (hit) return hit.canvas;
  const canvas = document.createElement('canvas');
  // Two extra pixels so the ink ring's antialiasing is never clipped by the canvas edge.
  const box = size + 4;
  canvas.width = box;
  canvas.height = box;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, box / 2, box / 2);
    drawSquareStamp(ctx, kind, size, style);
  }
  // A phone only ever asks for a couple of sizes; cap the cache so a zoom sweep cannot
  // accumulate canvases.
  if (cache.size > 24) cache.clear();
  cache.set(key, { canvas, style: styleKey });
  return canvas;
}