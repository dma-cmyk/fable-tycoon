// 年末決算「寓話経済新聞・決算取材」の判定・再現性・テンポ別の朗読人数（2026-12-02）。
// 状況は確定した公開 state と YearReport だけから決まる。同じ入力なら全端末で同じ台詞・同じ順。

import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data';
import { actorOf, createGame, cpuDecide, sanitizeState, step } from './engine';
import type { GameState, PublicState, YearReport, YearReportFact } from './types';
import {
  YEAR_END_INTERVIEW,
  allYearEndInterviewLines,
  buildYearEndInterviews,
  featuredInterviewCount,
  InterviewVoiceRun,
  interviewVariantIndex,
  interviewVoiceCues,
  pickInterviewVariant,
  situationForSeat,
  type InterviewSituation,
} from './yearEndInterview';

const SITUATIONS: readonly InterviewSituation[] = [
  'final',
  'debt',
  'piper',
  'fall',
  'rise',
  'monopoly',
  'returned',
  'lead',
  'last',
  'steady',
];

function baseState(years = 3): PublicState {
  const created = createGame(GAME_DATA, {
    years,
    seed: 7,
    players: GAME_DATA.characters.slice(0, 4).map((character, index) => ({
      name: `P${index + 1}`,
      characterId: character.id,
      isCpu: true,
      cpuLevel: 2 as const,
    })),
  });
  return sanitizeState(created.state);
}

function reportOf(
  state: PublicState,
  totals: readonly number[],
  facts?: readonly Partial<YearReportFact>[],
): YearReport {
  return {
    year: state.year,
    income: state.players.map((player) => ({ playerId: player.id, amount: 0 })),
    assets: state.players.map((player) => ({ playerId: player.id, total: totals[player.id] ?? 0 })),
    headline: '世界は今日も格差した。',
    facts: facts?.map((fact, playerId) => ({
      playerId,
      cash: 0,
      baseline: null,
      monopoly: false,
      returned: false,
      ...fact,
    })),
  };
}

function withFacts(
  state: PublicState,
  facts: readonly Partial<YearReportFact>[],
): PublicState {
  return {
    ...state,
    players: state.players.map((player, index) => ({
      ...player,
      cash: facts[index]?.cash ?? player.cash,
    })),
  };
}

