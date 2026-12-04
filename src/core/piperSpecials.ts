// 取り立て屋の号外（特報 8 本）の計画・CPU 判断・表示文。
//
// ここは「状態から決定的に計算できるもの」だけを持つ純粋なモジュール。現金・物件・札を
// 動かす解決は `piper.ts` が行う（既存の takeWealth / 抽選と同じ経路に乗せるため）。
// 乱数は使わない。開いた時点で `eventFlags` に固定した最小の数値を読み、解決時にも
// 同じ金額・枚数・対象になるようにする。

import type { GameData, GameState, PlayerState, StateView } from './types';
import { currentPrice, monopolises, netWorth, ownedProperties, sellPrice, yearScale } from './economy';
import { formatOku } from './formatMoney';
import { nodeForCity } from './graph';
import { effectiveDistance } from './realm';
import { cardCpuValue } from './cardValue';
import {
  PIPER_ARCHIVE_FEE_EVENT_ID,
  PIPER_CITY_LIQUIDATION_STAY_EVENT_ID,
  PIPER_COMPULSORY_HOLIDAY_EVENT_ID,
  PIPER_GALA_PRESS_BUDGET_EVENT_ID,
  PIPER_GIFT_NAMING_RIGHTS_EVENT_ID,
  PIPER_KING_TAX_HEARING_EVENT_ID,
  PIPER_RECEIPT_ASSET_OPTION_EVENT_ID,
  PIPER_SPECIAL_IDS,
  PIPER_WRISTBAND_RETURN_EVENT_ID,
} from './piperLines';

// ---------------------------------------------------------------- eventFlags

/** 開いた時点で固定する最小の数値。解決時に消す。 */
export interface PiperSpecialFlags {
  /** P02: 失う札の枚数（既存の piperDiscardCount() の抽選結果を固定） */
  n?: number;
  /** P01 の返品手数料 / P02 の保管料 / P03 の 0.6D / P04 の 0.75D / P06 の現金案 */
  fee?: number;
  /** P01 の正規代金 */
  cost?: number;
  /** P03 / P04 / P05 / P07 / P08 の要求額（D） */
  amount?: number;
  /** P06 / P08 の物件時価（V） */
  value?: number;
  /** P07 の対象時価合計（T） */
  total?: number;
  /** P07 の対象件数 */
  count?: number;
  /** P06 / P08 の対象物件 */
  property?: string;
  /** P05 の転送先ノード */
  node?: string;
  /** P05 の転送先都市（表示用） */
  city?: string;
  /** P08 の既存抽選で出た割合（％） */
  pct?: number;
}

const FLAG_KEYS: Readonly<Record<keyof PiperSpecialFlags, string>> = {
  n: 'piper_special_n',
  fee: 'piper_special_fee',
  cost: 'piper_special_cost',
  amount: 'piper_special_amount',
  value: 'piper_special_value',
  total: 'piper_special_total',
  count: 'piper_special_count',
  property: 'piper_special_property',
  node: 'piper_special_node',
  city: 'piper_special_city',
  pct: 'piper_special_pct',
};

