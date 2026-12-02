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

/**
 * 記録側の版。IndexedDB の DB 版とは独立で、取込JSONの version でもある。
 * 版2（2026-12-02）: 旅券の記念印と特別号の最高等級を加算的に追加。旧DBは消さない。
 */
export const EDITORIAL_DB_NAME = 'fable-tycoon.editorial';
export const EDITORIAL_DB_VERSION = 2;
export const EDITORIAL_BACKUP_FORMAT = 'fable-tycoon.editorial';
export const EDITORIAL_BACKUP_VERSION = 2;

/** 取材（今号の取材）定義の版。条件を変えたら上げる。 */
export const THEME_REVISION = 1;

export const STORE_EDITIONS = 'editions';
export const STORE_CLIPPINGS = 'clippings';
export const STORE_CITIES = 'cities';
/** 同じ通常CPU戦の連続プレイ区間で地上3地域に到着した記念印だけ。 */
export const STORE_JOURNEY_BADGES = 'journeyBadges';
/** CPU専用「特別号」の過去最高の等級と根拠。 */
export const STORE_SCENARIO_RESULTS = 'scenarioResults';

export type Medal = 'none' | 'bronze' | 'silver' | 'gold' | 'platinum';
export const MEDAL_RANK: Record<Medal, number> = {
  none: 0,
  bronze: 1,
  silver: 2,
  gold: 3,
  platinum: 4,
};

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

/** journeyBadges: 同じ通常CPU戦の連続プレイ区間で地上3地域に到着した記念印。 */
export interface JourneyBadgeRecord {
  badgeId: string;
  at: number;
}

/** scenarioResults: 特別号の過去最高の等級と、その根拠になった小さな実数値だけ。 */
export interface ScenarioEvidence {
  [key: string]: number;
}

export interface ScenarioResultRecord {
  scenarioId: string;
  revision: number;
  medal: Exclude<Medal, 'none'>;
  earnedAt: number;
  evidence: ScenarioEvidence;
}

export interface EditorialSnapshot {
  editions: EditionRecord[];
  clippings: ClippingRecord[];
  cities: CityRecord[];
  journeyBadges: JourneyBadgeRecord[];
  scenarioResults: ScenarioResultRecord[];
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
  /** 同じ連続プレイ区間で地上3地域に到着したときだけ付く記念印ID。 */
  journeyBadge?: string;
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
  /** この確定で新しく保存された旅券の記念印（既にあれば null）。 */
  journeyBadgeNew: string | null;
}

/** バックアップJSON（通常セーブとは別ファイル）。版2は旅券印と特別号を運ぶ。 */
export interface EditorialBackup {
  format: typeof EDITORIAL_BACKUP_FORMAT;
  version: 1 | 2;
  exportedAt: string;
  clippings: ClippingRecord[];
  cities: CityRecord[];
  editions: EditionRecord[];
  journeyBadges: JourneyBadgeRecord[];
  scenarioResults: ScenarioResultRecord[];
}

export interface ImportReport {
  addedArticles: number;
  sharedArticles: number;
  addedCities: number;
  addedVisits: number;
  addedMonopolies: number;
  addedEditions: number;
  keptEditions: number;
  addedJourneyBadges: number;
  sharedJourneyBadges: number;
  addedScenarioResults: number;
  keptScenarioResults: number;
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
  /** この局のキャラクターの名鑑の伸び（通常CPU戦だけ）。 */
  mastery: ResultMastery | null;
  /** この局で新しく押した旅券の印。 */
  passport: ResultPassport | null;
  /** 特別号の等級（特別号だけ）。通常の順位とは別に表示する。 */
  scenario: ResultScenario | null;
}

export interface ResultMastery {
  characterId: string;
  name: string;
  points: number;
  level: number;
  gained: number;
  previousLevel: number;
  newMarks: string[];
  voiceUnlocked: boolean;
}

export interface ResultPassport {
  stamps: number;
  total: number;
  newStamps: string[];
  journeyNew: boolean;
}

export interface ResultScenario {
  id: string;
  revision: number;
  name: string;
  medal: Medal;
  /** この挑戦を保存する前の過去最高。未挑戦なら null。 */
  best: Medal | null;
  /** この挑戦が過去最高を上回って保存されたか。 */
  updated: boolean;
  evidence: { label: string; value: string }[];
  next: string | null;
}
