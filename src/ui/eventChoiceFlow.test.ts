import { describe, expect, it } from 'vitest';
import { decideEventChoicePress, decidePendingChoiceFlush, type EventChoicePressInput } from './eventChoiceFlow';

const idle: EventChoicePressInput = {
  stageLive: true,
  interactive: false,
  fxBusy: false,
  online: false,
  actionPending: false,
};

describe('decideEventChoicePress', () => {
  it('queues a press while the event intro narration still plays (solo/local)', () => {
    // The stage owns the post-update state; GameScreen.state is still the pre-event phase.
    expect(decideEventChoicePress({ ...idle, fxBusy: true })).toBe('queue');
  });

  it('sends at once once the update has been adopted', () => {
    expect(decideEventChoicePress({ ...idle, interactive: true })).toBe('send');
  });

  it('refuses a press when the stage no longer shows a live event', () => {
    expect(decideEventChoicePress({ ...idle, interactive: true, stageLive: false })).toBe('refuse');
    expect(decideEventChoicePress({ ...idle, fxBusy: true, stageLive: false })).toBe('refuse');
  });

  it('keeps the online intro lock (choices stay disabled until the host-timed intro ends)', () => {
    expect(decideEventChoicePress({ ...idle, fxBusy: true, online: true })).toBe('refuse');
  });

  it('does not queue while another action is still in flight', () => {
    expect(decideEventChoicePress({ ...idle, fxBusy: true, actionPending: true })).toBe('refuse');
  });

  it('does not queue while nothing is playing (not this seat, already answered)', () => {
    expect(decideEventChoicePress(idle)).toBe('refuse');
  });
});

describe('decidePendingChoiceFlush', () => {
  const live = {
    hasPending: true,
    stageLive: true,
    phaseIsEvent: true,
    stateEventId: 'evt-a',
    stageEventId: 'evt-a',
  };

  it('keeps a queued press when the board is not ready yet (報告 173b: never silently drop)', () => {
    // forceEnd()/watchdog calls setBusy(false) before applyState, so the adopted phase is still
    // the pre-event one while the stage is live. Dropping there lost the press.
    expect(decidePendingChoiceFlush({ ...live, phaseIsEvent: false, stateEventId: null, interactive: false })).toBe('wait');
    expect(decidePendingChoiceFlush({ ...live, interactive: false })).toBe('wait');
  });

  it('sends as soon as the seat can act', () => {
    expect(decidePendingChoiceFlush({ ...live, interactive: true })).toBe('send');
    expect(decidePendingChoiceFlush({ ...live, phaseIsEvent: false, stateEventId: null, interactive: true })).toBe('send');
  });

  it('drops only when the stage is gone or another event was adopted', () => {
    expect(decidePendingChoiceFlush({ ...live, stageLive: false, interactive: true })).toBe('drop');
    expect(decidePendingChoiceFlush({ ...live, stateEventId: 'evt-b', interactive: true })).toBe('drop');
    expect(decidePendingChoiceFlush({ ...live, hasPending: false, interactive: true })).toBe('drop');
  });
});
