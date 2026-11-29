// The tap-to-continue gate: only a human's own choice result may stop the stage.
import { describe, expect, it } from 'vitest';
import { shouldTapWait } from './fxPacing';

const base = {
  inEvent: true,
  isResult: true,
  autoAdvance: true,
  belowFastForward: true,
  local: true,
  chosenByHuman: true,
  hasChoices: true,
  openedByCpu: false,
};

describe('shouldTapWait (report 107 send-back 2)', () => {
  it('waits for a tap on the result of a choice this human sent', () => {
    expect(shouldTapWait(base)).toBe(true);
  });

  it('never waits for an auto-applied event (no choices)', () => {
    expect(shouldTapWait({ ...base, hasChoices: false, chosenByHuman: false })).toBe(false);
  });

  it('never waits for a CPU-opened event, whatever state.current says', () => {
    expect(shouldTapWait({ ...base, openedByCpu: true })).toBe(false);
  });

  it('never waits when this client did not send the choice', () => {
    expect(shouldTapWait({ ...base, chosenByHuman: false })).toBe(false);
  });

  it('does not wait online, at 4x/8x, with auto-advance off, or outside an event result', () => {
    expect(shouldTapWait({ ...base, local: false })).toBe(false);
    expect(shouldTapWait({ ...base, belowFastForward: false })).toBe(false);
    expect(shouldTapWait({ ...base, autoAdvance: false })).toBe(false);
    expect(shouldTapWait({ ...base, isResult: false })).toBe(false);
    expect(shouldTapWait({ ...base, inEvent: false })).toBe(false);
  });
});
