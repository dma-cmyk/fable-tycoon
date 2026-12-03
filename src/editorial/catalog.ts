// 編集部が読む静的表。新しい素材は作らず、既存の events.json / cities.json /
// realms.json をそのまま参照する。一覧では画像URLを組み立てない（詳細を開いた時だけ）。

import { GAME_DATA } from '../data/index';
import type { City, GameEventDef, RealmId } from '../core/types';
import { REALMS } from '../core/realm';
import { PIPER_ARTICLE_HINTS } from '../core/piperLines';

export type ArticleKind = 'news' | 'history' | 'fable' | 'special';

export interface ArticleEntry {
  id: string;
  kind: ArticleKind;
  event: GameEventDef;
}

const KIND_LABEL: Record<ArticleKind, string> = {
  news: 'ニュース',
  history: '歴史',
  fable: '寓話',
  special: '特報',
};

export function articleKindOf(event: GameEventDef): ArticleKind {
  // 取り立て屋の示談・没収・号外（特報）はコード定義で、通常抽選には出ない。
  if (event.weight === 0) return 'special';
  return event.kind === 'history' ? 'history' : event.kind === 'fable' ? 'fable' : 'news';
}

export function articleKindLabel(kind: ArticleKind): string {
  return KIND_LABEL[kind];
}

export const ARTICLES: ArticleEntry[] = GAME_DATA.events.map((event) => ({
  id: event.id,
  kind: articleKindOf(event),
  event,
}));

export const ARTICLES_BY_ID = new Map(ARTICLES.map((entry) => [entry.id, entry]));

/** 抽選記事（ニュース・歴史・寓話）＋コード定義の特報。件数はデータから数える。 */
export const ARTICLE_COUNTS = {
  total: ARTICLES.length,
  draw: ARTICLES.filter((entry) => entry.kind !== 'special').length,
  special: ARTICLES.filter((entry) => entry.kind === 'special').length,
};

/** 取得前に見せるヒント。見出し・画像・選択肢は出さない。 */
export function articleHint(event: GameEventDef): string {
  const kind = articleKindOf(event);
  if (kind === 'special') {
    return PIPER_ARTICLE_HINTS[event.id] ?? '取り立て屋のいたずらから生まれる特報。通常の抽選には出ません。';
  }
  const parts: string[] = [];
  if (event.monthly) parts.push('毎月発刊の月替わり記事');
  else if (event.months?.length) {
    const months = [...new Set(event.months)].sort((a, b) => a - b);
    parts.push(`${months.map((month) => `${month}月`).join('・')}に出る季節記事`);
  }
  if (event.realms?.length) {
    const realms = [...new Set(event.realms)].map((realm) => REALMS[realm as RealmId]?.nameJa ?? realm);
    parts.push(`${realms.join('・')}で出会う記事`);
  }
  if (event.finalYear) parts.push('最終年限定の記事');
  if (event.minYear && event.minYear > 1) parts.push(`第${event.minYear}年以降の記事`);
  if (event.once) parts.push('一度きりの記事');
  if (parts.length === 0) parts.push('ニュースマスで出会う記事');
  return `${parts.join('。')}。`;
}

// ---------------------------------------------------------------- cities

export type CityRealmFilter = 'world' | RealmId;

export const REGION_LABELS: Record<string, string> = {
  east_asia: '東アジア',
  southeast_asia: '東南アジア',
  south_asia: '南アジア',
  middle_east: '中東',
  europe: 'ヨーロッパ',
  russia_central_asia: 'ロシア・中央アジア',
  africa: 'アフリカ',
  north_america: '北アメリカ',
  central_america: '中央アメリカ',
  south_america: '南アメリカ',
  oceania: 'オセアニア',
};

export function regionLabel(region: string): string {
  return REGION_LABELS[region] ?? region;
}

export function realmLabelOf(realm: RealmId | undefined): string {
  return realm ? (REALMS[realm]?.nameJa ?? realm) : '地上';
}

export const CITIES: City[] = GAME_DATA.cities;
export const CITIES_BY_ID = new Map(CITIES.map((city) => [city.id, city]));

export const CITY_COUNTS = {
  total: CITIES.length,
  world: CITIES.filter((city) => !city.realm).length,
  heaven: CITIES.filter((city) => city.realm === 'heaven').length,
  hell: CITIES.filter((city) => city.realm === 'hell').length,
  space: CITIES.filter((city) => city.realm === 'space').length,
};

export const CITY_REGIONS = [...new Set(CITIES.filter((city) => !city.realm).map((city) => city.region))].sort(
  (a, b) => regionLabel(a).localeCompare(regionLabel(b), 'ja'),
);

export function cityRealm(city: City): CityRealmFilter {
  return (city.realm ?? 'world') as CityRealmFilter;
}

/** 一覧の並び: 地上は地域→名前、異世界は 天国→地獄→宇宙。 */
const REALM_ORDER: Record<CityRealmFilter, number> = { world: 0, heaven: 1, hell: 2, space: 3 };

export const CITIES_SORTED: City[] = [...CITIES].sort((a, b) => {
  const realm = REALM_ORDER[cityRealm(a)] - REALM_ORDER[cityRealm(b)];
  if (realm !== 0) return realm;
  const region = a.region.localeCompare(b.region);
  if (region !== 0) return region;
  return a.nameJa.localeCompare(b.nameJa, 'ja');
});

export function citySearchText(city: City): string {
  return `${city.nameJa} ${city.nameEn} ${city.countryJa} ${regionLabel(city.region)} ${city.properties
    .map((property) => property.name)
    .join(' ')}`;
}
// 編集部の地域ミニ地図用の既存座標（盤面ノードの x/y）。
// 地上は世界地図、異世界は各世界の背景と同じ座標系。画像は使わない。
const CITY_NODE_BY_ID = new Map(
  GAME_DATA.board.nodes
    .filter((node) => node.cityId !== undefined)
    .map((node) => [node.cityId as string, { x: node.x, y: node.y }]),
);

export function cityPoint(cityId: string): { x: number; y: number } | null {
  return CITY_NODE_BY_ID.get(cityId) ?? null;
}
