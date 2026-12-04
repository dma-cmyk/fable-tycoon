import type { PublicState } from '../core/engine';
import type {Fx} from '../core/types';
import { CALM_MAX_HOLD_SCALE, calmHoldScale, catchUpMultiplier, DEFAULT_TEMPO_LEVEL, isUnhurried, type CompactDramaKind, type FxPacingLevel } from '../core/fxPacing';
import { FX_MS } from '../net/session-types';
import { voiceBudgetMs, voicePlaybackRate } from '../audio/voiceBudget';
import type { UiSettings } from './settings';
import { CpuTurnPacer, MAX_PACED_SPEED } from './cpuPacing';
import { stepStopAt, type StepStop } from './stepPacing';

/**
 * Plays ServerMsg.update fx sequentially, then adopts the authoritative state.
 * Presentation handlers live in the host (GameScreen); this class only owns ordering,
 * speed-up, skip and the queue.
 */

/** Platform timer handle (number in browsers, object under Node typings). */
type FxTimer = ReturnType<typeof globalThis.setTimeout>;

export interface FxUpdate {
  seq: number;
  /** Engine player id whose action produced the update (omitted by synthetic test updates). */
  by?: number;
  fx: Fx[];
  state: PublicState;
  deadline: number | null;
  gen?: number;
  /** true when this update is replayed from a late-join snapshot (already applied). */
  fromSnapshot?: boolean;
}

/** 一歩ずつ: one held group, passed to the host so it can show the 次へ slip. */
export interface StepPauseInfo {
  /** `mid` = the update continues after `fx`; `end` = the update's last fx just played. */
  at: StepStop;
  update: FxUpdate;
  fx: Fx;
  index: number;
}

/** Nominal 1x duration of one fx; used for the watchdog (2x + 5s). */
export function estimateFxDurationMs(fx: Fx): number {
  switch (fx.t) {
    case 'turn': return FX_MS.turn;
    case 'dice': return FX_MS.dice;
    case 'move': return Math.max(300, FX_MS.moveStep * Math.max(1, fx.path.length));
    case 'warp': return FX_MS.warp;
    case 'cash': return FX_MS.cash;
    case 'buy': return FX_MS.buy;
    case 'sell': return FX_MS.sell;
    case 'card_get': return FX_MS.card_get;
    case 'card_use': return FX_MS.card_use;
    case 'say': return FX_MS.sayBase + FX_MS.sayPerChar * [...fx.text].length;
    case 'event_open': return FX_MS.event_open;
    case 'event_close': return FX_MS.event_close;
    case 'goal': return FX_MS.goal;
    case 'destination': return Math.max(FX_MS.destination, 3200);
    case 'piper': return FX_MS.piper;
    case 'industry': return FX_MS.industry;
    case 'skip': return FX_MS.skip;
    case 'month': return FX_MS.month;
    case 'year_end': return FX_MS.year_end;
    case 'game_over': return FX_MS.game_over;
    case 'toast': return FX_MS.toast;
    case 'piper_roulette': return FX_MS.piper_roulette;
    case 'piper_disaster': return FX_MS.piper_disaster;
    case 'piper_gift': return FX_MS.piper_gift;
    case 'buyout': return FX_MS.buyout;
    case 'city_mod': return FX_MS.city_mod;
    case 'skill': return FX_MS.skill;
    case 'final_year': return FX_MS.final_year;
    case 'errand': return FX_MS.errand;
    case 'errand_done': return FX_MS.errand_done;
    default: return 800;
  }
}

export interface PlaybackControl {
  /** Waits `ms` scaled by the current presentation speed. Resolves early when the user skips. */
  wait(ms: number): Promise<void>;
  /**
   * Awaits a presentation promise (a camera tween, an image/voice, a modal close) with a bound:
   * resolves on settle, on skip, or after `ms` scaled by the current speed, whichever is first.
   * `ms` is the nominal 1x budget of that await.
   */
  bound(promise: Promise<unknown> | null | undefined, ms: number): Promise<void>;
  /** Waits until the user taps / presses skip (used by 台詞自動送りオフ). */
  waitManual(): Promise<void>;
  /** Pauses/resumes the watchdog while intentionally waiting on manual user advance. */
  setManualWait(waiting: boolean): void;
  /** Registers a cleanup/stop callback for the current fx; invoked exactly once on skip. */
  onSkip(callback: () => void): () => void;
  readonly skipped: boolean;
  readonly speed: number;
  /** Extra multiplier applied to `speed` because the current fx is routine CPU bookkeeping. */
  readonly accel: number;
  /** Compact presentation tier of the current fx (`null` = the full beat). */
  readonly compact: CompactDramaKind | null;
  /** Number of newer updates waiting behind the currently playing head. */
  readonly backlog: number;
  /**
   * Every fx of the update being played, in order. Event pacing reads it to tell an event line
   * from bookkeeping (see `isEventUpdate`), so a story beat is never compacted or cut.
   */
  readonly update: readonly Fx[];
}