describe('year-end interview situations', () => {
  it('classifies debt, piper and the two big swings from the settled report', () => {
    const state = withFacts(baseState(), [{ cash: -30 }, { cash: 10 }, { cash: 10 }, { cash: 10 }]);
    const base = reportOf(state, [100, 200, 300, 400], [
      { cash: -30 },
      { cash: 10, baseline: 100 },
      { cash: 10, baseline: 300 },
      { cash: 10 },
    ]);
    expect(situationForSeat(base, state, 0, 100)).toBe('debt');
    expect(situationForSeat(base, state, 1, 200)).toBe('rise'); // +100 >= max(25, 25)
    expect(situationForSeat(base, state, 2, 300)).toBe('steady'); // diff 0
    expect(situationForSeat(base, state, 3, 400)).toBe('lead');

    const piper = { ...state, piper: { holder: 1, level: 1 as const, heldTurns: 0 } };
    expect(situationForSeat(base, piper, 1, 200)).toBe('piper');

    const falls = reportOf(state, [100, 200, 300, 400], [
      { baseline: 500 },
      { baseline: 1000 },
      { baseline: 300 },
      { baseline: 400 },
    ]);
    expect(situationForSeat(falls, state, 0, 100)).toBe('fall'); // -400 <= -125
    expect(situationForSeat(falls, state, 1, 200)).toBe('fall'); // -800 <= -250
    expect(situationForSeat(falls, state, 2, 300)).toBe('steady');
    expect(situationForSeat(falls, state, 3, 400)).toBe('lead');
  });

  it('uses the baseline magnitude for a negative previous total', () => {
    const state = withFacts(baseState(), [{ cash: 0 }, { cash: 0 }, { cash: 0 }, { cash: 0 }]);
    const report = reportOf(state, [-150, -30, 0, 0], [
      { baseline: -200 },
      { baseline: -100 },
      { baseline: 0 },
      { baseline: 0 },
    ]);
    // threshold = max(25, 50) = 50; -150 vs -200 is +50 -> rise, not fall.
    expect(situationForSeat(report, state, 0, -150)).toBe('rise');
    // threshold = max(25, 25) = 25; -30 vs -100 is +70 -> rise.
    expect(situationForSeat(report, state, 1, -30)).toBe('rise');
  });

  it('records monopoly and realm return only from the year facts', () => {
    const state = withFacts(baseState(), [{ cash: 10 }, { cash: 10 }, { cash: 10 }, { cash: 10 }]);
    const report = reportOf(state, [100, 200, 300, 400], [
      { monopoly: true },
      { returned: true },
      {},
      {},
    ]);
    expect(situationForSeat(report, state, 0, 100)).toBe('monopoly');
    expect(situationForSeat(report, state, 1, 200)).toBe('returned');
    expect(situationForSeat(report, state, 3, 400)).toBe('lead');
  });

  it('does not call a tied top or bottom seat first or last', () => {
    const state = withFacts(baseState(), [{ cash: 0 }, { cash: 0 }, { cash: 0 }, { cash: 0 }]);
    const tied = reportOf(state, [300, 300, 100, 100]);
    for (const id of [0, 1, 2, 3]) expect(situationForSeat(tied, state, id, [300, 300, 100, 100][id])).toBe('steady');
  });

  it('reserves the first seat for final in the planned final year', () => {
    const state = withFacts(baseState(1), [{ cash: -10 }, { cash: 10 }, { cash: 10 }, { cash: 10 }]);
    const report = reportOf(state, [100, 500, 300, 200], [
      { cash: -10 },
      { cash: 10 },
      { cash: 10 },
      { cash: 10 },
    ]);
    const entries = buildYearEndInterviews(state, report);
    expect(entries[0].situation).toBe('final');
    expect(entries[0].playerId).toBe(1); // largest total, even though seat 0 is in debt
    expect(entries.slice(1).map((entry) => entry.situation)).toEqual(['debt', 'steady', 'steady']);
    expect(entries.slice(1).map((entry) => entry.playerId)).toEqual([0, 2, 3]);
  });

  it('orders by priority, then assets, then seat id, and is stable across clones', () => {
    const state = withFacts(baseState(), [{ cash: -1 }, { cash: -1 }, { cash: 10 }, { cash: 10 }]);
    const report = reportOf(state, [500, 400, 300, 200], [
      { cash: -1 },
      { cash: -1, monopoly: true },
      { cash: 10 },
      { cash: 10 },
    ]);
    const entries = buildYearEndInterviews(state, report);
    expect(entries.map((entry) => [entry.playerId, entry.situation])).toEqual([
      [0, 'debt'],
      [1, 'debt'],
      [3, 'last'],
      [2, 'steady'],
    ]);
    const clone = JSON.parse(JSON.stringify(state)) as PublicState;
    expect(buildYearEndInterviews(clone, report)).toEqual(entries);
  });

  it('gives the same seat a different question and answer in three consecutive years', () => {
    const state = withFacts(baseState(10), [{ cash: -1 }, { cash: 10 }, { cash: 10 }, { cash: 10 }]);
    const baseReport = reportOf(state, [500, 400, 300, 200], [{ cash: -1 }, {}, {}, {}]);
    const seat0 = [1, 2, 3].map((year) => {
      const entries = buildYearEndInterviews(state, { ...baseReport, year });
      const entry = entries.find((candidate) => candidate.playerId === 0);
      expect(entry, `year ${year}`).toBeTruthy();
      return entry as (typeof entries)[number];
    });
    expect(seat0.map((entry) => entry.situation)).toEqual(['debt', 'debt', 'debt']);
    expect(new Set(seat0.map((entry) => entry.answer)).size).toBe(3);
    expect(new Set(seat0.map((entry) => entry.question)).size).toBe(3);
  });

  it('picks a variant from the year and seat only, deterministically', () => {
    const variants = ['first', 'second', 'third'] as const;
    expect([1, 2, 3].map((year) => pickInterviewVariant(variants, year, 0))).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect([0, 1, 2].map((playerId) => pickInterviewVariant(variants, 1, playerId))).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect(interviewVariantIndex(4, 2, 3)).toBe(2); // (4 - 1 + 2) % 3
    expect(pickInterviewVariant(variants, 3, 2)).toBe(pickInterviewVariant(variants, 3, 2));
  });

  it('changes only the number of auto-read interviews by tempo', () => {
    const state = withFacts(baseState(), [{ cash: -1 }, { cash: 10 }, { cash: 10 }, { cash: 10 }]);
    const report = reportOf(state, [500, 400, 300, 200], [{ cash: -1 }, {}, {}, {}]);
    const entries = buildYearEndInterviews(state, report);
    expect(entries[0].situation).toBe('debt');
    expect(entries[1].situation).toBe('last'); // not a strong candidate
    expect(featuredInterviewCount(entries, 'standard')).toBe(1);
    expect(featuredInterviewCount(entries, 'calm')).toBe(1);
    expect(featuredInterviewCount(entries, 'brisk')).toBe(0);
    expect(featuredInterviewCount(entries, 'room')).toBe(1);

    const strongSecond = buildYearEndInterviews(state, reportOf(state, [500, 400, 300, 200], [
      { cash: -1 },
      { cash: -5 },
      {},
      {},
    ]));
    expect(strongSecond[1].situation).toBe('debt');
    expect(featuredInterviewCount(strongSecond, 'calm')).toBe(2);
    expect(featuredInterviewCount(strongSecond, 'step')).toBe(2);
    // Online 'room' is the room-capped tempo for a device that chose じっくり. The interview is
    // local presentation only, so that device still reads the second answer.
    expect(featuredInterviewCount(strongSecond, 'room')).toBe(2);
    expect(featuredInterviewCount(strongSecond.slice(0, 1), 'calm')).toBe(1);
  });

  it('does not carry the interview voice into the next year after close', () => {
    const state = withFacts(baseState(3), [{ cash: 10 }, { cash: 10 }, { cash: 10 }, { cash: 10 }]);
    const report1 = reportOf(state, [500, 400, 300, 200]);
    const entries1 = buildYearEndInterviews(state, report1);
    const entries2 = buildYearEndInterviews(state, { ...report1, year: 2 });

    const cues = interviewVoiceCues(entries1, 2);
    expect(cues.map((cue) => cue.text)).toEqual([
      entries1[0].question,
      entries1[0].answer,
      entries1[1].answer,
    ]);

    const played: string[] = [];
    let stopped = 0;
    const run = new InterviewVoiceRun(
      (cue) => played.push(cue.text),
      () => {
        stopped += 1;
      },
    );
    run.start(entries1, 2);
    expect(played).toHaveLength(3);
    run.dispose();
    // The next year's dialog starts a fresh run; a disposed run must stay silent.
    run.start(entries2, 2);
    expect(played).toHaveLength(3);
    expect(stopped).toBe(1);
  });
});

