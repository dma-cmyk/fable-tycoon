// 記録から導く純粋な集計。IndexedDB にも DOM にも触れない。
//
// 「同じ事実は1回」の最後の砦は store の主キーとトランザクションだが、
// 自己ベスト・称号・結果の追記・次の目標の判定はすべてここで再現できるようにする。
// 同値の自己ベストは「更新」にしない（未丸め値の厳密な増加だけ）。

import type { PlayerSetup } from '../core/types';
import { ARTICLES_BY_ID, CITIES, CITIES_BY_ID } from './catalog';
import { evaluateTheme, THEMES, themeById, type ThemeDef } from './themes';
import {
  NORMAL_RULES,
  THEME_REVISION,
  type BestComparison,
  type BestUpdate,
  type CityRecord,
  type EditionFinal,
  type EditionRecord,
  type EditorialSnapshot,
  type ResultAddendum,
} from './types';

export interface Condition {
  rules: string;
  years: number;
  cpuLv1: number;
  cpuLv2: number;
  cpuLv3: number;
}

export function conditionOf(edition: EditionRecord): Condition {
  return {
    rules: edition.rules,
    years: edition.years,
    cpuLv1: edition.cpuLv1,
    cpuLv2: edition.cpuLv2,
    cpuLv3: edition.cpuLv3,
  };
}

/** 合計人数・CPU席の順番ではなく、Lv別の人数で分ける。 */
export function conditionKey(condition: Condition): string {
  return `${condition.rules}|${condition.years}|${condition.cpuLv1}|${condition.cpuLv2}|${condition.cpuLv3}`;
}

export function conditionLabel(condition: Condition): string {
  const cpus: string[] = [];
  if (condition.cpuLv1 > 0) cpus.push(`Lv1×${condition.cpuLv1}`);
  if (condition.cpuLv2 > 0) cpus.push(`Lv2×${condition.cpuLv2}`);
  if (condition.cpuLv3 > 0) cpus.push(`Lv3×${condition.cpuLv3}`);
  const years = condition.years === 0 ? '無制限' : `${condition.years}年`;
  // ルール版は比較の鍵には使うが、現行版のときは利用者に見せない（内部の識別子のため）。
  const rules = condition.rules === NORMAL_RULES ? '' : ' ・ 旧ルール';
  return `${years} ・ CPU ${cpus.join('＋') || 'なし'}${rules}`;
}

export function playerCountOf(edition: EditionRecord): number {
  return 1 + edition.cpuLv1 + edition.cpuLv2 + edition.cpuLv3;
}

/** 通常CPU戦として登録してよい起動か。無制限・交代（複数人間）・再開は対象外。 */
export function canRegisterEdition(input: {
  mode: 'local' | 'online';
  resumed: boolean;
  years: number;
  players: PlayerSetup[];
  humanSeats: number[];
}): boolean {
  if (input.mode !== 'local' || input.resumed) return false;
  if (input.years <= 0) return false;
  if (input.humanSeats.length !== 1) return false;
  if (input.players.length < 2 || input.players.length > 4) return false;
  if (input.players.filter((player) => !player.isCpu).length !== 1) return false;
  return input.players.every(
    (player) => !player.isCpu || player.cpuLevel === 1 || player.cpuLevel === 2 || player.cpuLevel === 3,
  );
}

export function buildEditionRecord(input: {
  gameId: string;
  createdAt: number;
  years: number;
  players: PlayerSetup[];
  themeId?: string;
}): EditionRecord {
  let cpuLv1 = 0;
  let cpuLv2 = 0;
  let cpuLv3 = 0;
  for (const player of input.players) {
    if (!player.isCpu) continue;
    if (player.cpuLevel === 1) cpuLv1 += 1;
    else if (player.cpuLevel === 3) cpuLv3 += 1;
    else cpuLv2 += 1;
  }
  return {
    gameId: input.gameId,
    createdAt: input.createdAt,
    rules: NORMAL_RULES,
    years: input.years,
    cpuLv1,
    cpuLv2,
    cpuLv3,
    ...(input.themeId ? { themeId: input.themeId, themeRevision: THEME_REVISION } : {}),
  };
}

export function finishedEditions(snapshot: Pick<EditorialSnapshot, 'editions'>): EditionRecord[] {
  return snapshot.editions.filter(
    (edition) => edition.final !== undefined && typeof edition.finishedAt === 'number',
  );
}

/** 直近20局（新しい順）。 */
export function recentEditions(snapshot: Pick<EditorialSnapshot, 'editions'>, limit = 20): EditionRecord[] {
  return finishedEditions(snapshot)
    .slice()
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    .slice(0, limit);
}

