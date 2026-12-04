import { describe, expect, it } from 'vitest';
import { createGame, sanitizeState } from '../core/engine';
import type { Fx, GameData, GameState, PublicState } from '../core/types';
import { GAME_DATA } from '../data/index';
import { compactOutcomeStrip, outcomeHoldMs, outcomeTextUnits, summarizeOutcome } from './outcomeSummary';

const data: GameData = GAME_DATA;

function game(seats = 2): GameState {
  return createGame(data, {
    years: 1,
    seed: 5,
    players: Array.from({ length: seats }, (_, index) => ({
      name: index === 0 ? 'あなた' : `CPU${index}`,
      characterId: ['momotaro', 'red_hood', 'aladdin', 'kaguya'][index] ?? 'kaguya',
      isCpu: index !== 0,
      cpuLevel: 1 as const,
    })),
  }).state;
}

function publicOf(state: GameState): PublicState {
  return sanitizeState(state);
}

function source(kind: 'skill' | 'event' = 'skill') {
  return { kind, title: kind === 'skill' ? 'きびだんご外交' : '大巡礼', actorId: 0 } as const;
}

const skillFx = (): Extract<Fx, { t: 'skill' }> => ({
  t: 'skill',
  playerId: 0,
  characterId: 'momotaro',
  name: 'きびだんご外交',
});

