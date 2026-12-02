/**
 * F14 message-window expression reactions.
 *
 * Every character ships 通常 / `_joy` / `_sad` sprites (68 characters, preloaded in the idle
 * tier), but the message window always showed the neutral face: the spoken line's mood only
 * reached the board portrait. This helper gives the window the line's own face (the sprite is
 * carried per line, so it reverts on the next line with no state to clean) and one hop of the
 * name plate. It is not a cue: one call from `playSay`, so it costs no timer and no extra wait.
 */

import { JOY_SPRITE_IDS, SAD_SPRITE_IDS } from '../assetManifest';
import { assetUrl } from '../format';
import { motionReduced } from '../motion';
import { effectiveFxIntensity } from './fxIntensity';

export type SpeakerMood = 'joy' | 'sad';

/** `LineKey`s that mean 「嬉しい」 / 「痛い」: the same pairs the board portrait already uses. */
const JOY_LINE_KEYS: Record<string, true> = { blue: true, buy: true, monopoly: true, goal: true, card: true };
const SAD_LINE_KEYS: Record<string, true> = { red: true, piper_hit: true, piper_get: true, lose: true };

/** Pure: the line's key → the face it asks for (null keeps the neutral sprite). */
export function speakerMoodForLineKey(lineKey: string | null | undefined): SpeakerMood | null {
  if (!lineKey) return null;
  if (JOY_LINE_KEYS[lineKey]) return 'joy';
  if (SAD_LINE_KEYS[lineKey]) return 'sad';
  return null;
}

/**
 * Variant sprite URL for a character, or null when that character has no such variant (or the
 * speaker is a narrator / NPC). Pure apart from `BASE_URL`.
 */
export function moodSpriteFor(
  characterId: string | null | undefined,
  mood: SpeakerMood | null | undefined,
): string | null {
  if (!characterId || !mood) return null;
  const available = mood === 'joy' ? JOY_SPRITE_IDS : SAD_SPRITE_IDS;
  if (!available.has(characterId)) return null;
  return assetUrl(`assets/chars/${characterId}_${mood}.webp`);
}

/** The sprite a line should show: the mood variant when it exists, else the neutral one. */
export function lineSpriteFor(
  characterId: string | null | undefined,
  mood: SpeakerMood | null,
  neutral: string | undefined,
): string | undefined {
  return moodSpriteFor(characterId, mood) ?? neutral;
}

/**
 * One hop of the name plate. Web Animations (not a CSS class) so consecutive lines restart
 * cleanly with no layout read and the QA seam can pin it. No-op in 控えめ / reduced motion.
 */
export function bounceSpeakerPlate(host: HTMLElement | null): Animation | null {
  if (!host || motionReduced() || effectiveFxIntensity() === 'calm') return null;
  const name = host.querySelector<HTMLElement>('.msgwin-name');
  if (!name) return null;
  try {
    return name.animate(
      [
        { transform: 'translateY(0) scale(1)', offset: 0 },
        { transform: 'translateY(-3px) scale(1.12)', offset: 0.42 },
        { transform: 'translateY(0) scale(1)', offset: 1 },
      ],
      { duration: 340, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
    );
  } catch {
    return null;
  }
}

export interface SpeakerReaction {
  readonly characterId: string;
  readonly mood: SpeakerMood;
  /** The hop, when the motion profile allows one. */
  readonly animation: Animation | null;
  /** Pins the hop at `atMs` for deterministic screenshots (QA seam). */
  freeze(atMs: number): void;
}

/**
 * QA/diagnostic helper: swaps the face of the message window that is on screen right now and
 * hops the name plate. The game itself passes the mood through `lineSpriteFor` per line, so
 * this is only used by the `?debug` seam and by nothing in the normal playback path.
 */
export function applySpeakerMood(
  host: HTMLElement | null,
  mood: SpeakerMood | null,
  characterId: string | null | undefined,
): SpeakerReaction | null {
  if (!host || !mood || !characterId) return null;
  const img = host.querySelector<HTMLImageElement>('.msgwin-portrait img');
  const sprite = moodSpriteFor(characterId, mood);
  if (img && sprite) {
    const base = img.dataset.fxBase ?? img.getAttribute('src') ?? '';
    if (!img.dataset.fxBase) img.dataset.fxBase = base;
    if (sprite !== base) {
      // A broken variant must not leave the window faceless: restore the line's own sprite.
      img.addEventListener(
        'error',
        () => {
          img.src = base;
          delete img.dataset.fxBase;
        },
        { once: true },
      );
      img.src = sprite;
      img.dataset.fxMood = mood;
    }
  }
  const animation = bounceSpeakerPlate(host);
  return {
    characterId,
    mood,
    animation,
    freeze(atMs: number): void {
      if (!animation) return;
      try {
        animation.pause();
        animation.currentTime = atMs;
      } catch {
        /* a finished animation is fine to skip */
      }
    },
  };
}

/**
 * QA seam (dev / `build:qa`), mirroring `__fableFx.freeze` for this non-cue effect: the showcase
 * opens a message window, calls `__fableMood.use('joy', charId)`, then `__fableMood.freeze(120)`.
 */
export interface SpeakerMoodSeam {
  use(mood: SpeakerMood, characterId?: string): boolean;
  freeze(atMs: number): void;
}

declare global {
  /** Dev / QA-build only; see `installSpeakerMoodSeam`. */
  // eslint-disable-next-line no-var
  var __fableMood: SpeakerMoodSeam | undefined;
}

export function installSpeakerMoodSeam(): SpeakerMoodSeam {
  let last: SpeakerReaction | null = null;
  const seam: SpeakerMoodSeam = {
    use(mood, characterId) {
      last = applySpeakerMood(document.querySelector<HTMLElement>('.msgwin'), mood, characterId ?? null);
      return last !== null;
    },
    freeze(atMs) {
      last?.freeze(atMs);
    },
  };
  globalThis.__fableMood = seam;
  return seam;
}

// QA seam: only dev and `build:qa` bundles expose it; the Pages build drops the call.
if (typeof document !== 'undefined' && __QA_HOOKS__) {
  installSpeakerMoodSeam();
}
