/**
 * The presentation director: one fixed, pointer-transparent root above modals (z 94) and
 * below the message window (z 96) / toasts (z 120), plus a registry of cue renderers.
 *
 * Design rules (plan §5/§6):
 * - `play()` is synchronous and never awaited by the fx queue, so effects cost 0 extra ms.
 * - Every cue owns its nodes and timers; skip / reset / watchdog / screen teardown closes all.
 * - Cue renderers only read state, never write it. Randomness is limited to particle scatter.
 */

import type { SfxName } from '../../audio/audio';
import type { CueClock, CueHandle, FxCue, FxCueKind, FxAnchorSource, FxPoint, FxScene } from './fxTypes';
import {
  applyFxIntensityAttribute,
  currentFxProfile,
  watchFxIntensity,
  type FxProfile,
} from './fxIntensity';
import {
  activeParticleCount,
  clearParticles,
  removeParticles,
  spawnParticles,
  type ParticleBurstOptions,
} from './fxParticles';
import { playLossCue, playMoneyCue, playPurchase } from './fxMoney';
import { playDiceSparks } from './fxDice';
import '../../styles/fx-core.css';
import '../../styles/fx-money.css';

/** Per-cue services handed to a renderer. Everything is scoped to the cue's own group. */
export interface FxCueContext {
  /** Absolutely positioned group for this cue (`.fx-cue`), inside the fixed root. */
  readonly el: HTMLElement;
  readonly profile: FxProfile;
  readonly anchors: FxAnchorSource;
  readonly clock: CueClock | null;
  /** Presentation speed (1 unless the player is fast-forwarding). */
  readonly speed: number;
  /** Runs `cb` once on close/skip; used for rAF loops and class removals. */
  onClose(cb: () => void): void;
  /** Schedules work that is cancelled if the cue closes first. */
  after(ms: number, cb: () => void): void;
  sfx(name: SfxName): void;
  /** Board shake, scaled by the intensity profile (no-op in 控えめ). */
  shake(strength: number): void;
  /** Budgeted particle burst inside this cue's group. */
  burst(origin: FxPoint, options: Omit<ParticleBurstOptions, 'limits'>): HTMLElement[];
  /** Full-screen colour flash permission: 派手 only, at most once per 2.5 s. */
  takeFlash(): boolean;
  closed(): boolean;
  /** Ends this cue now (after its authored duration, or on a state change). */
  close(): void;
}

/**
 * A cue implementation. Return `false` to decline (anchor off screen, value below the
 * threshold, ...): the director then removes the group and `play()` returns null.
 */
export type FxCueRenderer = (cue: FxCue, context: FxCueContext) => boolean | void;

/** Renderers are keyed by cue kind. Later slices register their own kinds from their module. */
const cueRenderers = new Map<FxCueKind, FxCueRenderer>();

/**
 * Registers (or replaces) the renderer for one cue kind. B/C/D slices call this at module
 * load; no edit to `fxDirector` is needed for their kinds.
 */
export function registerFxCue<K extends FxCueKind>(
  kind: K,
  renderer: (cue: Extract<FxCue, { kind: K }>, context: FxCueContext) => boolean | void,
): void {
  cueRenderers.set(kind, renderer as FxCueRenderer);
}

export interface FxDirectorOptions {
  anchors: FxAnchorSource;
  /** Existing SE only (`Audio.sfx`); the fx layer never touches voice. */
  sfx?: (name: SfxName) => void;
  /** Called after each cue with its synchronous construction cost (QA / `?debug=fx`). */
  onCue?: (cue: FxCue, costMs: number) => void;
}

interface ActiveCue {
  readonly el: HTMLElement;
  readonly cleanup: Set<() => void>;
  readonly timers: Set<number>;
  readonly done: Promise<void>;
  readonly resolve: () => void;
  close: () => void;
  closed: boolean;
}

const FLASH_INTERVAL_MS = 2500;

export class FxDirector implements FxScene {
  private readonly anchors: FxAnchorSource;
  private readonly options: FxDirectorOptions;
  private readonly active = new Set<ActiveCue>();
  private readonly detach: Array<() => void> = [];
  private root: HTMLDivElement | null = null;
  private destroyed = false;
  private lastFlashAt = -Infinity;
  private lastCueCostMs = 0;
  private lastCueKind: FxCueKind | null = null;

