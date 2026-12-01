/**
 * How a press on one of the event stage's choices must be handled right now.
 *
 * The stage opens on the `event_open` fx, but `GameScreen.state` only adopts the update after
 * every fx of it has played — the intro narration can hold that back for tens of seconds. A
 * press therefore cannot be judged against the *adopted* phase: during the intro it is still
 * the phase before the event (`choose_dest`, `turn_start`, …), even though the stage's own
 * state already is `event`. 報告 172: that mismatch dropped the press while the panel had
 * already locked itself ("選択を送信しました…"), and the event never finished.
 */
export type EventChoicePress = 'send' | 'queue' | 'refuse';

export interface EventChoicePressInput {
  /**
   * The stage itself still shows this event's choice phase (`EventPanel.choiceLive`). This is
   * the only source of truth for "the event is live": it is the state the stage was opened
   * with, which is the post-update state even while the update is still playing.
   */
  stageLive: boolean;
  /** `GameScreen.interactiveNow()`: adopted state, no fx, no action in flight, this seat's turn. */
  interactive: boolean;
  /** Presentation is still playing (`GameScreen.fxBusy`). */
  fxBusy: boolean;
  /** Online rooms keep the host-timed intro lock (report 101): choices stay disabled until it ends. */
  online: boolean;
  /** An earlier action is still waiting for its answer. */
  actionPending: boolean;
  /** The board is being re-synced (`appliedGen !== latestGen`): `sendAction` would refuse it. */
  staleBoard?: boolean;
}

/**
 * - `send`: act now.
 * - `queue`: local/solo early pick while the intro still plays — remember it, stop the narration
 *   and send once the update has been adopted (`GameScreen.flushPendingEventChoice`).
 * - `refuse`: not actionable; the panel must stay pressable instead of locking itself.
 */
export function decideEventChoicePress(input: EventChoicePressInput): EventChoicePress {
  if (!input.stageLive || input.staleBoard === true) return 'refuse';
  if (input.interactive) return 'send';
  if (input.online || input.actionPending) return 'refuse';
  if (!input.fxBusy) return 'refuse';
  return 'queue';
}
/**
 * What to do with a choice that was pressed during the intro and is waiting for the board.
 *
 * 報告 173b: the wait used to be dropped whenever the board was not ready at the moment the fx
 * queue drained — a watchdog / slow-update adoption (`forceEnd`) calls `setBusy(false)` *before*
 * `applyState`, so the adopted phase is still the pre-event one and the press vanished while the
 * stage stayed open with enabled choices (the player had to press again).
 */
export type PendingChoiceFlush = 'send' | 'wait' | 'drop';

export interface PendingChoiceFlushInput {
  hasPending: boolean;
  /** The stage is still open on the event the pending press belongs to. */
  stageLive: boolean;
  /** Adopted state's phase is `event`. */
  phaseIsEvent: boolean;
  /** Adopted state's event id (null when the phase is not an event). */
  stateEventId: string | null;
  /** The event id of the open stage / of the pending press. */
  stageEventId: string | null;
  /** This seat may act now (no fx, no action in flight, own turn). */
  interactive: boolean;
}

/**
 * `wait` keeps the press (and the 「選択を送信しました…」 lock) until the board is ready;
 * `drop` is reserved for "the stage is gone or another event was adopted", where the press can
 * never be valid any more.
 */
export function decidePendingChoiceFlush(input: PendingChoiceFlushInput): PendingChoiceFlush {
  if (!input.hasPending) return 'drop';
  if (!input.stageLive) return 'drop';
  if (input.phaseIsEvent && input.stateEventId !== input.stageEventId) return 'drop';
  return input.interactive ? 'send' : 'wait';
}
