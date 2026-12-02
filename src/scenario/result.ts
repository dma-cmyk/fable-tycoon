// 特別号の終局評価。純粋関数だけ。
//
// 等級は銅→銀→金→プラチナの順に「下の条件も満たす」加算。終局（phase.game_over）の
// 状態から、その号に必要な小さな実数値だけを取り出す。通常の順位（phase.ranking）は
// 編集しない。金額はすべて内部値（億円、未丸め）。

import { GAME_DATA } from '../data/index';
import { netWorth, ownedProperties } from '../core/economy';
import type { PublicState } from '../core/types';
import type { ScenarioDefinition, ScenarioEvidenceField } from './definitions';
import type { Medal, ScenarioResultRecord } from '../editorial/types';
import { MEDAL_RANK } from '../editorial/types';

export interface ScenarioOutcome {
  medal: Medal;
  cash: number;
  netWorth: number;
  rank: number;
  ownedCount: number;
  industryCities: number;
}

/** 終局時の値をまとめる。playerId はこの端末の人間席。 */
export function evaluateScenario(
  scenario: ScenarioDefinition,
  state: PublicState,
  playerId: number,
): ScenarioOutcome {
  const player = state.players[playerId];
  const owned = ownedProperties(GAME_DATA, state, playerId);
  const ranking = state.phase.t === 'game_over' ? state.phase.ranking : [];
  const index = ranking.indexOf(playerId);
  const industryCities = scenario.industry
    ? new Set(owned.filter((ref) => ref.property.industry === scenario.industry).map((ref) => ref.cityId)).size
    : 0;

  const cash = player?.cash ?? 0;
  const worth = netWorth(GAME_DATA, state, playerId);
  const rank = index >= 0 ? index + 1 : state.players.length;
  const outcome: ScenarioOutcome = {
    medal: 'none',
    cash,
    netWorth: worth,
    rank,
    ownedCount: owned.length,
    industryCities,
  };

  // 終局前・未確定はメダルなし。最終年度3月決算の ack 後だけ評価する。
  if (state.phase.t !== 'game_over' || !player) return outcome;

  const limits = scenario.limits;
  if (limits.cashMin !== undefined && cash < limits.cashMin) return outcome;

  if (scenario.industry) {
    if (industryCities < (limits.bronzeCities ?? 1)) return outcome;
    outcome.medal = 'bronze';
    if (industryCities < (limits.silverCities ?? 2)) return outcome;
    outcome.medal = 'silver';
    if (industryCities < (limits.goldCities ?? 3)) return outcome;
    if (limits.goldNetWorth !== undefined && worth < limits.goldNetWorth) return outcome;
    outcome.medal = 'gold';
    if (limits.platinumCities !== undefined && industryCities < limits.platinumCities) return outcome;
    if (limits.platinumCash !== undefined && cash < limits.platinumCash) return outcome;
    if (limits.platinumNetWorth !== undefined && worth < limits.platinumNetWorth) return outcome;
    outcome.medal = 'platinum';
    return outcome;
  }

  outcome.medal = 'bronze';
  if (owned.length < (limits.silverOwned ?? 1)) return outcome;
  outcome.medal = 'silver';
  if (worth < (limits.goldNetWorth ?? 100)) return outcome;
  outcome.medal = 'gold';
  if (rank > (limits.platinumRank ?? 1) || cash < (limits.platinumCash ?? 0)) return outcome;
  outcome.medal = 'platinum';
  return outcome;
}

export const MEDAL_LABEL: Record<Medal, string> = {
  none: '未達',
  bronze: '銅',
  silver: '銀',
  gold: '金',
  platinum: 'プラチナ',
};

/** この結果が過去最高より上か（同値は更新しない）。 */
export function isBetterMedal(candidate: Medal, previous: Medal | null): boolean {
  return MEDAL_RANK[candidate] > MEDAL_RANK[previous ?? 'none'];
}

/**
 * 特別号の保存判定。同値・下位の再挑戦では既存の過去最高を書き換えない。
 * store はこの判定だけを使い、画面も同じ規則で「更新」を出す。
 */
export function planScenarioResult(
  existing: ScenarioResultRecord | undefined,
  incoming: ScenarioResultRecord,
): { action: 'write'; record: ScenarioResultRecord } | { action: 'keep'; record: ScenarioResultRecord } {
  if (!existing) return { action: 'write', record: incoming };
  return MEDAL_RANK[incoming.medal] > MEDAL_RANK[existing.medal]
    ? { action: 'write', record: incoming }
    : { action: 'keep', record: existing };
}

/** 次に狙う等級の一言。最高でも null。 */
export function nextMedalHint(scenario: ScenarioDefinition, medal: Medal): string | null {
  const index = scenario.grades.findIndex((grade) => grade.medal === medal);
  const next = scenario.grades[index + 1];
  if (!next) return null;
  return `${MEDAL_LABEL[next.medal]}：${next.condition}`;
}

/** 保存用の小さな根拠（定義の evidenceFields の範囲だけ）。 */
export function scenarioEvidenceOf(
  scenario: ScenarioDefinition,
  outcome: ScenarioOutcome,
): Record<string, number> {
  const evidence: Record<string, number> = {};
  for (const field of scenario.evidenceFields) {
    const value = outcome[field.key];
    if (typeof value === 'number' && Number.isFinite(value)) evidence[field.key] = Math.round(value * 10) / 10;
  }
  return evidence;
}

/** 保存済みの根拠を、定義の単位で読める文字にする。 */
export function formatEvidence(field: ScenarioEvidenceField, value: number): string {
  if (field.format === 'oku') return `${value.toFixed(1)}億`;
  if (field.format === 'rank') return `${value}位`;
  return `${value}件`;
}

/** 結果画面に出す根拠の表示行。 */
export function scenarioEvidenceLines(
  scenario: ScenarioDefinition,
  outcome: ScenarioOutcome,
): { label: string; value: string }[] {
  return scenario.evidenceFields.map((field) => ({
    label: field.label,
    value: formatEvidence(field, outcome[field.key]),
  }));
}
