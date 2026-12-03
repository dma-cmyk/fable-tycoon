// CPU専用「特別号」3本の静的な定義（やり込み要素 第2段階）。
//
// 仕組みは1つ: この登録表＋初期化関数＋終局評価器だけ。初期位置・現金・手札を差し替え、
// 以後は通常の step()／標準CPU・イベント・決算で進む。価格式・CPUの強さ・通常ルールは変えない。
// ここに無いIDは起動できない。定義を変えて過去の成績と比べられないときは revision を上げる。
//
// 等級の説明文は下の limits から生成する。説明と evaluateScenario の閾値が食い違わないよう、
// 数値は limits だけに置く。

import type { GameData } from '../core/types';
import { ALLOWED_YEARS } from '../core/years';
import { nodeForCity } from '../core/graph';
import { isCardId } from '../core/cards';

export type ScenarioId = 'port-ledger' | 'debt-escape' | 'ai-boom';

export interface ScenarioGradeDef {
  medal: 'bronze' | 'silver' | 'gold' | 'platinum';
  condition: string;
}

export interface ScenarioEvidenceField {
  key: 'cash' | 'netWorth' | 'rank' | 'ownedCount' | 'industryCities';
  label: string;
  format: 'oku' | 'count' | 'rank';
}

export interface ScenarioRosterEntry {
  characterId: string;
  isCpu: boolean;
  cpuLevel?: 1 | 2 | 3;
}

/** 等級の数値。説明文と判定の両方がこの値だけを参照する。 */
export interface ScenarioLimits {
  /** これ未満の現金では銅にも届かない（業種号のみ）。 */
  cashMin?: number;
  bronzeCities?: number;
  silverCities?: number;
  goldCities?: number;
  platinumCities?: number;
  platinumCash?: number;
  goldNetWorth?: number;
  platinumNetWorth?: number;
  silverOwned?: number;
  platinumRank?: number;
}

export interface ScenarioDefinition {
  id: ScenarioId;
  revision: number;
  /** 号の名前（結果・カードの見出し）。 */
  name: string;
  shortName: string;
  years: number;
  /** エンジンへ直接渡す seed。ルーム乱数ではない。 */
  seed: number;
  startCityId: string;
  roster: ScenarioRosterEntry[];
  startingCash: number[];
  startingCards: string[][];
  objectiveLabel: string;
  objectiveBrief: string;
  /** 等級の判定に使う業種。借金地獄は null。 */
  industry: 'shipping' | 'tech' | null;
  limits: ScenarioLimits;
  grades: ScenarioGradeDef[];
  evidenceFields: ScenarioEvidenceField[];
  /** 開始前に見せる初期条件の要約（都市名は data から引く）。 */
  setupNotes: string[];
  caution: string;
}

type ScenarioSeed = Omit<ScenarioDefinition, 'grades'>;

const COMMON_EVIDENCE: ScenarioEvidenceField[] = [
  { key: 'cash', label: '終局の現金', format: 'oku' },
  { key: 'netWorth', label: '総資産', format: 'oku' },
  { key: 'rank', label: '通常の順位', format: 'rank' },
];

/** 開始前の現金は、最初の月替わりニュースの効果で数億増減する。 */
export const START_CASH_NOTE =
  '開始前の現金は、最初の月替わりニュースの効果で数億増減します（全席に同じだけ）。';

const NUMBER = new Intl.NumberFormat('ja-JP');
const oku = (value: number): string => `${NUMBER.format(value)}億`;

export const PORT_LIMITS: ScenarioLimits = {
  cashMin: 0,
  bronzeCities: 1,
  silverCities: 2,
  goldCities: 3,
  platinumCities: 3,
  platinumCash: 300,
};

export const DEBT_LIMITS: ScenarioLimits = {
  cashMin: 0,
  silverOwned: 1,
  goldNetWorth: 100,
  platinumRank: 1,
  platinumCash: 80,
};

export const AI_LIMITS: ScenarioLimits = {
  bronzeCities: 1,
  silverCities: 2,
  goldCities: 3,
  goldNetWorth: 2500,
  platinumCities: 4,
  platinumNetWorth: 3500,
};