  constructor(options: FxDirectorOptions) {
    this.options = options;
    this.anchors = options.anchors;
    if (typeof document === 'undefined') return;
    applyFxIntensityAttribute();
    this.detach.push(
      watchFxIntensity((profile) => {
        // 「控えめ」 (or the OS preference) must stop running motion immediately.
        if (profile.intensity === 'calm') this.clearAll();
      }),
    );
    const onClear = (): void => this.clearAll();
    // FxPlayer dispatches these on skip / skipUpdate / reset, so every surface (not just the
    // cue that owns the current fx) drops its animation and the queue can advance.
    document.addEventListener('fable:fx-skip', onClear);
    document.addEventListener('fable:fx-reset', onClear);
    this.detach.push(() => {
      document.removeEventListener('fable:fx-skip', onClear);
      document.removeEventListener('fable:fx-reset', onClear);
    });
    // A hidden tab keeps its timers; the animation would play to nobody and memory would sit.
    const onVisibility = (): void => {
      if (document.hidden) this.clearAll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.detach.push(() => document.removeEventListener('visibilitychange', onVisibility));
  }

  /** QA seam: the last cue's synchronous construction cost (target <= 4 ms). */
  get lastCostMs(): number {
    return this.lastCueCostMs;
  }

  get lastCue(): FxCueKind | null {
    return this.lastCueKind;
  }

  get activeCues(): number {
    return this.active.size;
  }

  get particleCount(): number {
    return activeParticleCount();
  }

  /** Synced; callers must not await it. The cue closes itself at its authored duration. */
  play(cue: FxCue, clock?: CueClock): CueHandle | null {
    if (this.destroyed || typeof document === 'undefined') return null;
    const renderer = cueRenderers.get(cue.kind);
    if (!renderer) return null;
    const profile = currentFxProfile({ speed: clock?.speed, compact: clock?.compact != null });
    this.syncIntensityAttribute(profile);
    const root = this.ensureRoot();
    const started = performance.now();

    const el = document.createElement('div');
    el.className = `fx-cue fx-cue-${cue.kind} fx-${profile.intensity}`;
    root.append(el);

    const { promise: done, resolve: resolveDone } = Promise.withResolvers<void>();
    const entry: ActiveCue = {
      el,
      cleanup: new Set<() => void>(),
      timers: new Set<number>(),
      done,
      resolve: resolveDone,
      close: () => undefined,
      closed: false,
    };

    const close = (): void => {
      if (entry.closed) return;
      entry.closed = true;
      for (const cb of [...entry.cleanup]) {
        try {
          cb();
        } catch {
          /* cleanup must not break the director */
        }
      }
      entry.cleanup.clear();
      for (const timer of entry.timers) window.clearTimeout(timer);
      entry.timers.clear();
      el.remove();
      this.active.delete(entry);
      entry.resolve();
    };
    entry.close = close;

    const context: FxCueContext = {
      el,
      profile,
      anchors: this.anchors,
      clock: clock ?? null,
      speed: Math.max(1, clock?.speed ?? 1),
      onClose: (cb) => {
        if (entry.closed) cb();
        else entry.cleanup.add(cb);
      },
      after: (ms, cb) => {
        if (entry.closed) return;
        const timer = window.setTimeout(() => {
          entry.timers.delete(timer);
          if (entry.closed) return;
          try {
            cb();
          } catch {
            /* a broken visual must not stop the queue */
          }
        }, Math.max(0, Math.round(ms)));
        entry.timers.add(timer);
      },
      sfx: (name) => this.options.sfx?.(name),
      shake: (strength) => {
        if (profile.shake > 0) this.anchors.shake(strength * profile.shake);
      },
      burst: (origin, burstOptions) => {
        const nodes = spawnParticles(el, origin, {
          ...burstOptions,
          autoRelease: false,
          limits: { cue: profile.particles, scene: profile.sceneParticles, live: activeParticleCount() },
        });
        if (nodes.length === 0) return nodes;
        // The cue owns the release: closing early frees the slots, and a QA freeze (which
        // clears the cue's timers) can hold the burst for a screenshot.
        let released = false;
        const release = (): void => {
          if (released) return;
          released = true;
          removeParticles(nodes);
        };
        entry.cleanup.add(release);
        const flightMs = (burstOptions.durationMs ?? 520) * 1.4 + (burstOptions.delayMs ?? 0) + 60;
        const timer = window.setTimeout(() => {
          entry.timers.delete(timer);
          release();
        }, Math.round(flightMs));
        entry.timers.add(timer);
        return nodes;
      },
      takeFlash: () => {
        if (!profile.flash) return false;
        const now = performance.now();
        if (now - this.lastFlashAt < FLASH_INTERVAL_MS) return false;
        this.lastFlashAt = now;
        return true;
      },
      closed: () => entry.closed,
      close,
    };

    this.active.add(entry);
    if (clock) {
      const offSkip = clock.onSkip(close);
      entry.cleanup.add(offSkip);
    }

    let declined = false;
    try {
      declined = renderer(cue, context) === false;
    } catch (error) {
      // A cosmetic failure must never break the game or leak nodes.
      console.warn('[fx] cue failed', error);
      close();
      return null;
    }
    if (declined || entry.closed) {
      close();
      if (declined) return null;
    }
    this.lastCueCostMs = performance.now() - started;
    this.lastCueKind = cue.kind;
    this.options.onCue?.(cue, this.lastCueCostMs);
    return { close, done: entry.done };
  }

  /**
   * QA seam (`?debug`): pin every running cue to an exact point in its animation timeline and
   * stop its close timers, so screenshots frame the authored 0/150/450 ms states exactly.
   */
  freezeAt(atMs: number): void {
    for (const entry of this.active) {
      for (const timer of entry.timers) window.clearTimeout(timer);
      entry.timers.clear();
      for (const animation of entry.el.getAnimations({ subtree: true })) {
        try {
          animation.pause();
          animation.currentTime = atMs;
        } catch {
          /* an animation that has already finished is fine to skip */
        }
      }
    }
  }

  clearAll(): void {
    for (const entry of [...this.active]) entry.close();
    this.active.clear();
    clearParticles();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearAll();
    for (const detach of this.detach) {
      try {
        detach();
      } catch {
        /* ignore */
      }
    }
    this.detach.length = 0;
    this.root?.remove();
    this.root = null;
  }

  private ensureRoot(): HTMLDivElement {
    if (this.root) return this.root;
    const root = document.createElement('div');
    root.className = 'fx-cue-root';
    root.setAttribute('aria-hidden', 'true');
    document.body.append(root);
    this.root = root;
    return root;
  }

  private syncIntensityAttribute(profile: FxProfile): void {
    if (typeof document === 'undefined') return;
    if (document.documentElement.dataset.fxIntensity !== profile.intensity) {
      document.documentElement.dataset.fxIntensity = profile.intensity;
    }
  }
}

// Cue kinds owned by slice A. Other slices register theirs on their own module's load.
registerFxCue('purchase', playPurchase);
registerFxCue('money', playMoneyCue);
registerFxCue('loss', playLossCue);
registerFxCue('diceLanded', playDiceSparks);