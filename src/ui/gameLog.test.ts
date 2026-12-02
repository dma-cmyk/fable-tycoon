import { describe, expect, it } from 'vitest';
import type { Fx, GameData, GameState, PublicState } from '../core/types';
import { createGame, cpuDecide, sanitizeState, step } from '../core/engine';
import { fixtureData } from '../core/test-fixture';
import { GameLog, LOG_FILTERS, type GameLogEntry } from './gameLog';
import { formatLogAmount } from './components/infoDialog';

const data: GameData = fixtureData;
const characters = ['momotaro', 'sinbad', 'alice', 'red_hood'];

function state(players = 3, seed = 7): GameState {
  return createGame(data, {
    years: 1,
    seed,
    players: Array.from({ length: players }, (_, index) => ({
      name: `P${index}`,
      characterId: characters[index],
      isCpu: true,
      cpuLevel: 1 as const,
    })),
  }).state;
}

/** ログの「あなた」を席 0 にする（単独プレイの見え方）。 */
function logFor(seats: number[] = [0]): GameLog {
  return new GameLog({ data, localSeats: () => seats });
}

function feed(log: GameLog, state: GameState, ...fx: Fx[]): GameLogEntry[] {
  const before = log.entries.length;
  log.ingest(fx, sanitizeState(state) as PublicState);
  return log.entries.slice(before) as GameLogEntry[];
}

function texts(log: GameLog): string[] {
  return log.entries.map((entry) => entry.text);
}

function last(log: GameLog): GameLogEntry {
  return log.entries[log.entries.length - 1];
}

describe('GameLog: 分類とフィルタ', () => {
  it('チップは出来事 + 全部 + 5 分類で、各行は必ずどれかに入る', () => {
    // 既定は「出来事」（会話以外）。台詞に埋もれないよう先頭に置く。
    expect(LOG_FILTERS.map((item) => item.id)).toEqual(['events', 'all', 'money', 'property', 'card', 'event', 'talk']);
    const game = state();
    const log = logFor();
    feed(log, game, { t: 'turn', playerId: 0 }, { t: 'cash', playerId: 0, delta: 12, reason: '青マス' });
    const entry = last(log);
    expect(entry.cats).toContain('money');
    expect(entry.category).toBe('money');
  });

  it('会話は talk に入り、ゲームの出来事とは別分類になる', () => {
    const game = state();
    const log = logFor();
    feed(log, game, { t: 'turn', playerId: 1 }, { t: 'say', speaker: 'self', playerId: 1, text: '出陣じゃ！' });
    const entry = last(log);
    expect(entry.category).toBe('talk');
    expect(entry.cats).toEqual(['talk']);
    expect(entry.text).toBe('🗣️ シンドバッド: 出陣じゃ！');
  });

  it('自分が関わった行は mine、他人だけの行は mine にならない', () => {
    const game = state();
    const log = logFor([0]);
    feed(log, game, { t: 'turn', playerId: 0 }, { t: 'cash', playerId: 0, delta: 5, reason: '青マス' });
    expect(last(log).mine).toBe(true);
    feed(log, game, { t: 'turn', playerId: 1 }, { t: 'cash', playerId: 1, delta: 5, reason: '青マス' });
    expect(last(log).mine).toBe(false);
  });

  it('400 行を超えると古い行から落ちる', () => {
    const game = state();
    const log = new GameLog({ data, localSeats: () => [0] });
    for (let i = 0; i < 450; i += 1) {
      feed(log, game, { t: 'cash', playerId: 0, delta: 1, reason: `テスト${i}` });
    }
    expect(log.entries.length).toBe(400);
    expect(texts(log)[0]).not.toContain('テスト0 ');
  });
});