function buildGrades(def: ScenarioSeed): ScenarioGradeDef[] {
  const limits = def.limits;
  if (def.industry === 'shipping') {
    return [
      { medal: 'bronze', condition: `終局の現金${oku(limits.cashMin ?? 0)}以上＋物流・海運の物件を${limits.bronzeCities}都市に保有` },
      { medal: 'silver', condition: `物流・海運の物件を${limits.silverCities}都市に保有` },
      { medal: 'gold', condition: `物流・海運の物件を${limits.goldCities}都市に保有` },
      { medal: 'platinum', condition: `金の条件＋終局の現金${oku(limits.platinumCash ?? 0)}以上` },
    ];
  }
  if (def.industry === 'tech') {
    return [
      { medal: 'bronze', condition: `IT・AIの物件を${limits.bronzeCities}都市に保有` },
      { medal: 'silver', condition: `IT・AIの物件を${limits.silverCities}都市に保有` },
      {
        medal: 'gold',
        condition: `${limits.goldCities}都市＋総資産${oku(limits.goldNetWorth ?? 0)}以上`,
      },
      {
        medal: 'platinum',
        condition: `${limits.platinumCities}都市＋総資産${oku(limits.platinumNetWorth ?? 0)}以上`,
      },
    ];
  }
  return [
    { medal: 'bronze', condition: `終局の現金${oku(limits.cashMin ?? 0)}以上` },
    { medal: 'silver', condition: `銅の条件＋物件${limits.silverOwned}件以上` },
    { medal: 'gold', condition: `銀の条件＋総資産${oku(limits.goldNetWorth ?? 0)}以上` },
    {
      medal: 'platinum',
      condition: `金の条件＋通常${limits.platinumRank}位かつ現金${oku(limits.platinumCash ?? 0)}以上`,
    },
  ];
}

