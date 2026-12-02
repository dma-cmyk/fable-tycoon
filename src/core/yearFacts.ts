// 年末取材のための年度内の事実（2026-12-02）。
//
// 年度中に「新しく独占を成立させた」「異世界から地上へ戻った」は、年度末の状態からは
// 復元できない（取った後に手放す／戻った後にまた入る）。ここだけを正本の小さな記録として
// 持ち、決算時に `YearReport.facts` へ固定する。乱数は使わず、同じ操作列なら全端末で同じ値になる。

import { monopolises, netWorth } from './economy';
import { nodeRealm } from './realm';
import type { GameData, GameState, PlayerState, YearFacts, YearReportFact } from './types';

/** 年度開始時の事実で作り直す。対局初期化後と 4 月へ進む境界で呼ぶ。 */
export function resetYearFacts(data: GameData, state: GameState): void {
  state.yearFacts = {
    year: state.year,
    seats: state.players.map((player) => ({
      playerId: player.id,
      baseline: netWorth(data, state, player.id),
      monopoly: false,
      returned: false,
    })),
  };
}

/**
 * 事実が無い／別の年度のものなら、その年度の記録を「基準額なし」で始める。
 * 旧版のセーブを年の途中で再開した場合、前半の総資産は復元できない。ここで現在値から
 * 基準額を捏造すると、再開月から3月までの小さな変動を「大きく伸びた／落ちた」と誤判定する。
 * 基準額を数値で作るのは `resetYearFacts`（対局初期化後と4月の境界）だけ。
 * 独占・帰還は再開後の操作から記録する。
 */
export function ensureYearFacts(state: GameState): YearFacts {
  if (!state.yearFacts || state.yearFacts.year !== state.year) {
    state.yearFacts = {
      year: state.year,
      seats: state.players.map((player) => ({
        playerId: player.id,
        baseline: null,
        monopoly: false,
        returned: false,
      })),
    };
  }
  return state.yearFacts;
}

function seatFacts(state: GameState, playerId: number) {
  return state.yearFacts?.year === state.year ? state.yearFacts.seats[playerId] : undefined;
}

/** 所有が変わった直後に呼ぶ。その都市の独占が今成立していれば、年度の印を立てる。 */
export function markMonopolyIfComplete(
  data: GameData,
  state: GameState,
  playerId: number,
  cityId: string,
): void {
  if (!monopolises(data, state, playerId, cityId)) return;
  const seat = seatFacts(state, playerId);
  if (seat) seat.monopoly = true;
}

/** 物件 ID から都市を引いて同じ判定をする（イベント・取り立て屋の付与向け）。 */
export function markMonopolyAtProperty(
  data: GameData,
  state: GameState,
  playerId: number,
  propertyId: string,
): void {
  for (const city of data.cities) {
    if (city.properties.some((property) => property.id === propertyId)) {
      markMonopolyIfComplete(data, state, playerId, city.id);
      return;
    }
  }
}

/**
 * 確定した移動の直前に呼ぶ。異世界 → 地上の移動だけを「戻った」として記録する。
 * 進入・異世界間の移動・出口候補の取消では立てない（座標が確定したときだけ）。
 */
export function setPlayerNode(
  data: GameData,
  state: GameState,
  player: PlayerState,
  nodeId: string,
): void {
  const from = nodeRealm(data, player.nodeId);
  const to = nodeRealm(data, nodeId);
  player.nodeId = nodeId;
  if (from === 'world' || to !== 'world') return;
  const seat = seatFacts(state, player.id);
  if (seat) seat.returned = true;
}

/** 決算時に `YearReport.facts` へ固定する。事実が無い年度は null / false のまま。 */
export function captureYearFacts(state: GameState): YearReportFact[] {
  const tracked = state.yearFacts?.year === state.year ? state.yearFacts.seats : null;
  return state.players.map((player) => {
    const seat = tracked?.[player.id];
    return {
      playerId: player.id,
      cash: player.cash,
      baseline: seat ? seat.baseline : null,
      monopoly: seat ? seat.monopoly : false,
      returned: seat ? seat.returned : false,
    };
  });
}
