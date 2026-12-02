import { describe, expect, it } from 'vitest';
import {
  BACKUP_MAX_BYTES,
  mergeBackup,
  mergeCityRecord,
  parseBackup,
  serializeBackup,
} from './backup';
import type { EditionRecord, EditorialSnapshot, JourneyBadgeRecord, ScenarioResultRecord } from './types';

const final = {
  characterId: 'momotaro',
  rank: 1,
  netWorth: 321.5,
  cash: 200.25,
  goals: 2,
  ownedCount: 4,
  monopolyCount: 1,
  tourismCityCount: 2,
  skillUsed: true,
} as const;

function edition(gameId: string, overrides: Partial<EditionRecord> = {}): EditionRecord {
  return {
    gameId,
    createdAt: 1000,
    rules: 'normal:1',
    years: 3,
    cpuLv1: 0,
    cpuLv2: 2,
    cpuLv3: 0,
    finishedAt: 2000,
    final: { ...final },
    ...overrides,
  };
}

function snapshot(): EditorialSnapshot {
  return {
    editions: [edition('a'), edition('b')],
    clippings: [
      { eventId: 'ai-bubble-again', firstYear: 1, firstMonth: 4 },
      { eventId: 'piper_deal', firstYear: 2, firstMonth: 5 },
    ],
    cities: [
      { cityId: 'tokyo', firstVisit: { year: 1, month: 4 } },
      { cityId: 'kyoto', firstVisit: { year: 1, month: 6 }, firstMonopoly: { year: 2, month: 1 } },
    ],
    journeyBadges: [],
    scenarioResults: [],
  };
}

describe('backup roundtrip', () => {
  it('writes finished editions only and parses back the same records', () => {
    const local = snapshot();
    local.editions.push({ gameId: 'running', createdAt: 1, rules: 'normal:1', years: 3, cpuLv1: 0, cpuLv2: 2, cpuLv3: 0 });
    const text = serializeBackup(local, new Date('2026-12-01T12:00:00Z'));
    const parsed = parseBackup(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.summary).toEqual({ clippings: 2, cities: 2, editions: 2, journeyBadges: 0, scenarioResults: 0 });
    expect(parsed.backup.editions.map((row) => row.gameId).sort()).toEqual(['a', 'b']);
    expect(parsed.backup.clippings[0]).toEqual({ eventId: 'ai-bubble-again', firstYear: 1, firstMonth: 4 });
    expect(parsed.backup.cities.find((city) => city.cityId === 'kyoto')?.firstMonopoly).toEqual({
      year: 2,
      month: 1,
    });
  });

  it('merges duplicate article/city ids by keeping the earliest observation', () => {
    const text = JSON.stringify({
      format: 'fable-tycoon.editorial',
      version: 1,
      exportedAt: '2026-12-01T00:00:00Z',
      clippings: [
        { eventId: 'dup', firstYear: 3, firstMonth: 1 },
        { eventId: 'dup', firstYear: 1, firstMonth: 4 },
      ],
      cities: [
        { cityId: 'dup', firstVisit: { year: 3, month: 1 } },
        { cityId: 'dup', firstVisit: { year: 2, month: 1 }, firstMonopoly: { year: 4, month: 1 } },
      ],
      editions: [edition('dup', { finishedAt: 3000 }), edition('dup', { finishedAt: 2000 })],
    });
    const parsed = parseBackup(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup.clippings).toHaveLength(1);
    expect(parsed.backup.clippings[0].firstYear).toBe(1);
    const city = parsed.backup.cities[0];
    expect(city.firstVisit).toEqual({ year: 2, month: 1 });
    expect(city.firstMonopoly).toEqual({ year: 4, month: 1 });
    expect(parsed.backup.editions[0].finishedAt).toBe(2000);
  });
});

