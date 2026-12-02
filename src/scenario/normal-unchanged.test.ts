/**
 * 第2段階の追加が通常の対局を1バイトも変えていないことを固定する。
 *
 * このハッシュは第1段階までの実装（main e15e3962）で、同じ設定・同じ手順
 * （createGame → game_over まで全席 cpuDecide）を回して採取した基準値。
 * 「特別号の初期化関数を足した」「観測を足した」だけで、通常の seed・状態・Fx が
 * 変わっていないことを、利用者から見える対局そのもので確認する。
 * 年末取材（175d）が足した記録だけの `yearFacts`・決算の `facts` は、比較から外す
 * （乱数・お金・順位・CPU の判断には使われない）。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { actorOf, cpuDecide, createGame, step } from '../core/engine';
import type { GameConfig } from '../core/types';

const CONFIG: GameConfig = {
  years: 3,
  seed: 424242,
  players: [
    { name: 'A', characterId: 'momotaro', isCpu: false },
    { name: 'B', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
    { name: 'C', characterId: 'cinderella', isCpu: true, cpuLevel: 3 },
    { name: 'D', characterId: 'sinbad', isCpu: true, cpuLevel: 1 },
  ],
};

const BASELINE_HASH = '05e29fb21763e064c7d002b255f9f0ad7b20383f029a8941bf230bbf151c08e2';

const withoutYearFacts = (key: string, value: unknown): unknown =>
  key === 'yearFacts' || key === 'facts' ? undefined : value;

describe('normal game identity after stage 2', () => {
  it('produces the same seed, states and Fx as the stage-1 baseline for a fixed game', () => {
    const created = createGame(GAME_DATA, CONFIG);
    const hash = createHash('sha256');
    hash.update(JSON.stringify(created, withoutYearFacts));
    let state = created.state;
    let steps = 0;
    while (state.phase.t !== 'game_over' && steps < 2000) {
      const actor = actorOf(state);
      if (actor === null) break;
      const result = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state));
      hash.update(JSON.stringify(result, withoutYearFacts));
      state = result.state;
      steps += 1;
    }
    expect(steps).toBe(447);
    expect(hash.digest('hex')).toBe(BASELINE_HASH);
  });
});