export interface FxPlayerHost {
  settings(): UiSettings;
  /**
   * Playback tier for this device. Defaults to the saved テンポ setting; GameScreen supplies
   * {@link playbackTempoLevel} so an online じっくり never plays slower than the room's budget.
   */
  tempoLevel?(): FxPacingLevel;
  handleFx(fx: Fx, state: PublicState, control: PlaybackControl): Promise<void> | void;
  applyState(state: PublicState, deadline: number | null, seq: number, gen?: number): void;
  /** The state currently painted, i.e. the state before the update being played. */
  currentState?(): PublicState | null;
  /**
   * Presentation-only result beat after an update's state is adopted (skills / event choices).
   * The queue waits for it, so the next update cannot cut the result; a tap resolves it early.
   */
  showOutcome?(update: FxUpdate, before: PublicState | null, control: PlaybackControl): Promise<void> | void;
  setBusy(busy: boolean): void;
  setSkippable(skippable: boolean): void;
  onQueueChange(pending: number): void;
  /** Optional cleanup hook run when the watchdog force-terminates a stalled update. */
  onWatchdog?(update: FxUpdate): void;
  /**
   * Net worth (億) of the current leader, used by the 「大きすぎる固有技はフルで見せる」 rule.
   * Optional so tests can omit it (the rule then falls back to a fixed 40億 threshold).
   */
  leaderWorth?(state: PublicState): number;
  /**
   * 一歩ずつ: true when this device stops after each other-seat group and waits for 次へ.
   * GameScreen returns false online; the room's tempo is authoritative there.
   */
  stepMode?(): boolean;
  /** 一歩ずつ: true when `playerId` is a seat on this device — its own turns never gate. */
  stepOwnSeat?(playerId: number): boolean;
  /** 一歩ずつ: show the slip for this group; resolve when the player presses 次へ. */
  stepPause?(info: StepPauseInfo): Promise<void>;
  /** 一歩ずつ: release a shown slip without waiting (skip, reset, teardown). */
  stepCancel?(): void;
}

interface ActiveWait {
  resolve: () => void;
  timer: ReturnType<typeof globalThis.setTimeout>;
}

/** One fx's wall time inside an update, measured by FxPlayer (QA / `?debug=fx`). */
export interface FxStepStat {
  /** fx kind. */
  t: string;
  /** Wall time the handler held the queue. */
  ms: number;
  /** Speed-scaled nominal budget for this single fx. */
  budgetMs: number;
}

/** One adopted update's playback cost, measured by FxPlayer (QA / `?debug=fx`). */
export interface FxPlaybackStat {
  seq: number;
  gen: number | undefined;
  /** Per-fx wall times in play order. */
  fx: FxStepStat[];
  /** Sum of the nominal 1x durations of the update's fx. */
  estMs: number;
  /** Budget the update was given at the current speed (estMs / speed). */
  scaledMs: number;
  /** Wall time from starting the update to adopting its state. */
  wallMs: number;
  year: number;
  month: number;
  phase: string;
}

/** Playback stats kept for QA; old entries are dropped so a long game cannot grow memory. */
const MAX_PLAYBACK_STATS = 300;

/**
 * Minimum wall clock for the slow-update net. A real browser needs at least one frame (and
 * sometimes a long one) per fx, so a bound near zero would cut every presentation at 8x.
 */
const SLOW_UPDATE_FLOOR_MS = 2500;

