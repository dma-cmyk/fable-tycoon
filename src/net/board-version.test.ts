// Compatibility-key contract for save migration and online peers (2026-12-02).
import { describe, expect, it } from 'vitest';
import { BOARD_VERSION, CARD_RULES_REVISION, CHARACTER_ROSTER_REVISION, isMigratableBoardVersion } from './board-version';

describe('board version', () => {
  it('carries the card, year-fact and roster revisions', () => {
    expect(BOARD_VERSION).toMatch(new RegExp(`-c${CARD_RULES_REVISION}-y\\d+-r${CHARACTER_ROSTER_REVISION}$`));
  });

  it('pins literal published keys (not only the revision constants)', () => {
    const hash = BOARD_VERSION.split('-c')[0];
    expect(BOARD_VERSION).toBe(`${hash}-c1-y1-r2`);
    // 実在した 68 人版のキーはそのまま読み込める。未公開の次版は拒否する。
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r1`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1`)).toBe(true);
    expect(isMigratableBoardVersion(hash)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r3`)).toBe(false);
    expect(isMigratableBoardVersion(`${hash}-c2`)).toBe(false);
  });

  it('allows exactly the published same-board keys for local save migration', () => {
    const withoutRoster = BOARD_VERSION.replace(/-r\d+$/, '');
    const previousRoster = `${withoutRoster}-r1`;
    const withoutYearFacts = withoutRoster.replace(/-y\d+$/, '');
    const withoutCardRules = withoutYearFacts.replace(/-c\d+$/, '');
    expect(isMigratableBoardVersion(previousRoster)).toBe(true);
    expect(isMigratableBoardVersion(withoutRoster)).toBe(true);
    expect(isMigratableBoardVersion(withoutYearFacts)).toBe(true);
    expect(isMigratableBoardVersion(withoutCardRules)).toBe(true);
    expect(isMigratableBoardVersion(BOARD_VERSION)).toBe(false);
    expect(isMigratableBoardVersion('b-deadbeef-c1-y1-r1')).toBe(false);
  });
});