import { describe, expect, it } from 'vitest';
import type { EditionFinal, EditionRecord, EditorialSnapshot } from './types';
import {
  bestsByCondition,
  buildResultAddendum,
  compareBest,
  conditionKey,
  conditionOf,
  finishEdition,
  nextGoal,
  planEditionFinal,
  titleStates,
} from './records';

function final(overrides: Partial<EditionFinal> = {}): EditionFinal {
  return {
    characterId: 'momotaro',
    rank: 1,
    netWorth: 150,
    cash: 100,
    goals: 1,
    ownedCount: 2,
    monopolyCount: 0,
    tourismCityCount: 0,
    skillUsed: false,
    ...overrides,
  };
}

let seq = 0;

function edition(overrides: Partial<EditionRecord> & { final?: EditionFinal } = {}): EditionRecord {
  seq += 1;
  return {
    gameId: `g${seq}`,
    createdAt: 1_000 + seq,
    rules: 'normal:1',
    years: 3,
    cpuLv1: 0,
    cpuLv2: 2,
    cpuLv3: 0,
    finishedAt: 10_000 + seq,
    final: final(),
    ...overrides,
  };
}

function snapshot(editions: EditionRecord[], cities: EditorialSnapshot['cities'] = []): EditorialSnapshot {
  return { editions, clippings: [], cities, journeyBadges: [], scenarioResults: [] };
}

describe('condition identity', () => {
  it('ignores CPU seat order but separates a different level mix with the same total', () => {
    const a = conditionOf(edition({ cpuLv1: 1, cpuLv2: 2, cpuLv3: 0 }));
    const b = conditionOf(edition({ cpuLv1: 1, cpuLv2: 2, cpuLv3: 0 }));
    const c = conditionOf(edition({ cpuLv1: 2, cpuLv2: 1, cpuLv3: 0 }));
    const d = conditionOf(edition({ cpuLv1: 0, cpuLv2: 3, cpuLv3: 0 }));
    expect(conditionKey(a)).toBe(conditionKey(b));
    expect(conditionKey(a)).not.toBe(conditionKey(c));
    expect(conditionKey(a)).not.toBe(conditionKey(d));
  });
});

describe('self best comparison', () => {
  it('only treats a strict unrounded increase as an update', () => {
    const previous = [edition({ final: final({ netWorth: 100.25, goals: 2 }) })];
    const equal = compareBest(previous, final({ netWorth: 100.25, goals: 2 }));
    expect(equal.netWorth.updated).toBe(false);
    expect(equal.netWorth.first).toBe(false);
    expect(equal.goals.updated).toBe(false);

    const increased = compareBest(previous, final({ netWorth: 100.2501, goals: 3 }));
    expect(increased.netWorth.updated).toBe(true);
    expect(increased.goals.updated).toBe(true);
    expect(increased.netWorth.previous).toBe(100.25);
  });

  it('marks the first finished game in a condition as a first record, not an update', () => {
    const first = compareBest([], final({ netWorth: 10 }));
    expect(first.netWorth.first).toBe(true);
    expect(first.netWorth.updated).toBe(false);
  });

  it('does not compare across different CPU level mixes', () => {
    const other = edition({ cpuLv2: 1, cpuLv3: 1, final: final({ netWorth: 1000 }) });
    const all = [other];
    const { best } = finishEdition(edition({ gameId: 'target', cpuLv2: 2 }), all, final({ netWorth: 10 }), 99);
    expect(best.netWorth.first).toBe(true);
    expect(best.netWorth.updated).toBe(false);
  });

  it('aggregates best asset, goals, wins and plays per condition', () => {
    const rows = [
      edition({ final: final({ netWorth: 100, goals: 1, rank: 2 }) }),
      edition({ final: final({ netWorth: 300, goals: 0, rank: 1 }) }),
    ];
    const bests = bestsByCondition({ editions: rows });
    expect(bests).toHaveLength(1);
    expect(bests[0].plays).toBe(2);
    expect(bests[0].wins).toBe(1);
    expect(bests[0].bestNetWorth).toBe(300);
    expect(bests[0].bestGoals).toBe(1);
  });
});