/** Presentational beats that hold the whole screen and must give way first when the client is behind. */
const CUTIN_FX: Readonly<Record<string, true>> = {
  destination: true,
  errand: true,
  errand_done: true,
  goal: true,
  piper_roulette: true,
  piper_disaster: true,
  piper_gift: true,
  skill: true,
  final_year: true,
  city_mod: true,
  buyout: true,
};

/** True when the fx is a full-screen beat that can be cut short without losing information. */
export function isCutinFx(fx: Fx): boolean {
  return CUTIN_FX[fx.t] === true;
}

/** No queued update, shared so `control.update` never allocates. */
const NO_FX: readonly Fx[] = [];

/**
 * Wall clock one update spends on audio that cannot be sped up. Voice playback is capped at
 * `MAX_VOICE_RATE`, so a spoken line costs about the same at 2x as at 1x; 4x/8x skips the wait.
 */
export function updateVoiceWaitMs(fx: readonly Fx[], speed: number): number {
  const rate = Math.max(1, Number.isFinite(speed) ? speed : 1);
  if (rate >= 4) return 0;
  let voiceMs = 0;
  for (const item of fx) {
    if (item.t === 'say' && item.text) voiceMs += voiceBudgetMs(0, item.text, voicePlaybackRate(rate));
  }
  return Math.round(voiceMs);
}

/**
 * Wall clock one update may take before the player gives up on it and adopts the newest state.
 * Three times its speed-scaled budget, never below {@link SLOW_UPDATE_FLOOR_MS}. Voice lines are
 * added unscaled because playback is capped at 1.2x, so 2x/4x must not cut a spoken line.
 */
export function slowUpdateBudgetMs(fx: readonly Fx[], speed: number, holdScale = 1): number {
  const rate = Math.max(1, Number.isFinite(speed) ? speed : 1);
  let estimatedMs = 0;
  for (const item of fx) estimatedMs += estimateFxDurationMs(item);
  return Math.max(SLOW_UPDATE_FLOOR_MS, Math.round((estimatedMs * holdScale * 3) / rate)) + updateVoiceWaitMs(fx, rate);
}

export class FxPlayer {
  private queue: FxUpdate[] = [];
  private running = false;
  private active: ActiveWait | null = null;
  private manualResolve: (() => void) | null = null;
  private skipCallbacks = new Set<() => void>();
  private skipRequested = false;
  private skipUpdateRequested = false;
  private destroyed = false;
  private epoch = 0;
  private watchdogTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private slowTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private watchdogPaused = false;
  /**
   * 元ネタを読んでいる間などに次の状態を適用しないための保留（報告 174d）。
   * 理由ごとに安全網のタイマーを持ち、全部外れたら pump を再開する。
   */
  private readonly holds = new Map<string, FxTimer>();
  private holdWaiters: Array<() => void> = [];
  private activeUpdate: { update: FxUpdate; epoch: number; budgetMs: number; slowMs: number } | null = null;
  /** The fx currently holding the queue, when it is a full-screen cut-in that a backlog may cut. */
  private activeCutin: Fx | null = null;
  /** CPU routine fx are painted at `fxSpeed × the routine boost of this tier`. */
  private readonly pacer = new CpuTurnPacer();
  private activeBoost = 1;
  /** Fx currently holding the queue; じっくり reads it for its longer holds. */
  private activeFx: Fx | null = null;
  /** Compact tier of the fx being played (skills, buyouts, repeated drama). */
  private activeCompact: CompactDramaKind | null = null;
  private stats: FxPlaybackStat[] = [];
  private slowCount = 0;
  private updateStartedAt = 0;
  /** Wall clock by which the head update should be done; later waits are clamped to it. */
  private updateDeadlineAt = 0;

  constructor(private readonly host: FxPlayerHost) {}

  /** QA seam: the last {@link MAX_PLAYBACK_STATS} adopted updates, oldest first. */
  get playbackStats(): readonly FxPlaybackStat[] {
    return this.stats;
  }

  /** QA seam: how many updates tripped the slow-update net. */
  get slowUpdates(): number {
    return this.slowCount;
  }

  /** QA seam: the speed multiplier the player is using right now. */
  get currentSpeed(): number {
    return this.speedFactor();
  }

  get busy(): boolean {
    return this.running || this.queue.length > 0;
  }

  get pending(): number {
    return this.queue.length + (this.running ? 1 : 0);
  }

