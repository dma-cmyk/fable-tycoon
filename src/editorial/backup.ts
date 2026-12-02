// 編集部の記録バックアップ（通常のセーブとは別ファイル）。
//
// 書き出しは完了済みの決算だけ。取り込みは 10 MiB までを読み込み前に検査し、
// 版・型・有限数・範囲・件数を検証してから、一件も書かずに拒否できるものは拒否する。
// 統合は「既存の確定決算優先、記事・都市は和」。

import {
  EDITORIAL_BACKUP_FORMAT,
  EDITORIAL_BACKUP_VERSION,
  MEDAL_RANK,
  type CityRecord,
  type ClippingRecord,
  type EditionFinal,
  type EditionRecord,
  type EditorialBackup,
  type EditorialSnapshot,
  type ImportReport,
  type JourneyBadgeRecord,
  type ScenarioResultRecord,
  type YearMonth,
} from './types';

export const BACKUP_MAX_BYTES = 10 * 1024 * 1024;
const MAX_RECORDS = 5000;
const MAX_TEXT = 512;
const MAX_MONEY = 1_000_000_000_000;

export interface BackupSummary {
  clippings: number;
  cities: number;
  editions: number;
  journeyBadges: number;
  scenarioResults: number;
}

export type BackupParseResult =
  | { ok: true; backup: EditorialBackup; summary: BackupSummary }
  | { ok: false; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, max = MAX_TEXT): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isFiniteNumber(value: unknown, min = -MAX_MONEY, max = MAX_MONEY): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function parseYearMonth(value: unknown): YearMonth | null | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) return null;
  if (!isInteger(value.year, 1, 100_000) || !isInteger(value.month, 1, 12)) return null;
  return { year: value.year, month: value.month };
}

function parseFinal(value: unknown): EditionFinal | null {
  if (!isObject(value)) return null;
  if (!isText(value.characterId, 128)) return null;
  if (!isInteger(value.rank, 1, 4)) return null;
  if (!isFiniteNumber(value.netWorth) || !isFiniteNumber(value.cash)) return null;
  if (!isInteger(value.goals, 0, 1_000_000)) return null;
  if (!isInteger(value.ownedCount, 0, 1_000_000)) return null;
  if (!isInteger(value.monopolyCount, 0, 1_000_000)) return null;
  if (!isInteger(value.tourismCityCount, 0, 1_000_000)) return null;
  if (typeof value.skillUsed !== 'boolean') return null;
  if (value.themeMet !== undefined && typeof value.themeMet !== 'boolean') return null;
  return {
    characterId: value.characterId,
    rank: value.rank,
    netWorth: value.netWorth,
    cash: value.cash,
    goals: value.goals,
    ownedCount: value.ownedCount,
    monopolyCount: value.monopolyCount,
    tourismCityCount: value.tourismCityCount,
    skillUsed: value.skillUsed,
    ...(value.themeMet === true || value.themeMet === false ? { themeMet: value.themeMet } : {}),
  };
}

function parseEdition(value: unknown): EditionRecord | null {
  if (!isObject(value)) return null;
  if (!isText(value.gameId, 128)) return null;
  if (!isFiniteNumber(value.createdAt, 0, 9_000_000_000_000)) return null;
  if (!isText(value.rules, 32)) return null;
  if (!isInteger(value.years, 1, 999)) return null;
  if (!isInteger(value.cpuLv1, 0, 3) || !isInteger(value.cpuLv2, 0, 3) || !isInteger(value.cpuLv3, 0, 3)) return null;
  if (value.cpuLv1 + value.cpuLv2 + value.cpuLv3 > 3) return null;
  if (value.themeId !== undefined && !isText(value.themeId, 64)) return null;
  if (value.themeRevision !== undefined && !isInteger(value.themeRevision, 1, 999)) return null;
  if (value.finishedAt !== undefined && !isFiniteNumber(value.finishedAt, 0, 9_000_000_000_000)) return null;
  const final = parseFinal(value.final);
  // 書き出しは完了済みだけ。final の無い行は取り込まない。
  if (!final) return null;
  if (value.finishedAt === undefined) return null;
  return {
    gameId: value.gameId,
    createdAt: value.createdAt,
    rules: value.rules,
    years: value.years,
    cpuLv1: value.cpuLv1,
    cpuLv2: value.cpuLv2,
    cpuLv3: value.cpuLv3,
    ...(value.themeId !== undefined ? { themeId: value.themeId } : {}),
    ...(value.themeRevision !== undefined ? { themeRevision: value.themeRevision } : {}),
    finishedAt: value.finishedAt,
    final,
  };
}