describe('edition final', () => {
  it('stores themeMet at settlement using the theme revision rule', () => {
    const existing = edition({ gameId: 'theme-run', themeId: 'kenjitsu', final: undefined });
    const { record, themeMet } = finishEdition(existing, [existing], final({ cash: 200, ownedCount: 1 }), 555);
    expect(themeMet).toBe(true);
    expect(record.final?.themeMet).toBe(true);
    expect(record.finishedAt).toBe(555);
  });

  it('writes the first final for a registered unfinished row, then refuses a second final', () => {
    const row = edition({ gameId: 'settled-once', final: undefined });
    const first = planEditionFinal(row, [row], final({ netWorth: 10 }), 100);
    expect(first.action).toBe('write');
    if (first.action !== 'write') return;
    expect(first.record.final?.netWorth).toBe(10);
    expect(first.record.finishedAt).toBe(100);

    const second = planEditionFinal(first.record, [first.record], final({ netWorth: 99 }), 200);
    expect(second.action).toBe('already-finished');
    if (second.action !== 'already-finished') return;
    expect(second.edition.final?.netWorth).toBe(10);
    expect(second.edition.finishedAt).toBe(100);
  });

  it('does not create a final for a game that was never registered', () => {
    const plan = planEditionFinal(undefined, [], final({ netWorth: 10 }), 100);
    expect(plan.action).toBe('unregistered');
    expect('record' in plan).toBe(false);
  });
});

describe('titles', () => {
  it('awards 逆神 to last place with one destination, and 資本主義の豚 / バグ by measured thresholds', () => {
    const last = edition({
      cpuLv2: 2,
      final: final({ rank: 3, goals: 1, netWorth: 120, ownedCount: 1 }),
    });
    const pig = edition({ final: final({ rank: 1, netWorth: 300, ownedCount: 3 }) });
    const bug = edition({ final: final({ rank: 2, netWorth: 1000, monopolyCount: 1 }) });
    const titles = titleStates(snapshot([last, pig, bug]));
    expect(titles.find((title) => title.id === 'auto:gyakushin')?.achieved).toBe(true);
    expect(titles.find((title) => title.id === 'auto:pig')?.achieved).toBe(true);
    expect(titles.find((title) => title.id === 'auto:bug')?.achieved).toBe(true);
  });

  it('does not award 逆神 for a non-last finish without arrivals', () => {
    const row = edition({ cpuLv2: 2, final: final({ rank: 2, goals: 0 }) });
    const titles = titleStates(snapshot([row]));
    expect(titles.find((title) => title.id === 'auto:gyakushin')?.achieved).toBe(false);
  });

  it('awards the chosen theme title only when the stored final met it', () => {
    const row = edition({
      themeId: 'sokutatsu',
      years: 3,
      final: final({ goals: 2, themeMet: true }),
    });
    const titles = titleStates(snapshot([row]));
    expect(titles.find((title) => title.id === 'theme:sokutatsu')?.achieved).toBe(true);
    expect(titles.find((title) => title.id === 'theme:shotengai')?.achieved).toBe(false);
  });

  it('awards 地獄の常連客 from two distinct hell visits, never from a transfer alone', () => {
    const one = snapshot([], [
      { cityId: 'hell-gate', firstVisit: { year: 1, month: 4 } },
      { cityId: 'hell-cauldron-station' },
    ]);
    expect(titleStates(one).find((title) => title.id === 'auto:hell')?.achieved).toBe(false);

    const two = snapshot([], [
      { cityId: 'hell-gate', firstVisit: { year: 1, month: 4 } },
      { cityId: 'hell-cauldron-station', firstVisit: { year: 1, month: 5 } },
    ]);
    const hell = titleStates(two).find((title) => title.id === 'auto:hell');
    expect(hell?.achieved).toBe(true);
    expect(hell?.atLabel).toBe('1年4月');
  });
});

