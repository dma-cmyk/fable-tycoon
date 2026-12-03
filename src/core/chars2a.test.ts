// 新キャラ前半12人（CharsDataA）のデータ契約と固有技の実 step。
// 人数を数える共有テストとは別に、担当12人の定義・台詞・相談・取材・エモート・技を固定する。
// 年の倍率（2年目=1.35）を含む実額で確かめる。

import { describe, expect, it } from 'vitest';
import { createGame, step } from './engine';
import { GAME_DATA } from '../data/index';
import { yearScale } from './economy';
import { canUseSkill, skillFor } from './skills';
import { ENDING_TALK } from './endingTalk';
import { INTERVIEW_SITUATIONS, YEAR_END_INTERVIEW } from './yearEndInterview';
import { sellAdvisorIdFor, sellAdviceLine, SELL_REASON_LABEL } from './sellAdvice';
import { ERRAND_TITLES } from './errand';
import { errandNarration } from '../audio/narration';
import type { GameConfig, GameState } from './types';

const IDS = [
  'kintaro_bear',
  'issun_princess',
  'bunbuku_showman',
  'kappa_horsekeeper',
  'panchatantra_monkey',
  'tiger_fox_tiger',
  'kancil_croc',
  'nyame',
  'pedrinho',
  'sun',
  'goose_keeper',
  'little_john',
] as const;

/** 相談相手（前半12人の逆方向の相手）。plan 175b §3。 */
const PARTNER: Record<(typeof IDS)[number], string> = {
  kintaro_bear: 'kintaro',
  issun_princess: 'issun',
  bunbuku_showman: 'bunbuku',
  kappa_horsekeeper: 'kappa',
  panchatantra_monkey: 'panchatantra_croc',
  tiger_fox_tiger: 'tiger_fox',
  kancil_croc: 'kancil',
  nyame: 'anansi',
  pedrinho: 'saci',
  sun: 'north_wind',
  goose_keeper: 'golden_goose',
  little_john: 'robin_hood',
};

const LINE_KEYS = ['select', 'turn', 'buy', 'monopoly', 'goal', 'blue', 'red', 'card', 'piper_get', 'piper_hit', 'win', 'lose', 'skill'];
const TURN_COUNTS: Record<string, number> = { normal: 6, lead: 2, last: 2, piper: 2, near: 2, final: 2, realm: 2 };
const ENDING_KEYS = ['rank1', 'rank2', 'rank3', 'rankLast', 'award', 'toWinner', 'toLast', 'farewell'];
const COMMON_EMOTES = ['joy', 'angry', 'sad', 'laugh', 'dance', 'dogeza', 'money_rain', 'flex', 'thanks', 'taunt', 'hurry', 'throw_tomato', 'throw_pie', 'bill_slap'];
const TARGETED = [
  'throw_tomato', 'throw_pie', 'bill_slap',
  'u_momotaro', 'u_issun', 'u_bunbuku', 'u_wukong', 'u_sinbad', 'u_aladdin',
  'u_white_rabbit', 'u_heart_queen', 'u_wolf', 'u_gretel', 'u_candy_witch', 'u_jack',
  'u_giant', 'u_cinderella', 'u_snow_white', 'u_evil_queen', 'u_dwarf', 'u_baba_yaga',
  'u_robin_hood', 'u_kappa',
];

const ALL_NEW_IDS = [
  ...IDS,
  'emperor_child', 'carabas', 'miller_daughter', 'sea_witch', 'duck_mother', 'vasilisa',
  'thumbelina_swallow', 'billy_goat_big', 'domovoi_hostess', 'ivan_firebird', 'boliauns_tom',
] as const;