function parseClipping(value: unknown): ClippingRecord | null {
  if (!isObject(value)) return null;
  if (!isText(value.eventId, 128)) return null;
  if (!isInteger(value.firstYear, 1, 100_000) || !isInteger(value.firstMonth, 1, 12)) return null;
  return { eventId: value.eventId, firstYear: value.firstYear, firstMonth: value.firstMonth };
}

function parseCity(value: unknown): CityRecord | null {
  if (!isObject(value)) return null;
  if (!isText(value.cityId, 128)) return null;
  const visit = parseYearMonth(value.firstVisit);
  if (visit === null) return null;
  const monopoly = parseYearMonth(value.firstMonopoly);
  if (monopoly === null) return null;
  if (visit === undefined && monopoly === undefined) return null;
  return {
    cityId: value.cityId,
    ...(visit ? { firstVisit: visit } : {}),
    ...(monopoly ? { firstMonopoly: monopoly } : {}),
  };
}

function earlier(a: YearMonth | undefined, b: YearMonth | undefined): YearMonth | undefined {
  if (!a) return b;
  if (!b) return a;
  return a.year * 100 + a.month <= b.year * 100 + b.month ? a : b;
}

function parseJourneyBadge(value: unknown): JourneyBadgeRecord | null {
  if (!isObject(value)) return null;
  if (!isText(value.badgeId, 128)) return null;
  if (!isFiniteNumber(value.at, 0, 9_000_000_000_000)) return null;
  return { badgeId: value.badgeId, at: value.at };
}

function parseScenarioResult(value: unknown): ScenarioResultRecord | null {
  if (!isObject(value)) return null;
  if (!isText(value.scenarioId, 64)) return null;
  if (!isInteger(value.revision, 1, 999)) return null;
  if (value.medal !== 'bronze' && value.medal !== 'silver' && value.medal !== 'gold' && value.medal !== 'platinum') {
    return null;
  }
  if (!isFiniteNumber(value.earnedAt, 0, 9_000_000_000_000)) return null;
  if (!isObject(value.evidence)) return null;
  const evidence: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value.evidence)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(key)) return null;
    if (!isFiniteNumber(raw, -MAX_MONEY, MAX_MONEY)) return null;
    evidence[key] = raw;
  }
  if (Object.keys(evidence).length > 16) return null;
  return {
    scenarioId: value.scenarioId,
    revision: value.revision,
    medal: value.medal,
    earnedAt: value.earnedAt,
    evidence,
  };
}

export function mergeCityRecord(current: CityRecord | undefined, incoming: CityRecord): CityRecord {
  if (!current) return { ...incoming };
  const firstVisit = earlier(current.firstVisit, incoming.firstVisit);
  const firstMonopoly = earlier(current.firstMonopoly, incoming.firstMonopoly);
  return {
    cityId: current.cityId,
    ...(firstVisit ? { firstVisit } : {}),
    ...(firstMonopoly ? { firstMonopoly } : {}),
  };
}

export function serializeBackup(snapshot: EditorialSnapshot, now = new Date()): string {
  const editions = snapshot.editions
    .filter((edition) => edition.final !== undefined && edition.finishedAt !== undefined)
    .slice()
    .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
  const clippings = snapshot.clippings.slice().sort((a, b) => a.eventId.localeCompare(b.eventId));
  const cities = snapshot.cities
    .filter((city) => city.firstVisit || city.firstMonopoly)
    .slice()
    .sort((a, b) => a.cityId.localeCompare(b.cityId));
  const journeyBadges = snapshot.journeyBadges.slice().sort((a, b) => a.badgeId.localeCompare(b.badgeId));
  const scenarioResults = snapshot.scenarioResults
    .slice()
    .sort((a, b) => a.scenarioId.localeCompare(b.scenarioId) || a.revision - b.revision);
  const backup: EditorialBackup = {
    format: EDITORIAL_BACKUP_FORMAT,
    version: EDITORIAL_BACKUP_VERSION,
    exportedAt: now.toISOString(),
    clippings,
    cities,
    editions,
    journeyBadges,
    scenarioResults,
  };
  return JSON.stringify(backup);
}

