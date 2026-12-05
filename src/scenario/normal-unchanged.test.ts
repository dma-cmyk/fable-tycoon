/**
 * キャラクター追加が通常の対局を1バイトも変えていないことを固定する。
 *
 * このハッシュは基準実装で、同じ設定・同じ手順（createGame → game_over まで全席 cpuDecide）を
 * 回して採取した基準値。ニュース・歴史16件の追加（177f）と残り35件の追加（177k）、取り立て屋の号外8本（177l）は
 * 抽選プールや手順そのものを変えるため、公開済みの基準は2026-12-03に同じ手順で取り直した。以後、記事を足したときも同じ理由で
 * 取り直す（記事の追加は通常対局の抽選結果を意図的に変える）。キャラクターだけを足した場合は
 * 下の2つ目の試験が、記事プールを共有したまま依頼主の表示以外が変わらないことを固定する。
 * 年末取材（175d）が足した記録だけの `yearFacts`・決算の `facts`、資産推移の内訳（181a）の
 * `cashHistory` は、比較から外す（乱数・お金・順位・CPU の判断には使われない）。
 *
 * 新キャラ8人（175m）と残り23人（176）は寄り道の依頼主を引く母集団を広げるため、既存の
 * 対局でも依頼主と題（表示だけ）が変わり得る。そこで、
 *   1. 公開済み60人の名簿で回した対局は、生の状態と Fx が基準ハッシュと一致する
 *   2. その後ろに追加した名簿で回した同じ対局は、公開版68人の名簿と依頼主・題を除けば一致する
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

// 177r で号外の口上（toast）に端数があるときだけ「約」を付けたため、Fx の文面が変わり
// 取り直した。抽選・状態・乱数の消費と歩数（449）は変わっていない。
const BASELINE_HASH = 'ade910b27a57d9f3ce1ec74719d7c660956991da8585fad5daaae1df3f54d08b';
/** 第1段階までに公開した名簿（この後に追加したキャラは先頭60人より後ろに並ぶ）。 */
const BASELINE_ROSTER_SIZE = 60;
/** 公開版 main の名簿（68人）。次の弾はこの後ろにだけ増える。 */
const PUBLISHED_ROSTER_SIZE = 68;

const withoutYearFacts = (key: string, value: unknown): unknown =>
  key === 'yearFacts' || key === 'facts' || key === 'cashHistory' ? undefined : value;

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
  it('keeps the published 60-character roster byte-identical to the current baseline', () => {
    const data: GameData = { ...GAME_DATA, characters: GAME_DATA.characters.slice(0, BASELINE_ROSTER_SIZE) };
    const result = run(data, withoutYearFacts);
    expect(result.steps).toBe(449);
    expect(result.hash).toBe(BASELINE_HASH);
  }, 20_000);

  it('adds the later roster without changing anything but the errand requester label', () => {
    const oldRoster: GameData = {
      ...GAME_DATA,
      characters: GAME_DATA.characters.slice(0, PUBLISHED_ROSTER_SIZE),
    };
    const current = run(GAME_DATA, withoutErrandIdentity);
    const previous = run(oldRoster, withoutErrandIdentity);
    expect(current.steps).toBe(449);
    expect(previous.steps).toBe(449);
    expect(current.hash).toBe(previous.hash);
  }, 20_000);
});
