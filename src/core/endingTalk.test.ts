// エンディング会話ビルダーの仕様テスト。
// - 2/3/4 人の順位マッピング
// - 特別賞のマージン・同点スキップ・優勝者を避ける優先順位
// - ペア掛け合いの有無
// - 決定性（同じ state からは常に同じ台本）
// - 全行が src/data/endingTalk.json の実在する台詞であること

import { describe, expect, it } from 'vitest';
import type { PublicState } from './engine';
import { createGame, sanitizeState } from './engine';
import { fixtureData } from './test-fixture';
import { buildEndingTalk, ENDING_TALK, type EndingLine } from './endingTalk';

const CHARACTER_IDS = ['momotaro', 'sinbad', 'alice', 'red_hood'];

/** Final-state fixture: a real engine state turned into a game_over PublicState. */
function makeState(
  characterIds: string[],
  ranking: number[],
  patch: Partial<PublicState> = {},
): PublicState {
  const created = sanitizeState(
    createGame(fixtureData, {
      years: 3,
      players: characterIds.map((characterId, index) => ({
        name: `P${index + 1}`,
        characterId,
        isCpu: true,
        cpuLevel: 1,
      })),
    }).state,
  );
  created.phase = { t: 'game_over', ranking };
  created.assetHistory = [];
  created.owner = {};
  Object.assign(created, patch);
  return created;
}

/** Give the first `counts[n]` not-yet-assigned fixture properties to seat n. */
function ownerPatch(counts: number[]): PublicState['owner'] {
  const owner: PublicState['owner'] = {};
  let cursor = 0;
  const all = fixtureData.cities.flatMap((city) => city.properties.map((property) => property.id));
  counts.forEach((count, seat) => {
    for (let i = 0; i < count; i += 1) owner[all[cursor + i]] = seat;
    cursor += count;
  });
  return owner;
}

const allTexts = ((): Set<string> => {
  const texts = new Set<string>();
  for (const text of ENDING_TALK.narration.open) texts.add(text);
  texts.add(ENDING_TALK.narration.awardIntro);
  for (const text of ENDING_TALK.narration.winnerIntro) texts.add(text);
  for (const text of ENDING_TALK.narration.close) texts.add(text);
  for (const award of ENDING_TALK.awards) texts.add(award.narration);
  for (const pair of ENDING_TALK.pairs) for (const line of pair.lines) texts.add(line.text);
  for (const lines of Object.values(ENDING_TALK.characters)) {
    for (const text of Object.values(lines)) texts.add(text);
  }
  return texts;
})();

function kinds(lines: EndingLine[]): string[] {
  return lines.map((line) => line.kind);
}

describe('buildEndingTalk: flow and rank mapping', () => {
  it('2 players: only last and first get rank lines', () => {
    const state = makeState(CHARACTER_IDS.slice(0, 2), [1, 0]);
    const lines = buildEndingTalk(fixtureData, state);
    const ks = kinds(lines);
    expect(ks[0]).toBe('open');
    expect(ks).toContain('rank');
    expect(ks).toContain('winner');
    expect(ks).toContain('toLast');
    expect(ks).toContain('toWinner');
    expect(ks.filter((kind) => kind === 'rank')).toHaveLength(1);
    expect(ks[ks.length - 1]).toBe('close');
    const rankLine = lines.find((line) => line.kind === 'rank');
    expect(rankLine?.text).toBe(ENDING_TALK.characters[CHARACTER_IDS[0]].rankLast);
    expect(rankLine?.rank).toBe(2);
    const winnerLine = lines.find((line) => line.kind === 'winner');
    expect(winnerLine?.text).toBe(ENDING_TALK.characters[CHARACTER_IDS[1]].rank1);
  });

  it('3 players: last and 2nd place, with the 2nd consoling the last', () => {
    const state = makeState(CHARACTER_IDS.slice(0, 3), [2, 0, 1]);
    const lines = buildEndingTalk(fixtureData, state);
    expect(lines.filter((line) => line.kind === 'rank').map((line) => line.rank)).toEqual([3, 2]);
    const reaction = lines.find((line) => line.kind === 'toLast');
    expect(reaction?.speaker).toEqual({ seat: 0, characterId: CHARACTER_IDS[0] });
  });

  it('4 players: last → 3rd → 2nd, reaction from 3rd, every farewell last to first', () => {
    const state = makeState(CHARACTER_IDS, [3, 1, 2, 0]);
    const lines = buildEndingTalk(fixtureData, state);
    const rankLines = lines.filter((line) => line.kind === 'rank');
    expect(rankLines.map((line) => line.rank)).toEqual([4, 3, 2]);
    expect(rankLines.map((line) => line.speaker)).toEqual([
      { seat: 0, characterId: CHARACTER_IDS[0] },
      { seat: 2, characterId: CHARACTER_IDS[2] },
      { seat: 1, characterId: CHARACTER_IDS[1] },
    ]);
    expect(lines.filter((line) => line.kind === 'toWinner')).toHaveLength(3);
    const farewells = lines.filter((line) => line.kind === 'farewell');
    expect(farewells).toHaveLength(4);
    expect(farewells.map((line) => line.rank)).toEqual([4, 3, 2, 1]);
  });
});

