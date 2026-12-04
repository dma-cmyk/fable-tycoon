// Compatibility-key contract for save migration and online peers (2026-12-03).
import { describe, expect, it } from 'vitest';
import {
  BOARD_VERSION,
  CARD_RULES_REVISION,
  CHARACTER_ROSTER_REVISION,
  EVENT_POOL_REVISION,
  SKILL_RULES_REVISION,
  isMigratableBoardVersion,
} from './board-version';

describe('board version', () => {
  it('carries the card, year-fact, roster, event-pool and skill-rules revisions', () => {
    expect(BOARD_VERSION).toMatch(
      new RegExp(
        `-c${CARD_RULES_REVISION}-y\\d+-r${CHARACTER_ROSTER_REVISION}-e${EVENT_POOL_REVISION}-s${SKILL_RULES_REVISION}$`,
      ),
    );
  });

  it('pins literal published keys (not only the revision constants)', () => {
    const hash = BOARD_VERSION.split('-c')[0];
    expect(BOARD_VERSION).toBe(`${hash}-c1-y1-r2-e2-s1`);
    // 実在した旧キーはそのまま読み込める。未公開の次版は拒否する。
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r2-e2`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r2-e1`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r2`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r1`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1`)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1`)).toBe(true);
    expect(isMigratableBoardVersion(hash)).toBe(true);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r2-e2-s2`)).toBe(false);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r2-e3`)).toBe(false);
    expect(isMigratableBoardVersion(`${hash}-c1-y1-r3-e2`)).toBe(false);
    expect(isMigratableBoardVersion(`${hash}-c2-y1-r2-e2`)).toBe(false);
  });

  it('allows exactly the published same-board keys for local save migration', () => {
    const withoutSkills = BOARD_VERSION.replace(/-s\d+$/, '');
    const withoutEvents = withoutSkills.replace(/-e\d+$/, '');
    const previousRoster = `${withoutEvents.replace(/-r\d+$/, '')}-r1`;
    const withoutRoster = withoutEvents.replace(/-r\d+$/, '');
    const withoutYearFacts = withoutRoster.replace(/-y\d+$/, '');
    const withoutCardRules = withoutYearFacts.replace(/-c\d+$/, '');
    expect(isMigratableBoardVersion(withoutSkills)).toBe(true);
    expect(isMigratableBoardVersion(withoutEvents)).toBe(true);
    expect(isMigratableBoardVersion(`${withoutEvents}-e1`)).toBe(true);
    expect(isMigratableBoardVersion(previousRoster)).toBe(true);
    expect(isMigratableBoardVersion(withoutRoster)).toBe(true);
    expect(isMigratableBoardVersion(withoutYearFacts)).toBe(true);
    expect(isMigratableBoardVersion(withoutCardRules)).toBe(true);
    expect(isMigratableBoardVersion(BOARD_VERSION)).toBe(false);
    expect(isMigratableBoardVersion(`${withoutEvents}-e3`)).toBe(false);
    expect(isMigratableBoardVersion('b-deadbeef-c1-y1-r1')).toBe(false);
  });
});