export function parseBackup(text: string, byteLength?: number): BackupParseResult {
  const bytes = byteLength ?? new TextEncoder().encode(text).byteLength;
  if (bytes > BACKUP_MAX_BYTES) {
    return { ok: false, error: 'ファイルが大きすぎます（10 MiB まで）。' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON として読めませんでした。' };
  }
  if (!isObject(parsed)) return { ok: false, error: 'バックアップの形が違います。' };
  if (parsed.format !== EDITORIAL_BACKUP_FORMAT) {
    return { ok: false, error: '寓話経済新聞の記録ファイルではありません。' };
  }
  const version = parsed.version;
  if (version !== 1 && version !== EDITORIAL_BACKUP_VERSION) {
    return {
      ok: false,
      error:
        typeof version === 'number' && version > EDITORIAL_BACKUP_VERSION
          ? 'このアプリより新しい版の記録です。アプリを更新してください。'
          : '記録ファイルの版が対応していません。',
    };
  }
  if (!Array.isArray(parsed.clippings) || !Array.isArray(parsed.cities) || !Array.isArray(parsed.editions)) {
    return { ok: false, error: '記録の一覧が欠けています。' };
  }
  const journeyRaw = version >= 2 ? parsed.journeyBadges : [];
  const scenarioRaw = version >= 2 ? parsed.scenarioResults : [];
  if (!Array.isArray(journeyRaw) || !Array.isArray(scenarioRaw)) {
    return { ok: false, error: '記録の一覧が欠けています。' };
  }
  if (
    parsed.clippings.length > MAX_RECORDS ||
    parsed.cities.length > MAX_RECORDS ||
    parsed.editions.length > MAX_RECORDS ||
    journeyRaw.length > MAX_RECORDS ||
    scenarioRaw.length > MAX_RECORDS
  ) {
    return { ok: false, error: '記録の件数が多すぎます。' };
  }

  const clippingMap = new Map<string, ClippingRecord>();
  for (const raw of parsed.clippings) {
    const clipping = parseClipping(raw);
    if (!clipping) return { ok: false, error: '記事の記録に読めない項目があります。' };
    const current = clippingMap.get(clipping.eventId);
    if (!current || clipping.firstYear * 100 + clipping.firstMonth < current.firstYear * 100 + current.firstMonth) {
      clippingMap.set(clipping.eventId, clipping);
    }
  }

  const cityMap = new Map<string, CityRecord>();
  for (const raw of parsed.cities) {
    const city = parseCity(raw);
    if (!city) return { ok: false, error: '都市の記録に読めない項目があります。' };
    cityMap.set(city.cityId, mergeCityRecord(cityMap.get(city.cityId), city));
  }

  const editionMap = new Map<string, EditionRecord>();
  for (const raw of parsed.editions) {
    const edition = parseEdition(raw);
    if (!edition) return { ok: false, error: '決算の記録に読めない項目があります。' };
    const current = editionMap.get(edition.gameId);
    if (!current || (edition.finishedAt ?? 0) < (current.finishedAt ?? 0)) {
      editionMap.set(edition.gameId, edition);
    }
  }

  const journeyMap = new Map<string, JourneyBadgeRecord>();
  for (const raw of journeyRaw) {
    const badge = parseJourneyBadge(raw);
    if (!badge) return { ok: false, error: '旅券の記念印に読めない項目があります。' };
    const current = journeyMap.get(badge.badgeId);
    if (!current || badge.at < current.at) journeyMap.set(badge.badgeId, badge);
  }

  const scenarioMap = new Map<string, ScenarioResultRecord>();
  for (const raw of scenarioRaw) {
    const scenario = parseScenarioResult(raw);
    if (!scenario) return { ok: false, error: '特別号の記録に読めない項目があります。' };
    const key = `${scenario.scenarioId}|${scenario.revision}`;
    const current = scenarioMap.get(key);
    if (!current || MEDAL_RANK[scenario.medal] > MEDAL_RANK[current.medal]) {
      scenarioMap.set(key, scenario);
    }
  }

  const backup: EditorialBackup = {
    format: EDITORIAL_BACKUP_FORMAT,
    version: EDITORIAL_BACKUP_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date(0).toISOString(),
    clippings: [...clippingMap.values()],
    cities: [...cityMap.values()],
    editions: [...editionMap.values()],
    journeyBadges: [...journeyMap.values()],
    scenarioResults: [...scenarioMap.values()],
  };
  return {
    ok: true,
    backup,
    summary: {
      clippings: backup.clippings.length,
      cities: backup.cities.length,
      editions: backup.editions.length,
      journeyBadges: backup.journeyBadges.length,
      scenarioResults: backup.scenarioResults.length,
    },
  };
}

export interface MergePreview {
  merged: EditorialSnapshot;
  report: ImportReport;
}

export function mergeBackup(local: EditorialSnapshot, incoming: EditorialBackup): MergePreview {
  const articles = new Map(local.clippings.map((clipping) => [clipping.eventId, clipping]));
  let addedArticles = 0;
  for (const clipping of incoming.clippings) {
    if (articles.has(clipping.eventId)) continue;
    articles.set(clipping.eventId, clipping);
    addedArticles += 1;
  }

  const cities = new Map(local.cities.map((city) => [city.cityId, city]));
  let addedCities = 0;
  let addedVisits = 0;
  let addedMonopolies = 0;
  for (const incomingCity of incoming.cities) {
    const current = cities.get(incomingCity.cityId);
    if (!current) addedCities += 1;
    if (!current?.firstVisit && incomingCity.firstVisit) addedVisits += 1;
    if (!current?.firstMonopoly && incomingCity.firstMonopoly) addedMonopolies += 1;
    cities.set(incomingCity.cityId, mergeCityRecord(current, incomingCity));
  }

  const editions = new Map(local.editions.map((edition) => [edition.gameId, edition]));
  let addedEditions = 0;
  let keptEditions = 0;
  for (const incomingEdition of incoming.editions) {
    if (editions.has(incomingEdition.gameId)) {
      keptEditions += 1;
      continue;
    }
    editions.set(incomingEdition.gameId, incomingEdition);
    addedEditions += 1;
  }

  const journeyBadges = new Map(local.journeyBadges.map((badge) => [badge.badgeId, badge]));
  let addedJourneyBadges = 0;
  for (const badge of incoming.journeyBadges) {
    const current = journeyBadges.get(badge.badgeId);
    if (!current) {
      journeyBadges.set(badge.badgeId, badge);
      addedJourneyBadges += 1;
    } else if (badge.at < current.at) {
      journeyBadges.set(badge.badgeId, badge);
    }
  }

  const scenarioResults = new Map(
    local.scenarioResults.map((scenario) => [`${scenario.scenarioId}|${scenario.revision}`, scenario]),
  );
  let addedScenarioResults = 0;
  let keptScenarioResults = 0;
  for (const scenario of incoming.scenarioResults) {
    const key = `${scenario.scenarioId}|${scenario.revision}`;
    const current = scenarioResults.get(key);
    if (!current) {
      scenarioResults.set(key, scenario);
      addedScenarioResults += 1;
      continue;
    }
    keptScenarioResults += 1;
    if (MEDAL_RANK[scenario.medal] > MEDAL_RANK[current.medal]) scenarioResults.set(key, scenario);
  }

  return {
    merged: {
      editions: [...editions.values()],
      clippings: [...articles.values()],
      cities: [...cities.values()],
      journeyBadges: [...journeyBadges.values()],
      scenarioResults: [...scenarioResults.values()],
    },
    report: {
      addedArticles,
      sharedArticles: incoming.clippings.length - addedArticles,
      addedCities,
      addedVisits,
      addedMonopolies,
      addedEditions,
      keptEditions,
      addedJourneyBadges,
      sharedJourneyBadges: incoming.journeyBadges.length - addedJourneyBadges,
      addedScenarioResults,
      keptScenarioResults,
    },
  };
}