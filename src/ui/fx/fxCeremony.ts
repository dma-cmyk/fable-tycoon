/**
 * Slice D ceremonies:
 *   F11 戴冠式 — a 1.1 s gold theatre over the `game_over` wait (1300 ms), before the result
 *       screen is adopted. Visuals only; the SE choice (win / lose / goal_fanfare) is a pure
 *       function the `game_over` handler plays, because only the screen knows the local seats.
 *   F15 最終年バナー強化 — the 「ここからルールが変わる」 banner gets one expanding gold wave
 *       and a year-number slam in 派手 (the plan's ring). The banner is a full-screen ceremony
 *       of its own; the additions stay inside its card, which is what the QA sheet measures.
 */

import { registerFxCue, type FxCueContext } from './fxDirector';
import { rectOf, safeViewportRect } from './fxAnchor';
import { assetUrl, charsById, characterSprite } from '../format';
import type { SfxName } from '../../audio/audio';
import type { CueClock, CueHandle, FxCue, FxIntensity, FxRect } from './fxTypes';
import { fxSeat } from './fxRank';
import '../../styles/fx-ceremony.css';

type CoronationCue = Extract<FxCue, { kind: 'coronation' }>;

export interface CoronationStep {
  /** The running cue (null when the screen had no cast to draw). */
  readonly handle: CueHandle | null;
  /** Resolves when the curtain is down: authored life (1.1 s), skip or destroy. */
  readonly done: Promise<void>;
  close(): void;
}

export interface CoronationStepOptions {
  /** `FxDirector.play` — synchronous, returns a handle the step owns. */
  play(cue: FxCue, clock?: CueClock): CueHandle | null;
  cue: CoronationCue;
  clock?: CueClock;
}

/**
 * F11 as one awaitable step.
 *
 * Hook point for the ending conversation (report 134): `GameScreen.handleFx`'s
 * `case 'game_over'` calls this, awaits `step.done` (resolved by the cue's own 1.1 s life, inside
 * the 1300 ms `FX_MS.game_over` budget), and a follow-up scene can be awaited right there — before
 * the update's state is adopted, which is when `GameScreen.showResult` builds the result board.
 * Nothing in this module knows about the result screen, so the two stay splittable. The SE is
 * played by the caller from `coronationPlan().sfx` (one source of truth for win / lose / fanfare).
 */
export function startCoronation(options: CoronationStepOptions): CoronationStep {
  const handle = options.play(options.cue, options.clock);
  return {
    handle,
    done: handle ? handle.done : Promise.resolve(),
    close: () => handle?.close(),
  };
}

export interface CoronationPlan {
  cue: CoronationCue;
  /** Existing asset only: win / lose / goal_fanfare (plan F11 + F18). */
  sfx: SfxName;
}

/**
 * F11: the winner is the head of the authoritative ranking. The local SE is `win` when one of
 * the local seats won, `lose` when every local seat finished last, and the neutral fanfare
 * otherwise (spectators and mid-table finishes).
 */
export function coronationPlan(
  ranking: readonly number[],
  localSeats: readonly number[],
): CoronationPlan | null {
  const winnerId = ranking[0];
  if (winnerId === undefined) return null;
  const isLocalWinner = localSeats.includes(winnerId);
  const places = localSeats.map((seat) => ranking.indexOf(seat)).filter((index) => index >= 0);
  const isLocalLast = places.length > 0 && places.every((index) => index === ranking.length - 1);
  return {
    cue: { kind: 'coronation', winnerId, isLocalWinner },
    sfx: isLocalWinner ? 'win' : isLocalLast ? 'lose' : 'goal_fanfare',
  };
}

/**
 * F15: which additions the final-year banner gets. 派手 adds the expanding gold wave; 標準 keeps
 * only the year-number slam; 控えめ / reduced motion keep the existing static banner.
 */