function compareMetric(others: EditionRecord[], value: number, pick: (final: EditionFinal) => number): BestComparison {
  let previous: number | null = null;
  for (const edition of others) {
    if (!edition.final) continue;
    const candidate = pick(edition.final);
    if (previous === null || candidate > previous) previous = candidate;
  }
  return {
    previous,
    value,
    updated: previous !== null && value > previous,
    first: previous === null,
  };
}

/** 同条件の他の確定局と比べる（この局は除く）。 */
export function compareBest(others: EditionRecord[], final: EditionFinal): BestUpdate {
  return {
    netWorth: compareMetric(others, final.netWorth, (value) => value.netWorth),
    goals: compareMetric(others, final.goals, (value) => value.goals),
  };
}

export function finishEdition(
  existing: EditionRecord,
  allEditions: EditionRecord[],
  finalInput: EditionFinal,
  now: number,
): { record: EditionRecord; best: BestUpdate; themeMet: boolean | null } {
  const themeMet = existing.themeId ? evaluateTheme(existing.themeId, finalInput, existing.years) : null;
  const final: EditionFinal =
    themeMet === null ? { ...finalInput } : { ...finalInput, themeMet };
  const record: EditionRecord = { ...existing, finishedAt: now, final };
  const key = conditionKey(conditionOf(existing));
  const others = allEditions.filter(
    (edition) =>
      edition.final !== undefined && edition.gameId !== existing.gameId && conditionKey(conditionOf(edition)) === key,
  );
  return { record, best: compareBest(others, finalInput), themeMet };
}

/**
 * 確定書き込みの唯一の判定。登録済みの未確定行にだけ final を書き、
 * 既に final がある行（再表示・別タブ・巻戻し）には二度目を書かない。
 */
export type EditionFinalPlan =
  | { action: 'unregistered' }
  | { action: 'already-finished'; edition: EditionRecord }
  | { action: 'write'; record: EditionRecord; best: BestUpdate };

export function planEditionFinal(
  existing: EditionRecord | undefined,
  allEditions: EditionRecord[],
  finalInput: EditionFinal,
  now: number,
): EditionFinalPlan {
  if (!existing) return { action: 'unregistered' };
  if (existing.final) return { action: 'already-finished', edition: existing };
  const { record, best } = finishEdition(existing, allEditions, finalInput, now);
  return { action: 'write', record, best };
}

// ---------------------------------------------------------------- self best

export interface ConditionBest {
  condition: Condition;
  label: string;
  plays: number;
  wins: number;
  completions: number;
  bestNetWorth: number;
  bestGoals: number;
  latestAt: number;
}

export function bestsByCondition(snapshot: Pick<EditorialSnapshot, 'editions'>): ConditionBest[] {
  const groups = new Map<string, EditionRecord[]>();
  for (const edition of finishedEditions(snapshot)) {
    const key = conditionKey(conditionOf(edition));
    const list = groups.get(key) ?? [];
    list.push(edition);
    groups.set(key, list);
  }
  const out: ConditionBest[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    const condition = conditionOf(first);
    let bestNetWorth = -Infinity;
    let bestGoals = 0;
    let wins = 0;
    let latestAt = 0;
    for (const edition of list) {
      const final = edition.final;
      if (!final) continue;
      bestNetWorth = Math.max(bestNetWorth, final.netWorth);
      bestGoals = Math.max(bestGoals, final.goals);
      if (final.rank === 1) wins += 1;
      latestAt = Math.max(latestAt, edition.finishedAt ?? 0);
    }
    out.push({
      condition,
      label: conditionLabel(condition),
      plays: list.length,
      wins,
      completions: list.length,
      bestNetWorth: Number.isFinite(bestNetWorth) ? bestNetWorth : 0,
      bestGoals,
      latestAt,
    });
  }
  return out.sort((a, b) => b.latestAt - a.latestAt);
}

export function characterWins(snapshot: Pick<EditorialSnapshot, 'editions'>): { characterId: string; wins: number; plays: number }[] {
  const map = new Map<string, { wins: number; plays: number }>();
  for (const edition of finishedEditions(snapshot)) {
    if (!edition.final) continue;
    const entry = map.get(edition.final.characterId) ?? { wins: 0, plays: 0 };
    entry.plays += 1;
    if (edition.final.rank === 1) entry.wins += 1;
    map.set(edition.final.characterId, entry);
  }
  return [...map.entries()]
    .map(([characterId, value]) => ({ characterId, ...value }))
    .sort((a, b) => b.wins - a.wins || b.plays - a.plays || a.characterId.localeCompare(b.characterId));
}

// ---------------------------------------------------------------- titles

export interface TitleState {
  id: string;
  name: string;
  condition: string;
  achieved: boolean;
  at: number | null;
  /** 年/月しか分からない記録（異世界の到着）用の表示ラベル。 */
  atLabel?: string;
  evidence: string;
  themeId: string | null;
}