/** 画面に実際に飛ぶ emoji（render/map.ts の drawProjectile）と、その返しの語彙。 */
const PROJECTILE_TEXT: Record<string, RegExp> = {
  throw_tomato: /トマト|赤い実|赤い球/,
  throw_pie: /パイ|菓子|クリーム/,
  bill_slap: /札束|札|紙の札/,
  u_momotaro: /団子|だんご/,
  u_issun: /針/,
  u_bunbuku: /茶|釜/,
  u_wukong: /丸太|木/,
  u_sinbad: /錨/,
  u_aladdin: /ランプ|油/,
  u_white_rabbit: /時計/,
  u_heart_queen: /王冠/,
  u_wolf: /風|息/,
  u_gretel: /菓子|飴/,
  u_candy_witch: /飴/,
  u_jack: /豆/,
  u_giant: /岩/,
  u_cinderella: /靴/,
  u_snow_white: /林檎|りんご/,
  u_evil_queen: /林檎|りんご|毒/,
  u_dwarf: /鶴嘴|ツルハシ/,
  u_baba_yaga: /家/,
  u_robin_hood: /矢/,
  u_kappa: /きゅうり/,
};

function config(ids: string[], seed = 11): GameConfig {
  return {
    years: 3,
    seed,
    players: ids.map((characterId, i) => ({ name: `P${i}`, characterId, isCpu: true, cpuLevel: 3 as const })),
  };
}

const OPPONENTS = ['momotaro', 'sinbad', 'cinderella'];

function fresh(id: string, seed = 11): GameState {
  const state = createGame(GAME_DATA, config([id, ...OPPONENTS], seed)).state;
  state.phase = { t: 'turn_start' };
  state.current = 0;
  state.month = 5;
  state.year = 2;
  state.players[0].skillUsedYear = undefined;
  return state;
}

function useSkillOnce(state: GameState): { state: GameState; target: string | null } {
  let result = step(GAME_DATA, state, 0, { t: 'use_skill' });
  let target: string | null = null;
  if (result.state.phase.t === 'skill_target') {
    target = result.state.phase.options[0];
    result = step(GAME_DATA, result.state, 0, { t: 'skill_target', target });
  }
  return { state: result.state, target };
}

describe('前半12人: 定義と台詞の契約', () => {
  it('has every fixed line, turn line, ending, emote, hit line, sell advice and interview answer', () => {
    for (const id of IDS) {
      const character = GAME_DATA.characters.find((entry) => entry.id === id);
      expect(character, id).toBeTruthy();
      if (!character) continue;
      for (const key of LINE_KEYS) expect(character.lines[key as keyof typeof character.lines], `${id}.${key}`).toBeTruthy();
      for (const [situation, count] of Object.entries(TURN_COUNTS)) {
        expect(GAME_DATA.turnLines?.[id]?.[situation as keyof NonNullable<typeof GAME_DATA.turnLines[string]>]?.length, `${id}.${situation}`).toBe(count);
      }
      for (const key of ENDING_KEYS) expect(ENDING_TALK.characters[id]?.[key as keyof (typeof ENDING_TALK.characters)[string]], `${id}.ending.${key}`).toBeTruthy();
      for (const key of INTERVIEW_SITUATIONS) expect(YEAR_END_INTERVIEW.characters[id]?.[key], `${id}.interview.${key}`).toBeTruthy();
      for (const emoteId of COMMON_EMOTES) {
        const emote = GAME_DATA.emotes.find((entry) => entry.id === emoteId);
        expect(emote?.lines[id], `${id}.${emoteId}`).toBeTruthy();
      }
      for (const emoteId of TARGETED) {
        const emote = GAME_DATA.emotes.find((entry) => entry.id === emoteId);
        expect(emote?.hitLines?.[id], `${id}.hit.${emoteId}`).toBeTruthy();
      }
      const unique = GAME_DATA.emotes.find((entry) => entry.category === 'unique' && entry.characterId === id);
      expect(unique, `${id}.unique`).toBeTruthy();
      expect(unique?.targeted, `${id}.unique.targeted`).toBe(false);
      expect(ERRAND_TITLES[id], `${id}.errand`).toBeTruthy();
      expect(errandNarration(id), `${id}.errandNarration`).toBeTruthy();
      for (const reason of Object.keys(SELL_REASON_LABEL) as Array<keyof typeof SELL_REASON_LABEL>) {
        expect(sellAdviceLine(id, reason), `${id}.sell.${reason}`).toBeTruthy();
      }
    }
  });

  it('pins both directions of the 12 new advisor pairs', () => {
    for (const id of IDS) {
      const partner = PARTNER[id];
      expect(sellAdvisorIdFor(id), id).toBe(partner);
      expect(sellAdvisorIdFor(partner), partner).toBe(id);
    }
  });

  it('keeps the princess as the mallet-holding princess, not Issun himself', () => {
    const character = GAME_DATA.characters.find((entry) => entry.id === 'issun_princess');
    expect(character?.lines.select).toContain('姫');
    const text = [
      ...Object.values(character?.lines ?? {}),
      ...Object.values(GAME_DATA.turnLines?.issun_princess ?? {}).flat(),
      ...Object.values(ENDING_TALK.characters.issun_princess ?? {}),
      ...Object.values(YEAR_END_INTERVIEW.characters.issun_princess ?? {}),
      ...Object.values(GAME_DATA.emotes.flatMap((entry) => [entry.lines.issun_princess, entry.hitLines?.issun_princess]).filter(Boolean)),
    ].join('\n');
    for (const phrase of ['お椀の舟', 'お椀に乗る', 'わたしより大きい', '大きな靴に踏まれ', '針の穴から']) {
      expect(text, phrase).not.toContain(phrase);
    }
  });
});

