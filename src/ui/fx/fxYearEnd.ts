/**
 * F12 — 年末ドラムロール開示 (the year-end settlement reveals its bars from last to first).
 *
 * The dialog is a user-gated modal, so the reveal costs the game **0 ms**: every bar, counter and
 * the crown is already in its final state by 1.2 s, and 「次の年へ」 works from the first frame
 * (the year-end handler has always been ack-driven, not animation-driven). A re-render from a
 * lagging peer's ack must not replay the show, hence the `instant` flag the dialog keeps.
 *
 * The bar fill animates with `transform: scaleX` (never `width`) so the reveal does not force a
 * layout per frame; `effects.css` owns the legacy `width` transition and is left alone.
 */

import type { YearReport } from '../../core/types';
import { effectiveFxIntensity } from './fxIntensity';
import { motionReduced } from '../motion';
import type { SfxName } from '../../audio/audio';

/** Reveal order: the smallest bar first, the winner last (plan F12). */
export function yearEndRevealOrder(assets: readonly { playerId: number; total: number }[]): number[] {
  return [...assets]
    .sort((a, b) => (a.total !== b.total ? a.total - b.total : a.playerId - b.playerId))
    .map((entry) => entry.playerId);
}

/** Interval between two bars, scaled with the presentation speed. */
export function yearEndStepMs(speed: number): number {
  return Math.max(40, Math.round(120 / Math.max(1, speed)));
}

/**
 * 「首位交代」 for this settlement: the top seat of the previous round's snapshot (per-round
 * totals in player-id order) is not the top seat of this report. `null` on the first year.
 */
export function yearEndLeaderChange(
  assets: readonly { playerId: number; total: number }[],
  previousTotals: readonly number[] | null | undefined,
): boolean {
  if (!previousTotals || previousTotals.length === 0) return false;
  const prevBest = previousTotals.indexOf(Math.max(...previousTotals));
  if (prevBest < 0) return false;
  const top = assets.reduce<{ playerId: number; total: number } | null>(
    (best, entry) => (!best || entry.total > best.total ? entry : best),
    null,
  );
  return !!top && top.playerId !== prevBest;
}

export interface YearEndRevealOptions {
  report: YearReport;
  /** Bar element per player id (the row's fill span). */
  fillOf(playerId: number): HTMLElement | null;
  /** Value element per player id (`.yearend-bar-value`). */
  valueOf(playerId: number): HTMLElement | null;
  /** Row element per player id (the crown drop). */
  rowOf(playerId: number): HTMLElement | null;
  /** Fires the SE. The dialog passes `Audio.sfx` (never voice). */
  sfx(name: SfxName): void;
  /** Text formatter for the counter. */
  format(total: number): string;
  /** Previous round's totals, player-id order (`state.assetHistory`). */
  previousTotals?: readonly number[] | null;
  speed?: number;
  /** Peer-ack re-render: settle everything with no animation and no sound. */
  instant?: boolean;
  /** Called once every bar is at its final value. */
  onDone?(): void;
}

export interface YearEndRevealHandle {
  /** Finishes the reveal immediately (ack pressed, dialog closed, skip). */
  finish(): void;
  readonly done: boolean;
}

/**
 * Starts the reveal. Bars start collapsed (`scaleX(0)`) and each one grows on its own tick;
 * numbers count from 0 to the reported total in the same window. 控えめ / reduced motion skip
 * straight to the final frame and stay silent.
 */
export function revealYearEnd(options: YearEndRevealOptions): YearEndRevealHandle {
  const speed = Math.max(1, options.speed ?? 1);
  const intensity = options.instant ? 'calm' : effectiveFxIntensity({ speed });
  const quiet = intensity === 'calm' || motionReduced();
  const order = yearEndRevealOrder(options.report.assets);
  const step = yearEndStepMs(speed);
  const growMs = Math.round(280 / speed);
  const timers: number[] = [];
  let finished = false;

  const finalValue = (playerId: number): number =>
    options.report.assets.find((entry) => entry.playerId === playerId)?.total ?? 0;

  const settle = (playerId: number): void => {
    const fill = options.fillOf(playerId);
    if (fill) {
      fill.style.transition = 'none';
      fill.style.transformOrigin = '0 50%';
      fill.style.transform = 'scaleX(1)';
    }
    const value = options.valueOf(playerId);
    if (value) value.textContent = options.format(finalValue(playerId));
  };

  const finish = (): void => {
    if (finished) return;
    finished = true;
    for (const timer of timers) window.clearTimeout(timer);
    timers.length = 0;
    for (const playerId of order) settle(playerId);
    options.onDone?.();
  };

  if (quiet || order.length === 0) {
    finish();
    return { finish, get done() { return true; } };
  }

  order.forEach((playerId, index) => {
    const fill = options.fillOf(playerId);
    if (fill) {
      // Collapsed at the start so the first frame is the pre-reveal frame, then each bar grows
      // from its own tick with a composited scale (never `width`).
      fill.style.transition = 'none';
      fill.style.transformOrigin = '0 50%';
      fill.style.transform = 'scaleX(0)';
    }
    const value = options.valueOf(playerId);
    if (value) value.textContent = options.format(0);
    const at = index * step;
    timers.push(
      window.setTimeout(() => {
        options.sfx(index >= order.length - 1 ? 'goal_fanfare' : 'roulette_tick');
        const barFill = options.fillOf(playerId);
        if (barFill) {
          barFill.style.transition = `transform ${growMs}ms cubic-bezier(.2,.8,.2,1)`;
          barFill.style.transform = 'scaleX(1)';
        }
        const value = options.valueOf(playerId);
        const target = finalValue(playerId);
        if (value) {
          const started = performance.now();
          const tick = (now: number): void => {
            if (finished || !value.isConnected) return;
            const t = Math.min(1, (now - started) / Math.max(120, growMs));
            value.textContent = options.format(target * (1 - Math.pow(1 - t, 3)));
            if (t < 1) window.requestAnimationFrame(tick);
            else value.textContent = options.format(target);
          };
          window.requestAnimationFrame(tick);
        }
        const row = options.rowOf(playerId);
        if (row && index === order.length - 1) {
          const crown = document.createElement('span');
          crown.className = 'fx-yearend-crown';
          crown.textContent = '👑';
          crown.setAttribute('aria-hidden', 'true');
          row.append(crown);
          timers.push(window.setTimeout(() => crown.remove(), 1600));
          if (yearEndLeaderChange(options.report.assets, options.previousTotals)) {
            const tag = document.createElement('span');
            tag.className = 'fx-yearend-leader-change';
            tag.textContent = '首位交代';
            // An inline flex item between the name and the bar: it can never sit on the money or
            // income column (the name's basis shrinks by the same width).
            const track = row.querySelector('.yearend-bar-track');
            if (track) row.insertBefore(tag, track);
            else row.append(tag);
            row.classList.add('is-leader-changed');
            timers.push(
              window.setTimeout(() => {
                tag.remove();
                row.classList.remove('is-leader-changed');
              }, 2200),
            );
          }
        }
        if (index === order.length - 1) {
          timers.push(
            window.setTimeout(() => {
              if (finished) return;
              finished = true;
              options.onDone?.();
            }, growMs + 40),
          );
        }
      }, at),
    );
  });

  return { finish, get done() { return finished; } };
}

/** Exported for the unit test: the reveal is over when the last bar's growth ends. */
export function yearEndRevealMs(count: number, speed = 1): number {
  return yearEndStepMs(speed) * Math.max(0, count - 1) + Math.round(280 / Math.max(1, speed));
}