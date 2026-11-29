/**
 * F18 — 既存 SE の正しい割当.
 *
 * Ten SE files already ship that the game never played (tornado, portal, rocket_launch,
 * plane_whoosh, shop_bell, throw, train_horn, …). This module is the one place that maps a
 * game moment to one of them. It only names existing assets; `Audio.sfx` is called by the
 * screen, and nothing here touches voice, state or the fx queue.
 */

import type { EmoteAnim } from '../../core/types';
import type { FxIntensity } from './fxTypes';
import type { SfxName } from '../../audio/audio';

/** `fx.t === 'warp'`'s `via` (the same six the map animates). */
export type WarpVia = 'plane' | 'rocket' | 'carpet' | 'event' | 'tornado' | 'realm';

/**
 * Plan F18: the vehicle's own recording instead of one generic `event` for every warp.
 * Unknown values fall back to `event`, which is what the game played for all of them before.
 */
export function warpSfx(via: WarpVia | undefined): SfxName {
  switch (via) {
    case 'tornado':
      return 'tornado';
    case 'rocket':
      return 'rocket_launch';
    case 'plane':
      return 'plane_whoosh';
    case 'carpet':
    case 'realm':
      return 'portal';
    default:
      return 'event';
  }
}

/** The card shop's door bell (previously silent). */
export function shopSfx(): SfxName {
  return 'shop_bell';
}

/** A thrown emote lands «pop» + «whoosh»; every other emote keeps the single existing pop. */
export function emoteSfx(anim: EmoteAnim | undefined | null): SfxName | null {
  return anim === 'throw' ? 'throw' : null;
}

/**
 * The rail departure horn: 派手 only, and at most once every three rounds so a 4-dice game does
 * not honk on every turn (plan F18). `lastRound` is the round the horn last played, `null` before
 * the first one.
 */
export function trainHornDue(round: number, lastRound: number | null, intensity: FxIntensity): boolean {
  if (intensity !== 'flashy') return false;
  if (!Number.isFinite(round)) return false;
  if (lastRound === null) return true;
  return round - lastRound >= 3;
}