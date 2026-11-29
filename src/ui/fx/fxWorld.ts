/**
 * Slice C — board moments: F08 goal fireworks + prize card, F17 landing pop, F20 movement
 * dust, F22 month-flip season burst, F24 turn spotlight.
 *
 * Every cue is drawn from the fx the client already received (or from the map anchors the
 * screen supplies), never writes state, never touches voice, and never waits on the fx queue:
 * each one lives inside the wait its own fx already has (`FX_MS.goal`, `move`, `turn`,
 * `month`), so the tempos stay untouched.
 *
 * F21 (destination roulette) is not a cue: the reel is an existing overlay outside the effect
 * root, so its slow-down is a timeout chain in `GameScreen.showDestinationRoulette` and its
 * city-name slam / landmark pop are CSS keyframes in `fx-world.css`, keyed on the overlay's
 * own `is-result` class.
 */

import type { SquareKind } from '../../core/types';
import { formatOkuShort, seatColor } from '../format';
import { registerFxCue, type FxCueContext } from './fxDirector';
import { boxAround, moveOutOf, overlapsRect, safeViewportRect, visibleRectOf } from './fxAnchor';
import type { FxCue, FxIntensity, FxRect } from './fxTypes';
import '../../styles/fx-world.css';

type GoalCue = Extract<FxCue, { kind: 'goal' }>;
type LandingCue = Extract<FxCue, { kind: 'landing' }>;
type MonthCue = Extract<FxCue, { kind: 'monthPulse' }>;
type TurnCue = Extract<FxCue, { kind: 'turnSpotlight' }>;

export type MoveVehicle = 'walk' | 'train' | 'ship' | 'plane';

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

// ---------------------------------------------------------------- F08 goal fireworks

/**
 * The map owns the only canvas, and its goal firework follows the camera pan (a DOM spark
 * would stay where the city was when the cue started). `GameScreen` hands over this one
 * callback at construction, the same way it wires `dice.onLand` for slice A.
 */
export type FxGoalCelebrate = (nodeId: string) => void;

let goalCelebrate: FxGoalCelebrate | null = null;

export function provideGoalCelebrate(celebrate: FxGoalCelebrate | null): void {
  goalCelebrate = celebrate;
}

/**
 * Newspaper-headline placard geometry: centred horizontally, upper-middle vertically (below
 * the ranking lane, above the message window), then pushed out of the subtitles.
 */
export function goalCardLayout(
  bounds: FxRect,
  message: FxRect | null,
  width: number,
  height: number,
): { left: number; top: number } {
  const left = bounds.left + Math.max(0, (bounds.width - width) / 2);
  const top = bounds.top + Math.max(0, bounds.height * 0.36 - height / 2);
  const moved = moveOutOf({ left, top, right: left + width, bottom: top + height, width, height }, message, 10);
  return {
    left: Math.round(Math.min(Math.max(moved.left, bounds.left), Math.max(bounds.left, bounds.right - width))),
    top: Math.round(Math.min(Math.max(moved.top, bounds.top), Math.max(bounds.top, bounds.bottom - height))),
  };
}

/**
 * A city name is set in one line on the placard. The size comes from the character count
 * (Japanese glyphs are ~1 em wide) instead of a layout loop: the cue must not force a reflow
 * just to know how big the headline is.
 */
export function fitCityFontSize(name: string, maxWidthPx: number): number {
  const chars = Math.max(1, [...name].length);
  const raw = Math.min(30, maxWidthPx / (chars * 1.04));
  return Math.round(Math.max(13, raw) * 10) / 10;
}

