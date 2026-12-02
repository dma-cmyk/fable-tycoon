/** Client-only preferences: presentation speed, chat visibility, per-seat mute. */

import { DEFAULT_TEMPO_LEVEL, type FxTempoLevel } from '../core/fxPacing';
import type { FxIntensity } from './fx/fxTypes';

export type FxSpeed = 1 | 2 | 4 | 8;

export interface UiSettings {
  fxSpeed: FxSpeed;
  autoAdvance: boolean;
  showChat: boolean;
  /** Prefer calmer UI motion. OS prefers-reduced-motion is honored on top of this. */
  reducedMotion: boolean;
  /**
   * テンポ: how CPU turns, lines and the beats between them are presented. `calm` (じっくり) never
   * speeds a CPU up and turns the 2x catch-up off; `step` (一歩ずつ) uses the same unhurried
   * timings and additionally waits for the player to press 次へ after each other-seat beat.
   * 標準/さくさく keep their old speed. Local rooms bind it on both sides; an online room caps
   * calm/step at its own budget and never gates (see `src/core/fxPacing.ts`). Absent = 標準.
   */
  pacing?: FxTempoLevel;
  /**
   * 「演出：派手 / 標準 / 控えめ」. Client presentation only; OS reduced-motion and 4x/8x
   * can lower the effective value without changing this preference. Absent = 派手.
   */
  fxIntensity?: FxIntensity;
  /** 全画面表示. Re-applied on the first gesture of the next visit; any exit clears it. */
  fullscreen?: boolean;
}

export interface MuteFlags {
  chat: boolean;
  emote: boolean;
  voice: boolean;
}

const SETTINGS_KEY = 'fable.ui.settings';
const NAME_KEY = 'fable.player.name';
const MUTE_PREFIX = 'fable.mute.';

const DEFAULT_SETTINGS: UiSettings = {
  fxSpeed: 1,
  autoAdvance: true,
  showChat: true,
  reducedMotion: false,
  pacing: DEFAULT_TEMPO_LEVEL,
  fxIntensity: 'flashy',
};

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

export function readUiSettings(): UiSettings {
  const raw = readJson(SETTINGS_KEY);
  const out: UiSettings = { ...DEFAULT_SETTINGS };
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    if (record.fxSpeed === 2 || record.fxSpeed === 4 || record.fxSpeed === 8 || record.fxSpeed === 1) {
      out.fxSpeed = record.fxSpeed;
    }
    if (typeof record.autoAdvance === 'boolean') out.autoAdvance = record.autoAdvance;
    if (typeof record.showChat === 'boolean') out.showChat = record.showChat;
    if (typeof record.reducedMotion === 'boolean') out.reducedMotion = record.reducedMotion;
    if (record.pacing === 'calm' || record.pacing === 'step' || record.pacing === 'standard' || record.pacing === 'brisk') {
      out.pacing = record.pacing;
    }
    if (record.fxIntensity === 'flashy' || record.fxIntensity === 'standard' || record.fxIntensity === 'calm') {
      out.fxIntensity = record.fxIntensity;
    }
    if (typeof record.fullscreen === 'boolean') out.fullscreen = record.fullscreen;
  }
  return out;
}

let cachedSettings: UiSettings | null = null;

export function uiSettings(): UiSettings {
  cachedSettings ??= readUiSettings();
  return cachedSettings;
}

export function saveUiSettings(patch: Partial<UiSettings>): UiSettings {
  const next = { ...uiSettings(), ...patch };
  cachedSettings = next;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* storage full / disabled */
  }
  return next;
}

export function readSavedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* ignore */
  }
}

export function readMute(roomId: string, seat: number): MuteFlags {
  const raw = readJson(`${MUTE_PREFIX}${roomId}.${seat}`);
  const out: MuteFlags = { chat: false, emote: false, voice: false };
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    if (record.chat === true) out.chat = true;
    if (record.emote === true) out.emote = true;
    if (record.voice === true) out.voice = true;
  }
  return out;
}

export function writeMute(roomId: string, seat: number, flags: MuteFlags): void {
  try {
    localStorage.setItem(`${MUTE_PREFIX}${roomId}.${seat}`, JSON.stringify(flags));
  } catch {
    /* ignore */
  }
}

/** `?speed=8` is used by automated playtests; accepted values 1/2/4/8. */
export function urlFxSpeed(): FxSpeed | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('speed');
  if (!raw) return null;
  const value = Number(raw);
  return value === 1 || value === 2 || value === 4 || value === 8 ? value : null;
}

export function effectiveFxSpeed(): FxSpeed {
  return urlFxSpeed() ?? uiSettings().fxSpeed;
}

/** テンポ with the default filled in. */
export function effectiveTempoLevel(): FxTempoLevel {
  return uiSettings().pacing ?? DEFAULT_TEMPO_LEVEL;
}

export function effectiveUiSettings(): UiSettings {
  return { ...uiSettings(), fxSpeed: effectiveFxSpeed() };
}
