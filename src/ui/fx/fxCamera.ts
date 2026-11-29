/**
 * F19 — camera pans for board moments.
 *
 * The camera only ever *pans*: `focusNode` is called without a zoom, so the land layer's zoom
 * bucket never changes (a bucket change re-rasters 100–300 ms of terrain tiles on the phone).
 * 標準 and 控えめ keep the camera still (plan §7.1: camera pans are 派手 only). Returning the
 * camera to the actor stays with `GameScreen.scheduleReturnToActor`, so a skipped fx still
 * restores the view exactly as it did before.
 */

import { currentFxProfile } from './fxIntensity';

/** The slice of `MapView` a pan needs. Structural so tests need no renderer. */
export interface FxCameraMap {
  focusNode(nodeId: string, opts?: { zoom?: number; ms?: number }): Promise<void> | void;
}

export interface PanOptions {
  /** Pan duration at 1x, already divided by the presentation speed by the caller. */
  ms?: number;
  /** Presentation speed; only lowers the effective intensity (4x+ never pans). */
  speed?: number;
}

/** True when the current intensity is allowed to move the camera (派手 only). */
export function cameraPans(speed?: number): boolean {
  return currentFxProfile({ speed }).camera;
}

/**
 * Pans to a node at the current zoom. Returns false when this intensity keeps the camera
 * still (so the caller does not schedule a return that would yank the view).
 */
export function panOnly(
  map: FxCameraMap | null | undefined,
  nodeId: string,
  options: PanOptions = {},
): boolean {
  if (!map || !nodeId || !cameraPans(options.speed)) return false;
  const ms = Math.max(120, Math.round(options.ms ?? 350));
  // No `zoom` key on purpose: passing one would re-bucket the terrain tiles.
  void map.focusNode(nodeId, { ms });
  return true;
}