function themeTitle(theme: ThemeDef, snapshot: Pick<EditorialSnapshot, 'editions'>): TitleState {
  let at: number | null = null;
  let evidence = '';
  for (const edition of finishedEditions(snapshot)) {
    if (edition.themeId !== theme.id || !edition.final) continue;
    const met = edition.final.themeMet ?? evaluateTheme(theme.id, edition.final, edition.years);
    if (!met) continue;
    if (at === null || (edition.finishedAt ?? 0) < at) {
      at = edition.finishedAt ?? 0;
      evidence = `${edition.years}年 ・ 総資産 ${edition.final.netWorth.toFixed(1)}億`;
    }
  }
  return {
    id: `theme:${theme.id}`,
    name: theme.title,
    condition: `取材「${theme.name}」：${theme.condition}`,
    achieved: at !== null,
    at,
    evidence,
    themeId: theme.id,
  };
}

export function titleStates(snapshot: Pick<EditorialSnapshot, 'editions' | 'cities'>): TitleState[] {
  const titles: TitleState[] = THEMES.map((theme) => themeTitle(theme, snapshot));

  const editions = finishedEditions(snapshot);
  let pigAt: number | null = null;
  let pigEvidence = '';
  let bugAt: number | null = null;
  let bugEvidence = '';
  let gyakuAt: number | null = null;
  let gyakuEvidence = '';
  for (const edition of editions) {
    const final = edition.final;
    if (!final) continue;
    if (final.netWorth >= 300 && final.ownedCount >= 3) {
      if (pigAt === null || (edition.finishedAt ?? 0) < pigAt) {
        pigAt = edition.finishedAt ?? 0;
        pigEvidence = `総資産 ${final.netWorth.toFixed(1)}億 ・ 物件${final.ownedCount}件`;
      }
    }
    if (final.netWorth >= 1000 && final.monopolyCount >= 1) {
      if (bugAt === null || (edition.finishedAt ?? 0) < bugAt) {
        bugAt = edition.finishedAt ?? 0;
        bugEvidence = `総資産 ${final.netWorth.toFixed(1)}億 ・ 独占${final.monopolyCount}都市`;
      }
    }
    if (final.rank === playerCountOf(edition) && final.goals >= 1) {
      if (gyakuAt === null || (edition.finishedAt ?? 0) < gyakuAt) {
        gyakuAt = edition.finishedAt ?? 0;
        gyakuEvidence = `${playerCountOf(edition)}人中${final.rank}位 ・ 到着${final.goals}回`;
      }
    }
  }

  const hellRecords = snapshot.cities.filter(
    (record) => record.firstVisit && CITIES_BY_ID.get(record.cityId)?.realm === 'hell',
  );
  const hellVisited = hellRecords.map((record) => CITIES_BY_ID.get(record.cityId)!.nameJa);
  const hellFirst = hellRecords
    .map((record) => record.firstVisit!)
    .sort((a, b) => a.year * 100 + a.month - (b.year * 100 + b.month))[0];

  titles.push(
    {
      id: 'auto:pig',
      name: '資本主義の豚',
      condition: '通常CPU戦の終局で総資産300億以上かつ物件3件以上',
      achieved: pigAt !== null,
      at: pigAt,
      evidence: pigEvidence,
      themeId: null,
    },
    {
      id: 'auto:gyakushin',
      name: '逆神',
      condition: '通常CPU戦の終局で最下位だが目的地に1回以上到着',
      achieved: gyakuAt !== null,
      at: gyakuAt,
      evidence: gyakuEvidence,
      themeId: null,
    },
    {
      id: 'auto:bug',
      name: '資本主義のバグ',
      condition: '通常CPU戦の終局で総資産1,000億以上かつ独占1都市以上',
      achieved: bugAt !== null,
      at: bugAt,
      evidence: bugEvidence,
      themeId: null,
    },
    {
      id: 'auto:hell',
      name: '地獄の常連客',
      condition: '自分の到着記録が異なる地獄の2駅以上',
      achieved: hellVisited.length >= 2,
      at: null,
      ...(hellFirst ? { atLabel: `${hellFirst.year}年${hellFirst.month}月` } : {}),
      evidence: hellVisited.slice(0, 3).join('・'),
      themeId: null,
    },
  );
  return titles;
}

// ---------------------------------------------------------------- result addendum

export function newArticleCount(snapshot: Pick<EditorialSnapshot, 'clippings'>): number {
  return snapshot.clippings.length;
}

export function discoveredCityCount(snapshot: Pick<EditorialSnapshot, 'cities'>): number {
  return snapshot.cities.filter((record) => record.firstVisit).length;
}

export function monopolyCityCount(snapshot: Pick<EditorialSnapshot, 'cities'>): number {
  return snapshot.cities.filter((record) => record.firstMonopoly).length;
}

