// 童話名鑑（やり込み要素 第2段階）。通常CPU戦の確定局だけから導出する。
//
// 1完走 = 1点、その局で固有技を1回以上成功 = +1点、CPUが全員Lv2以上で優勝 = +1点。
// 同じ局で何度も技を使っても、年をまたいでも +1 まで。能力・資金・抽選は一切変えない。
// 段階の閾値は 0/1/3/6/10 点（Lv1〜5）。称号と名鑑印もここから導出し、可変カウンターは保存しない。

import { GAME_DATA } from '../data/index';
import type { EditionRecord } from './types';

export const MASTERY_THRESHOLDS = [0, 1, 3, 6, 10] as const;
export const MASTERY_MAX_LEVEL = MASTERY_THRESHOLDS.length;
/** 第1弾までに公開した名簿の人数。達成表示を「初期」「追加」に分ける境界。 */
export const INITIAL_ROSTER_SIZE = 60;

export type MasteryMark = '初主演' | '得意演目' | '看板役';

export interface CharacterMastery {
  characterId: string;
  name: string;
  points: number;
  level: number;
  completions: number;
  skillRuns: number;
  strongWins: number;
  marks: MasteryMark[];
  /** Lv3 以上で名鑑から既存の勝利ボイスを聴ける（新規収録なし）。 */
  voiceUnlocked: boolean;
  /** Lv5 の題字。 */
  title: string | null;
  nextAt: number | null;
}

const CHARACTER_NAME = new Map(GAME_DATA.characters.map((character) => [character.id, character.nameJa]));

/** 1局ぶんの加点。確定していない行・特別号は呼び出し側で除く。 */
export function masteryPointsFor(edition: EditionRecord): number {
  const final = edition.final;
  if (!final) return 0;
  let points = 1;
  if (final.skillUsed) points += 1;
  // 相手が全員 Lv2 以上 = Lv1 のCPUが1人もいない。
  if (final.rank === 1 && edition.cpuLv1 === 0) points += 1;
  return points;
}

/** 累計点から Lv1〜5。閾値は 0/1/3/6/10。 */
export function masteryLevelOf(points: number): number {
  let level = 1;
  for (let index = 1; index < MASTERY_THRESHOLDS.length; index += 1) {
    if (points >= MASTERY_THRESHOLDS[index]) level = index + 1;
  }
  return level;
}

export function masteryOf(characterId: string, editions: readonly EditionRecord[]): CharacterMastery {
  let points = 0;
  let completions = 0;
  let skillRuns = 0;
  let strongWins = 0;
  for (const edition of editions) {
    const final = edition.final;
    if (!final || final.characterId !== characterId) continue;
    completions += 1;
    points += masteryPointsFor(edition);
    if (final.skillUsed) skillRuns += 1;
    if (final.rank === 1 && edition.cpuLv1 === 0) strongWins += 1;
  }
  const level = masteryLevelOf(points);
  const marks: MasteryMark[] = [];
  if (level >= 2) marks.push('初主演');
  if (level >= 3) marks.push('得意演目');
  if (level >= 5) marks.push('看板役');
  return {
    characterId,
    name: CHARACTER_NAME.get(characterId) ?? characterId,
    points,
    level,
    completions,
    skillRuns,
    strongWins,
    marks,
    voiceUnlocked: level >= 3,
    title: level >= MASTERY_MAX_LEVEL ? '編集部の看板役' : null,
    nextAt: level >= MASTERY_MAX_LEVEL ? null : MASTERY_THRESHOLDS[level],
  };
}

/** 68人ぶん。未挑戦のキャラも Lv1・0点で並べる。 */
export function masteryRoster(editions: readonly EditionRecord[]): CharacterMastery[] {
  const byCharacter = new Map<string, EditionRecord[]>();
  for (const edition of editions) {
    const characterId = edition.final?.characterId;
    if (!characterId) continue;
    const list = byCharacter.get(characterId) ?? [];
    list.push(edition);
    byCharacter.set(characterId, list);
  }
  return GAME_DATA.characters
    .map((character) => masteryOf(character.id, byCharacter.get(character.id) ?? []))
    .sort((a, b) => b.points - a.points || b.completions - a.completions || a.name.localeCompare(b.name, 'ja'));
}

/** 達成表示用に、初期60人と追加分を分ける（一覧・検索は全68人のまま）。 */
export function masteryRosterGroups(roster: readonly CharacterMastery[]): {
  initial: CharacterMastery[];
  added: CharacterMastery[];
} {
  const addedIds = new Set(GAME_DATA.characters.slice(INITIAL_ROSTER_SIZE).map((character) => character.id));
  return {
    initial: roster.filter((entry) => !addedIds.has(entry.characterId)),
    added: roster.filter((entry) => addedIds.has(entry.characterId)),
  };
}

/** この局だけで増えた点と、新しく付いた印（結果画面用）。 */
export function masteryGain(
  characterId: string,
  before: readonly EditionRecord[],
  after: readonly EditionRecord[],
): { before: CharacterMastery; after: CharacterMastery; gained: number; newMarks: MasteryMark[] } {
  const beforeState = masteryOf(characterId, before);
  const afterState = masteryOf(characterId, after);
  return {
    before: beforeState,
    after: afterState,
    gained: afterState.points - beforeState.points,
    newMarks: afterState.marks.filter((mark) => !beforeState.marks.includes(mark)),
  };
}
