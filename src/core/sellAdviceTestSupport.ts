// 売却相談の試験用ヘルパー（本番コードからは読まない。test-fixture.ts と同じ扱い）。
//
// 場面ごとの合成計画と、相談役の台本が全 11 場面そろっているかの検査を 1 か所に置く。
// 並行作業（SellLinesB）が終わるまでは旧 4 行のままの相談役がいるので、その間だけ
// 旧形を素通しする。結合後に旧形が残っていれば validate-data.mjs がエラーにする。

import { expect } from 'vitest';
import sellAdviceData from '../data/sellAdvice.json';
import {
  SELL_ADVICE_SITUATIONS,
  sellAdviceLine,
  type SellAdvicePlanView,
  type SellAdviceSituation,
  type SellReason,
} from './sellAdvice';

/**
 * 場面を指定して、その場面になる計画の見え方。need は 100 に固定し、
 * 境界（>= / <=）のちょうど内側の値を使う。
 */
export function planAt(reason: SellReason, situation: SellAdviceSituation): SellAdvicePlanView {
  const need = 100;
  if (reason === 'short') {
    const near = situation === 'near';
    return {
      reason,
      need,
      cashAfter: near ? -need / 2 : -51,
      shortfallAfter: near ? need / 2 : 51,
      items: [{}],
      lostMonopolies: [],
    };
  }
  const cashAfter = situation === 'ample' ? need : 0;
  if (reason === 'break_monopoly') {
    return {
      reason,
      need,
      cashAfter,
      shortfallAfter: 0,
      items: [{}],
      lostMonopolies: situation === 'many_cities' ? [{}, {}] : situation === 'one_city' ? [{}] : [],
    };
  }
  return {
    reason,
    need,
    cashAfter,
    shortfallAfter: 0,
    items: situation === 'many' ? [{}, {}] : [{}],
    lostMonopolies: [],
  };
}

/** その相談役の 11 場面がそろっているか。並行作業中の旧 4 行は形だけ確かめる。 */
export function expectSellAdviceComplete(advisorId: string): void {
  const set = (sellAdviceData.lines as Record<string, Record<string, unknown>>)[advisorId];
  if (typeof set?.protect_monopoly === 'string') {
    expect(Object.keys(set).sort(), advisorId).toEqual(['break_monopoly', 'normal', 'protect_monopoly', 'short']);
    return;
  }
  for (const reason of Object.keys(SELL_ADVICE_SITUATIONS) as SellReason[]) {
    for (const situation of SELL_ADVICE_SITUATIONS[reason]) {
      expect(sellAdviceLine(advisorId, planAt(reason, situation)), `${advisorId}/${reason}/${situation}`).toBeTruthy();
    }
  }
}