describe('year-end interview after resuming a legacy save mid-year', () => {
  it('never invents a baseline for a year resumed in May, September or January', () => {
    for (const month of [5, 9, 1]) {
      let state = createGame(GAME_DATA, {
        years: 3,
        seed: 100 + month,
        players: GAME_DATA.characters.slice(0, 4).map((character, index) => ({
          name: `P${index + 1}`,
          characterId: character.id,
          isCpu: true,
          cpuLevel: 2,
        })),
      }).state;
      // The old build has no yearFacts. The resumed year must not use the resume-month total as
      // its baseline: half the year is missing, so rise/fall are not judged.
      state.year = 2;
      state.month = month;
      state.yearFacts = undefined;
      let guard = 0;
      while (state.phase.t !== 'year_end') {
        const actor = actorOf(state);
        expect(actor).not.toBeNull();
        state = step(GAME_DATA, state, actor as number, cpuDecide(GAME_DATA, state)).state;
        guard += 1;
        if (guard > 30_000) throw new Error(`month ${month}: game did not reach year_end`);
      }
      const report = state.phase.t === 'year_end' ? state.phase.report : null;
      expect(report).not.toBeNull();
      if (!report) continue;
      expect(report.year).toBe(2);
      expect(report.facts?.every((fact) => fact.baseline === null)).toBe(true);
      const entries = buildYearEndInterviews(sanitizeState(state), report);
      expect(entries.some((entry) => entry.situation === 'rise' || entry.situation === 'fall')).toBe(false);

      const acked = step(GAME_DATA, state, actorOf(state) as number, { t: 'ack' });
      // At the real April boundary the next year gets a numeric baseline again.
      expect(acked.state.yearFacts?.year).toBe(3);
      expect(acked.state.yearFacts?.seats.every((seat) => typeof seat.baseline === 'number')).toBe(true);
    }
  });

  it('keeps the numeric baseline for a freshly created game', () => {
    const created = createGame(GAME_DATA, {
      years: 3,
      seed: 5,
      players: GAME_DATA.characters.slice(0, 2).map((character, index) => ({
        name: `P${index + 1}`,
        characterId: character.id,
        isCpu: true,
        cpuLevel: 1,
      })),
    });
    expect(created.state.yearFacts?.year).toBe(1);
    expect(created.state.yearFacts?.seats.every((seat) => typeof seat.baseline === 'number')).toBe(true);
  });
});