describe('result addendum', () => {
  it('shows the theme result, the strict best update, saved new items and one next goal', () => {
    const previous = edition({ gameId: 'prev', final: final({ netWorth: 200, goals: 1 }) });
    const current = edition({
      gameId: 'current',
      themeId: 'shotengai',
      final: final({ netWorth: 250, goals: 2, monopolyCount: 1, themeMet: true }),
    });
    const result = buildResultAddendum({
      mode: 'local',
      snapshot: snapshot([previous, current]),
      edition: current,
      gameId: 'current',
      newArticles: [{ eventId: 'ai-bubble-again', year: 1, month: 4 }],
      newCities: [
        { cityId: 'tokyo', visit: true, monopoly: true },
        { cityId: 'kyoto', visit: true, monopoly: false },
      ],
      unavailable: false,
    });
    expect(result.theme?.met).toBe(true);
    expect(result.theme?.title).toBe('街角の独占記者');
    expect(result.best?.netWorth.updated).toBe(true);
    expect(result.best?.goals.updated).toBe(true);
    expect(result.newArticles[0].title).toContain('AI');
    expect(result.newCities).toHaveLength(2);
    expect(result.nextGoal).not.toBeNull();
  });

  it('does not show an update for an equal previous best', () => {
    const previous = edition({ gameId: 'prev', final: final({ netWorth: 200, goals: 2 }) });
    const current = edition({ gameId: 'current', final: final({ netWorth: 200, goals: 2 }) });
    const result = buildResultAddendum({
      mode: 'local',
      snapshot: snapshot([previous, current]),
      edition: current,
      gameId: 'current',
      newArticles: [],
      newCities: [],
      unavailable: false,
    });
    expect(result.best?.netWorth.updated).toBe(false);
    expect(result.best?.goals.updated).toBe(false);
  });

  it('prefers retrying the chosen theme for the next goal', () => {
    const current = edition({
      gameId: 'current',
      themeId: 'kenjitsu',
      final: final({ cash: 10, ownedCount: 0, themeMet: false }),
    });
    const result = buildResultAddendum({
      mode: 'local',
      snapshot: snapshot([current]),
      edition: current,
      gameId: 'current',
      newArticles: [],
      newCities: [],
      unavailable: false,
    });
    expect(result.nextGoal?.text).toContain('堅実決算号');
  });

  it('passes an unavailable record layer through without inventing results', () => {
    const result = buildResultAddendum({
      mode: 'local',
      snapshot: { editions: [], clippings: [], cities: [], journeyBadges: [], scenarioResults: [] },
      edition: null,
      gameId: 'g',
      newArticles: [],
      newCities: [],
      unavailable: true,
    });
    expect(result.unavailable).toBe(true);
    expect(result.theme).toBeNull();
    expect(result.best).toBeNull();
  });

  it('suggests the nearest uncollected goal when the theme was met', () => {
    const current = edition({
      gameId: 'current',
      themeId: 'sokutatsu',
      final: final({ goals: 2, themeMet: true, monopolyCount: 1 }),
    });
    const goal = nextGoal(snapshot([current]), current);
    expect(goal?.text.length).toBeGreaterThan(0);
  });

  it('calls the otherworldly hell by its own name, not the stage-2 debt scenario', () => {
    const full: EditorialSnapshot = {
      editions: [],
      clippings: Array.from({ length: 202 }, (_, index) => ({
        eventId: `event-${index}`,
        firstYear: 1,
        firstMonth: 4,
      })),
      cities: Array.from({ length: 396 }, (_, index) => ({
        cityId: `city-${index}`,
        firstVisit: { year: 1, month: 4 },
      })),
      journeyBadges: [],
      scenarioResults: [],
    };
    const goal = nextGoal(full, null);
    expect(goal?.text).toContain('地獄（異世界）');
    expect(goal?.text).not.toContain('借金地獄');
  });
});