const DEFINITIONS: ScenarioSeed[] = [
  {
    id: 'port-ledger',
    revision: 2,
    name: '港湾会計、三月で締切',
    shortName: '港湾会計',
    years: 3,
    seed: 11,
    startCityId: 'amsterdam',
    roster: [
      { characterId: 'sinbad', isCpu: false },
      { characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
      { characterId: 'alice', isCpu: true, cpuLevel: 2 },
    ],
    startingCash: [520, 520, 520],
    startingCards: [['express2'], ['express2'], ['express2']],
    objectiveLabel: '物流・海運の都市を広げ、現金を残して締切を越える',
    objectiveBrief:
      '3席とも520億と急行列車きっぷ1枚でスタート。終局までに物流・海運の物件を持つ都市を増やし、現金0億以上を残す。',
    industry: 'shipping',
    limits: PORT_LIMITS,
    evidenceFields: [
      { key: 'industryCities', label: '物流・海運の都市', format: 'count' },
      ...COMMON_EVIDENCE,
    ],
    setupNotes: ['開始 アムステルダム', '3席とも現金520億', '全員に急行列車きっぷ1枚'],
    caution: '買物できるのは開始駅の隣から。3年かけて港を回る号です。',
  },
  {
    id: 'debt-escape',
    revision: 1,
    name: '借金地獄からの生還',
    shortName: '借金地獄',
    years: 1,
    seed: 1,
    startCityId: 'osaka',
    roster: [
      { characterId: 'momotaro', isCpu: false },
      { characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
      { characterId: 'cinderella', isCpu: true, cpuLevel: 2 },
    ],
    startingCash: [-60, 100, 100],
    startingCards: [['bailout'], [], []],
    objectiveLabel: '1年で借金を返し、物件と順位を取り戻す',
    objectiveBrief:
      '桃太郎は現金−60億と「大きすぎて潰せませんカード」1枚。赤ずきんとシンデレラは現金100億。1年の短期決戦。',
    industry: null,
    limits: DEBT_LIMITS,
    evidenceFields: [
      { key: 'ownedCount', label: '物件', format: 'count' },
      ...COMMON_EVIDENCE,
    ],
    setupNotes: ['開始 大阪', '桃太郎は現金−60億と大きすぎて潰せませんカード1枚', '相手2人は現金100億・手札なし'],
    caution:
      '本号の「地獄」は借金のことです。異世界の地獄からの開始ではありません。まず「大きすぎて潰せませんカード」で借金を他の2人に等分で押し付けられます。',
  },
  {
    id: 'ai-boom',
    revision: 2,
    name: 'AIバブル特別決算',
    shortName: 'AIバブル',
    years: 3,
    seed: 248,
    startCityId: 'tokyo',
    roster: [
      { characterId: 'alice', isCpu: false },
      { characterId: 'sinbad', isCpu: true, cpuLevel: 2 },
      { characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
    ],
    startingCash: [1600, 1600, 1600],
    startingCards: [['express2'], ['express2'], ['express2']],
    objectiveLabel: 'IT・AIの都市に投資し、総資産を積み上げる',
    objectiveBrief:
      '全席1,600億と急行列車きっぷ1枚。IT・AIだけでは銀止まり。金以上は他の物件も広く買い、総資産2,500億／3,500億まで伸ばす必要があります。',
    industry: 'tech',
    limits: AI_LIMITS,
    evidenceFields: [
      { key: 'industryCities', label: 'IT・AIの都市', format: 'count' },
      ...COMMON_EVIDENCE,
    ],
    setupNotes: ['開始 東京', '3席とも現金1,600億', '全員に急行列車きっぷ1枚'],
    caution: '価格や収益のルールは通常どおり。元手と投資目標だけが違う号です。',
  },
];

export const SCENARIOS: readonly ScenarioDefinition[] = DEFINITIONS.map((def) => ({
  ...def,
  grades: buildGrades(def),
}));

const BY_ID = new Map(SCENARIOS.map((scenario) => [scenario.id, scenario]));

export function scenarioById(id: string | null | undefined): ScenarioDefinition | null {
  return id ? (BY_ID.get(id as ScenarioId) ?? null) : null;
}

/** 起動前の静的検証。返った配列が空でなければ、その定義では開始しない。 */
export function scenarioDefinitionIssues(scenario: ScenarioDefinition, data: GameData): string[] {
  const issues: string[] = [];
  if (!(ALLOWED_YEARS as readonly number[]).includes(scenario.years)) issues.push(`years ${scenario.years}`);
  if (!Number.isInteger(scenario.seed) || scenario.seed <= 0) issues.push(`seed ${scenario.seed}`);
  const city = data.cities.find((entry) => entry.id === scenario.startCityId);
  if (!city) issues.push(`start city ${scenario.startCityId}`);
  else if (city.realm !== undefined) issues.push(`start city ${scenario.startCityId} is not on the world board`);
  else if (!nodeForCity(data, city.id)) issues.push(`start city ${scenario.startCityId} has no board node`);
  if (scenario.roster.length < 2 || scenario.roster.length > 4) issues.push('roster size');
  if (scenario.startingCash.length !== scenario.roster.length) issues.push('starting cash length');
  if (scenario.startingCards.length !== scenario.roster.length) issues.push('starting cards length');
  const characters = new Set<string>();
  scenario.roster.forEach((entry, index) => {
    if (!data.characters.some((character) => character.id === entry.characterId)) {
      issues.push(`character ${entry.characterId}`);
    }
    if (characters.has(entry.characterId)) issues.push(`duplicate character ${entry.characterId}`);
    characters.add(entry.characterId);
    if (index === 0 && entry.isCpu) issues.push('first seat must be human');
    if (index > 0 && (!entry.isCpu || entry.cpuLevel !== 2)) issues.push(`CPU seat ${index} must be Lv2`);
  });
  scenario.startingCash.forEach((cash, index) => {
    if (!Number.isFinite(cash)) issues.push(`cash ${index}`);
  });
  scenario.startingCards.forEach((cards, index) => {
    for (const card of cards) if (!isCardId(card)) issues.push(`card ${card} at ${index}`);
  });
  return issues;
}