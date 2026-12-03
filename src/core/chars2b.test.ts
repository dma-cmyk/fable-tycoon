// 新キャラ後半11人（CharsDataB）のデータ契約と固有技の実 step。
// 人数を数える共有テストとは別に、担当11人の定義・台詞・相談・取材・エモート・技だけを固定する。

import { describe, expect, it } from 'vitest';
import { createGame, step } from './engine';
import { GAME_DATA } from '../data/index';
import { ownedProperties, yearScale } from './economy';
import { canUseSkill, skillFor } from './skills';
import { ENDING_TALK } from './endingTalk';
import { INTERVIEW_SITUATIONS, YEAR_END_INTERVIEW } from './yearEndInterview';
import { sellAdvisorIdFor, sellAdviceLine, SELL_REASON_LABEL } from './sellAdvice';
import { ERRAND_TITLES } from './errand';
import { errandNarration } from '../audio/narration';
import type { GameConfig, GameState } from './types';

const IDS = [
  'emperor_child',
  'carabas',
  'miller_daughter',
  'sea_witch',
  'duck_mother',
  'vasilisa',
  'thumbelina_swallow',
  'billy_goat_big',
  'domovoi_hostess',
  'ivan_firebird',
  'boliauns_tom',
] as const;

/** 相談相手（後半11人の逆方向の相手）。plan 175b §3。 */
const PARTNER: Record<(typeof IDS)[number], string> = {
  emperor_child: 'naked_emperor',
  carabas: 'puss',
  miller_daughter: 'rumpel',
  sea_witch: 'mermaid',
  duck_mother: 'ugly_duckling',
  vasilisa: 'baba_yaga',
  thumbelina_swallow: 'thumbelina',
  billy_goat_big: 'troll',
  domovoi_hostess: 'domovoi',
  ivan_firebird: 'firebird',
  boliauns_tom: 'leprechaun',
};

const LINE_KEYS = ['select', 'turn', 'buy', 'monopoly', 'goal', 'blue', 'red', 'card', 'piper_get', 'piper_hit', 'win', 'lose', 'skill'];
const TURN_COUNTS: Record<string, number> = { normal: 6, lead: 2, last: 2, piper: 2, near: 2, final: 2, realm: 2 };
const ENDING_KEYS = ['rank1', 'rank2', 'rank3', 'rankLast', 'award', 'toWinner', 'toLast', 'farewell'];
const COMMON_EMOTES = ['joy', 'angry', 'sad', 'laugh', 'dance', 'dogeza', 'money_rain', 'flex', 'thanks', 'taunt', 'hurry', 'throw_tomato', 'throw_pie', 'bill_slap'];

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