describe('GameLog: 移動とマス', () => {
  it('移動は「誰が どこへ」を 1 行にし、同じ更新の現金を金額として畳む', () => {
    const game = state();
    const path = [game.players[0].nodeId, 'c:osaka'];
    game.players[0].nodeId = 'c:osaka';
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'move', playerId: 0, path },
      { t: 'cash', playerId: 0, delta: 14, reason: '青マス' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    // 金額は本文ではなく色付きの amounts に 1 回だけ出す。
    expect(last(log).text).toBe('📍 あなた → 大阪');
    expect(last(log).amounts).toEqual([{ playerId: 0, label: 'あなた', delta: 14 }]);
  });

  it('ワープは移動として手段つきで残る', () => {
    const game = state();
    const log = logFor();
    feed(log, game, { t: 'turn', playerId: 0 }, { t: 'warp', playerId: 0, nodeId: 'c:tokyo', via: 'tornado' });
    expect(last(log).text).toBe('🌀 あなた → 東京（竜巻マス）');
  });

  it('赤マスの防御は移動の行に畳まれる', () => {
    const game = state();
    game.players[0].cards = ['red_hood_insurance'];
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'move', playerId: 0, path: ['c:tokyo', 's:3'] },
      { t: 'card_use', playerId: 0, cardId: 'red_hood_insurance' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toContain('🛡️ 「赤ずきんの赤字保険」が肩代わり');
    expect(last(log).cats).toContain('card');
    expect(last(log).amounts).toEqual([]);
  });
});

describe('GameLog: カード', () => {
  it('関税は使い手と被害者を 1 行にまとめ、合計を出す', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'card_use', playerId: 0, cardId: 'tariff' },
      { t: 'cash', playerId: 1, delta: -5, reason: '関税' },
      { t: 'cash', playerId: 0, delta: 5, reason: '関税' },
      { t: 'cash', playerId: 2, delta: -4, reason: '関税' },
      { t: 'cash', playerId: 0, delta: 4, reason: '関税' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    const entry = last(log);
    expect(entry.text).toBe('🃏 あなたが「関税カード」を使用');
    expect(entry.amounts.map((amount) => amount.playerId)).toEqual([1, 0, 2]);
    expect(entry.cats).toEqual(expect.arrayContaining(['card', 'money']));
  });

  it('対象を選ぶカードは、使用と結果（移動・取得）が 1 行になる', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'card_use', playerId: 0, cardId: 'pegasus' },
      { t: 'warp', playerId: 0, nodeId: 'c:osaka', via: 'plane' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('🃏 あなたが「飛行機チケット」を使用 → 大阪（飛行機）へ移動');
  });

  it('売り場で買ったカードは金額つきの 1 行になる', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'cash', playerId: 0, delta: -10, reason: 'カード購入' },
      { t: 'card_get', playerId: 0, cardId: 'express2' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('🃏 あなたが「急行列車きっぷ」を 10億で購入');
  });

  it('攻撃カードが防御されると、攻撃側と防御側の両方が読める', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'card_use', playerId: 0, cardId: 'takeover' },
      { t: 'card_use', playerId: 1, cardId: 'mirror_objection' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(2);
    expect(log.entries[0].text).toBe('🃏 あなたが「敵対的買収」を使用 → シンドバッドの防御カードに無効化された');
    expect(log.entries[1].text).toBe('🛡️ シンドバッドの「魔法の鏡の異議申立て」が「敵対的買収」を無効化');
  });
});

