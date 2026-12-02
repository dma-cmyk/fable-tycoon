/**
 * 第2段階の追加が通常の対局を1バイトも変えていないことを固定する。
 *
 * このハッシュは第1段階までの実装（main e15e3962）で、同じ設定・同じ手順
 * （createGame → game_over まで全席 cpuDecide）を回して採取した基準値。
 * 「特別号の初期化関数を足した」「観測を足した」だけで、通常の seed・状態・Fx が
 * 変わっていないことを、利用者から見える対局そのもので確認する。
 * 年末取材（175d）が足した記録だけの `yearFacts`・決算の `facts` は、比較から外す
 * （乱数・お金・順位・CPU の判断には使われない）。
 *
 * 新キャラ8人（175m）は寄り道の依頼主を引く母集団を広げるため、既存60人の対局でも
 * 依頼主と題（表示だけ）が変わり得る。そこで、
 *   1. 公開済み60人の名簿で回した対局は、生の状態と Fx が基準ハッシュと一致する
 *   2. 68人の名簿で回した同じ対局は、依頼主と題を除けば 60人版と完全に一致する
 * の2点で固定する。依頼都市・報酬額・乱数の消費はどちらも比較に含める。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { actorOf, cpuDecide, createGame, step } from '../core/engine';
import type { GameConfig, GameData } from '../core/types';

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
/** 第1段階までに公開した名簿（この後に追加したキャラは先頭60人より後ろに並ぶ）。 */
const PUBLISHED_ROSTER_SIZE = 60;

const withoutYearFacts = (key: string, value: unknown): unknown =>
  key === 'yearFacts' || key === 'facts' ? undefined : value;

/** 依頼主と題だけは表示用。新キャラの追加で母集団が変わるので比較から外す。 */
const withoutErrandIdentity = (key: string, value: unknown): unknown => {
  const stripped = withoutYearFacts(key, value);
  if (stripped !== null && typeof stripped === 'object') {
    const record = stripped as Record<string, unknown>;
    if (key === 'errand' || record.t === 'errand') {
      const { requester: _requester, title: _title, ...rest } = record;
      return rest;
    }
  }
  return stripped;
};

function run(data: GameData, normalize: (key: string, value: unknown) => unknown) {
  const created = createGame(data, CONFIG);
  const hash = createHash('sha256');
  hash.update(JSON.stringify(created, normalize));
  let state = created.state;
  let steps = 0;
  while (state.phase.t !== 'game_over' && steps < 2000) {
    const actor = actorOf(state);
    if (actor === null) break;
    const result = step(data, state, actor, cpuDecide(data, state));
    hash.update(JSON.stringify(result, normalize));
    state = result.state;
    steps += 1;
  }
  return { hash: hash.digest('hex'), steps };
}

describe('normal game identity after stage 2', () => {
  it('keeps the published 60-character roster byte-identical to the stage-1 baseline', () => {
    const data: GameData = { ...GAME_DATA, characters: GAME_DATA.characters.slice(0, PUBLISHED_ROSTER_SIZE) };
    const result = run(data, withoutYearFacts);
    expect(result.steps).toBe(447);
    expect(result.hash).toBe(BASELINE_HASH);
  });

  it('adds the new roster without changing anything but the errand requester label', () => {
    const oldRoster: GameData = {
      ...GAME_DATA,
      characters: GAME_DATA.characters.slice(0, PUBLISHED_ROSTER_SIZE),
    };
    const current = run(GAME_DATA, withoutErrandIdentity);
    const previous = run(oldRoster, withoutErrandIdentity);
    expect(current.steps).toBe(447);
    expect(previous.steps).toBe(447);
    expect(current.hash).toBe(previous.hash);
  });
});