describe('後半11人: 定義と台詞の契約', () => {
  it('全員に13固定行・手番18行・終幕8行・取材10行・エモート・依頼・相談がある', () => {
    for (const id of IDS) {
      const character = GAME_DATA.characters.find((c) => c.id === id);
      expect(character, id).toBeTruthy();
      if (!character) continue;
      expect(character.nameJa.length, id).toBeGreaterThan(0);
      expect(character.personality.length, id).toBeGreaterThan(0);
      expect(character.sprite).toBe(`assets/chars/${id}.webp`);
      expect(Object.keys(character.lines).sort(), id).toEqual([...LINE_KEYS].sort());
      expect([...character.lines.skill].length, id).toBeLessThanOrEqual(45);
      expect(character.lines.skill, id).not.toMatch(/[0-9０-９A-Za-z]/);

      const turn = GAME_DATA.turnLines?.[id];
      expect(turn, id).toBeTruthy();
      if (turn) {
        const situations = turn as unknown as Record<string, string[] | undefined>;
        for (const [situation, count] of Object.entries(TURN_COUNTS)) {
          expect(situations[situation], `${id}.${situation}`).toHaveLength(count);
        }
        expect(turn.normal).toContain(character.lines.turn);
        const all = Object.values(turn).flat();
        expect(new Set(all).size, `${id} turn lines unique`).toBe(all.length);
      }

      const ending = ENDING_TALK.characters[id];
      expect(ending, id).toBeTruthy();
      expect(Object.keys(ending ?? {}).sort(), id).toEqual([...ENDING_KEYS].sort());

      const interview = YEAR_END_INTERVIEW.characters[id];
      expect(interview, id).toBeTruthy();
      expect(Object.keys(interview ?? {}).sort(), id).toEqual([...INTERVIEW_SITUATIONS].sort());

      for (const emoteId of COMMON_EMOTES) {
        const emote = GAME_DATA.emotes.find((e) => e.id === emoteId);
        expect(emote?.lines[id], `${id}.emote.${emoteId}`).toBeTruthy();
      }
      for (const emote of GAME_DATA.emotes.filter((e) => e.targeted)) {
        expect(emote.hitLines?.[id], `${id}.hit.${emote.id}`).toBeTruthy();
      }
      const unique = GAME_DATA.emotes.filter((e) => e.category === 'unique' && e.characterId === id);
      expect(unique, id).toHaveLength(1);
      expect(unique[0].targeted, id).toBe(false);
      expect(unique[0].lines[id], id).toBeTruthy();

      expect(ERRAND_TITLES[id], id).toContain('：');
      const narration = errandNarration(id);
      expect(narration.length, id).toBeGreaterThan(0);
      expect([...narration].length, id).toBeLessThan(45);
      expect(narration, id).not.toMatch(/[0-9０-９A-Za-z]/);

      // 相談: 本人→既存役、既存役→本人 の両方向。
      expect(sellAdvisorIdFor(id), id).toBe(PARTNER[id]);
      expect(sellAdvisorIdFor(PARTNER[id]), id).toBe(id);
      for (const reason of Object.keys(SELL_REASON_LABEL)) {
        expect(sellAdviceLine(id, reason as keyof typeof SELL_REASON_LABEL), `${id}/${reason}`).toBeTruthy();
        expect(sellAdviceLine(PARTNER[id], reason as keyof typeof SELL_REASON_LABEL), `${id}/${reason}`).toBeTruthy();
      }
    }
  });

  it('取材の回答は11人×10状況で重複しない', () => {
    const seen = new Set<string>();
    for (const id of IDS) {
      for (const situation of INTERVIEW_SITUATIONS) {
        const answer = YEAR_END_INTERVIEW.characters[id]?.[situation];
        expect(answer, `${id}.${situation}`).toBeTruthy();
        if (!answer) continue;
        expect(seen.has(answer), answer).toBe(false);
        seen.add(answer);
      }
    }
    expect(seen.size).toBe(IDS.length * INTERVIEW_SITUATIONS.length);
  });
});