export function readPiperSpecialFlags(state: StateView): PiperSpecialFlags {
  const flags = state.eventFlags;
  if (!flags) return {};
  const out: PiperSpecialFlags = {};
  for (const [key, flagKey] of Object.entries(FLAG_KEYS) as [keyof PiperSpecialFlags, string][]) {
    const value = flags[flagKey];
    if (key === 'property' || key === 'node' || key === 'city') {
      if (typeof value === 'string') out[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    }
  }
  return out;
}

/** 直前の号外のフラグを消してから、今回の数値を書く。 */
export function writePiperSpecialFlags(state: GameState, flags: PiperSpecialFlags): void {
  clearPiperSpecialFlags(state);
  const target = (state.eventFlags ??= {});
  for (const [key, flagKey] of Object.entries(FLAG_KEYS) as [keyof PiperSpecialFlags, string][]) {
    const value = flags[key];
    if (typeof value === 'number' && Number.isFinite(value)) target[flagKey] = value;
    else if (typeof value === 'string' && value.length > 0) target[flagKey] = value;
  }
}

export function clearPiperSpecialFlags(state: GameState): void {
  const flags = state.eventFlags;
  if (!flags) return;
  for (const flagKey of Object.values(FLAG_KEYS)) delete flags[flagKey];
}

export function isPiperSpecialEventId(eventId: string): boolean {
  return PIPER_SPECIAL_IDS.has(eventId);
}

// ---------------------------------------------------------------- plans

export interface PiperWristbandPlan {
  cost: number;
  fee: number;
}

/** P01: ブラックのガラクタ商法。急行券1枚で返品手数料に下げられる。 */
export function piperWristbandPlan(player: PlayerState, level: 1 | 2, scale: number): PiperWristbandPlan | null {
  if (level !== 2) return null;
  if (!player.cards.includes('express2')) return null;
  const cost = 20 * scale;
  const fee = 5 * scale;
  if (!(cost > 0) || !(fee > 0) || player.cash < fee) return null;
  return { cost, fee };
}

export interface PiperArchivePlan {
  count: number;
  fee: number;
}

/** P02: 既存の破棄枚数抽選の結果 `rolled` を固定して使う。 */
export function piperArchivePlan(
  data: GameData,
  state: StateView,
  player: PlayerState,
  scale: number,
  rolled: number,
): PiperArchivePlan | null {
  const count = Math.min(rolled, player.cards.length);
  if (count <= 0) return null;
  const worth = Math.max(0, netWorth(data, state, player.id));
  const fee = Math.min(12 * yearScale(state), worth * 0.025) * scale;
  if (!(fee > 0) || player.cash < fee) return null;
  return { count, fee };
}

export interface PiperGalaPlan {
  amount: number;
}

/** P03: キングの慈善ガラ。既存の寄付額 D を金の卵で一部代納できる。 */
export function piperGalaPlan(
  player: PlayerState,
  scale: number,
  cap: number,
): PiperGalaPlan | null {
  if (!player.cards.includes('golden_egg')) return null;
  const amount = Math.min(Math.max(0, player.cash) * 0.5, cap) * scale;
  if (!(amount > 0)) return null;
  return { amount };
}

export interface PiperKingTaxPlan {
  amount: number;
}

/** P04: キングの王税。D が小さすぎる・現金が足りない場合は既存処理。 */
export function piperKingTaxPlan(
  data: GameData,
  state: StateView,
  player: PlayerState,
  scale: number,
  cap: number,
): PiperKingTaxPlan | null {
  const total = ownedProperties(data, state, player.id).reduce(
    (sum, ref) => sum + Math.max(0, currentPrice(data, state, ref.property.id)),
    0,
  );
  const amount = Math.min(total * 0.1, cap) * scale;
  if (!(amount > 0)) return null;
  if (amount < 10 * yearScale(state)) return null;
  if (player.cash < amount * 0.75) return null;
  return { amount };
}

export interface PiperHolidayPlan {
  amount: number;
  node: string;
  city: string;
}

/** P05: キングの強制バカンス。既存と同じ最遠都市を決定的に選ぶ。 */
export function piperHolidayPlan(
  data: GameData,
  state: StateView,
  player: PlayerState,
  scale: number,
  cap: number,
): PiperHolidayPlan | null {
  const cityId = piperFarthestCityId(data, player.nodeId);
  if (!cityId) return null;
  const node = nodeForCity(data, cityId);
  if (!node || node === player.nodeId) return null;
  const amount = Math.min(Math.max(0, netWorth(data, state, player.id)) * 0.05, cap) * scale;
  return { amount, node, city: cityId };
}

export interface PiperNamingPlan {
  property: string;
  value: number;
  fee: number;
  city: string;
}

/** P06: 気まぐれな善行の物件。`propertyId` は既存の runGift が選んだもの。 */
export function piperNamingPlan(
  data: GameData,
  state: StateView,
  player: PlayerState,
  propertyId: string,
  giftCapValue: number,
): PiperNamingPlan | null {
  if (player.cash < 0) return null;
  let cityId: string | null = null;
  let value = 0;
  for (const city of data.cities) {
    for (const property of city.properties) {
      if (property.id !== propertyId) continue;
      cityId = city.id;
      value = Math.max(0, currentPrice(data, state, property.id));
    }
  }
  if (!cityId || !(value > 0)) return null;
  const worth = Math.max(0, netWorth(data, state, player.id));
  const fee = Math.min(value, giftCapValue, 10 + worth * 0.02);
  if (!(fee > 0)) return null;
  return { property: propertyId, value, fee, city: cityId };
}

export interface PiperFireSalePlan {
  city: string;
  propertyIds: string[];
  total: number;
  amount: number;
}

/** P07: キングの街の緊急買い上げ。既存の対象都市・安い順の半分を使う。 */
export function piperFireSalePlan(
  data: GameData,
  state: StateView,
  player: PlayerState,
  scale: number,
  cap: number,
): PiperFireSalePlan | null {
  const targets = piperCityTargets(data, state, player.id);
  if (!targets) return null;
  const take = Math.max(1, Math.ceil(targets.items.length / 2));
  const items = targets.items.slice(0, take);
  if (items.length < 2) return null;
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const amount = Math.min(total * 0.8, cap) * scale;
  if (!(amount > 0) || player.cash < amount) return null;
  return {
    city: targets.city,
    propertyIds: items.map((item) => item.id),
    total,
    amount,
  };
}

export interface PiperReceiptPlan {
  pct: number;
  amount: number;
  property: string;
  value: number;
}

/** P08: 通常／ブラックの現金取り立て。独占中の都市は換金対象にしない。 */
export function piperReceiptPlan(
  data: GameData,
  state: StateView,
  player: PlayerState,
  level: 1 | 2,
  scale: number,
  pct: number,
): PiperReceiptPlan | null {
  const worth = Math.max(0, netWorth(data, state, player.id));
  const amount = worth * (pct / 100) * (level === 2 ? 2 : 1) * scale;
  if (!(amount > 0) || player.cash < amount) return null;
  const candidates = ownedProperties(data, state, player.id)
    .filter((ref) => !monopolises(data, state, player.id, ref.cityId))
    .map((ref) => ({
      id: ref.property.id,
      value: Math.max(0, currentPrice(data, state, ref.property.id)),
    }))
    .filter((candidate) => candidate.value >= amount * 0.25 && candidate.value <= amount)
    .sort((a, b) => (a.value !== b.value ? a.value - b.value : a.id.localeCompare(b.id)));
  const chosen = candidates[0];
  if (!chosen) return null;
  return { pct, amount, property: chosen.id, value: chosen.value };
}

// ---------------------------------------------------------------- purchases

/** 都市ごとの「緊急買い上げ」対象。既存 applyDisaster と同じ並び。 */
export interface PiperCityTargets {
  city: string;
  /** 安い順、同額は物件 id 順。 */
  items: { id: string; value: number }[];
}

export function piperCityTargets(
  data: GameData,
  state: StateView,
  playerId: number,
): PiperCityTargets | null {
  const byCity = new Map<string, { id: string; value: number }[]>();
  for (const ref of ownedProperties(data, state, playerId)) {
    const list = byCity.get(ref.cityId) ?? [];
    list.push({ id: ref.property.id, value: Math.max(0, currentPrice(data, state, ref.property.id)) });
    byCity.set(ref.cityId, list);
  }
  if (byCity.size === 0) return null;
  let targetCity = '';
  let bestCount = -1;
  let bestValue = -1;
  for (const [cityId, list] of [...byCity].sort((a, b) => a[0].localeCompare(b[0]))) {
    const value = list.reduce((sum, item) => sum + item.value, 0);
    if (list.length > bestCount || (list.length === bestCount && value > bestValue)) {
      targetCity = cityId;
      bestCount = list.length;
      bestValue = value;
    }
  }
  const items = (byCity.get(targetCity) ?? []).slice().sort(
    (a, b) => (a.value !== b.value ? a.value - b.value : a.id.localeCompare(b.id)),
  );
  return { city: targetCity, items };
}

/** 現在地から最短歩数が最大の地上都市。タイブレークは cityId 昇順で決定的。 */
export function piperFarthestCityId(data: GameData, fromNodeId: string): string | null {
  let bestId: string | null = null;
  let best = -1;
  for (const city of data.cities) {
    if (city.realm !== undefined) continue;
    const node = nodeForCity(data, city.id);
    if (!node) continue;
    const d = effectiveDistance(data, fromNodeId, node);
    if (!Number.isFinite(d)) continue;
    if (d > best || (d === best && bestId !== null && city.id < bestId)) {
      best = d;
      bestId = city.id;
    }
  }
  return bestId;
}

// ---------------------------------------------------------------- CPU

/**
 * 号外を引いた CPU（および人間席の時間切れ自動操作）が選ぶ index。
 * すべて開いた時点の eventFlags と公開状態だけで決まる。
 */
export function piperSpecialCpuChoice(
  data: GameData,
  state: StateView,
  player: PlayerState,
  eventId: string,
): number {
  const flags = readPiperSpecialFlags(state);
  const worth = Math.max(0, netWorth(data, state, player.id));
  const scale = yearScale(state);
  switch (eventId) {
    case PIPER_WRISTBAND_RETURN_EVENT_ID: {
      const cost = flags.cost ?? 0;
      const fee = flags.fee ?? 0;
      return player.cash - cost < 0 || cost - fee >= worth * 0.05 ? 1 : 0;
    }
    case PIPER_ARCHIVE_FEE_EVENT_ID: {
      const n = flags.n ?? 0;
      if (n >= 2) return 1;
      if (n === 1 && player.cards.length > 0 && player.cards.every((cardId) => cardCpuValue(cardId) >= 45)) {
        return 1;
      }
      return 0;
    }
    case PIPER_GALA_PRESS_BUDGET_EVENT_ID: {
      const amount = flags.amount ?? 0;
      return amount * 0.4 >= 25 * scale ? 1 : 0;
    }
    case PIPER_KING_TAX_HEARING_EVENT_ID: {
      const amount = flags.amount ?? 0;
      return player.cash < amount ? 1 : 0;
    }
    case PIPER_COMPULSORY_HOLIDAY_EVENT_ID: {
      const toNode = flags.node;
      const destNode = nodeForCity(data, state.destination);
      if (!toNode || !destNode) return 0;
      const from = effectiveDistance(data, player.nodeId, destNode);
      const to = effectiveDistance(data, toNode, destNode);
      const fromFinite = Number.isFinite(from);
      const toFinite = Number.isFinite(to);
      if (fromFinite && !toFinite) return 1;
      if (!fromFinite) return 0;
      return to - from >= 8 ? 1 : 0;
    }
    case PIPER_GIFT_NAMING_RIGHTS_EVENT_ID: {
      const propertyId = flags.property;
      const value = flags.value ?? 0;
      const fee = flags.fee ?? 0;
      if (propertyId && completesMonopoly(data, state, player.id, propertyId)) return 0;
      if (fee < value * 0.5) return 0;
      return player.cash < 20 * scale ? 1 : 0;
    }
    case PIPER_CITY_LIQUIDATION_STAY_EVENT_ID: {
      const amount = flags.amount ?? 0;
      const targets = piperCityTargets(data, state, player.id);
      const ownsTargetCity = targets
        ? monopolises(data, state, player.id, targets.city)
        : false;
      return ownsTargetCity || player.cash - amount >= 30 * scale ? 1 : 0;
    }
    case PIPER_RECEIPT_ASSET_OPTION_EVENT_ID: {
      const amount = flags.amount ?? 0;
      const value = flags.value ?? 0;
      const proceeds = value * 0.7;
      return player.cash - amount < 15 * scale && player.cash + proceeds - amount >= 15 * scale
        ? 1
        : 0;
    }
    default:
      return 0;
  }
}

/** 取得したら独占が完成する物件か（runGift の markMonopoly と同じ判定を、状態を変えずに）。 */
export function completesMonopoly(
  data: GameData,
  state: StateView,
  playerId: number,
  propertyId: string,
): boolean {
  for (const city of data.cities) {
    if (!city.properties.some((property) => property.id === propertyId)) continue;
    return city.properties.every(
      (property) => property.id === propertyId || state.owner[property.id] === playerId,
    );
  }
  return false;
}

// ---------------------------------------------------------------- display

function propertyName(data: GameData, propertyId: string): string {
  for (const city of data.cities) {
    for (const property of city.properties) {
      if (property.id === propertyId) return property.name;
    }
  }
  return propertyId;
}

function cityName(data: GameData, cityId: string): string {
  return data.cities.find((city) => city.id === cityId)?.nameJa ?? cityId;
}

/**
 * 実額に端数があるときだけ「約」を付ける。表示は整数の億へ丸めるので、約が無いと
 * 「62億円」と端数つきの決済額（61.5）が食い違って見える。
 */
function okuApprox(n: number): string {
  return Math.abs(n - Math.round(n)) < 1e-9 ? formatOku(n) : `約${formatOku(n)}`;
}

/**
 * 選択肢の詳細文（開いた時点の実額）。EventPanel が event.id で引き、押す前に
 * 「いくら払うか・何を失うか・手番が終わるか」を出す。フラグが無ければ null（静的な文）。
 */
export function piperSpecialChoiceDetails(
  data: GameData,
  eventId: string,
  state: StateView,
): readonly [string, string] | null {
  const flags = readPiperSpecialFlags(state);
  const oku = okuApprox;
  switch (eventId) {
    case PIPER_WRISTBAND_RETURN_EVENT_ID: {
      if (flags.cost === undefined || flags.fee === undefined) return null;
      return [
        `現金 ${oku(flags.cost)} を払って、そのまま引き取る。足りなければ借金になり、物件を売って工面する。この手番は続く。`,
        `「急行ゴブリン便」を1枚と現金 ${oku(flags.fee)} を渡して返品する。残りの札とこの手番はそのまま。`,
      ];
    }
    case PIPER_ARCHIVE_FEE_EVENT_ID: {
      if (flags.n === undefined || flags.fee === undefined) return null;
      return [
        `手札から無作為に ${flags.n} 枚を失う（戻らない）。この手番は続く。`,
        `現金 ${oku(flags.fee)} を払って、手札 ${flags.n} 枚を守る。この手番は続く。`,
      ];
    }
    case PIPER_GALA_PRESS_BUDGET_EVENT_ID: {
      if (flags.amount === undefined) return null;
      return [
        `現金 ${oku(flags.amount)} を寄付として払う。この手番は続く。`,
        `現金 ${oku(flags.amount * 0.6)} と「金の卵」1枚を差し出す。卵の効果は起きない。この手番は続く。`,
      ];
    }
    case PIPER_KING_TAX_HEARING_EVENT_ID: {
      if (flags.amount === undefined) return null;
      return [
        `王税 ${oku(flags.amount)} を払って出発する。現金が足りなければ物件が安く売られる。この手番は続く。`,
        `現金 ${oku(flags.amount * 0.75)} を払い、物件を売らずにこの手番を終える。`,
      ];
    }
    case PIPER_COMPULSORY_HOLIDAY_EVENT_ID: {
      if (flags.amount === undefined) return null;
      const city = flags.city ? cityName(data, flags.city) : '最遠の街';
      return [
        `${city}へ飛ばされ、現金 ${oku(flags.amount)} を取られる。そのまま手番を続ける。`,
        `移動せず現金 ${oku(flags.amount)} を払い、この手番を終える。`,
      ];
    }
    case PIPER_GIFT_NAMING_RIGHTS_EVENT_ID: {
      if (flags.property === undefined || flags.value === undefined || flags.fee === undefined) return null;
      return [
        `「${propertyName(data, flags.property)}」を看板付きで受け取る（時価 ${oku(flags.value)}）。独占が完成すれば成立。この手番は続く。`,
        `店は受け取らず、現金 ${oku(flags.fee)} を受け取る。独占は成立しない。この手番は続く。`,
      ];
    }
    case PIPER_CITY_LIQUIDATION_STAY_EVENT_ID: {
      if (
        flags.amount === undefined ||
        flags.count === undefined ||
        flags.total === undefined
      ) {
        return null;
      }
      return [
        `対象 ${flags.count} 件（時価合計 ${oku(flags.total)}）を二束三文で処分する。手取り ${oku(flags.total * 0.2)} は手元現金に残り、純資産は ${oku(flags.amount)} 減る。この手番は続く。`,
        `現金 ${oku(flags.amount)} を払って対象 ${flags.count} 件を守る。独占も維持。この手番は続く。`,
      ];
    }
    case PIPER_RECEIPT_ASSET_OPTION_EVENT_ID: {
      if (flags.property === undefined || flags.amount === undefined || flags.value === undefined) {
        return null;
      }
      const proceeds = Math.max(0, sellPrice(data, state, flags.property));
      return [
        `現金 ${oku(flags.amount)} を払う。物件は残る。この手番は続く。`,
        `「${propertyName(data, flags.property)}」を ${oku(proceeds)} で換金して ${oku(flags.amount)} を払う。手元現金は ${oku(proceeds)} 多く残り、純資産は ${oku(flags.value - proceeds)} 余計に減る。`,
      ];
    }
    default:
      return null;
  }
}

/** 開幕の口上（toast）。結果の文とは別の、要求額を並べた文。 */
export function piperSpecialOfferText(
  data: GameData,
  eventId: string,
  state: StateView,
): string {
  const flags = readPiperSpecialFlags(state);
  const oku = okuApprox;
  switch (eventId) {
    case PIPER_WRISTBAND_RETURN_EVENT_ID:
      return `取り立て屋の要求：現金 ${oku(flags.cost ?? 0)}、または「急行ゴブリン便」1枚と ${oku(flags.fee ?? 0)}。`;
    case PIPER_ARCHIVE_FEE_EVENT_ID:
      return `取り立て屋の要求：保管料 ${oku(flags.fee ?? 0)}、または手札 ${flags.n ?? 0} 枚。`;
    case PIPER_GALA_PRESS_BUDGET_EVENT_ID:
      return `王室の要求：寄付 ${oku(flags.amount ?? 0)}、または「金の卵」1枚と ${oku((flags.amount ?? 0) * 0.6)}。`;
    case PIPER_KING_TAX_HEARING_EVENT_ID:
      return `王税 ${oku(flags.amount ?? 0)}。減免を選ぶなら ${oku((flags.amount ?? 0) * 0.75)} と、この手番。`;
    case PIPER_COMPULSORY_HOLIDAY_EVENT_ID:
      return `保養費 ${oku(flags.amount ?? 0)}。${flags.city ? cityName(data, flags.city) : '最遠の街'}行きの便に乗るか、この手番を差し出すか。`;
    case PIPER_GIFT_NAMING_RIGHTS_EVENT_ID:
      return `寄贈の条件：「${flags.property ? propertyName(data, flags.property) : '空き店舗'}」（時価 ${oku(flags.value ?? 0)}）に看板、または現金 ${oku(flags.fee ?? 0)}。`;
    case PIPER_CITY_LIQUIDATION_STAY_EVENT_ID:
      return `買い上げの要求：対象 ${flags.count ?? 0} 件（時価 ${oku(flags.total ?? 0)}）、または現金 ${oku(flags.amount ?? 0)}。`;
    case PIPER_RECEIPT_ASSET_OPTION_EVENT_ID:
      return `請求額 ${oku(flags.amount ?? 0)}。現金か、「${flags.property ? propertyName(data, flags.property) : '一店'}」の換金か。`;
    default:
      return '';
  }
}
