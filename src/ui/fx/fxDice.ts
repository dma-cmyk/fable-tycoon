/**
 * F16 dice landing burst.
 *
 * The ring and the spark burst are drawn in the effect root around the dice panel; the
 * 「ゾロ目！」 tag is CSS-only via the `is-zoro` class the overlay sets on landing. No DOM is
 * added to the dice component, and 控えめ leaves only the static total.
 */

import type { FxCue } from './fxTypes';
import type { FxCueContext } from './fxDirector';
import { rectOf } from './fxAnchor';
import { fxDurationMs } from './fxIntensity';

type DiceCue = Extract<FxCue, { kind: 'diceLanded' }>;

/** All dice showing the same face (a single die is not a ゾロ目). */
export function isZoro(values: readonly number[]): boolean {
  return values.length > 1 && values.every((value) => value === values[0]);
}

const SPARK_COLORS = ['#d9a62e', '#f2dc9e', '#d2412f', '#c4623f'] as const;

export function playDiceSparks(cue: DiceCue, ctx: FxCueContext): boolean | void {
  if (cue.kind !== 'diceLanded') return false;
  const overlay = document.querySelector<HTMLElement>('.dice-overlay');
  const panel = overlay?.querySelector<HTMLElement>('.dice-overlay-inner') ?? null;
  const rect = rectOf(panel);
  if (!overlay || !rect) return false;

  const calm = ctx.profile.intensity === 'calm';
  const flashy = ctx.profile.intensity === 'flashy';
  overlay.classList.add('fx-dice-landed');
  ctx.onClose(() => overlay.classList.remove('fx-dice-landed'));

  const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  if (!calm) {
    const ring = document.createElement('div');
    ring.className = 'fx-dice-ring';
    ring.style.left = `${Math.round(center.x)}px`;
    ring.style.top = `${Math.round(center.y)}px`;
    const ringScale = flashy ? 1.14 : 1.04;
    ring.style.width = `${Math.round(rect.width * ringScale)}px`;
    ring.style.height = `${Math.round(rect.height * ringScale)}px`;
    ctx.el.append(ring);
    ctx.burst(center, {
      count: flashy ? 14 : 8,
      kind: 'paper',
      colors: SPARK_COLORS,
      spreadPx: Math.max(flashy ? 96 : 64, rect.width * (flashy ? 0.62 : 0.5)),
      risePx: 22,
      durationMs: 460,
      sizePx: flashy ? 9 : 7,
    });
  }
  ctx.after(fxDurationMs(ctx.profile, 460), () => ctx.close());
  return true;
}