describe('year-end interview from a real engine settlement', () => {
  it('builds a complete script at year_end and freezes the year facts in the report', () => {
    let state: GameState = createGame(GAME_DATA, {
      years: 1,
      seed: 41,
      players: GAME_DATA.characters.slice(0, 4).map((character, index) => ({
        name: `P${index + 1}`,
        characterId: character.id,
        isCpu: true,
        cpuLevel: 2,
      })),
    }).state;
    let guard = 0;
    while (state.phase.t !== 'year_end') {
      const actor = actorOf(state);
      expect(actor).not.toBeNull();
      state = step(GAME_DATA, state, actor as number, cpuDecide(GAME_DATA, state)).state;
      guard += 1;
      if (guard > 20_000) throw new Error('game did not reach year_end');
    }
    const report = state.phase.t === 'year_end' ? state.phase.report : null;
    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.facts).toHaveLength(4);
    for (const fact of report.facts ?? []) {
      expect(fact.baseline).not.toBeNull();
      expect(Number.isFinite(fact.cash)).toBe(true);
    }
    expect(state.yearFacts?.year).toBe(1);
    expect(state.yearFacts?.seats).toHaveLength(4);

    const publicState = sanitizeState(state);
    const entries = buildYearEndInterviews(publicState, report);
    expect(entries).toHaveLength(4);
    expect(entries[0].situation).toBe('final');
    for (const entry of entries) {
      expect(entry.question.length).toBeGreaterThan(0);
      expect(entry.answer.length).toBeGreaterThan(0);
      expect(entry.questionVoiceKey).toBe('narrator');
      expect(entry.answerVoiceKey).toBe(`char:${entry.characterId}`);
    }

    const acked = step(GAME_DATA, state, actorOf(state) as number, { t: 'ack' });
    expect(acked.state.phase.t).toBe('game_over');
  });

  it('keeps a monopoly mark after the property is sold again', () => {
    const city = GAME_DATA.cities.find((entry) => entry.realm === undefined && entry.properties.length >= 2);
    if (!city) throw new Error('no city');
    const created = createGame(GAME_DATA, {
      years: 3,
      seed: 9,
      players: [
        { name: 'A', characterId: 'momotaro', isCpu: false },
        { name: 'B', characterId: 'alice', isCpu: true, cpuLevel: 1 },
      ],
    });
    const state = created.state;
    state.players[0].cash = 100_000;
    for (const property of city.properties.slice(1)) state.owner[property.id] = 0;
    state.players[0].nodeId = `c:${city.id}`;
    state.current = 0;
    state.phase = { t: 'buy', cityId: city.id };
    state.yearFacts = {
      year: state.year,
      seats: state.players.map((player) => ({ playerId: player.id, baseline: 0, monopoly: false, returned: false })),
    };
    const bought = step(GAME_DATA, state, 0, { t: 'buy', propertyId: city.properties[0].id });
    expect(bought.state.yearFacts?.seats[0]?.monopoly).toBe(true);

    bought.state.current = 0;
    bought.state.phase = { t: 'sell' };
    const sold = step(GAME_DATA, bought.state, 0, { t: 'sell', propertyId: city.properties[0].id });
    expect(sold.state.owner[city.properties[0].id]).toBeUndefined();
    expect(sold.state.yearFacts?.seats[0]?.monopoly).toBe(true);
  });

  it('marks a realm-to-world portal move and not a world-to-realm entry', () => {
    const state = createGame(GAME_DATA, {
      years: 3,
      seed: 11,
      players: [
        { name: 'A', characterId: 'momotaro', isCpu: false },
        { name: 'B', characterId: 'alice', isCpu: true, cpuLevel: 1 },
      ],
    }).state;
    const hell = GAME_DATA.board.nodes.find((node) => node.realm === 'hell');
    const airport = GAME_DATA.cities.find((city) => city.realm === undefined && city.airport);
    if (!hell || !airport) throw new Error('fixture lacks realm or airport');
    state.players[0].nodeId = hell.id;
    state.current = 0;
    state.phase = { t: 'card_target', cardId: 'portal', options: [`c:${airport.id}`] };
    const returned = step(GAME_DATA, state, 0, { t: 'card_target', target: `c:${airport.id}` });
    expect(returned.state.yearFacts?.seats[0]?.returned).toBe(true);
    expect(returned.state.players[0].nodeId.startsWith('c:')).toBe(true);
  });
});

describe('year-end interview data', () => {
  it('has three answers for every character and situation and three reporter questions', () => {
    const lines = allYearEndInterviewLines();
    expect(lines).toHaveLength(GAME_DATA.characters.length * 10 * 3 + 10 * 3);
    for (const situation of SITUATIONS) {
      const questions = YEAR_END_INTERVIEW.questions[situation];
      expect(questions, situation).toHaveLength(3);
      for (const text of questions) expect(text.length, situation).toBeGreaterThan(0);
    }
    for (const character of GAME_DATA.characters) {
      for (const situation of SITUATIONS) {
        const answers = YEAR_END_INTERVIEW.characters[character.id]?.[situation];
        expect(answers, `${character.id}.${situation}`).toHaveLength(3);
        for (const text of answers) expect(text, `${character.id}.${situation}`).toBeTruthy();
      }
    }
  });

  it('uses a different answer for each character and situation', () => {
    const seen = new Set<string>();
    for (const line of allYearEndInterviewLines()) {
      if (line.from.startsWith('interview.question')) continue;
      expect(seen.has(line.text), line.from).toBe(false);
      seen.add(line.text);
    }
  });
});