describe('新キャラ23人: 被弾台詞が画面の投射物と合う', () => {
  it('mentions the object that actually flies for every targeted emote', () => {
    for (const id of ALL_NEW_IDS) {
      for (const emoteId of TARGETED) {
        const emote = GAME_DATA.emotes.find((entry) => entry.id === emoteId);
        const text = emote?.hitLines?.[id];
        expect(text, `${id}.${emoteId}`).toBeTruthy();
        expect(text, `${id}.${emoteId}: ${text}`).toMatch(PROJECTILE_TEXT[emoteId]);
      }
    }
  });
});

describe('新キャラ23人: 技の説明と効果の契約', () => {
  it('mentions the year scale, all-seat scope and positive-cash condition where they apply', () => {
    for (const id of ALL_NEW_IDS) {
      const character = GAME_DATA.characters.find((entry) => entry.id === id);
      expect(character, id).toBeTruthy();
      if (!character) continue;
      const desc = character.skill.desc;
      const effects = JSON.stringify(character.skill.effects);
      if (effects.includes('"op":"industry_mod"')) expect(desc, `${id}: all seats`).toContain('全員の');
      if (effects.includes('"op":"cash_pct"')) expect(desc, `${id}: positive cash`).toContain('正の現金');
      if (/"op":"(cash|per_property|gamble)"/.test(effects) && !effects.includes('"scale":false')) {
        expect(desc, `${id}: year scale`).toMatch(/年々スケール|年倍率/);
      }
    }
  });
});