describe('後半11人: 固有技を実 step で使う', () => {
  it('全員が手番開始で合法に発動し、年1回を消費する', () => {
    for (const id of IDS) {
      const state = fresh(id);
      expect(canUseSkill(GAME_DATA, state, state.players[0]), id).toBe(true);
      const used = useSkillOnce(state);
      expect(used.state.players[0].skillUsedYear, id).toBe(state.year);
      expect(used.state.phase.t, id).toBe('turn_start');
      expect(used.state.players[0].skillUsedYear, id).not.toBeUndefined();
    }
  });

  it('対象を選ぶ技はキャンセルで消費せず、選ぶと相手にだけ効く', () => {
    for (const id of ['miller_daughter', 'sea_witch']) {
      const state = fresh(id);
      state.players[1].cash = 200;
      const targeting = step(GAME_DATA, state, 0, { t: 'use_skill' });
      expect(targeting.state.phase.t, id).toBe('skill_target');
      const cancelled = step(GAME_DATA, targeting.state, 0, { t: 'cancel' });
      expect(cancelled.state.players[0].skillUsedYear, id).toBeUndefined();
      expect(cancelled.state.phase.t, id).toBe('turn_start');

      const before = cancelled.state.players.map((p) => p.cash);
      const done = step(GAME_DATA, cancelled.state, 0, { t: 'use_skill' });
      if (done.state.phase.t !== 'skill_target') throw new Error('target phase expected');
      const resolved = step(GAME_DATA, done.state, 0, { t: 'skill_target', target: '1' });
      const scale = yearScale(cancelled.state);
      if (id === 'miller_daughter') {
        expect(resolved.state.players[1].cash - before[1]).toBeCloseTo(-25 * scale, 5);
        expect(resolved.state.players[0].cash - before[0]).toBeCloseTo(25 * scale, 5);
      } else {
        expect(resolved.state.players[1].cash - before[1]).toBeCloseTo(-20, 5);
        expect(resolved.state.players[0].cash - before[0]).toBeCloseTo(25 * scale, 5);
      }
    }
  });

  it('現金・業種・カード・移動・物件数・賭けの効果が説明どおり', () => {
    const scale = 1.35;
    {
      const state = fresh('emperor_child');
      const before = state.players[0].cash;
      const used = useSkillOnce(state).state;
      expect(used.players[0].cash - before).toBeCloseTo(40 * scale, 5);
    }
    for (const [id, industry] of [['carabas', 'tourism'], ['duck_mother', 'food'], ['ivan_firebird', 'agri']] as const) {
      const state = fresh(id);
      const before = state.players[0].cash;
      const used = useSkillOnce(state).state;
      const mod = used.industryMods.find((m) => m.industry === industry);
      expect(mod?.mult, id).toBe(id === 'carabas' ? 1.5 : 1.5);
      expect(mod?.yearsLeft, id).toBe(1);
      if (id !== 'carabas') expect(used.players[0].cash - before).toBeCloseTo(10 * scale, 5);
    }
    {
      const state = fresh('vasilisa');
      const before = state.players[0].cash;
      const cards = state.players[0].cards.length;
      const used = useSkillOnce(state).state;
      expect(used.players[0].cards.length).toBe(cards + 1);
      expect(used.players[0].cards).toContain('shield');
      expect(used.players[0].cash - before).toBeCloseTo(20 * scale, 5);
    }
    {
      const state = fresh('thumbelina_swallow');
      const destination = state.destination;
      const before = state.players[0].nodeId;
      const used = useSkillOnce(state).state;
      expect(used.players[0].nodeId).not.toBe(before);
      expect(used.players[0].nodeId.startsWith('c:')).toBe(true);
      expect(used.players[0].nodeId).not.toBe(`c:${destination}`);
    }
    {
      const state = fresh('billy_goat_big');
      const before = state.players[0].cash;
      const beforeNode = state.players[0].nodeId;
      const used = useSkillOnce(state).state;
      expect(used.players[0].nodeId).not.toBe(beforeNode);
      const portNodes = new Set(
        GAME_DATA.cities.filter((c) => c.realm === undefined && c.port).map((c) => `c:${c.id}`),
      );
      expect(portNodes.has(used.players[0].nodeId)).toBe(true);
      expect(used.players[0].cash - before).toBeCloseTo(20 * scale, 5);
    }
    {
      const state = fresh('domovoi_hostess');
      const city = GAME_DATA.cities.find((c) => c.realm === undefined && c.properties.length >= 2);
      if (!city) throw new Error('no city');
      state.owner = { [city.properties[0].id]: 0, [city.properties[1].id]: 0 };
      expect(ownedProperties(GAME_DATA, state, 0)).toHaveLength(2);
      const before = state.players[0].cash;
      const used = useSkillOnce(state).state;
      expect(used.players[0].cash - before).toBeCloseTo((6 * 2 + 15) * scale, 5);
    }
    {
      // 50%の賭け: 勝ち100、負け25（年倍率つき）。12 seed で両方の結果が出る。
      const outcomes = new Set<number>();
      for (let seed = 1; seed <= 12; seed += 1) {
        const state = fresh('boliauns_tom', seed);
        const before = state.players[0].cash;
        const used = useSkillOnce(state).state;
        outcomes.add(Number((used.players[0].cash - before).toFixed(6)));
      }
      expect([...outcomes].sort((a, b) => a - b)).toEqual([-25 * scale, 100 * scale].sort((a, b) => a - b));
    }
  });

  it('海の魔女は相手の正の現金だけを減らし、借金は増やさない', () => {
    for (const [cash, delta] of [[0, 0], [-50, 0], [200, -20]] as const) {
      const state = fresh('sea_witch');
      state.players[1].cash = cash;
      const targeting = step(GAME_DATA, state, 0, { t: 'use_skill' });
      if (targeting.state.phase.t !== 'skill_target') throw new Error('target phase expected');
      const before = targeting.state.players[1].cash;
      const done = step(GAME_DATA, targeting.state, 0, { t: 'skill_target', target: '1' });
      expect(done.state.players[1].cash - before).toBeCloseTo(delta, 5);
    }
  });

  it('固有技の登録名と対象宣言が一致する', () => {
    for (const id of IDS) {
      const skill = skillFor(GAME_DATA, id);
      expect(skill, id).not.toBeNull();
      const usesTarget = JSON.stringify(skill?.effects).includes('"target"');
      expect(usesTarget, id).toBe(skill?.target === 'player');
    }
  });
});