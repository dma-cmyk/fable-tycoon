/**
 * 「演出：派手 / 標準 / 控えめ」 resolution and the particle/node budgets it implies.
 *
 * The stored preference is only one input. OS prefers-reduced-motion, the presentation speed
 * (4x/8x has no time for animation) and the condensed CPU tier can all lower the effective
 * intensity; the stored value is preserved so a phone that was forced to `calm` at 8x goes
 * back to 派手 at 1x.
 */

import { uiSettings, type UiSettings } from '../settings';
import type { FxIntensity } from './fxTypes';

export const FX_INTENSITIES: readonly FxIntensity[] = ['calm', 'standard', 'flashy'];

/** How many particles one cue may spawn, and how many may be alive at once (plan §7.1). */
const PARTICLE_CAPS: Record<FxIntensity, { cue: number; scene: number; nodes: number }> = {
  flashy: { cue: 24, scene: 48, nodes: 35 },
  standard: { cue: 12, scene: 24, nodes: 20 },
  calm: { cue: 0, scene: 0, nodes: 6 },
};

/** A phone / 4GB-class device halving (§8 decision 2) keeps the setting on 派手. */
const LOW_MEMORY_CUE = 12;
const LOW_MEMORY_SCENE = 32;

export interface FxProfile {
  /** What the device actually gets after OS / speed / tier overrides. */
  readonly intensity: FxIntensity;
  /** The saved setting, unchanged by overrides. */
  readonly setting: FxIntensity;
  readonly lowMemory: boolean;
  /** Max particles one cue may spawn. */
  readonly particles: number;
  /** Max particles alive across all cues. */
  readonly sceneParticles: number;
  /** Soft DOM-node budget per cue for QA. */
  readonly nodes: number;
  readonly flash: boolean;
  /** 0 = no shake, 1 = full. */
  readonly shake: number;
  readonly camera: boolean;
}

export interface FxIntensityInput {
  setting?: FxIntensity;
  reducedMotion?: boolean;
  osReducedMotion?: boolean;
  /** Presentation speed from the player (`1 | 2 | 4 | 8`). */
  speed?: number;
  /** `PlaybackControl.compact !== null`: condensed CPU tier. */
  compact?: boolean;
  lowMemory?: boolean;
}

export interface FxProfileOptions {
  speed?: number;
  compact?: boolean;
}

const isFxIntensity = (value: unknown): value is FxIntensity =>
  value === 'flashy' || value === 'standard' || value === 'calm';

/** 0 = calm, 1 = standard, 2 = flashy. */
export function intensityRank(intensity: FxIntensity): number {
  return intensity === 'flashy' ? 2 : intensity === 'standard' ? 1 : 0;
}

/** The lower of two intensities. */
export function minFxIntensity(a: FxIntensity, b: FxIntensity): FxIntensity {
  return intensityRank(a) <= intensityRank(b) ? a : b;
}

/** The stored preference (`fable.ui.settings.fxIntensity`), defaulting to 派手. */
export function readFxIntensity(): FxIntensity {
  const value = uiSettings().fxIntensity;
  return isFxIntensity(value) ? value : 'flashy';
}

/**
 * Pure resolution of the effective intensity. Kept separate from the DOM so the settings
 * matrix is unit-testable: OS reduce > speed >= 4 > compact > stored setting.
 */
export function resolveFxIntensity(input: FxIntensityInput = {}): FxIntensity {
  if (input.reducedMotion === true || input.osReducedMotion === true) return 'calm';
  const speed = Number.isFinite(input.speed) ? Math.max(1, input.speed as number) : 1;
  if (speed >= 4) return 'calm';
  const setting: FxIntensity = isFxIntensity(input.setting) ? input.setting : 'flashy';
  return input.compact === true ? minFxIntensity(setting, 'standard') : setting;
}

/** Pure profile resolution (caps, flash/shake/camera permissions). */
export function resolveFxProfile(input: FxIntensityInput = {}): FxProfile {
  const setting: FxIntensity = isFxIntensity(input.setting) ? input.setting : 'flashy';
  const intensity = resolveFxIntensity({ ...input, setting });
  const lowMemory = input.lowMemory === true;
  const caps = PARTICLE_CAPS[intensity];
  return {
    intensity,
    setting,
    lowMemory,
    particles: lowMemory ? Math.min(caps.cue, LOW_MEMORY_CUE) : caps.cue,
    sceneParticles: lowMemory ? Math.min(caps.scene, LOW_MEMORY_SCENE) : caps.scene,
    nodes: caps.nodes,
    flash: intensity === 'flashy',
    shake: intensity === 'flashy' ? 1 : intensity === 'standard' ? 0.4 : 0,
    camera: intensity === 'flashy',
  };
}

/** Per-cue particle allowance (0 for calm). */
export function particleCap(profile: FxProfile): number {
  return Math.max(0, profile.particles);
}

export function effectiveFxIntensity(options: FxProfileOptions = {}): FxIntensity {
  return currentFxProfile(options).intensity;
}

/** Reads localStorage + the OS media query; safe in a DOM-less unit test. */
export function currentFxProfile(options: FxProfileOptions = {}): FxProfile {
  const settings: UiSettings = uiSettings();
  return resolveFxProfile({
    setting: isFxIntensity(settings.fxIntensity) ? settings.fxIntensity : 'flashy',
    reducedMotion: settings.reducedMotion === true,
    osReducedMotion: osPrefersReducedMotion(),
    speed: options.speed,
    compact: options.compact === true,
    lowMemory: isLowMemoryDevice(),
  });
}

/** `prefers-reduced-motion: reduce`, guarded for node tests. */
export function osPrefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/**
 * True on a phone or a 4 GB-class device. `deviceMemory` is Chromium-only; Safari phones
 * fall back to the narrow viewport, which is the same class of device for this budget.
 */
export function isLowMemoryDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (typeof memory === 'number' && Number.isFinite(memory)) return memory <= 4;
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 899px)').matches
    : false;
}

/**
 * Calm shows the final frame only (no animation). The frame stays for the authored duration
 * so the stamp text / amount is still readable — the plan's 120 ms is the motion budget, not
 * the reading time.
 */
export function fxDurationMs(_profile: FxProfile, baseMs: number): number {
  return baseMs;
}

/**
 * Re-renders the shared `data-fx-intensity` attribute used by CSS-only effects (the dice ring,
 * for example). Called by the director on construction and whenever the preference changes.
 */
export function applyFxIntensityAttribute(profile: FxProfile = currentFxProfile()): FxIntensity {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.fxIntensity = profile.intensity;
  }
  return profile.intensity;
}

/** Settings dialog calls this after saving so CSS-only effects repaint immediately. */
export function notifyFxIntensityChanged(): void {
  applyFxIntensityAttribute();
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent('fable:fx-intensity-changed'));
  }
}

/**
 * Fires on OS reduce-motion changes and on setting changes. Returns an unsubscribe.
 * Used by the director to stop running animations when the user switches to 控えめ.
 */
export function watchFxIntensity(callback: (profile: FxProfile) => void): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onChange = (): void => {
    const profile = currentFxProfile();
    applyFxIntensityAttribute(profile);
    callback(profile);
  };
  media.addEventListener?.('change', onChange);
  document.addEventListener('fable:fx-intensity-changed', onChange);
  document.addEventListener('fable:motion-changed', onChange);
  return () => {
    media.removeEventListener?.('change', onChange);
    document.removeEventListener('fable:fx-intensity-changed', onChange);
    document.removeEventListener('fable:motion-changed', onChange);
  };
}