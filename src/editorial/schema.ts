// 編集部DBの加算的な移行計画。IndexedDB にも DOM にも触れない純粋関数。
//
// 版1（editions/clippings/cities）から版2（journeyBadges/scenarioResults）へは
// 足りないストアを作るだけ。既存ストア・行は削除も改名もしない。
// 1→3 のような将来の直行も、同じ一覧を先頭から適用するだけで済む形にしておく。

import {
  STORE_CITIES,
  STORE_CLIPPINGS,
  STORE_EDITIONS,
  STORE_JOURNEY_BADGES,
  STORE_SCENARIO_RESULTS,
} from './types';

export interface EditorialStoreSpec {
  name: string;
  keyPath: string | string[];
}

/** 現行DB（版2）が持つべきストア。並び順は作成順。 */
export const EDITORIAL_STORES: readonly EditorialStoreSpec[] = [
  { name: STORE_EDITIONS, keyPath: 'gameId' },
  { name: STORE_CLIPPINGS, keyPath: 'eventId' },
  { name: STORE_CITIES, keyPath: 'cityId' },
  { name: STORE_JOURNEY_BADGES, keyPath: 'badgeId' },
  { name: STORE_SCENARIO_RESULTS, keyPath: ['scenarioId', 'revision'] },
];

/** 既存ストア名から、今回の onupgradeneeded で作るべきものだけを返す（純粋）。 */
export function missingStores(existing: Iterable<string>): EditorialStoreSpec[] {
  const present = new Set(existing);
  return EDITORIAL_STORES.filter((spec) => !present.has(spec.name));
}