function cityUnlocked(cityId: string, records: CityRecord[]): { visit: boolean; monopoly: boolean; nameJa: string } {
  const record = records.find((entry) => entry.cityId === cityId);
  const city = CITIES_BY_ID.get(cityId);
  return {
    visit: record?.firstVisit !== undefined,
    monopoly: record?.firstMonopoly !== undefined,
    nameJa: city?.nameJa ?? cityId,
  };
}

/** 次の目標を1件だけ。未達の取材を優先し、次に図鑑、最後に称号。 */
export function nextGoal(
  snapshot: EditorialSnapshot,
  edition: EditionRecord | null,
): ResultAddendum['nextGoal'] {
  if (edition?.themeId && edition.final) {
    const theme = themeById(edition.themeId);
    const met = edition.final.themeMet ?? evaluateTheme(edition.themeId, edition.final, edition.years);
    if (theme && !met) {
      return {
        text: `取材「${theme.name}」に再挑戦。${theme.condition}。`,
        tab: 'finance',
      };
    }
  }
  const titles = titleStates(snapshot);
  const missing = (id: string): boolean => titles.find((title) => title.id === id)?.achieved !== true;
  const currentFinal = edition?.final;
  if (currentFinal && missing('theme:shotengai') && currentFinal.monopolyCount === 0) {
    return { text: '商店街号で1都市の独占を狙う。3年以上の対局がおすすめ。', tab: 'finance' };
  }
  if (currentFinal && missing('theme:kanko') && currentFinal.tourismCityCount < 2) {
    return { text: '観光物件を2都市以上に広げ、観光欄の取材を達成する。', tab: 'finance' };
  }
  const articles = newArticleCount(snapshot);
  if (articles < 202) {
    return { text: `まだ見ぬ記事が${202 - articles}本。次の対局でニュースマスに止まる。`, tab: 'news' };
  }
  const visited = discoveredCityCount(snapshot);
  if (visited < CITIES.length) {
    return { text: `未訪問の都市が${CITIES.length - visited}駅。別の地域へ足を延ばす。`, tab: 'cities' };
  }
  if (missing('auto:hell')) {
    return { text: '地獄（異世界）の2つの駅に到着すると「地獄の常連客」。', tab: 'finance' };
  }
  return { text: '称号をすべて集めました。次の号も、自分のペースで。', tab: 'finance' };
}

export interface AddendumInput {
  mode: 'local' | 'online';
  snapshot: EditorialSnapshot;
  edition: EditionRecord | null;
  gameId: string | null;
  newArticles: { eventId: string; year: number; month: number }[];
  newCities: { cityId: string; visit: boolean; monopoly: boolean }[];
  unavailable: boolean;
  note?: string;
  mastery?: ResultAddendum['mastery'];
  passport?: ResultAddendum['passport'];
  scenario?: ResultAddendum['scenario'];
}

/** 保存が確定した内容だけで結果の追記を組む。 */
export function buildResultAddendum(input: AddendumInput): ResultAddendum {
  const edition = input.edition;
  const final = edition?.final;
  const theme = edition?.themeId ? themeById(edition.themeId) : null;
  let themeResult: ResultAddendum['theme'] = null;
  if (theme && final) {
    themeResult = {
      id: theme.id,
      name: theme.name,
      title: theme.title,
      met: final.themeMet ?? evaluateTheme(theme.id, final, edition.years),
      condition: theme.condition,
    };
  }

  let best: BestUpdate | null = null;
  if (edition && edition.final) {
    const key = conditionKey(conditionOf(edition));
    const others = input.snapshot.editions.filter(
      (other) =>
        other.final !== undefined && other.gameId !== edition.gameId && conditionKey(conditionOf(other)) === key,
    );
    best = compareBest(others, edition.final);
  }

  const articles = input.newArticles
    .filter((article, index, all) => all.findIndex((other) => other.eventId === article.eventId) === index)
    .map((article) => ({
      eventId: article.eventId,
      title: ARTICLES_BY_ID.get(article.eventId)?.event.title ?? article.eventId,
    }));

  const cities = input.newCities
    .filter((city, index, all) => all.findIndex((other) => other.cityId === city.cityId) === index)
    .map((city) => {
      const info = cityUnlocked(city.cityId, input.snapshot.cities);
      return { cityId: city.cityId, nameJa: info.nameJa, visit: city.visit, monopoly: city.monopoly };
    });

  return {
    mode: input.mode,
    unavailable: input.unavailable,
    ...(input.note ? { note: input.note } : {}),
    theme: themeResult,
    best,
    newArticles: articles,
    newCities: cities,
    nextGoal: nextGoal(input.snapshot, edition),
    mastery: input.mastery ?? null,
    passport: input.passport ?? null,
    scenario: input.scenario ?? null,
  };
}