describe('GameLog: 物件', () => {
  it('購入は都市と物件名・価格・独占を 1 行にまとめる', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'cash', playerId: 0, delta: -40, reason: '物件購入' },
      { t: 'buy', playerId: 0, propertyId: 'tokyo-tower', monopoly: false },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('🏠 あなたが 東京の「東京タワー再保険」を 40億で購入');
    expect(last(log).category).toBe('property');
  });

  it('独占達成は購入の行に書く', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'cash', playerId: 0, delta: -60, reason: '物件購入' },
      { t: 'buy', playerId: 0, propertyId: 'tokyo-bank', monopoly: true },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(last(log).text).toBe('🏠 あなたが 東京の「メガバンク本店」を 60億で購入（独占達成・決算収益2倍）');
  });

  it('買収は相手・物件・金額・独占崩壊を 1 行にする', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'buyout', playerId: 0, fromId: 1, propertyId: 'osaka-dotonbori', amount: 39, brokeMonopoly: true },
      { t: 'cash', playerId: 0, delta: -39, reason: '買収' },
      { t: 'cash', playerId: 1, delta: 39, reason: '買収' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('🤝 あなたが シンドバッドから 大阪の「道頓堀たこ焼き帝国」を 39億で買収（独占崩壊）');
  });

  it('強制売却が続くと 1 行にまとまり、件数と合計が出る', () => {
    const game = state();
    game.owner['tokyo-tower'] = 0;
    game.owner['osaka-factory'] = 0;
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'sell', playerId: 0, propertyId: 'tokyo-tower', amount: 20 },
      { t: 'cash', playerId: 0, delta: 20, reason: '自動売却' },
      { t: 'sell', playerId: 0, propertyId: 'osaka-factory', amount: 15 },
      { t: 'cash', playerId: 0, delta: 15, reason: '自動売却' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('🏚️ あなたが物件2件を売却（東京の「東京タワー再保険」 20億・大阪の「町工場ロボット部門」 15億）');
  });
});

describe('GameLog: イベント', () => {
  it('選択と結果と現金を 1 行にまとめる', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'event_open', eventId: 'ev-ai-bubble', playerId: 0 },
      { t: 'say', speaker: 'narrator', text: '『便乗する』を選びました。' },
      { t: 'industry', industry: 'tech', mult: 2, label: 'AIバブル' },
      { t: 'cash', playerId: 0, delta: 50, reason: 'イベント' },
      { t: 'event_close' },
    ];
    // 年のスケールは 1 年目 = 1 なので、表示の年数は industryMods から読む。
    game.industryMods.push({ industry: 'tech', mult: 2, yearsLeft: 2, label: 'AIバブル' });
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    const entry = last(log);
    expect(entry.text).toBe(
      '📰 イベント「AIバブル再来!?」：あなたは「便乗する」を選択 → IT・AI 収益 ×2.00（2年）',
    );
    expect(entry.cats).toEqual(expect.arrayContaining(['event', 'money']));
    // 情報ダイアログの行から元ネタを開けるように、イベント id を残す（報告 174d）。
    expect(entry.eventId).toBe('ev-ai-bubble');
  });

  it('選択肢の無いイベントも 1 行残る', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'event_open', eventId: 'ev-harvest-fable', playerId: 0 },
      { t: 'cash', playerId: 0, delta: 30, reason: 'イベント' },
      { t: 'event_close' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('📰 イベント「豊作の年に」');
    expect(last(log).amounts).toEqual([{ playerId: 0, label: 'あなた', delta: 30 }]);
    expect(last(log).eventId).toBe('ev-harvest-fable');
  });

  it('イベントの業種倍率は「お金」ではなく「イベント」で拾える', () => {
    const game = state();
    game.industryMods.push({ industry: 'shipping', mult: 1.5, yearsLeft: 1, label: '七つの航海' });
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'event_open', eventId: 'ev-harvest-fable', playerId: 0 },
      { t: 'industry', industry: 'shipping', mult: 1.5, label: '七つの航海' },
      { t: 'event_close' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(last(log).cats).toContain('event');
    expect(last(log).text).toContain('物流・海運 収益 ×1.50（1年）');
  });

  it('取り立て屋の示談イベントの選択が残る', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'event_open', eventId: 'piper_deal', playerId: 0 },
      { t: 'say', speaker: 'narrator', text: '『休む（1回休み）』を選びました。' },
      { t: 'event_close' },
      { t: 'skip', playerId: 0 },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    const choice = log.entries.find((entry) => entry.text.includes('piper_deal') || entry.text.includes('取り立て屋の示談'));
    expect(choice?.text).toContain('あなたは「休む（1回休み）」を選択');
  });
});

