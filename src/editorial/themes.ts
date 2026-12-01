// 「今号の取材」（CPU戦の任意のお題）。ロビー設定・GameConfig・セーブには入れず、
// ブラウザ内の起動オプションとしてだけ渡す。達成は文字称号だけで、強さに影響しない。

import type { EditionFinal } from './types';

export interface ThemeDef {
  id: string;
  /** 取材の種類（号の名前）。 */
  name: string;
  /** 達成したときに自分の画面だけで表示する称号。 */
  title: string;
  /** 開始前に見せる達成条件。 */
  condition: string;
  /** 推奨年数・補足（開始前の案内）。 */
  note: string;
}

export const THEMES: ThemeDef[] = [
  {
    id: 'sokutatsu',
    name: '速達号',
    title: '世界の速達記者',
    condition: '目的地到着が1年なら1回、3年以上なら2回',
    note: '1年向け。長い年数ほど回数が要ります。',
  },
  {
    id: 'shotengai',
    name: '商店街号',
    title: '街角の独占記者',
    condition: '終局で1都市以上を独占',
    note: '3年以上がおすすめ。1年では独占0回の実測例があります。',
  },
  {
    id: 'kanko',
    name: '観光欄',
    title: '観光別刷の記者',
    condition: '観光物件を終局で異なる2都市以上に保有',
    note: '3年以上がおすすめ。1年では最大1都市でした。',
  },
  {
    id: 'kenjitsu',
    name: '堅実決算号',
    title: '現金主義の校閲長',
    condition: '終局で現金200億円以上かつ物件1件以上',
    note: '1年でも狙えます。現金は最大280.1億の実測例があります。',
  },
];

export const THEMES_BY_ID = new Map(THEMES.map((theme) => [theme.id, theme]));

export function themeById(id: string | undefined | null): ThemeDef | null {
  return id ? (THEMES_BY_ID.get(id) ?? null) : null;
}

/** 速達号の必要到着回数。1年は1回、3年以上は2回（計画書 §3）。 */
export function sokutatsuGoal(years: number): number {
  return years === 1 ? 1 : 2;
}

export function evaluateTheme(id: string, final: EditionFinal, years: number): boolean {
  switch (id) {
    case 'sokutatsu':
      return final.goals >= sokutatsuGoal(years);
    case 'shotengai':
      return final.monopolyCount >= 1;
    case 'kanko':
      return final.tourismCityCount >= 2;
    case 'kenjitsu':
      return final.cash >= 200 && final.ownedCount >= 1;
    default:
      return false;
  }
}