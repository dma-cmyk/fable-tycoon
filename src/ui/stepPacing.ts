// 一歩ずつ (step mode) — where the presentation stops for 次へ.
//
// The unit is one *group*, not one fx: a CPU's roll is its own beat, arriving is its own beat,
// and everything the landing changed (cash / purchase / card / event / skill / buyout / piper /
// destination) is confirmed at the end of the update. A group with nothing to read (a lone toast,
// a dialogue line, a month flip on its own) never stops: the user asked for "確認できる" pace,
// not for a tap after every internal bookkeeping fx.
//
// Pure and client-only: the room does not know or care where the client stops; it only waits for
// the update to be reported as presented (see `RoomController.armCpuTask`).

import type { Fx } from '../core/types';

/** A stop between groups; `mid` = the update continues after this fx, `end` = the update is done. */
export type StepStop = 'mid' | 'end';

/** Arriving is a beat of its own: stop before the landing result plays. */
const MID_STOP: Partial<Record<Fx['t'], true>> = { move: true, warp: true };

/**
 * Fx that the log folds into the arrival row (`GameLog.absorb*`). When one follows a move, the
 * arrival row already carries the result, so stopping at arrival and again at the end would show
 * the same sentence twice (R3). The single end stop shows the combined row + its amount chips.
 */
const MOVE_ABSORBED: Partial<Record<Fx['t'], true>> = {
  cash: true,
  card_get: true,
  card_use: true,
  piper: true,
  toast: true,
};

/**
 * Fx that carry something the player must register. `say`/`toast` are already on screen, and a
 * `month` flip without any other fx is only a header change.
 */
const END_REPORT: Partial<Record<Fx['t'], true>> = {
  turn: true,
  dice: true,
  move: true,
  warp: true,
  cash: true,
  buy: true,
  sell: true,
  card_get: true,
  card_use: true,
  event_open: true,
  goal: true,
  destination: true,
  piper: true,
  industry: true,
  skip: true,
  piper_roulette: true,
  piper_disaster: true,
  piper_gift: true,
  buyout: true,
  city_mod: true,
  skill: true,
  final_year: true,
  errand: true,
  errand_done: true,
};

/**
 * R11: the choice-bearing event stage (z-index 55) sits below the slip (60), so a slip shown
 * while the stage is open would cover its choice buttons. The stage itself is the confirmation;
 * never stack a slip on it. The phase check catches the same update even before the stage opens.
 * Every other full-screen/sheet is above the slip: handoff 84, piper 66, result 72, skill 88,
 * errand 86, map 89, modal 90, fx layer 94, message-over-modal 96.
 */
export function stepGateAllowed(phase: string, eventOpen: boolean): boolean {
  return !eventOpen && phase !== 'event';
}

/**
 * Should the update pause after `fx[index]`? Called once per played fx, in order.
 *
 * `year_end` / `game_over` own their screens (the settlement dialog and the result screen), so
 * the step gate never stacks on top of them.
 */
export function stepStopAt(update: readonly Fx[], index: number): StepStop | null {
  if (update.length === 0 || index < 0 || index >= update.length) return null;
  if (update.some((fx) => fx.t === 'year_end' || fx.t === 'game_over')) return null;
  if (index < update.length - 1) {
    if (MID_STOP[update[index].t] !== true) return null;
    return update.slice(index + 1).some((fx) => MOVE_ABSORBED[fx.t] === true) ? null : 'mid';
  }
  // End of the update: only stop if something worth reading happened after the last *effective*
  // mid stop (a suppressed arrival does not hide the result behind it).
  let from = 0;
  for (let i = update.length - 2; i >= 0; i -= 1) {
    if (MID_STOP[update[i].t] === true && !update.slice(i + 1).some((fx) => MOVE_ABSORBED[fx.t] === true)) {
      from = i + 1;
      break;
    }
  }
  for (let i = from; i < update.length; i += 1) {
    if (END_REPORT[update[i].t] === true) return 'end';
  }
  return null;
}