describe('GameLog: 取り立て屋と固有技', () => {
  it('災害は被害額と没収物件を 1 行にする', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'sell', playerId: 0, propertyId: 'tokyo-tower', amount: 8 },
      { t: 'piper_disaster', holder: 0, kind: 'trophy_sale', title: '自慢の物件、叩き売り', amount: 32, propertyIds: ['tokyo-tower'] },
      { t: 'cash', playerId: 0, delta: -32, reason: 'キング被害' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('👑 あなた：自慢の物件、叩き売り');
    expect(last(log).amounts).toEqual([{ playerId: 0, label: 'あなた', delta: -32 }]);
    expect(last(log).detail[0]).toContain('東京の「東京タワー再保険」');
  });

  it('変身ルーレットは Lv ではなく名前で残る', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'piper', holder: 1, level: 2, message: 'ブラック取り立て屋が憑いた' },
      { t: 'piper_roulette', holder: 1, from: 1, to: 2 },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('🎺 取り立て屋が ハーメルンの取り立て屋 → ブラック取り立て屋 に変身（シンドバッド）');
  });

  it('固有技は対象と効果を 1 行にする', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'skill', playerId: 0, characterId: 'momotaro', name: 'きびだんご外交', targetId: 2 },
      { t: 'cash', playerId: 2, delta: -5, reason: 'イベント' },
      { t: 'cash', playerId: 0, delta: 15, reason: 'イベント' },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('✨ あなたが固有技「きびだんご外交」を発動');
    expect(last(log).amounts.map((amount) => amount.delta)).toEqual([-5, 15]);
  });
});

describe('GameLog: 決算と終局', () => {
  it('決算は全員の収益と首位を 1 行にまとめる', () => {
    const game = state();
    const log = logFor();
    const report = {
      year: 1,
      income: [
        { playerId: 0, amount: 48 },
        { playerId: 1, amount: 12 },
      ],
      assets: [
        { playerId: 0, total: 320 },
        { playerId: 1, total: 180 },
      ],
      headline: '世界は今日も格差した。',
    };
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'cash', playerId: 0, delta: 48, reason: '決算' },
      { t: 'cash', playerId: 1, delta: 12, reason: '決算' },
      { t: 'year_end', report },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(last(log).text).toBe('📊 1年目の決算：首位 あなた（総資産 320億）');
    expect(last(log).detail[0]).toContain('資産 あなた 320億・シンドバッド 180億');
    expect(last(log).amounts).toEqual([
      { playerId: 0, label: 'あなた', delta: 48 },
      { playerId: 1, label: 'シンドバッド', delta: 12 },
    ]);
  });

  it('ゲーム終了は順位を 1 行にする', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 0 },
      { t: 'game_over', ranking: [2, 0, 1] },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(last(log).text).toBe('🏁 ゲーム終了：1位 アリス・2位 あなた・3位 シンドバッド');
  });
});

describe('GameLog: 月と手番の見出し', () => {
  it('month / turn で行の年月と主語が決まる', () => {
    const game = state();
    game.year = 2;
    game.month = 6;
    const log = logFor();
    feed(
      log,
      game,
      { t: 'month', year: 2, month: 6 },
      { t: 'turn', playerId: 1 },
      { t: 'cash', playerId: 1, delta: 9, reason: '青マス' },
    );
    expect(last(log).year).toBe(2);
    expect(last(log).month).toBe(6);
    expect(last(log).actorId).toBe(1);
  });

  it('決算の行は手番に属さない', () => {
    const game = state();
    const log = logFor();
    const fx: Fx[] = [
      { t: 'turn', playerId: 1 },
      { t: 'year_end', report: { year: 1, income: [], assets: [], headline: '' } },
    ];
    log.ingest(fx, sanitizeState(game) as PublicState);
    expect(last(log).actorId).toBeNull();
  });
});

