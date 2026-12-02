// 世界支局の旅券（やり込み要素 第2段階）。第1段階の都市の記録から毎回導出する。
//
// 地上11地域＋異世界3世界は、それぞれ1駅に到着した時点で1印。同じ地域の別都市では増えない。
// 別枠の「一局三地域」だけは同じ通常CPU戦の連続プレイ区間で地上3地域に到着した記念印で、
// 保存済みの journeyBadges から読む（再開・巻戻し・別タブを合算しない）。

import { CITIES, CITIES_BY_ID, CITY_REGIONS, regionLabel } from './catalog';
import type { EditorialSnapshot, YearMonth } from './types';

export const JOURNEY_BADGE_THREE_REGIONS = 'three-regions-one-run';

export type PassportKind = 'region' | 'realm';

export interface PassportStamp {
  id: string;
  label: string;
  kind: PassportKind;
  achieved: boolean;
  /** この印の対象地域で訪問済みの都市数。 */
  cities: number;
  firstAt: YearMonth | null;
}

export interface PassportState {
  stamps: PassportStamp[];
  achieved: number;
  total: number;
  worldAchieved: number;
  realmAchieved: number;
  journey: boolean;
}

const REALM_STAMPS: { id: string; label: string }[] = [
  { id: 'heaven', label: '天国' },
  { id: 'hell', label: '地獄' },
  { id: 'space', label: '宇宙' },
];

const REALM_LABEL = new Map(REALM_STAMPS.map((stamp) => [stamp.id, stamp.label]));

function earlier(a: YearMonth | null, b: YearMonth | null): YearMonth | null {
  if (!a) return b;
  if (!b) return a;
  return a.year * 100 + a.month <= b.year * 100 + b.month ? a : b;
}

export function passportState(snapshot: Pick<EditorialSnapshot, 'cities' | 'journeyBadges'>): PassportState {
  const visits = snapshot.cities.filter((record) => record.firstVisit !== undefined);
  const visitedIds = new Set(visits.map((record) => record.cityId));
  const firstByCity = new Map(visits.map((record) => [record.cityId, record.firstVisit ?? null]));

  const stamps: PassportStamp[] = [];
  const regionStats = new Map<string, { cities: number; firstAt: YearMonth | null }>();
  const realmStats = new Map<string, { cities: number; firstAt: YearMonth | null }>();
  for (const city of CITIES) {
    if (!visitedIds.has(city.id)) continue;
    const firstAt = firstByCity.get(city.id) ?? null;
    const key = city.realm ?? city.region;
    const bucket = city.realm ? realmStats : regionStats;
    const current = bucket.get(key) ?? { cities: 0, firstAt: null };
    bucket.set(key, { cities: current.cities + 1, firstAt: earlier(current.firstAt, firstAt) });
  }

  for (const region of CITY_REGIONS) {
    const stat = regionStats.get(region);
    stamps.push({
      id: `region:${region}`,
      label: regionLabel(region),
      kind: 'region',
      achieved: (stat?.cities ?? 0) > 0,
      cities: stat?.cities ?? 0,
      firstAt: stat?.firstAt ?? null,
    });
  }
  for (const realm of REALM_STAMPS) {
    const stat = realmStats.get(realm.id);
    stamps.push({
      id: `realm:${realm.id}`,
      label: realm.label,
      kind: 'realm',
      achieved: (stat?.cities ?? 0) > 0,
      cities: stat?.cities ?? 0,
      firstAt: stat?.firstAt ?? null,
    });
  }

  const journey = snapshot.journeyBadges.some((badge) => badge.badgeId === JOURNEY_BADGE_THREE_REGIONS);
  return {
    stamps,
    achieved: stamps.filter((stamp) => stamp.achieved).length,
    total: stamps.length,
    worldAchieved: stamps.filter((stamp) => stamp.kind === 'region' && stamp.achieved).length,
    realmAchieved: stamps.filter((stamp) => stamp.kind === 'realm' && stamp.achieved).length,
    journey,
  };
}

/**
 * この対局で新しく押した印のラベル。全記録から見て、これらの都市以外では
 * まだ到達していない地域・異世界だけを「新規」とする。同じ更新内の複数都市は1印に束ねる。
 */
export function newPassportStamps(
  snapshot: Pick<EditorialSnapshot, 'cities'>,
  newCityIds: readonly string[],
): string[] {
  const incoming = new Set(newCityIds);
  const previouslyVisited = new Set(
    snapshot.cities
      .filter((record) => record.firstVisit !== undefined && !incoming.has(record.cityId))
      .map((record) => record.cityId),
  );
  const out: string[] = [];
  const seen = new Set<string>();
  for (const cityId of incoming) {
    const record = snapshot.cities.find((entry) => entry.cityId === cityId);
    if (!record?.firstVisit) continue;
    const city = CITIES_BY_ID.get(cityId);
    if (!city) continue;
    const stampId = city.realm ? `realm:${city.realm}` : `region:${city.region}`;
    if (seen.has(stampId)) continue;
    seen.add(stampId);
    const wasOpen = CITIES.some(
      (candidate) =>
        candidate.id !== cityId &&
        (candidate.realm ?? candidate.region) === (city.realm ?? city.region) &&
        previouslyVisited.has(candidate.id),
    );
    if (!wasOpen) out.push(city.realm ? (REALM_LABEL.get(city.realm) ?? city.realm) : regionLabel(city.region));
  }
  return out;
}