  enqueue(update: FxUpdate): void {
    if (this.destroyed) return;
    this.queue.push(update);
    this.host.onQueueChange(this.queue.length);
    if (
      this.running &&
      !this.watchdogPaused &&
      this.watchdogTimer === null &&
      this.activeUpdate &&
      this.activeUpdate.epoch === this.epoch
    ) {
      const active = this.activeUpdate;
      this.armWatchdog(active.update, active.epoch, active.budgetMs, active.slowMs);
    }
    // A full-screen cut-in must not keep the human waiting on new state that is already here:
    // two newer updates than the one being played means the room moved on, so it ends now.
    // (Same threshold as the backlog compression below, so both decisions agree.)
    if (this.running && this.catchUpAllowed() && this.queue.length > 2) this.cutActiveCutin();
    void this.pump();
  }

  /**
   * Ends the current full-screen cut-in early (backlog). The fx handler's own `onSkip` cleanup
   * closes its DOM and its bounded wait resolves, so the pump continues with the next fx.
   */
  private cutActiveCutin(): void {
    if (!this.activeCutin) return;
    this.activeCutin = null;
    this.skipRequested = true;
    this.runSkipCallbacks();
    this.finishActive();
  }

  /**
   * Snapshot / reconnect: abandon animations and apply immediately.
   * Registered presentation cleanups are run (not dropped) so an interrupted voice line,
   * dice overlay or similar does not outlive the state it belonged to.
   */
  reset(): void {
    this.clearWatchdog();
    this.clearHolds();
    this.activeUpdate = null;
    this.watchdogPaused = false;
    this.epoch++;
    this.host.stepCancel?.();
    this.announceFxEvent('fable:fx-reset');
    this.runSkipCallbacks();
    this.queue = [];
    this.finishActive();
    this.pacer.reset();
    this.activeBoost = 1;
    this.activeFx = null;
    this.activeCompact = null;
    this.activeCutin = null;
    this.updateDeadlineAt = 0;
    this.updateStartedAt = 0;
    this.skipRequested = false;
    this.skipUpdateRequested = false;
    this.running = false;
    this.host.setBusy(false);
    this.host.setSkippable(false);
    this.host.onQueueChange(0);
  }

  /**
   * Snapshot adoption: drop queued updates that the snapshot already covers so a reconnect
   * cannot replay a backlog of stale fx.
   */
  dropThrough(gen: number, seq: number): number {
    const before = this.queue.length;
    this.queue = this.queue.filter((update) => {
      const updateGen = update.gen ?? gen;
      if (updateGen < gen) return false;
      if (updateGen === gen && update.seq <= seq) return false;
      return true;
    });
    const dropped = before - this.queue.length;
    if (dropped > 0) this.host.onQueueChange(this.queue.length);
    return dropped;
  }

  skip(): boolean {
    if (!this.running) return false;
    // 自分で進めた: 元ネタの保留も解いて、次の状態へ進める。
    this.clearHolds();
    this.skipRequested = true;
    this.host.stepCancel?.();
    this.announceFxEvent('fable:fx-skip');
    this.runSkipCallbacks();
    this.finishActive();
    return true;
  }

  /** Skip every remaining fx in the currently playing update and immediately adopt its state. */
  skipUpdate(): boolean {
    if (!this.running) return false;
    this.clearHolds();
    this.skipUpdateRequested = true;
    this.skipRequested = true;
    this.host.stepCancel?.();
    this.announceFxEvent('fable:fx-skip');
    this.runSkipCallbacks();
    this.finishActive();
    return true;
  }

  /**
   * Hold the next state application (e.g. while the event's 「元ネタ」 is open) for at most
   * `timeoutMs`, so the reader is never stuck forever. Releasing early resumes immediately.
   */
  hold(reason: string, timeoutMs: number): void {
    if (this.destroyed) return;
    this.dropHold(reason);
    const timer = globalThis.setTimeout(() => this.release(reason), Math.max(1, timeoutMs));
    this.holds.set(reason, timer);
    // 台詞待ちの watchdog が保留中に状態を飛ばさないよう、いったん外す（armWatchdog が再設定を防ぐ）。
    this.clearWatchdog();
  }