describe('GameLog: セーブと再接続', () => {
  it('途中からの再開は「ここから記録」を 1 行だけ置く', () => {
    const game = state();
    game.year = 2;
    game.month = 7;
    game.round = 15;
    const log = logFor();
    log.markResume(sanitizeState(game) as PublicState);
    log.markResume(sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(1);
    expect(log.entries[0].text).toBe('ここから記録（2年目 7月から）');
  });

  it('開始直後（1年目4月・round 0）は区切りを出さない', () => {
    const game = state();
    const log = logFor();
    log.markResume(sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(0);
  });
});

describe('GameLog: fx の網羅', () => {
  it('1 年をソロで回し、状態を変える fx が必ず 1 行残る', () => {
    const config = { years: 1, seed: 42, players: [{ name: 'あなた', characterId: 'momotaro', isCpu: false, cpuLevel: 1 as const }, { name: 'CPU1', characterId: 'sinbad', isCpu: true, cpuLevel: 2 as const }, { name: 'CPU2', characterId: 'alice', isCpu: true, cpuLevel: 2 as const }] };
    const created = createGame(data, config);
    const log = logFor([0]);
    let current = created.state;
    const allFx: Fx[][] = [created.fx];
    // 12 か月ぶん、CPU が決めたとおりに進める。
    for (let guard = 0; guard < 600; guard += 1) {
      if (current.phase.t === 'game_over') break;
      const result = step(data, current, current.current, cpuDecide(data, current));
      current = result.state;
      allFx.push(result.fx);
    }
    for (const batch of allFx) log.ingest(batch, sanitizeState(current) as PublicState);
    const all = texts(log).join('\n');
    // 状態を変える主要 fx がすべて 1 行以上になっている（手番は行ではなく見出しで示す）。
    expect(log.entries.some((entry) => entry.actorId === 0)).toBe(true);
    expect(all).toMatch(/イベント「/);
    expect(all).toMatch(/決算/);
    // 空の行が無い。
    for (const entry of log.entries) expect(entry.text.length).toBeGreaterThan(0);
  });
});

describe('GameLog: fx の網羅（型で強制）', () => {
  it('すべての fx 種別が 1 行以上を残す（演出専用を除く）', () => {
    const game = state();
    const log = logFor();
    // 状態を変える / プレイヤーが知る必要のある fx は、必ず行になる。
    const cases: { fx: Fx; expect: RegExp }[] = [
      { fx: { t: 'move', playerId: 0, path: ['c:tokyo', 'c:osaka'] }, expect: /📍/ },
      { fx: { t: 'warp', playerId: 0, nodeId: 'c:osaka', via: 'carpet' }, expect: /🌀/ },
      { fx: { t: 'cash', playerId: 0, delta: 7, reason: '青マス' }, expect: /青マス/ },
      { fx: { t: 'buy', playerId: 0, propertyId: 'tokyo-tower', monopoly: false }, expect: /🏠/ },
      { fx: { t: 'sell', playerId: 0, propertyId: 'tokyo-tower', amount: 20 }, expect: /🏚️/ },
      { fx: { t: 'card_get', playerId: 0, cardId: 'express2' }, expect: /🃏/ },
      { fx: { t: 'card_use', playerId: 0, cardId: 'express2' }, expect: /🃏/ },
      { fx: { t: 'say', speaker: 'narrator', text: 'テスト' }, expect: /🗣️/ },
      { fx: { t: 'event_open', eventId: 'ev-ai-bubble', playerId: 0 }, expect: /イベント/ },
      { fx: { t: 'goal', playerId: 0, cityId: 'osaka', bonus: 40 }, expect: /一番乗り/ },
      { fx: { t: 'destination', cityId: 'osaka' }, expect: /目的地/ },
      { fx: { t: 'piper', holder: 1, level: 2, message: '憑いた' }, expect: /🎺/ },
      { fx: { t: 'industry', industry: 'tech', mult: 1.5, label: 'テスト' }, expect: /📈/ },
      { fx: { t: 'skip', playerId: 0 }, expect: /1 回休み/ },
      { fx: { t: 'year_end', report: { year: 1, income: [], assets: [], headline: '' } }, expect: /決算/ },
      { fx: { t: 'game_over', ranking: [0, 1, 2] }, expect: /ゲーム終了/ },
      { fx: { t: 'toast', text: 'テスト通知' }, expect: /📢/ },
      { fx: { t: 'piper_roulette', holder: 0, from: 1, to: 3 }, expect: /変身/ },
      { fx: { t: 'piper_disaster', holder: 0, kind: 'king_tax', title: '王税', amount: 20, propertyIds: [] }, expect: /👑/ },
      { fx: { t: 'piper_gift', holder: 0, amount: 12, title: '施し' }, expect: /🎁/ },
      { fx: { t: 'buyout', playerId: 0, fromId: 1, propertyId: 'tokyo-tower', amount: 30, brokeMonopoly: false }, expect: /🤝/ },
      { fx: { t: 'city_mod', cityId: 'tokyo', mult: 1.4, years: 2, label: 'バブル', kind: 'bubble' }, expect: /東京/ },
      { fx: { t: 'skill', playerId: 0, characterId: 'momotaro', name: 'きびだんご外交' }, expect: /固有技/ },
      { fx: { t: 'final_year', year: 3, rules: ['目的地ボーナス ×2'] }, expect: /最終年/ },
      { fx: { t: 'errand', cityId: 'tokyo', bonus: 20, requester: 'alice', title: '頼み' }, expect: /寄り道の依頼/ },
      { fx: { t: 'errand_done', playerId: 0, cityId: 'tokyo', bonus: 20 }, expect: /寄り道依頼を達成/ },
    ];
    for (const item of cases) {
      const before = log.entries.length;
      log.ingest([item.fx], sanitizeState(game) as PublicState);
      const added = log.entries.slice(before);
      expect(added.length, `${item.fx.t} が行を残さない`).toBeGreaterThan(0);
      expect(added.map((entry) => entry.text).join('\n'), item.fx.t).toMatch(item.expect);
    }
  });

  it('手番・月・演出だけの fx は行ではなく見出しになる', () => {
    const game = state();
    const log = logFor();
    log.ingest([{ t: 'month', year: 1, month: 5 }, { t: 'turn', playerId: 0 }], sanitizeState(game) as PublicState);
    const before = log.entries.length;
    log.ingest([{ t: 'dice', values: [3, 4] }], sanitizeState(game) as PublicState);
    log.ingest([{ t: 'event_close' }], sanitizeState(game) as PublicState);
    expect(log.entries.length).toBe(before);
    // 次の行は 1年目5月・席 0 の見出しの下に入る。
    log.ingest([{ t: 'toast', text: 'テスト' }], sanitizeState(game) as PublicState);
    expect(log.entries.at(-1)?.year).toBe(1);
    expect(log.entries.at(-1)?.month).toBe(5);
    expect(log.entries.at(-1)?.actorId).toBe(0);
  });
});


describe('step slip amounts', () => {
  it('uses the information-log chip format for the money on the slip (R1)', () => {
    expect(formatLogAmount(14)).toBe('+14億');
    expect(formatLogAmount(-8)).toBe('▲8億');
    expect(formatLogAmount(0)).toBe('±0');
  });

  it('keeps the cash amount on the move row the slip quotes', () => {
    const log = logFor();
    const game = state();
    const rows = feed(log, game, { t: 'move', playerId: 0, path: ['a', 'b'] }, { t: 'cash', playerId: 0, delta: 14, reason: '青マス' });
    expect(rows).toHaveLength(1);
    // The reason is not in the sentence; the slip adds the same amount chip the info log shows.
    expect(rows[0].text).toBe('📍 あなた → b');
    expect(rows[0].amounts).toEqual([{ playerId: 0, label: 'あなた', delta: 14 }]);
  });
});
