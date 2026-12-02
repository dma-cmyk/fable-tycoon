// Compatibility-key contract for save migration and online peers (2026-12-02).
import { describe, expect, it } from 'vitest';
import { BOARD_VERSION, CARD_RULES_REVISION, isMigratableBoardVersion } from './board-version';

describe('board version', () => {
  it('carries the card revision and the year-fact revision', () => {
    expect(BOARD_VERSION).toMatch(new RegExp(`-c${CARD_RULES_REVISION}-y\\d+$`));
  });

  it('allows exactly the published same-board keys for local save migration', () => {
    const withoutYearFacts = BOARD_VERSION.replace(/-y\d+$/, '');
    const withoutCardRules = withoutYearFacts.replace(/-c\d+$/, '');
    expect(isMigratableBoardVersion(withoutYearFacts)).toBe(true);
    expect(isMigratableBoardVersion(withoutCardRules)).toBe(true);
    expect(isMigratableBoardVersion(BOARD_VERSION)).toBe(false);
    expect(isMigratableBoardVersion('b-deadbeef-c1-y1')).toBe(false);
  });
});