  /** Release one hold; the pump resumes when no holds remain. */
  release(reason: string): void {
    if (!this.dropHold(reason)) return;
    if (this.holds.size > 0) return;
    const waiters = this.holdWaiters;
    this.holdWaiters = [];
    for (const wake of waiters) wake();
    // 途中の更新を保留していたなら、外れた時点で watchdog を張り直す。
    if (!this.watchdogPaused && this.activeUpdate && this.activeUpdate.epoch === this.epoch && !this.destroyed) {
      const active = this.activeUpdate;
      this.armWatchdog(active.update, active.epoch, active.budgetMs, active.slowMs);
    }
  }

  get held(): boolean {
    return this.holds.size > 0;
  }

  private dropHold(reason: string): boolean {
    const timer = this.holds.get(reason);
    if (timer === undefined) return false;
    globalThis.clearTimeout(timer);
    this.holds.delete(reason);
    return true;
  }

  private clearHolds(): void {
    for (const timer of this.holds.values()) globalThis.clearTimeout(timer);
    this.holds.clear();
    const waiters = this.holdWaiters;
    this.holdWaiters = [];
    for (const wake of waiters) wake();
  }

  private async waitForHolds(epoch: number): Promise<void> {
    while (this.holds.size > 0 && this.epoch === epoch && !this.destroyed) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.holdWaiters.push(resolve);
      await promise;
    }
  }

  /**
   * Presentation-only overlays (the fx layer's cue root) listen for these so a skip or a
   * resync closes them even when their cue is not the fx that owns the current step.
   */
  private announceFxEvent(name: 'fable:fx-skip' | 'fable:fx-reset'): void {
    if (typeof document === 'undefined') return;
    document.dispatchEvent(new CustomEvent(name));
  }

  private runSkipCallbacks(): void {
    const callbacks = [...this.skipCallbacks];
    this.skipCallbacks.clear();
    for (const callback of callbacks) {
      try {
        callback();
      } catch {
        /* presentation cleanup must not break the queue */
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.reset();
  }

  private finishActive(): void {
    if (this.active) {
      globalThis.clearTimeout(this.active.timer);
      const { resolve } = this.active;
      this.active = null;
      resolve();
    }
    if (this.manualResolve) {
      const resolve = this.manualResolve;
      this.manualResolve = null;
      resolve();
    }
  }

  private applyForcedEnd(update: FxUpdate): void {
    try {
      this.host.applyState(update.state, update.deadline, update.seq, update.gen);
    } catch {
      /* the watchdog must never throw out of the timer */
    }
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      globalThis.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.slowTimer !== null) {
      globalThis.clearTimeout(this.slowTimer);
      this.slowTimer = null;
    }
  }

  /**
   * Arms the two give-up timers for the head update:
   *  - `slowTimer` at 3x the speed-scaled budget (`[fx] slow update`): the client is merely behind.
   *  - `watchdogTimer` at the nominal emergency budget: a presentation promise never settled.
   * Both call {@link forceEnd}, which clears the other, so they can never fire twice.
   */
  private armWatchdog(update: FxUpdate, epoch: number, budgetMs: number, slowMs: number): void {
    this.activeUpdate = { update, epoch, budgetMs, slowMs };
    this.clearWatchdog();
    if (this.watchdogPaused || this.destroyed || this.holds.size > 0) return;
    this.slowTimer = globalThis.setTimeout(() => {
      this.slowTimer = null;
      this.forceEnd(update, epoch, `[fx] slow update seq=${update.seq} played past 3x its ${slowMs}ms budget; adopting the newest state`, true);
    }, Math.max(1, slowMs));
    this.watchdogTimer = globalThis.setTimeout(() => {
      this.watchdogTimer = null;
      this.forceEnd(update, epoch, `[fx] update seq=${update.seq} exceeded ${budgetMs}ms; skipping to its end state`);
    }, Math.max(1, budgetMs));
  }

  /** Applies the newest queued state and unlocks the UI. Shared by the slow net and the watchdog. */
  private forceEnd(update: FxUpdate, epoch: number, warning: string, slow = false): void {
    if (this.epoch !== epoch || this.destroyed) return;
    // Apply the NEWEST queued update's authoritative state (not the stalled head), otherwise
    // dropping later queued updates leaves the UI stuck on an old CPU turn while the room has
    // already advanced to the human player's turn.
    const latest = this.queue[this.queue.length - 1] ?? update;
    if (slow) this.slowCount += 1;
    console.warn(warning);
    this.epoch += 1; // make the in-flight pump stop before applying anything else
    this.clearHolds();
    this.slowTimer = null;
    this.activeUpdate = null;
    this.watchdogPaused = false;
    this.running = false;
    this.queue = [];
    this.skipRequested = false;
    this.skipUpdateRequested = false;
    this.runSkipCallbacks();
    this.finishActive();
    this.host.stepCancel?.();
    try {
      this.host.onWatchdog?.(latest);
    } catch {
      /* presentation cleanup must not prevent unlocking the UI */
    }
    this.host.setBusy(false);
    this.host.setSkippable(false);
    this.host.onQueueChange(0);
    this.applyForcedEnd(latest);
  }

  private setManualWait(waiting: boolean): void {
    if (this.watchdogPaused === waiting) return;
    this.watchdogPaused = waiting;
    if (waiting) {
      this.clearWatchdog();
    } else if (this.activeUpdate && this.activeUpdate.epoch === this.epoch && !this.destroyed && this.holds.size === 0) {
      const active = this.activeUpdate;
      this.armWatchdog(active.update, active.epoch, active.budgetMs, active.slowMs);
    }
  }

  /** 一歩ずつ: this update belongs to another seat and must wait for 次へ between groups. */
  private stepApplies(update: FxUpdate): boolean {
    if (this.host.stepMode?.() !== true) return false;
    if (update.fx.length === 0) return false;
    if (update.by === undefined) return true;
    return this.host.stepOwnSeat?.(update.by) !== true;
  }

  /**
   * Holds the queue on one group. The player owns this wall time: it is not counted against the
   * update's deadline and both give-up timers are re-armed afterwards with the pause added, so a
   * long read can never make the remaining fx collapse or trip the slow-update net.
   */
  private async holdForStep(info: StepPauseInfo, epoch: number): Promise<boolean> {
    const pause = this.host.stepPause;
    if (!pause) return true;
    const start = performance.now();
    this.setManualWait(true);
    try {
      await pause.call(this.host, info);
    } catch {
      /* a presentation gate must never wedge the queue */
    } finally {
      const paused = performance.now() - start;
      this.updateDeadlineAt += paused;
      if (this.activeUpdate) {
        this.activeUpdate.budgetMs += paused;
        this.activeUpdate.slowMs += paused;
      }
      if (this.epoch === epoch && !this.destroyed) this.setManualWait(false);
    }
    return this.epoch === epoch && !this.destroyed && !this.skipUpdateRequested;
  }

  /** QA: one row per adopted update so a slow cut-in can be identified after the fact. */
  private recordStat(update: FxUpdate, estimatedMs: number, speed: number, steps: FxStepStat[]): void {
    const wallMs = this.updateStartedAt > 0 ? performance.now() - this.updateStartedAt : 0;
    this.updateStartedAt = 0;
    this.stats.push({
      seq: update.seq,
      gen: update.gen,
      fx: steps,
      estMs: estimatedMs,
      scaledMs: estimatedMs / Math.max(1, speed),
      wallMs,
      year: update.state.year ?? 0,
      month: update.state.month ?? 0,
      phase: update.state.phase?.t ?? 'unknown',
    });
    if (this.stats.length > MAX_PLAYBACK_STATS) this.stats.splice(0, this.stats.length - MAX_PLAYBACK_STATS);
  }

  /**
   * The tier this device plays at. An online room caps じっくり at the host's own budget
   * (`playbackTempoLevel`), so this can differ from the saved setting only online.
   */
  private tempo(): FxPacingLevel {
    return this.host.tempoLevel?.() ?? this.host.settings().pacing ?? DEFAULT_TEMPO_LEVEL;
  }

  /** False in じっくり: no 2x race, no cut-in cut, no collapsing unseen updates. */
  private catchUpAllowed(): boolean {
    return catchUpMultiplier(this.tempo()) > 1;
  }

  private speedFactor(): number {
    const settings = this.host.settings();
    const backlog = this.queue.length;
    // DESIGN/UI: once two or more updates are waiting, play at 2x even if the setting is 1x.
    // じっくり keeps its own pace: the room waits for the human, so there is nothing to chase.
    const catchUp = backlog >= 2 ? catchUpMultiplier(this.tempo()) : 1;
    const base = Math.max(settings.fxSpeed, catchUp);
    // Routine CPU bookkeeping plays ~3x faster so the human is not forced to watch it.
    return Math.min(MAX_PACED_SPEED, base * this.activeBoost);
  }

  private controlFor(epoch: number): PlaybackControl {
    const player = this;
    const stale = () => player.destroyed || player.epoch !== epoch;
    const sleepScaled = (ms: number): Promise<void> => {
      if (stale() || ms <= 0) return Promise.resolve();
      // じっくり holds the beats the player must follow (turn change, cash) a little longer.
      const hold = calmHoldScale(player.activeFx, player.tempo());
      const scaled = Math.max(40, Math.round((ms * hold) / player.speedFactor()));
      // A busy main thread stretches every timer. Once the update is past its (3x) budget, stop
      // spending wall clock on presentation: waits collapse to the frame minimum so the queue
      // catches up instead of drifting further behind the room.
      const remaining = player.updateDeadlineAt - performance.now();
      const bounded = remaining > 0 ? Math.min(scaled, Math.max(40, Math.round(remaining))) : 40;
      const { promise, resolve } = Promise.withResolvers<void>();
      player.finishActive();
      const timer = globalThis.setTimeout(() => {
        if (player.active?.resolve === resolve) player.active = null;
        resolve();
      }, bounded);
      player.active = { resolve, timer };
      return promise;
    };
    return {
      get speed() {
        return player.speedFactor();
      },
      get accel() {
        return player.activeBoost;
      },
      get compact() {
        return player.activeCompact;
      },
      get backlog() {
        return Math.max(0, player.queue.length - 1);
      },
      get update() {
        return player.activeUpdate?.update.fx ?? NO_FX;
      },
      get skipped() {
        return player.skipRequested || stale();
      },
      wait: sleepScaled,
      bound(promise: Promise<unknown> | null | undefined, ms: number) {
        const timed = sleepScaled(ms);
        if (!promise) return timed;
        // Settling late must never leak an unhandled rejection; the wait is already bounded.
        void promise.catch(() => undefined);
        return Promise.race([promise.then(() => undefined).catch(() => undefined), timed]);
      },
      waitManual() {
        if (stale() || player.skipRequested) return Promise.resolve();
        const { promise, resolve } = Promise.withResolvers<void>();
        player.finishActive();
        player.manualResolve = resolve;
        return promise;
      },
      setManualWait(waiting: boolean) {
        if (stale()) return;
        player.setManualWait(waiting);
      },
      onSkip(callback: () => void) {
        if (player.skipRequested || stale()) {
          callback();
          return () => undefined;
        }
        player.skipCallbacks.add(callback);
        return () => player.skipCallbacks.delete(callback);
      },
    };
  }

  private async pump(): Promise<void> {
    if (this.running || this.destroyed) return;
    const epoch = this.epoch;
    this.running = true;
    this.host.setBusy(true);
    this.host.setSkippable(true);
    try {
      while (this.queue.length > 0 && !this.destroyed && this.epoch === epoch) {
        const update = this.queue[0];
        const beforeState = update.fromSnapshot ? null : this.host.currentState?.() ?? null;
        const level = this.tempo();
        const stepGated = this.stepApplies(update);
        const estimatedMs = update.fx.reduce((sum, fx) => sum + estimateFxDurationMs(fx), 0);
        // じっくり / 一歩ずつ's extra holds mean an update legitimately takes a little longer
        // than its nominal estimate; widen its deadline so the clamp does not cut them.
        const pacedEstimateMs = Math.round(estimatedMs * (isUnhurried(level) ? CALM_MAX_HOLD_SCALE : 1));
        const playbackSpeed = this.speedFactor();
        // Spoken lines cannot be sped up with the rest of the beat: budget their real wall time
        // into both the watchdog and the deadline, otherwise an event sequence would be declared
        // "slow" while it is doing exactly what 標準 promises (waiting for each line's voice).
        const voiceMs = updateVoiceWaitMs(update.fx, playbackSpeed);
        const watchdogMs = (pacedEstimateMs + voiceMs) * 2 + 8000;
        const slowMs = slowUpdateBudgetMs(update.fx, playbackSpeed, isUnhurried(level) ? CALM_MAX_HOLD_SCALE : 1);
        this.updateStartedAt = performance.now();
        // Waits shrink once the update has used its own scaled budget, so a slow frame does not
        // compound into the next fx. The 3x slow net stays as the give-up bound above.
        this.updateDeadlineAt =
          this.updateStartedAt +
          (Math.max(600, Math.round(pacedEstimateMs / Math.max(1, playbackSpeed))) + voiceMs);
        this.watchdogPaused = false;
        this.skipUpdateRequested = false;
        this.armWatchdog(update, epoch, watchdogMs, slowMs);
        const steps: FxStepStat[] = [];
        for (let index = 0; index < update.fx.length; index += 1) {
          const fx = update.fx[index];
          if (this.destroyed || this.epoch !== epoch || this.skipUpdateRequested) break;
          this.skipCallbacks.clear();
          this.skipRequested = false;
          // CPU routine bookkeeping plays faster; `turn` fx also update the paced actor.
          this.activeBoost = this.pacer.speedFor(fx, update.state, {
            update: update.fx,
            level,
            ...(this.host.leaderWorth
              ? { leaderWorth: (state: PublicState) => this.host.leaderWorth!(state) }
              : {}),
          });
          this.activeFx = fx;
          this.activeCompact = this.pacer.compactBeat;
          this.activeCutin = isCutinFx(fx) ? fx : null;
          this.host.setSkippable(true);
          const stepStart = performance.now();
          const budgetMs = estimateFxDurationMs(fx) / Math.max(1, playbackSpeed);
          try {
            await this.host.handleFx(fx, update.state, this.controlFor(epoch));
          } catch {
            // A presentation handler must not wedge the game. Continue to the next fx.
          } finally {
            if (this.epoch === epoch) this.setManualWait(false);
            steps.push({ t: fx.t, ms: performance.now() - stepStart, budgetMs });
          }
          // 一歩ずつ: hold after the group that just played. The room is gated separately by
          // the progress report, which only goes out once this update is adopted.
          if (stepGated && !this.skipRequested && this.epoch === epoch) {
            const stop = stepStopAt(update.fx, index);
            if (stop) {
              const keepsGoing = await this.holdForStep({ at: stop, update, fx, index }, epoch);
              if (!keepsGoing) break;
            }
          }
        }
        this.activeCutin = null;
        this.activeFx = null;
        this.activeBoost = 1;
        this.activeCompact = null;
        if (this.epoch !== epoch) return;
        this.skipUpdateRequested = false;
        this.clearWatchdog();
        this.activeUpdate = null;
        this.finishActive();
        this.skipCallbacks.clear();
        this.queue.shift();
        // When 3+ newer updates pile up behind the finished update, collapse obsolete middle updates
        // and jump straight to the latest so slow clients never fall tens of seconds behind.
        if (this.catchUpAllowed() && this.queue.length > 2) {
          this.queue = [this.queue[this.queue.length - 1]];
        }
        this.host.onQueueChange(this.queue.length);
        // 元ネタを読んでいる間は次の状態を適用しない（ソロ/ローカルのみ。安全網は hold 側）。
        if (this.holds.size > 0) {
          this.clearWatchdog();
          await this.waitForHolds(epoch);
          if (this.epoch !== epoch || this.destroyed) return;
        }
        if (!this.destroyed) {
          try {
            this.host.applyState(update.state, update.deadline, update.seq, update.gen);
          } catch {
            // A state paint failure must never leave FxPlayer permanently wedged in busy=true.
          }
          this.recordStat(update, estimatedMs, playbackSpeed, steps);
          if (this.host.showOutcome) {
            try {
              await this.host.showOutcome(update, beforeState, this.controlFor(epoch));
            } catch {
              // A presentation-only result must never wedge the queue.
            }
          }
        }
      }
    } finally {
      // CRITICAL: never mutate watchdog or queue state if reset()/watchdog started a newer epoch.
      if (this.epoch === epoch) {
        this.clearWatchdog();
        this.activeUpdate = null;
        this.watchdogPaused = false;
        this.running = false;
        this.host.setBusy(false);
        this.host.setSkippable(false);
        if (this.queue.length > 0 && !this.destroyed) void this.pump();
      }
    }
  }
}