/**
 * Shared contracts for the presentation effects layer (`src/ui/fx`).
 *
 * Everything below is cosmetic: a cue reads the fx list and the public state, never writes
 * either. Online play stays deterministic because the host's `FX_MS` budget and the state
 * snapshots are untouched — effects only draw, and they never await inside the fx queue.
 */

import type { CardKind, Fx, SquareKind } from '../../core/types';

/** 「演出：派手 / 標準 / 控えめ」 (client-only). */
export type FxIntensity = 'flashy' | 'standard' | 'calm';

/**
 * One presentational beat. Cue kinds mirror the plan's effect ids; a slice implements the
 * kinds it owns and returns `null` for the rest, so every slice can land its `play()` calls
 * before the other slices have merged.
 */
export type FxCue =
  | { kind: 'purchase'; playerId: number; propertyId: string; monopoly: boolean }
  | { kind: 'monopoly'; playerId: number; cityName: string; characterId: string; propertyCount: number }
  | { kind: 'money'; playerId: number; delta: number; before: number; reason: string }
  | { kind: 'loss'; playerId: number; delta: number; before: number; reason: string }
  | { kind: 'eventEntrance'; eventKind: 'fable' | 'news' | 'history'; title: string }
  | { kind: 'eventResult'; actorId: number; update: readonly Fx[]; actorCash: number }
  | { kind: 'goal'; playerId: number; cityName: string; bonus: number; nodeId: string }
  | { kind: 'buyout'; buyerId: number; sellerId: number; propertyName: string; amount: number; brokeMonopoly: boolean }
  | { kind: 'piperFog'; level: 1 | 2 | 3; holderId: number }
  | { kind: 'cardUse'; cardId: string; cardKind: CardKind; name: string; playerId?: number; playerName?: string }
  | { kind: 'leaderChange'; fromId: number; toId: number; isLocal: boolean }
  | { kind: 'coronation'; winnerId: number; isLocalWinner: boolean }
  | { kind: 'diceLanded'; values: number[] }
  // F20 dust rides on F17's landing cue: the token that stopped and the vehicle of the last hop.
  // Both are optional so the plan's original 2-field cue keeps working.
  | { kind: 'landing'; nodeId: string; squareKind: SquareKind; playerId?: number; vehicle?: 'walk' | 'train' | 'ship' | 'plane' }
  | { kind: 'turnSpotlight'; playerId: number; isLocal: boolean }
  | { kind: 'monthPulse'; month: number };

export type FxCueKind = FxCue['kind'];

/**
 * The part of `FxPlayer`'s `PlaybackControl` a cue needs. `PlaybackControl` satisfies this
 * structurally, so `game.ts` can pass `control` straight to `play()`.
 */
export interface CueClock {
  readonly speed: number;
  readonly skipped: boolean;
  /** `PlaybackControl.compact`: non-null on the condensed CPU tier. */
  readonly compact?: unknown;
  /** Registers a cleanup for user skip; returns an unsubscribe. Never awaited. */
  onSkip(callback: () => void): () => void;
}

/** Handle for one running cue. `done` is for QA only — callers never await it. */
export interface CueHandle {
  close(): void;
  readonly done: Promise<void>;
}

/** The director's public surface (`src/ui/fx/fxDirector.ts`). `play` is synchronous. */
export interface FxScene {
  play(cue: FxCue, clock?: CueClock): CueHandle | null;
  clearAll(): void;
  destroy(): void;
}

export interface FxPoint {
  x: number;
  y: number;
}

/** Viewport-relative CSS-pixel box. */
export interface FxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Anchor lookup owned by `GameScreen` (it owns the map and the canvas). Points are already
 * translated to viewport CSS px; `null` means "do not draw there".
 */
export interface FxAnchorSource {
  /** The acting player's token, or null when it is in another realm / off screen. */
  playerPoint(playerId: number): FxPoint | null;
  /** A board node, or null when it is in another realm / off screen. */
  nodePoint(nodeId: string): FxPoint | null;
  /** Canvas box in viewport px, for effects that must clamp to the board. */
  canvasRect(): FxRect | null;
  /** Area that HUD chrome does not cover, in viewport px. */
  safeRect(): FxRect;
  /** The message window's box while it is visible (effects must not cover it). */
  messageRect(): FxRect | null;
  /** Board shake for big losses; the director scales it by the intensity profile. */
  shake(strength: number): void;
}