describe('summarizeOutcome: 固有技・イベントの結果', () => {
  it('お金は fx の実額をプレイヤーごとに合計し、自分を先に書く', () => {
    const before = publicOf(game(4));
    const after = structuredClone(before);
    const fx: Fx[] = [
      skillFx(),
      { t: 'cash', playerId: 0, delta: 15, reason: 'イベント' },
      { t: 'cash', playerId: 1, delta: -15, reason: 'イベント' },
      { t: 'cash', playerId: 2, delta: -15, reason: 'イベント' },
      { t: 'cash', playerId: 3, delta: -15, reason: 'イベント' },
      // 決算は手番送りの副作用。技の結果には含めない。
      { t: 'cash', playerId: 0, delta: 50, reason: '決算' },
    ];
    const summary = summarizeOutcome(before, after, fx, source(), { myPlayerIds: [0] });
    expect(summary.lines.map((line) => line.text)).toEqual([
      'あなた +15億',
      '赤ずきん ▲15億',
      'アラジン ▲15億',
      'かぐや姫 ▲15億',
    ]);
    expect(summary.lines[0]?.delta).toBe(15);
  });

  it('物件は前後の owner 差で獲得・移動・手放しを書く', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    delete after.owner['tokyo-1'];
    after.owner['tokyo-1'] = 0;
    const summary = summarizeOutcome(
      before,
      after,
      [],
      source('event'),
      { myPlayerIds: [0] },
    );
    const property = summary.lines.find((line) => line.kind === 'property');
    expect(property?.text).toBe('あなたが 東京の「満員電車エクスペリエンス館」を獲得');
    expect(property?.nodeIds).toEqual(['c:tokyo']);
    expect(property?.tone).toBe('gain');
  });

  it('物件の移動は前の持ち主と新しい持ち主を並べる', () => {
    const before = publicOf(game(3));
    before.owner['tokyo-2'] = 1;
    const after = structuredClone(before);
    after.owner['tokyo-2'] = 2;
    const summary = summarizeOutcome(before, after, [], source('event'), { myPlayerIds: [0] });
    const line = summary.lines.find((item) => item.kind === 'property');
    expect(line?.text).toContain('東京の「AI付箋スタートアップ」');
    expect(line?.text).toContain('赤ずきん');
    expect(line?.text).toContain('アラジン');
  });

  it('札（カード）を得た行を出す', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    const summary = summarizeOutcome(
      before,
      after,
      [{ t: 'card_get', playerId: 0, cardId: 'insider' }],
      source(),
      { myPlayerIds: [0] },
    );
    const line = summary.lines.find((item) => item.kind === 'card');
    expect(line?.text).toContain('あなた');
    expect(line?.text).toContain('カード「');
    expect(line?.cardId).toBe('insider');
  });

  it('休みは skipTurns の増分だけを書く（手番送りの減少は書かない）', () => {
    const before = publicOf(game(3));
    before.players[1].skipTurns = 1;
    const after = structuredClone(before);
    after.players[1].skipTurns = 0; // 手番送りで消化した分は結果ではない
    after.players[2].skipTurns = 2;
    const summary = summarizeOutcome(before, after, [], source(), { myPlayerIds: [0] });
    const skips = summary.lines.filter((item) => item.kind === 'skip');
    expect(skips.map((line) => line.text)).toEqual(['アラジンは 2回休み']);
  });

  it('移動は warp fx の行き先を使う', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.players[0].nodeId = 'c:tokyo';
    const summary = summarizeOutcome(
      before,
      after,
      [{ t: 'warp', playerId: 0, nodeId: 'c:tokyo', via: 'event' }],
      source(),
      { myPlayerIds: [0] },
    );
    expect(summary.lines.find((line) => line.kind === 'move')?.text).toBe('あなたが 東京へ移動');
  });

  it('業種の倍率は年数と全員対象を添え、その業種の都市を印にする', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.industryMods.push({ industry: 'shipping', mult: 1.4, yearsLeft: 1, label: '海運ブーム' });
    const summary = summarizeOutcome(
      before,
      after,
      [{ t: 'industry', industry: 'shipping', mult: 1.4, label: '海運ブーム' }],
      source(),
      { myPlayerIds: [0] },
    );
    const line = summary.lines.find((item) => item.kind === 'industry');
    expect(line?.text).toBe('物流・海運の収益 ×1.4（1年・全員）');
    expect(line?.nodeIds.length).toBeGreaterThan(0);
    expect(line?.nodeIds.every((id) => id.startsWith('c:'))).toBe(true);
  });

  it('都市の倍率は都市名・年数・倍率を書く', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.cityMods.push({ cityId: 'tokyo', mult: 1.6, yearsLeft: 2, label: '再開発バブル', kind: 'bubble' });
    const summary = summarizeOutcome(
      before,
      after,
      [{ t: 'city_mod', cityId: 'tokyo', mult: 1.6, years: 2, label: '再開発バブル', kind: 'bubble' }],
      source(),
      { myPlayerIds: [0] },
    );
    expect(summary.lines.find((item) => item.kind === 'city')?.text).toBe(
      '東京の物件価格・収益 ×1.6（2年）',
    );
  });

  it('変化が無いときは「対象がなく効果なし」と分かる形にする', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    const summary = summarizeOutcome(before, after, [], source(), { myPlayerIds: [0] });
    expect(summary.lines).toHaveLength(1);
    expect(summary.lines[0]?.kind).toBe('none');
    expect(summary.lines[0]?.text).toBe('対象がなく、効果はありませんでした');
  });


  it('取り立て屋の移動も結果の行になる（笛吹きの特報の二択）', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.piper = { holder: 1, level: 2, heldTurns: 0 };
    const summary = summarizeOutcome(
      before,
      after,
      [
        { t: 'cash', playerId: 0, delta: -20, reason: 'イベント' },
        { t: 'piper', holder: 1, level: 2, message: '取り立て屋が赤ずきんに憑いた' },
      ],
      source('event'),
      { myPlayerIds: [0] },
    );
    expect(summary.lines.find((line) => line.kind === 'cash')?.text).toBe('あなた ▲20億');
    expect(summary.lines.find((line) => line.kind === 'piper')?.text).toBe(
      '赤ずきんに 取り立て屋が憑いた',
    );
  });
  it('再接続の replay（before 無し）でも fx から金額と物件を復元する', () => {
    const after = publicOf(game(2));
    after.players[0].nodeId = 'c:tokyo';
    after.owner['tokyo-1'] = 0;
    const summary = summarizeOutcome(
      null,
      after,
      [
        { t: 'cash', playerId: 0, delta: 30, reason: 'イベント' },
        { t: 'buy', playerId: 0, propertyId: 'tokyo-1', monopoly: false },
      ],
      source('event'),
      { myPlayerIds: [0] },
    );
    expect(summary.lines.filter((line) => !line.text.includes('カード'))).not.toHaveLength(0);
    expect(summary.lines.find((line) => line.kind === 'cash')?.text).toBe('あなた +30億');
    expect(summary.lines.find((line) => line.kind === 'property')?.text).toBe(
      'あなたが 東京の「満員電車エクスペリエンス館」を獲得',
    );
  });

  it('休みを消費する選択でも「この手番を休んだ」を残す', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.current = 1;
    const summary = summarizeOutcome(
      before,
      after,
      [
        { t: 'say', speaker: 'narrator', text: '1回休みです。' },
        { t: 'toast', text: `${before.players[0].name} は取り立て屋の要求を飲んで、この手番を休んだ。` },
        { t: 'event_close' },
      ],
      source('event'),
      { myPlayerIds: [0] },
    );
    const rest = summary.lines.find((line) => line.kind === 'rest');
    expect(rest?.text).toBe('あなたは この手番を休んだ');
    expect(rest?.playerId).toBe(0);
  });

  it('手番が次の人へ移ったことを、休みでないイベントでも書く', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.current = 1;
    const summary = summarizeOutcome(before, after, [{ t: 'event_close' }], source('event'), {
      myPlayerIds: [0],
    });
    expect(summary.lines.find((line) => line.kind === 'rest')?.text).toBe('あなたは この手番を終えた');
  });

  it('price_mod の価格倍率も結果の行になる', () => {
    const before = publicOf(game(2));
    const after = structuredClone(before);
    after.priceMod = { ...after.priceMod, tech: 1.2 };
    const summary = summarizeOutcome(
      before,
      after,
      [{ t: 'toast', text: 'IT・AIの物件価格が 20% 変動した。' }],
      source('event'),
      { myPlayerIds: [0] },
    );
    expect(summary.lines.find((line) => line.kind === 'price')?.text).toBe(
      'IT・AIの物件価格 ×1.2',
    );
  });

  it('price_mod は再接続の replay でも toast から復元する', () => {
    const after = publicOf(game(2));
    const summary = summarizeOutcome(
      null,
      after,
      [{ t: 'toast', text: '工業・製造の物件価格が -10% 変動した。' }],
      source('event'),
      { myPlayerIds: [0] },
    );
    const line = summary.lines.find((item) => item.kind === 'price');
    expect(line?.text).toBe('工業・製造の物件価格が -10% 変動した。');
    expect(line?.tone).toBe('loss');
  });

  it('帯は全員同じ金額を「全員」に畳む', () => {
    const before = publicOf(game(4));
    const after = structuredClone(before);
    const fx: Fx[] = [0, 1, 2, 3].map((playerId) => ({ t: 'cash', playerId, delta: 10, reason: 'イベント' }));
    const summary = summarizeOutcome(before, after, fx, source('event'), { myPlayerIds: [0] });
    expect(compactOutcomeStrip(summary, 30, 2)).toEqual(['全員 +10億']);
  });

  it('帯は自分とほかの同額をまとめ、2行に収める', () => {
    const before = publicOf(game(4));
    const after = structuredClone(before);
    const fx: Fx[] = [
      { t: 'cash', playerId: 0, delta: 15, reason: 'イベント' },
      { t: 'cash', playerId: 1, delta: -15, reason: 'イベント' },
      { t: 'cash', playerId: 2, delta: -15, reason: 'イベント' },
      { t: 'cash', playerId: 3, delta: -15, reason: 'イベント' },
    ];
    const summary = summarizeOutcome(before, after, fx, source('event'), { myPlayerIds: [0] });
    const lines = compactOutcomeStrip(summary, 30, 2);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('あなた +15億');
    expect(lines[0]).toContain('ほか3人 ▲15億');
  });

  it('項目が多いときは低い優先度から落とし、2行に収める', () => {
    const before = publicOf(game(4));
    const after = structuredClone(before);
    after.owner['tokyo-1'] = 0;
    after.owner['tokyo-2'] = 0;
    after.players[1].skipTurns = 1;
    after.industryMods.push({ industry: 'shipping', mult: 1.4, yearsLeft: 1, label: '海運' });
    after.players[0].nodeId = 'c:tokyo';
    const fx: Fx[] = [
      { t: 'cash', playerId: 0, delta: 15, reason: 'イベント' },
      { t: 'cash', playerId: 1, delta: -15, reason: 'イベント' },
      { t: 'cash', playerId: 2, delta: -15, reason: 'イベント' },
      { t: 'cash', playerId: 3, delta: -15, reason: 'イベント' },
      { t: 'card_get', playerId: 0, cardId: 'insider' },
      { t: 'industry', industry: 'shipping', mult: 1.4, label: '海運' },
      { t: 'warp', playerId: 0, nodeId: 'c:tokyo', via: 'event' },
    ];
    const summary = summarizeOutcome(before, after, fx, source('event'), { myPlayerIds: [0] });
    const lines = compactOutcomeStrip(summary, 30, 2);
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.every((line) => outcomeTextUnits(line) <= 30)).toBe(true);
    expect(lines.join(' ')).toContain('あなた +15億');
    expect(lines.join(' ')).not.toContain('移動');
    expect(lines.join(' ')).toContain('ほか');
    // 落とした分も summary.lines には全部残っている（ターンのまとめ用）。
    expect(summary.lines.length).toBeGreaterThan(4);
  });

  it('結果の帯はテンポに従い、速いテンポ・小さな技ほど短い', () => {
    expect(outcomeHoldMs('brisk', false, 1)).toBe(1400);
    expect(outcomeHoldMs('standard', false, 1)).toBe(2000);
    expect(outcomeHoldMs('calm', false, 1)).toBe(2800);
    expect(outcomeHoldMs('step', false, 1)).toBe(2800);
    expect(outcomeHoldMs('standard', true, 1)).toBe(900);
    expect(outcomeHoldMs('standard', false, 2)).toBe(1000);
    expect(outcomeHoldMs('standard', false, 1, 2)).toBe(900);
  });

  it('4x 以上の早送りでは結果の帯を短くし、20 回で 20 秒待たない', () => {
    // 8x の対局で帯を 1 秒ずつ出し続けると、イベント/固有技 20 回で 20 秒の待ちになる。
    // 早送り中は「見えたことが分かる」350ms に統一する。
    for (const level of ['brisk', 'standard', 'calm', 'step'] as const) {
      expect(outcomeHoldMs(level, false, 4)).toBe(350);
      expect(outcomeHoldMs(level, false, 8)).toBe(350);
      expect(outcomeHoldMs(level, true, 8)).toBe(350);
      expect(outcomeHoldMs(level, false, 8, 2)).toBe(350);
    }
    // 等倍・2x は従来どおり（読み終わる時間を残す）。
    expect(outcomeHoldMs('standard', false, 2)).toBe(1000);
    expect(outcomeHoldMs('standard', false, 3)).toBe(1000);
  });
});