/** Counts 0 → `bonus` at ~18 fps; textContent only, cancelled with the cue. */
function countBonus(el: HTMLElement, bonus: number, ctx: FxCueContext, startDelayMs: number, durationMs: number): void {
  let raf = 0;
  ctx.onClose(() => cancelAnimationFrame(raf));
  ctx.after(startDelayMs, () => {
    const started = performance.now();
    let lastPaint = 0;
    const step = (now: number): void => {
      if (ctx.closed()) return;
      const t = Math.min(1, (now - started) / Math.max(80, durationMs));
      if (t >= 1 || now - lastPaint >= 55) {
        lastPaint = now;
        const value = Math.round(bonus * (1 - Math.pow(1 - t, 3)));
        el.textContent = `+${formatOkuShort(value)}`;
      }
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  });
}

/**
 * Extra firework waves after the game's own `map.celebrate`: 派手/標準 get two (0.35 s, 0.70 s),
 * a phone / 4 GB device gets one (plan F08). 控えめ has none. Pure so the plan's phone rule is
 * unit-tested without a DOM.
 */
export function goalWaveDelays(intensity: FxIntensity, lowMemory: boolean, speed = 1): number[] {
  if (intensity === 'calm') return [];
  const rate = Math.max(1, speed);
  const delays = [Math.round(350 / rate)];
  if (!lowMemory) delays.push(Math.round(700 / rate));
  return delays;
}

/**
 * F08: the first arrival is the biggest board moment. Two extra waves of the existing canvas
 * firework (the game already starts wave 1), a printed starburst and a newspaper placard that
 * slides in after the pan starts, the city name slams down, and a vermilion 「一番乗り」 stamp
 * lands on the prize. All inside `FX_MS.goal` (1600 ms): no added wait, and no extra sound
 * (the goal fanfare is already playing).
 */
export function playGoal(cue: GoalCue, ctx: FxCueContext): boolean | void {
  const calm = ctx.profile.intensity === 'calm';
  const flashy = ctx.profile.intensity === 'flashy';
  const rate = Math.max(1, ctx.speed);

  for (const delay of goalWaveDelays(ctx.profile.intensity, ctx.profile.lowMemory, ctx.speed)) {
    ctx.after(delay, () => goalCelebrate?.(cue.nodeId));
  }

  const bounds = safeViewportRect(10);
  const width = Math.min(352, Math.round(bounds.width * 0.86));
  const height = 128;
  const place = cue.cityName || '目的地';
  const layout = goalCardLayout(bounds, ctx.anchors.messageRect(), width, height);

  const card = document.createElement('div');
  card.className = `fx-goal-card${calm ? ' is-instant' : ''}${flashy ? ' is-flashy' : ''}`;
  card.style.left = `${layout.left}px`;
  card.style.top = `${layout.top}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  // The plan's 0.35 s pan lead-in and 1.2 s card life, expressed as CSS delays so a frozen
  // frame is the authored frame (a JS timer would be cancelled by `freeze` instead).
  const delay = Math.round(350 / rate);
  card.style.setProperty('--fx-goal-delay', `${delay}ms`);
  card.style.setProperty('--fx-goal-stamp-delay', `${Math.round(650 / rate)}ms`);
  card.style.setProperty('--fx-goal-bonus-delay', `${Math.round(530 / rate)}ms`);
  card.style.setProperty('--fx-goal-out-delay', `${Math.round(1350 / rate)}ms`);

  if (flashy) {
    // An engraved starburst printed behind the placard: ten ink rays, one composited layer.
    const burst = document.createElement('div');
    burst.className = 'fx-goal-burst';
    for (let i = 0; i < 10; i++) {
      const ray = document.createElement('span');
      ray.className = 'fx-goal-ray';
      ray.style.setProperty('--i', String(i));
      burst.append(ray);
    }
    card.append(burst);
  }

  const plate = document.createElement('div');
  plate.className = 'fx-goal-plate';
  const kicker = document.createElement('div');
  kicker.className = 'fx-goal-kicker';
  kicker.append(span('fx-goal-kicker-label', '号外'), span('fx-goal-kicker-sub', '目的地 一番乗り'));
  const city = document.createElement('strong');
  city.className = 'fx-goal-city';
  city.textContent = place;
  city.style.fontSize = `${fitCityFontSize(place, width - 56)}px`;
  const rule = document.createElement('span');
  rule.className = 'fx-goal-rule';
  const bonusRow = document.createElement('div');
  bonusRow.className = 'fx-goal-bonus-row';
  const amount = document.createElement('span');
  amount.className = 'fx-goal-bonus';
  amount.textContent = `+${formatOkuShort(cue.bonus)}`;
  bonusRow.append(span('fx-goal-bonus-label', '賞金'), amount);
  plate.append(kicker, city, rule, bonusRow);

  const stamp = span('fx-goal-stamp', '一番乗り');
  card.append(plate, stamp);
  ctx.el.append(card);

  if (!calm) {
    amount.textContent = `+${formatOkuShort(0)}`;
    countBonus(amount, cue.bonus, ctx, Math.round(530 / rate), Math.round(400 / rate));
  }
  ctx.after(Math.round(1580 / rate), () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F17 landing pop

const LANDING_TONE: Record<SquareKind, { ring: string; ink: string }> = {
  city: { ring: 'var(--mustard, #d9a62e)', ink: 'var(--mustard-2, #b07f17)' },
  blue: { ring: 'var(--sea, #3f9a9a)', ink: 'var(--sea-2, #2c7474)' },
  red: { ring: 'var(--verm, #d2412f)', ink: 'var(--verm-2, #9c2a1d)' },
  yellow: { ring: 'var(--mustard, #d9a62e)', ink: 'var(--mustard-2, #b07f17)' },
  news: { ring: 'var(--paper-0, #f7efdd)', ink: 'var(--ink-2, #3a2a1c)' },
  shop: { ring: 'var(--green, #7d9a55)', ink: 'var(--green-2, #5c7a3a)' },
  warp: { ring: 'var(--rose, #c98a8a)', ink: 'var(--rose-2, #a46868)' },
  portal: { ring: 'var(--sea-pale, #c3e0d9)', ink: 'var(--sea-2, #2c7474)' },
};

/** Ring colour per square kind (F17). */
export function landingTone(kind: SquareKind): { ring: string; ink: string } {
  return LANDING_TONE[kind] ?? LANDING_TONE.city;
}

const DUST_COLORS: Record<MoveVehicle, readonly string[]> = {
  walk: ['#cdbfa4', '#b9a888', '#e6ddc8'],
  train: ['#9a9284', '#b9b1a2', '#6f6a60'],
  ship: ['#c3e0d9', '#9fc9c1', '#e6f2ee'],
  plane: ['#f7efdd', '#e6ddc8', '#ffffff'],
};

/** F20 dust tone: steel grey for rail vehicles, paper dust for a walk, sea foam / white. */
export function dustColors(vehicle: MoveVehicle): readonly string[] {
  return DUST_COLORS[vehicle] ?? DUST_COLORS.walk;
}

/**
 * F17 + F20: a ring in the square's own colour pops over the stopped-on node and the token's
 * feet puff a little dust. The canvas tile is never touched, so map caches and parity are
 * unaffected. Declines in 控えめ (nothing to read but motion) and when the ring would cover
 * the subtitles (the message window is the one surface that must stay readable).
 */
export function playLanding(cue: LandingCue, ctx: FxCueContext): boolean | void {
  if (ctx.profile.intensity === 'calm') return false;
  const rate = Math.max(1, ctx.speed);
  const point =
    ctx.anchors.nodePoint(cue.nodeId) ??
    (cue.playerId !== undefined ? ctx.anchors.playerPoint(cue.playerId) : null);
  if (!point) return false;

  const bounds = safeViewportRect(8);
  const size = bounds.width > 700 ? 68 : 54;
  const tone = landingTone(cue.squareKind);
  const msg = ctx.anchors.messageRect();
  const ringBox: FxRect = {
    left: point.x - size / 2,
    top: point.y - size / 2,
    right: point.x + size / 2,
    bottom: point.y + size / 2,
    width: size,
    height: size,
  };
  const duration = Math.max(160, Math.round(320 / rate));
  let drew = false;
  if (!(msg && overlapsRect(ringBox, msg, 2))) {
    const ring = document.createElement('div');
    ring.className = 'fx-land-ring';
    ring.style.left = `${Math.round(point.x)}px`;
    ring.style.top = `${Math.round(point.y)}px`;
    ring.style.setProperty('--fx-ring-size', `${size}px`);
    ring.style.setProperty('--fx-ring', tone.ring);
    ring.style.setProperty('--fx-ring-ink', tone.ink);
    ring.style.setProperty('--fx-land-dur', `${duration}ms`);
    const dot = document.createElement('span');
    dot.className = 'fx-land-dot';
    dot.style.left = `${Math.round(point.x)}px`;
    dot.style.top = `${Math.round(point.y)}px`;
    dot.style.setProperty('--fx-ring-ink', tone.ink);
    dot.style.setProperty('--fx-land-dur', `${duration}ms`);
    ctx.el.append(ring, dot);
    drew = true;
  }

  // F20 dust: a small puff at the token's feet, same cue so a skip closes both.
  if (cue.playerId !== undefined) {
    const token = ctx.anchors.playerPoint(cue.playerId);
    if (token) {
      const origin = { x: token.x, y: token.y + 16 };
      const puffBox = boxAround(origin, 36, 24, bounds);
      if (!(msg && overlapsRect(puffBox, msg, 2))) {
        const vehicle = cue.vehicle ?? 'walk';
        ctx.burst(origin, {
          count: ctx.profile.intensity === 'flashy' ? 6 : 4,
          kind: 'paper',
          colors: dustColors(vehicle),
          spreadPx: 38,
          risePx: 5,
          durationMs: 320,
          sizePx: 7,
        });
        drew = true;
      }
    }
  }

  if (!drew) return false;
  ctx.after(duration + 40, () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F22 month flip

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter';

/** The board's year starts in April (plan F22): 春 4-5, 夏 6-8, 秋 9-11, 冬 12-3. */
export function seasonOfMonth(month: number): SeasonKey {
  const m = Math.max(1, Math.min(12, Math.round(Number.isFinite(month) ? month : 1)));
  if (m >= 4 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  if (m >= 9 && m <= 11) return 'autumn';
  return 'winter';
}

export const SEASON_TONE: Record<SeasonKey, { ink: string; pale: string; kanji: string }> = {
  spring: { ink: 'var(--rose, #c98a8a)', pale: 'var(--rose-pale, #efcfcf)', kanji: '春' },
  summer: { ink: 'var(--green, #7d9a55)', pale: 'var(--green-pale, #d3dfbb)', kanji: '夏' },
  autumn: { ink: 'var(--terra, #c4623f)', pale: 'var(--terra-pale, #eec8b3)', kanji: '秋' },
  winter: { ink: 'var(--ink-4, #75624a)', pale: 'var(--paper-0, #f7efdd)', kanji: '冬' },
};

/**
 * F22: when the month flips, a season-coloured double-rule frame opens around the card and a
 * small paper seal with 春/夏/秋/冬 drops onto its corner. 控えめ keeps the seal (the season is
 * information) and drops the frame (motion).
 */
export function playMonthPulse(cue: MonthCue, ctx: FxCueContext): boolean | void {
  const card = visibleRectOf(document.querySelector<HTMLElement>('.month-flip-card'));
  if (!card) return false;
  const calm = ctx.profile.intensity === 'calm';
  const rate = Math.max(1, ctx.speed);
  const season = SEASON_TONE[seasonOfMonth(cue.month)];
  const duration = Math.max(180, Math.round(520 / rate));

  if (!calm) {
    const aura = document.createElement('div');
    aura.className = 'fx-month-aura';
    aura.style.left = `${Math.round(card.left - 9)}px`;
    aura.style.top = `${Math.round(card.top - 9)}px`;
    aura.style.width = `${Math.round(card.width + 18)}px`;
    aura.style.height = `${Math.round(card.height + 18)}px`;
    aura.style.setProperty('--fx-season', season.ink);
    aura.style.setProperty('--fx-season-pale', season.pale);
    aura.style.setProperty('--fx-month-dur', `${duration}ms`);
    ctx.el.append(aura);
  }

  const seal = document.createElement('span');
  seal.className = `fx-month-seal${calm ? ' is-instant' : ''}`;
  seal.textContent = season.kanji;
  seal.style.left = `${Math.round(card.right - 16)}px`;
  seal.style.top = `${Math.round(card.top - 12)}px`;
  seal.style.setProperty('--fx-season', season.ink);
  seal.style.setProperty('--fx-season-pale', season.pale);
  ctx.el.append(seal);

  ctx.after(duration + 40, () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F24 turn spotlight

/** rAF tracker that keeps the light under the token while the camera follows it. */
function trackToken(ctx: FxCueContext, playerId: number, wrapper: HTMLElement): void {
  let raf = 0;
  let last = 0;
  const tick = (now: number): void => {
    if (ctx.closed()) return;
    if (now - last >= 33) {
      last = now;
      const point = ctx.anchors.playerPoint(playerId);
      if (point) wrapper.style.transform = `translate3d(${Math.round(point.x)}px, ${Math.round(point.y)}px, 0)`;
    }
    raf = requestAnimationFrame(tick);
  };
  ctx.onClose(() => cancelAnimationFrame(raf));
  raf = requestAnimationFrame(tick);
}

/**
 * F24: a soft seat-coloured pool of light under the token for 1.2 s; the local player's seat
 * is a little stronger and gets one stamp thunk (the CPU turns stay silent). 控えめ has no
 * light — the turn banner already names the player.
 */
export function playTurnSpotlight(cue: TurnCue, ctx: FxCueContext): boolean | void {
  if (ctx.profile.intensity === 'calm') return false;
  const point = ctx.anchors.playerPoint(cue.playerId);
  if (!point) return false;

  const bounds = safeViewportRect(8);
  const width = bounds.width > 700 ? 190 : 132;
  const height = Math.round(width * 0.64);
  const center = boxAround(point, width, height, bounds);
  const msg = ctx.anchors.messageRect();
  if (msg && overlapsRect(center, msg, 2)) return false;

  const rate = Math.max(1, ctx.speed);
  const duration = Math.max(320, Math.round(1200 / rate));
  const alpha = cue.isLocal ? 0.62 : 0.44;

  const wrapper = document.createElement('div');
  wrapper.className = 'fx-turn-spot';
  wrapper.style.transform = `translate3d(${Math.round(point.x)}px, ${Math.round(point.y)}px, 0)`;
  const light = document.createElement('span');
  light.className = 'fx-turn-spot-light';
  light.style.width = `${width}px`;
  light.style.height = `${height}px`;
  light.style.left = `${-Math.round(width / 2)}px`;
  light.style.top = `${-Math.round(height / 2)}px`;
  light.style.setProperty('--fx-spot', seatColor(cue.playerId));
  light.style.setProperty('--fx-turn-alpha', String(alpha));
  light.style.setProperty('--fx-turn-dur', `${duration}ms`);
  wrapper.append(light);
  ctx.el.append(wrapper);
  trackToken(ctx, cue.playerId, wrapper);

  if (cue.isLocal) ctx.sfx('stamp');
  ctx.after(duration + 60, () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F21 roulette pacing

/**
 * Destination-roulette interval (F21): a constant 70 ms while the reel is fast, then a ramp to
 * 180 ms over the closing 420 ms. `speed >= 2` keeps the old even cadence (no time to savour
 * it, and the existing snap needs the same number of name changes).
 */
export function rouletteStepMs(elapsedMs: number, spinMs: number, speed: number): number {
  if (speed >= 2) return 70;
  const slowStart = Math.max(0, spinMs - 420);
  if (elapsedMs <= slowStart) return 70;
  const t = Math.min(1, Math.max(0, (elapsedMs - slowStart) / 420));
  return Math.round(70 + 110 * t * t);
}

registerFxCue('goal', playGoal);
registerFxCue('landing', playLanding);
registerFxCue('monthPulse', playMonthPulse);
registerFxCue('turnSpotlight', playTurnSpotlight);
