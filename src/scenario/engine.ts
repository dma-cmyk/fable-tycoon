// 特別号の初期化。通常の createGame と同じ生成経路（buildGame）を通し、開始駅・初期現金・
// 初期手札だけを差し替える。目的地・月替わり記事・寄り道の抽選は通常と同じ順序・同じ乱数で、
// 差し替えた開始駅から行われる。
//
// ここは公開のルーム設定・招待・セーブ取込から呼ばれない。呼べるのはローカル特別号の
// ファクトリ（LocalSession.createScenario）だけ。GameConfig にも GameState にも
// 特別号IDやフラグは足さない（初期値が違うだけの通常の状態になる）。

import type { GameConfig, GameData, StepResult } from '../core/types';
import { createGameWithSetup } from '../core/engine';
import type { ScenarioDefinition } from './definitions';
import { scenarioDefinitionIssues } from './definitions';

export function scenarioConfigOf(scenario: ScenarioDefinition, data: GameData): GameConfig {
  const issues = scenarioDefinitionIssues(scenario, data);
  if (issues.length > 0) throw new Error(`特別号の定義が不正です: ${issues.join(', ')}`);
  return {
    years: scenario.years,
    seed: scenario.seed,
    players: scenario.roster.map((entry) => ({
      name: data.characters.find((character) => character.id === entry.characterId)?.nameJa ?? entry.characterId,
      characterId: entry.characterId,
      isCpu: entry.isCpu,
      ...(entry.cpuLevel ? { cpuLevel: entry.cpuLevel } : {}),
    })),
  };
}

/** 1つのファクトリ。ローカルの特別号セッションだけがこれを呼ぶ。 */
export function createScenarioGame(data: GameData, scenario: ScenarioDefinition): StepResult {
  return createGameWithSetup(data, scenarioConfigOf(scenario, data), {
    startCityId: scenario.startCityId,
    startingCash: scenario.startingCash,
    startingCards: scenario.startingCards,
  });
}
