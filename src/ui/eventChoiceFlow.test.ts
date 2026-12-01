import { describe, expect, it } from 'vitest';
import { decideEventChoicePress, type EventChoicePressInput } from './eventChoiceFlow';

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