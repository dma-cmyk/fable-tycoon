// 編集部（やり込み要素 第1段階）の記録契約。
//
// 保存先は専用 IndexedDB `fable-tycoon.editorial`。通常のセーブ（localStorage）とは
// 完全に別で、対局の進行・P2P・セーブ形式には一切触れない。
//
// 記録するのは「観測した事実」だけ:
//   editions  … 通常CPU戦の1局（登録と確定）
//   clippings … この端末が受け取った記事
//   cities    … この端末の人間席が到着・独占した都市
// 継続カウンター（XP・称号・秘宝）は保存せず、この3ストアから毎回導出する。

/** 通常CPU戦の比較規則。規則を変えたら別の版にする（過去の判定は取り消さない）。 */
export const NORMAL_RULES = 'normal:1';

/** 記録側の版。IndexedDB の DB 版とは独立で、取込JSONの version でもある。 */
export const EDITORIAL_DB_NAME = 'fable-tycoon.editorial';
export const EDITORIAL_DB_VERSION = 1;
export const EDITORIAL_BACKUP_FORMAT = 'fable-tycoon.editorial';
export const EDITORIAL_BACKUP_VERSION = 1;

/** 取材（今号の取材）定義の版。条件を変えたら上げる。 */
export const THEME_REVISION = 1;

export const STORE_EDITIONS = 'editions';
export const STORE_CLIPPINGS = 'clippings';
export const STORE_CITIES = 'cities';

export interface YearMonth {
  year: number;
  month: number;
}

/** editions: 通常CPU戦1局。`final` が付いた行だけが戦績の分母になる。 */
export interface EditionRecord {
  gameId: string;
  createdAt: number;
  rules: string;
  years: number;
  cpuLv1: number;
  cpuLv2: number;
  cpuLv3: number;
  themeId?: string;
  themeRevision?: number;
  finishedAt?: number;
  final?: EditionFinal;
}

export interface EditionFinal {
  characterId: string;
  /** 1-based final rank. */
  rank: number;
  /** Unrounded 億円 values, exactly as the engine reports them. */
  netWorth: number;
  cash: number;
  goals: number;
  ownedCount: number;
  monopolyCount: number;
  /** Distinct cities where the human owns at least one tourism property at the end. */
  tourismCityCount: number;
  skillUsed: boolean;
  themeMet?: boolean;
}

/** clippings: 記事ID。再送・再訪・再表示で増やさない。 */
export interface ClippingRecord {
  eventId: string;
  firstYear: number;
  firstMonth: number;
}

/** cities: 訪問と独占は独立。買収だけで一度も止まっていない都市は王冠だけになる。 */
export interface CityRecord {
  cityId: string;
  firstVisit?: YearMonth;
  firstMonopoly?: YearMonth;
}

export interface EditorialSnapshot {
  editions: EditionRecord[];
  clippings: ClippingRecord[];
  cities: CityRecord[];
}

/** 1回の観測で見つかった新しい事実。store が主キーで二重加算を防ぐ。 */
export interface ObservedArticle {
  eventId: string;
  year: number;
  month: number;
}

export interface ObservedCityFact {
  cityId: string;
  year: number;
  month: number;
  visit: boolean;
  monopoly: boolean;
}

export interface ObservedBatch {
  gameId?: string;
  articles: ObservedArticle[];
  cityFacts: ObservedCityFact[];
  final?: EditionFinal;
}

export interface BestComparison {
  previous: number | null;
  value: number;
  /** 未丸め値が以前より厳密に大きいときだけ true。 */
  updated: boolean;
  /** 同条件で初めての確定局。 */
  first: boolean;
}

export interface BestUpdate {
  netWorth: BestComparison;
  goals: BestComparison;
}

export interface CommitFinal {
  gameId: string;
  saved: boolean;
  reason: 'saved' | 'already-finished' | 'unregistered';
  best: BestUpdate | null;
  edition: EditionRecord | null;
}

export interface CommitOutcome {
  ok: true;
  newClippings: ClippingRecord[];
  newCityFacts: { cityId: string; visit: boolean; monopoly: boolean }[];
  final: CommitFinal | null;
}

/** バックアップJSON（通常セーブとは別ファイル）。 */
export interface EditorialBackup {
  format: typeof EDITORIAL_BACKUP_FORMAT;
  version: typeof EDITORIAL_BACKUP_VERSION;
  exportedAt: string;
  clippings: ClippingRecord[];
  cities: CityRecord[];
  editions: EditionRecord[];
}

export interface ImportReport {
  addedArticles: number;
  sharedArticles: number;
  addedCities: number;
  addedVisits: number;
  addedMonopolies: number;
  addedEditions: number;
  keptEditions: number;
}

/** 結果画面「今号の追記」に出す、保存が確定した内容だけの要約。 */
export interface ResultAddendum {
  mode: 'local' | 'online';
  /** true = 記録を読み書きできない。対局は完了している。 */
  unavailable: boolean;
  note?: string;
  theme: {
    id: string;
    name: string;
    title: string;
    met: boolean;
    condition: string;
  } | null;
  best: BestUpdate | null;
  newArticles: { eventId: string; title: string }[];
  newCities: { cityId: string; nameJa: string; visit: boolean; monopoly: boolean }[];
  nextGoal: { text: string; tab: 'news' | 'cities' | 'finance' } | null;
}