describe('buildEndingTalk: awards', () => {
  it('skips an award when the top is tied', () => {
    const state = makeState(CHARACTER_IDS, [0, 1, 2, 3], { owner: ownerPatch([2, 2, 0, 0]) });
    const lines = buildEndingTalk(fixtureData, state);
    expect(lines.filter((line) => line.kind === 'awardNarration')).toHaveLength(0);
    expect(lines.filter((line) => line.kind === 'awardIntro')).toHaveLength(0);
  });

  it('picks a clear non-champion winner and carries its title', () => {
    const state = makeState(CHARACTER_IDS, [0, 1, 2, 3], { owner: ownerPatch([0, 4, 1, 0]) });
    const lines = buildEndingTalk(fixtureData, state);
    const narration = lines.find((line) => line.kind === 'awardNarration');
    expect(narration?.award).toEqual({ id: 'landlord', title: '世界の大家さん賞' });
    expect(narration?.text).toBe(ENDING_TALK.awards.find((award) => award.id === 'landlord')?.narration);
    const reply = lines.find((line) => line.kind === 'awardLine');
    expect(reply?.speaker).toEqual({ seat: 1, characterId: CHARACTER_IDS[1] });
    expect(reply?.rank).toBe(2);
    expect(lines.filter((line) => line.kind === 'awardNarration').length).toBeLessThanOrEqual(2);
  });

  it('never gives both awards to the same player or to the champion', () => {
    const state = makeState(CHARACTER_IDS, [0, 1, 2, 3], {
      owner: ownerPatch([4, 3, 2, 0]),
      assetHistory: [
        [100, 100, 100, 100],
        [100, 100, 100, 100],
        [110, 300, 100, 100],
        [120, 500, 100, 100],
      ],
    });
    const lines = buildEndingTalk(fixtureData, state);
    const seats = lines
      .filter((line) => line.kind === 'awardLine')
      .map((line) => (typeof line.speaker === 'object' ? line.speaker.seat : -1));
    expect(new Set(seats).size).toBe(seats.length);
    expect(seats).not.toContain(0);
  });

  it('falls back to the champion when it is the only clear award winner', () => {
    const state = makeState(CHARACTER_IDS.slice(0, 2), [0, 1], { owner: ownerPatch([3, 0]) });
    const lines = buildEndingTalk(fixtureData, state);
    const narration = lines.find((line) => line.kind === 'awardNarration');
    expect(narration?.award?.id).toBe('landlord');
    const reply = lines.find((line) => line.kind === 'awardLine');
    expect(reply?.speaker).toEqual({ seat: 0, characterId: CHARACTER_IDS[0] });
  });

  it('uses the whole recorded span when the game is shorter than a year', () => {
    const state = makeState(CHARACTER_IDS, [1, 0, 2, 3], {
      owner: {},
      assetHistory: [
        [100, 100, 100, 100],
        [150, 110, 100, 100],
        [200, 120, 100, 100],
      ],
    });
    const lines = buildEndingTalk(fixtureData, state);
    const narration = lines.find((line) => line.kind === 'awardNarration');
    expect(narration?.award?.id).toBe('rocket');
    const reply = lines.find((line) => line.kind === 'awardLine');
    expect(reply?.speaker).toEqual({ seat: 0, characterId: CHARACTER_IDS[0] });
  });
});

describe('buildEndingTalk: pairs and determinism', () => {
  it('plays one pair banter when its two characters are in the game', () => {
    const state = makeState(CHARACTER_IDS, [0, 1, 2, 3]);
    state.players[2].characterId = 'white_rabbit';
    state.players[3].characterId = 'alice';
    const lines = buildEndingTalk(fixtureData, state);
    const pair = ENDING_TALK.pairs.find((entry) => entry.a === 'alice' && entry.b === 'white_rabbit');
    expect(pair).toBeDefined();
    const pairLines = lines.filter((line) => line.kind === 'pair');
    expect(pairLines).toHaveLength(pair?.lines.length ?? -1);
    expect(pairLines.map((line) => (typeof line.speaker === 'object' ? line.speaker.characterId : 'narrator'))).toEqual(
      pair?.lines.map((line) => (line.who === 'b' ? 'white_rabbit' : 'alice')),
    );
  });

  it('omits the pair banter when no pair is present', () => {
    const state = makeState(CHARACTER_IDS, [0, 1, 2, 3]);
    const lines = buildEndingTalk(fixtureData, state);
    expect(lines.filter((line) => line.kind === 'pair')).toHaveLength(0);
  });

  it('is deterministic for the same final state', () => {
    const state = makeState(CHARACTER_IDS, [2, 0, 3, 1], { owner: ownerPatch([3, 2, 0, 0]) });
    const first = buildEndingTalk(fixtureData, state);
    expect(buildEndingTalk(fixtureData, state)).toEqual(first);
    expect(buildEndingTalk(fixtureData, structuredClone(state))).toEqual(first);
  });
});

describe('buildEndingTalk: data mapping', () => {
  it('every generated line is an actual entry in endingTalk.json', () => {
    const state = makeState(CHARACTER_IDS, [1, 3, 0, 2], {
      owner: ownerPatch([0, 4, 2, 0]),
      assetHistory: [
        [100, 100, 100, 100],
        [100, 100, 100, 100],
        [120, 400, 100, 100],
        [130, 600, 100, 100],
      ],
    });
    const lines = buildEndingTalk(fixtureData, state);
    expect(lines.length).toBeGreaterThan(10);
    for (const line of lines) {
      expect(allTexts.has(line.text), `missing in endingTalk.json: ${line.text}`).toBe(true);
      if (line.speaker === 'narrator') {
        expect(line.voiceKey).toBe('narrator');
      } else {
        expect(line.voiceKey).toBe(`char:${line.speaker.characterId}`);
        expect(state.players[line.speaker.seat].characterId).toBe(line.speaker.characterId);
      }
    }
  });
});