describe('前半12人: 固有技の実 step（2年目・年倍率1.35）', () => {
  it('applies every effect with the actual year scale and consumes the year', () => {
    const scale = yearScale(fresh('kintaro_bear'));
    expect(scale).toBeCloseTo(1.35, 6);

    for (const id of IDS) {
      const state = fresh(id);
      state.players.forEach((player) => { player.cash = 200; });
      const before = state.players.map((player) => player.cash);
      const cardsBefore = state.players[0].cards.length;
      const { state: after, target } = useSkillOnce(state);
      const player = after.players[0];
      const skill = skillFor(GAME_DATA, id);
      expect(skill, id).not.toBeNull();
      expect(player.skillUsedYear, id).toBe(2);
      expect(after.phase.t).toBe('turn_start');
      expect(canUseSkill(GAME_DATA, after, player), id).toBe(false);

      switch (id) {
        case 'kintaro_bear':
          expect(after.industryMods.some((mod) => mod.industry === 'agri' && mod.mult === 1.4 && mod.yearsLeft === 1), id).toBe(true);
          break;
        case 'issun_princess':
          expect(player.cash - before[0]).toBeCloseTo(35 * scale, 6);
          expect(player.cards.length - cardsBefore).toBe(1);
          break;
        case 'bunbuku_showman':
          expect(after.industryMods.some((mod) => mod.industry === 'media' && mod.mult === 1.5 && mod.yearsLeft === 1), id).toBe(true);
          expect(player.cash - before[0]).toBeCloseTo(15 * scale, 6);
          break;
        case 'kappa_horsekeeper':
          expect(after.industryMods.some((mod) => mod.industry === 'shipping' && mod.mult === 1.4 && mod.yearsLeft === 1), id).toBe(true);
          expect(player.cash - before[0]).toBeCloseTo(10 * scale, 6);
          break;
        case 'panchatantra_monkey':
          expect(player.cards.length - cardsBefore).toBe(1);
          expect(player.cash - before[0]).toBeCloseTo(25 * scale, 6);
          break;
        case 'tiger_fox_tiger': {
          const targetId = Number(target);
          expect(targetId).toBeGreaterThan(0);
          expect(player.cash - before[0]).toBeCloseTo(20 * scale, 6);
          expect(after.players[targetId].cash - before[targetId]).toBeCloseTo(-25 * scale, 6);
          break;
        }
        case 'kancil_croc':
          expect(after.industryMods.some((mod) => mod.industry === 'shipping' && mod.mult === 1.5 && mod.yearsLeft === 1), id).toBe(true);
          break;
        case 'nyame':
          expect(after.industryMods.some((mod) => mod.industry === 'media' && mod.mult === 1.6 && mod.yearsLeft === 1), id).toBe(true);
          break;
        case 'pedrinho':
          expect(player.cards.length - cardsBefore).toBe(2);
          expect(player.cash - before[0]).toBeCloseTo(10 * scale, 6);
          break;
        case 'sun':
          expect(after.industryMods.some((mod) => mod.industry === 'food' && mod.mult === 1.5 && mod.yearsLeft === 1), id).toBe(true);
          expect(player.cash - before[0]).toBeCloseTo(10 * scale, 6);
          break;
        case 'goose_keeper': {
          const delta = player.cash - before[0];
          expect([90 * scale, -25 * scale].some((value) => Math.abs(delta - value) < 1e-6), `${id} ${delta}`).toBe(true);
          break;
        }
        case 'little_john': {
          expect(player.cash - before[0]).toBeCloseTo(20 * scale, 6);
          state.players.slice(1).forEach((_, index) => {
            expect(after.players[index + 1].cash - before[index + 1]).toBeCloseTo(-200 * 0.05, 6);
          });
          break;
        }
        default:
          throw new Error(`unexpected id ${id}`);
      }
    }
  });

  it('cannot use the target skill in a one-seat game or spend the year', () => {
    const state = createGame(GAME_DATA, config(['tiger_fox_tiger'])).state;
    state.phase = { t: 'turn_start' };
    state.current = 0;
    expect(canUseSkill(GAME_DATA, state, state.players[0])).toBe(false);
    expect(state.players[0].skillUsedYear).toBeUndefined();
  });

  it('finds both branches of the two coin-flip skills', () => {
    for (const id of ['goose_keeper', 'boliauns_tom']) {
      const deltas = new Set<number>();
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const state = fresh(id, seed);
        state.players[0].cash = 200;
        const before = state.players[0].cash;
        const { state: after } = useSkillOnce(state);
        deltas.add(Math.round(after.players[0].cash - before));
      }
      expect(deltas.size, id).toBeGreaterThan(1);
    }
  });
});