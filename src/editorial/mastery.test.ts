import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import {
  INITIAL_ROSTER_SIZE,
  MASTERY_THRESHOLDS,
  masteryGain,
  masteryLevelOf,
  masteryOf,
  masteryPointsFor,
  masteryRoster,
  masteryRosterGroups,
} from './mastery';
import type { EditionFinal, EditionRecord } from './types';

function final(overrides: Partial<EditionFinal> = {}): EditionFinal {
  return {
    characterId: 'momotaro',
    rank: 2,
    netWorth: 200,
    cash: 100,
    goals: 1,
    ownedCount: 2,
    monopolyCount: 0,
    tourismCityCount: 0,
    skillUsed: false,
    ...overrides,
  };
}

function edition(gameId: string, overrides: Partial<EditionRecord> = {}, finalOverrides: Partial<EditionFinal> = {}): EditionRecord {
  return {
    gameId,
    createdAt: 1,
    rules: 'normal:1',
    years: 3,
    cpuLv1: 0,
    cpuLv2: 2,
    cpuLv3: 0,
    finishedAt: 1000,
    final: final(finalOverrides),
    ...overrides,
  };
}

describe('mastery points', () => {
  it('gives one point for a completed losing run without a successful skill', () => {
    const record = edition('a', { finishedAt: 1 });
    expect(masteryPointsFor(record)).toBe(1);
    const state = masteryOf('momotaro', [record]);
    expect(state).toMatchObject({ points: 1, level: 2, completions: 1, skillRuns: 0, strongWins: 0 });
    expect(state.marks).toEqual(['初主演']);
    expect(state.voiceUnlocked).toBe(false);
  });

  it('gives three points for a win with a successful skill against all Lv2+ opponents', () => {
    const record = edition('a', {}, { rank: 1, skillUsed: true });
    expect(masteryPointsFor(record)).toBe(3);
    const state = masteryOf('momotaro', [record]);
    expect(state.level).toBe(3);
    expect(state.marks).toEqual(['初主演', '得意演目']);
    expect(state.voiceUnlocked).toBe(true);
  });

  it('counts the skill once per run even when it was used in several years', () => {
    // final.skillUsed は「その局で1回以上成功した」bool。年をまたいだ回数は持たない。
    const record = edition('a', {}, { skillUsed: true });
    expect(masteryPointsFor(record)).toBe(2);
  });

  it('does not grant the strong-opponent point when any CPU was Lv1', () => {
    const record = edition('a', { cpuLv1: 1, cpuLv2: 1 }, { rank: 1, skillUsed: false });
    expect(masteryPointsFor(record)).toBe(1);
  });

  it('does not count an unfinished edition', () => {
    const record = edition('a');
    delete record.final;
    expect(masteryPointsFor(record)).toBe(0);
    expect(masteryOf('momotaro', [record])).toMatchObject({ points: 0, completions: 0, level: 1 });
  });

  it('uses the 0/1/3/6/10 thresholds and caps at Lv5', () => {
    expect(MASTERY_THRESHOLDS).toEqual([0, 1, 3, 6, 10]);
    expect([0, 1, 2, 3, 5, 6, 9, 10, 99].map(masteryLevelOf)).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5]);
    const five = masteryOf(
      'momotaro',
      Array.from({ length: 4 }, (_, index) => edition(`g${index}`, {}, { rank: 1, skillUsed: true })),
    );
    expect(five.points).toBe(12);
    expect(five.level).toBe(5);
    expect(five.title).toBe('編集部の看板役');
    expect(five.marks).toEqual(['初主演', '得意演目', '看板役']);
  });

  it('lists the whole roster, keeping unplayed ones at Lv1 and sorting trained ones first', () => {
    const roster = masteryRoster([edition('a', {}, { rank: 1, skillUsed: true })]);
    const total = GAME_DATA.characters.length;
    expect(roster).toHaveLength(total);
    const groups = masteryRosterGroups(roster);
    expect(groups.initial).toHaveLength(INITIAL_ROSTER_SIZE);
    expect(groups.added).toHaveLength(total - INITIAL_ROSTER_SIZE);
    expect(groups.initial[0].characterId).toBe('momotaro');
    expect(groups.added.map((entry) => entry.characterId)).toContain('kalulu_lion');
    expect(groups.added.map((entry) => entry.characterId)).toContain('kintaro_bear');
    expect(roster[0].characterId).toBe('momotaro');
    expect(roster[0].points).toBe(3);
    const untouched = roster.find((entry) => entry.characterId === 'alice');
    expect(untouched).toMatchObject({ points: 0, level: 1, completions: 0 });
  });

  it('reports the gain and newly earned marks for one run', () => {
    const before = [edition('a')];
    const after = [edition('a'), edition('b', {}, { rank: 1, skillUsed: true })];
    const gain = masteryGain('momotaro', before, after);
    expect(gain.gained).toBe(3);
    expect(gain.before.level).toBe(2);
    expect(gain.after.level).toBe(3);
    expect(gain.newMarks).toEqual(['得意演目']);
  });
});