describe('backup validation', () => {
  it('rejects a file larger than 10 MiB before parsing it', () => {
    const result = parseBackup('{}', BACKUP_MAX_BYTES + 1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('10 MiB');
  });

  it('rejects a different format, an unknown future version, and broken JSON without partial data', () => {
    expect(parseBackup('{"format":"something-else","version":1}').ok).toBe(false);
    const future = JSON.stringify({ format: 'fable-tycoon.editorial', version: 3, clippings: [], cities: [], editions: [] });
    const futureResult = parseBackup(future);
    expect(futureResult.ok).toBe(false);
    if (!futureResult.ok) expect(futureResult.error).toContain('新しい版');
    expect(parseBackup('{').ok).toBe(false);
    expect(
      parseBackup(
        JSON.stringify({
          format: 'fable-tycoon.editorial',
          version: 1,
          clippings: [{ eventId: 'x', firstYear: 0, firstMonth: 13 }],
          cities: [],
          editions: [],
        }),
      ).ok,
    ).toBe(false);
  });

  it('rejects an unfinished edition in a backup', () => {
    const text = JSON.stringify({
      format: 'fable-tycoon.editorial',
      version: 1,
      clippings: [],
      cities: [],
      editions: [
        {
          gameId: 'running',
          createdAt: 1,
          rules: 'normal:1',
          years: 3,
          cpuLv1: 0,
          cpuLv2: 2,
          cpuLv3: 0,
        },
      ],
    });
    expect(parseBackup(text).ok).toBe(false);
  });

  it('rejects non-finite money instead of storing NaN', () => {
    const bad = edition('bad');
    bad.final = { ...final, netWorth: Number.NaN };
    const text = JSON.stringify({
      format: 'fable-tycoon.editorial',
      version: 1,
      clippings: [],
      cities: [],
      editions: [bad],
    });
    expect(parseBackup(text).ok).toBe(false);
  });
});

describe('merge rules', () => {
  it('keeps existing finished editions, adds new ones, and unions articles and city flags', () => {
    const local: EditorialSnapshot = {
      editions: [edition('shared', { finishedAt: 5000, final: { ...final, netWorth: 999 } })],
      clippings: [{ eventId: 'a', firstYear: 1, firstMonth: 4 }],
      cities: [{ cityId: 'tokyo', firstVisit: { year: 1, month: 4 } }],
      journeyBadges: [],
      scenarioResults: [],
    };
    const parsed = parseBackup(
      JSON.stringify({
        format: 'fable-tycoon.editorial',
        version: 1,
        clippings: [
          { eventId: 'a', firstYear: 2, firstMonth: 4 },
          { eventId: 'b', firstYear: 1, firstMonth: 5 },
        ],
        cities: [
          { cityId: 'tokyo', firstMonopoly: { year: 3, month: 2 } },
          { cityId: 'osaka', firstVisit: { year: 2, month: 6 } },
        ],
        editions: [edition('shared', { finishedAt: 1000, final: { ...final, netWorth: 1 } }), edition('new')],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const merge = mergeBackup(local, parsed.backup);
    expect(merge.report).toEqual({
      addedArticles: 1,
      sharedArticles: 1,
      addedCities: 1,
      addedVisits: 1,
      addedMonopolies: 1,
      addedEditions: 1,
      keptEditions: 1,
      addedJourneyBadges: 0,
      sharedJourneyBadges: 0,
      addedScenarioResults: 0,
      keptScenarioResults: 0,
    });
    expect(merge.merged.editions.find((row) => row.gameId === 'shared')?.final?.netWorth).toBe(999);
    expect(merge.merged.cities.find((city) => city.cityId === 'tokyo')).toEqual({
      cityId: 'tokyo',
      firstVisit: { year: 1, month: 4 },
      firstMonopoly: { year: 3, month: 2 },
    });
  });

  it('merges visit and monopoly flags independently and earliest', () => {
    expect(
      mergeCityRecord(
        { cityId: 'x', firstVisit: { year: 2, month: 4 } },
        { cityId: 'x', firstMonopoly: { year: 1, month: 6 }, firstVisit: { year: 3, month: 1 } },
      ),
    ).toEqual({
      cityId: 'x',
      firstVisit: { year: 2, month: 4 },
      firstMonopoly: { year: 1, month: 6 },
    });
  });
});
describe('stage 2 backup', () => {
  const badge: JourneyBadgeRecord = { badgeId: 'three-regions-one-run', at: 300 };
  const gold: ScenarioResultRecord = {
    scenarioId: 'port-ledger',
    revision: 1,
    medal: 'gold',
    earnedAt: 400,
    evidence: { cash: 310.5, industryCities: 3 },
  };

  it('reads a version 1 file as version 2 with empty stage-2 arrays', () => {
    const parsed = parseBackup(
      JSON.stringify({
        format: 'fable-tycoon.editorial',
        version: 1,
        exportedAt: '2026-12-01T00:00:00.000Z',
        clippings: [{ eventId: 'a', firstYear: 1, firstMonth: 4 }],
        cities: [{ cityId: 'tokyo', firstVisit: { year: 1, month: 4 } }],
        editions: [edition('old')],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup.version).toBe(2);
    expect(parsed.backup.journeyBadges).toEqual([]);
    expect(parsed.backup.scenarioResults).toEqual([]);
    expect(parsed.summary.journeyBadges).toBe(0);
  });

  it('round-trips journey badges and the best scenario grade', () => {
    const local = snapshot();
    local.journeyBadges = [badge];
    local.scenarioResults = [gold];
    const parsed = parseBackup(serializeBackup(local));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.backup.journeyBadges).toEqual([badge]);
    expect(parsed.backup.scenarioResults).toEqual([gold]);
    expect(parsed.summary.journeyBadges).toBe(1);
    expect(parsed.summary.scenarioResults).toBe(1);
  });

  it('unions badges and keeps the higher scenario grade on import', () => {
    const local = snapshot();
    local.scenarioResults = [gold];
    const parsed = parseBackup(
      JSON.stringify({
        format: 'fable-tycoon.editorial',
        version: 2,
        clippings: [],
        cities: [],
        editions: [],
        journeyBadges: [badge, { badgeId: 'other', at: 100 }],
        scenarioResults: [{ ...gold, medal: 'silver', earnedAt: 900 }, { ...gold, scenarioId: 'ai-boom' }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const merge = mergeBackup(local, parsed.backup);
    expect(merge.merged.journeyBadges).toHaveLength(2);
    expect(merge.merged.scenarioResults.find((row) => row.scenarioId === 'port-ledger')?.medal).toBe('gold');
    expect(merge.merged.scenarioResults.find((row) => row.scenarioId === 'ai-boom')?.medal).toBe('gold');
    expect(merge.report.addedJourneyBadges).toBe(2);
    expect(merge.report.addedScenarioResults).toBe(1);
    expect(merge.report.keptScenarioResults).toBe(1);
  });

  it('rejects an unreadable stage-2 record instead of importing a partial file', () => {
    expect(
      parseBackup(
        JSON.stringify({
          format: 'fable-tycoon.editorial',
          version: 2,
          clippings: [],
          cities: [],
          editions: [],
          journeyBadges: [{ badgeId: '', at: 1 }],
          scenarioResults: [],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseBackup(
        JSON.stringify({
          format: 'fable-tycoon.editorial',
          version: 2,
          clippings: [],
          cities: [],
          editions: [],
          journeyBadges: [],
          scenarioResults: [{ ...gold, medal: 'diamond' }],
        }),
      ).ok,
    ).toBe(false);
  });
});

describe('stage 2 backup precedence', () => {
  it('never lets a lower imported grade overwrite a higher stored grade', () => {
    const local = snapshot();
    const gold: ScenarioResultRecord = {
      scenarioId: 'port-ledger',
      revision: 1,
      medal: 'gold',
      earnedAt: 100,
      evidence: { cash: 400, industryCities: 3 },
    };
    local.scenarioResults = [gold];
    const parsed = parseBackup(
      JSON.stringify({
        format: 'fable-tycoon.editorial',
        version: 2,
        clippings: [],
        cities: [],
        editions: [],
        journeyBadges: [],
        scenarioResults: [{ ...gold, medal: 'silver', earnedAt: 900, evidence: { cash: 100 } }],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const merge = mergeBackup(local, parsed.backup);
    const kept = merge.merged.scenarioResults.find((row) => row.scenarioId === 'port-ledger');
    expect(kept?.medal).toBe('gold');
    expect(kept?.evidence).toEqual({ cash: 400, industryCities: 3 });
    expect(merge.report.keptScenarioResults).toBe(1);
  });
});