export function finalYearExtras(
  intensity: FxIntensity,
  reduced: boolean,
): { wave: boolean; slam: boolean; stamp: boolean } {
  if (reduced || intensity === 'calm') return { wave: false, slam: false, stamp: false };
  if (intensity === 'standard') return { wave: false, slam: true, stamp: false };
  return { wave: true, slam: true, stamp: true };
}

/**
 * The ceremony's stage. A full-screen theatre would paint over a subtitle that is still on its
 * read hold or over the primary button, so the stage ends just above whichever of the two sits
 * lower on the screen — the coronation is still a full-bleed curtain, and the one control the
 * player needs (plus every spoken line) stays clear.
 */
export function coronationStage(bounds: FxRect, ...blockers: Array<FxRect | null>): FxRect {
  let bottom = bounds.bottom;
  for (const blocker of blockers) {
    if (!blocker || blocker.top <= bounds.top + 80) continue;
    bottom = Math.min(bottom, blocker.top - 8);
  }
  bottom = Math.max(bounds.top + 120, bottom);
  return { ...bounds, bottom, height: bottom - bounds.top };
}

/** The visible primary call-to-action (dice / result), which the ceremony must not cover. */
function primaryControlRect(): FxRect | null {
  if (typeof document === 'undefined') return null;
  return rectOf(document.querySelector('.dice-primary')) ?? rectOf(document.querySelector('.bottom-primary-row'));
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * F11: gold rays, the winner's portrait with a crown, 「世界を買い占めたのは…」 and the name;
 * 「あなたの勝ち！」 when the local seat won. 控えめ shows the same plate without motion.
 */
export function playCoronation(cue: CoronationCue, ctx: FxCueContext): boolean | void {
  const calm = ctx.profile.intensity === 'calm';
  const flashy = ctx.profile.intensity === 'flashy';
  const rate = Math.max(1, ctx.speed);
  const seat = fxSeat(cue.winnerId);
  if (!seat) return false;

  const bounds = safeViewportRect(0);
  const message = ctx.anchors.messageRect();
  // The primary button is the one control the player needs at game over; it stays visible.
  const stage = coronationStage(bounds, message, primaryControlRect());

  const veil = document.createElement('div');
  veil.className = `fx-coronation${calm ? ' is-instant' : ''}${flashy ? ' is-flashy' : ''}`;
  veil.style.left = `${Math.round(stage.left)}px`;
  veil.style.top = `${Math.round(stage.top)}px`;
  veil.style.width = `${Math.round(stage.width)}px`;
  veil.style.height = `${Math.round(stage.height)}px`;

  if (flashy) {
    const rays = document.createElement('div');
    rays.className = 'fx-coronation-rays';
    veil.append(rays);
  }

  const plate = document.createElement('div');
  plate.className = 'fx-coronation-plate';
  const portrait = document.createElement('img');
  portrait.className = 'fx-coronation-portrait';
  portrait.src = seat.characterId
    ? characterSprite(charsById.get(seat.characterId)) || assetUrl(`assets/chars/${seat.characterId}.webp`)
    : '';
  portrait.alt = '';
  portrait.draggable = false;
  const crown = span('fx-coronation-crown', '👑');
  const kicker = span('fx-coronation-kicker', '世界を買い占めたのは…');
  const name = span('fx-coronation-name', seat.name);
  plate.append(portrait, crown, kicker, name);
  if (cue.isLocalWinner) plate.append(span('fx-coronation-win', 'あなたの勝ち！'));
  veil.append(plate);
  ctx.el.append(veil);

  if (!calm && !message) {
    ctx.burst({ x: stage.left + stage.width / 2, y: stage.top + stage.height * 0.34 }, {
      count: 18,
      kind: 'paper',
      colors: ['#d9a62e', '#f2dc9e', '#fff6d8', '#c4623f'],
      spreadPx: 190,
      risePx: 70,
      durationMs: 900,
      sizePx: 7,
    });
  }

  ctx.after(Math.round(1100 / rate), () => ctx.close());
  return true;
}

registerFxCue('coronation', playCoronation);