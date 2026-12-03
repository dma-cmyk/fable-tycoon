// 「おまかせ売却」の売却案（計画書 175b §2）。
//
// `StateView` だけを読む純粋関数。相談役の性能・乱数・現金補助はなく、金額は economy の
// `sellPrice()` / `propertyAnnualIncome()` をそのまま使う。送るのは既存の `{t:'sell'}` を
// 1 件ずつで、ここでは状態を書き換えない。
//
// 優先順位（ユーザー決定 2026-12-02 §9）:
//   1. 独占を守れるなら守る（独占都市には手を付けない）
//   2. 崩すなら失う独占都市の数が最小
//   3. その候補地の中で売る件数が最小、次に残る年間収益が大きい
//   4. 同率は「余分な現金化が少ない」→ 物件ID列の昇順

import type { Character, Fx, GameData, StateView } from './types';
import {
  monopolises,
  ownedProperties,
  propertyAnnualIncome,
  sellPrice,
} from './economy';
import sellAdviceData from '../data/sellAdvice.json';

export type SellReason = 'protect_monopoly' | 'break_monopoly' | 'normal' | 'short';

export const SELL_REASON_LABEL: Record<SellReason, string> = {
  protect_monopoly: '独占を守る',
  break_monopoly: '独占を手放す',
  normal: '通常の売却案',
  short: '全件でも足りない',
};

/**
 * 4 分類の中の細かい場面。相談役の台詞はこの単位で書き分ける（報告 177b）。
 * 確認の表に出る事実（支払い後の現金・独占の去就・失う年間収益・残る借金）だけで
 * どの案にも嘘にならない言い方をするため、件数や都市の数ではなくこの場面で分ける。
 */
export type SellAdviceSituation =
  | 'ample'
  | 'one'
  | 'many'
  | 'one_city'
  | 'many_cities'
  | 'near'
  | 'far';

/** 分類ごとに使う場面。台本はこのキーをすべて持つ（検証・声の収集と共有）。 */
export const SELL_ADVICE_SITUATIONS: Record<SellReason, readonly SellAdviceSituation[]> = {
  protect_monopoly: ['ample', 'one', 'many'],
  break_monopoly: ['ample', 'one_city', 'many_cities'],
  normal: ['ample', 'one', 'many'],
  short: ['near', 'far'],
};

/** 場面を決めるのに読む計画の一部。売却案の本体からも、試験の合成計画からも渡せる。 */
export interface SellAdvicePlanView {
  reason: SellReason;
  /** 足りない額（= 支払い前に必要な現金）。 */
  need: number;
  /** 売った後の現金。負なら shortfallAfter が残債になる。 */
  cashAfter: number;
  /** 支払っても残る借金。 */
  shortfallAfter: number;
  items: readonly unknown[];
  lostMonopolies: readonly unknown[];
}

/**
 * その案の場面。上から順に最初に当てはまるものを返す。
 *   - short: 残債が不足額の半分以下なら near、それ以外は far。
 *   - break_monopoly: 払っても不足額以上残るなら ample、手放す街が 1 つなら one_city、
 *     2 つ以上なら many_cities。
 *   - protect_monopoly / normal: 同じく ample、売るのが 1 件なら one、2 件以上なら many。
 */
export function sellAdviceSituation(plan: SellAdvicePlanView): SellAdviceSituation {
  if (plan.reason === 'short') {
    return plan.shortfallAfter <= plan.need / 2 ? 'near' : 'far';
  }
  if (plan.cashAfter >= plan.need) return 'ample';
  if (plan.reason === 'break_monopoly') {
    return plan.lostMonopolies.length === 1 ? 'one_city' : 'many_cities';
  }
  return plan.items.length === 1 ? 'one' : 'many';
}

export interface SellPlanItem {
  propertyId: string;
  cityId: string;
  cityName: string;
  propertyName: string;
  /** sellPrice() の実額（丸めない）。送信順の現金加算に使う。 */
  amount: number;
  /** この 1 件を売った直後の現金（送信順で試算）。 */
  cashAfter: number;
}

export interface LostMonopoly {
  cityId: string;
  cityName: string;
  /** 独占を崩すことで失う「上乗せ収益」（残る物件の年間収益の半分の合計）。 */
  bonusLost: number;
}

export interface SellPlan {
  playerId: number;
  cashBefore: number;
  need: number;
  items: SellPlanItem[];
  totalAmount: number;
  /** 送信順に加算した最終現金（丸めない）。 */
  cashAfter: number;
  /** 支払っても残る借金。0 以上なら完済。 */
  shortfallAfter: number;
  reason: SellReason;
  /** 売った物件の年間収益＋残る独占物件の上乗せ分を失う合計。 */
  annualIncomeLost: number;
  /** 売却で崩れる（または一部を手放す）独占都市。 */
  lostMonopolies: LostMonopoly[];
}

interface Candidate {
  propertyId: string;
  cityId: string;
  cityName: string;
  propertyName: string;
  amount: number;
  /** この物件が属する独占都市（独占でなければ null）。 */
  monopolyCityId: string | null;
}

interface CityCandidate {
  cityId: string;
  cityName: string;
  /** その都市の全物件の売却額（高い順）。 */
  values: number[];
  totalAmount: number;
  bonusLost: number;
  bestValue: number;
}

/** 都市の組を全列挙する上限。これを超える局面は貪欲＋複数候補で近似する。 */
const MAX_EXACT_CITY_SETS = 15_000;

/** 送った売却 1 件の期待値。状態更新がこれと食い違えば、代行など別の売却があったと判断する。 */
export interface PendingSaleExpectation {
  playerId: number;
  propertyId: string;
  expectedCashAfter: number;
}

/**
 * 自分の送信によらない更新（時間切れ代行など）で、確認済みの売却列を捨てるべきか。
 * 直前に送った物件がまだ自分のもの、現金が期待と違う、別の sell が混ざっている、
 * のいずれかなら true。
 */
export function saleUpdateDiverged(
  expectation: PendingSaleExpectation,
  state: Pick<StateView, 'owner' | 'players'>,
  fx: readonly Fx[],
): boolean {
  if (state.owner[expectation.propertyId] === expectation.playerId) return true;
  const player = state.players[expectation.playerId];
  if (!player) return true;
  const tolerance = 1e-9 * Math.max(1, Math.abs(expectation.expectedCashAfter));
  if (Math.abs(player.cash - expectation.expectedCashAfter) > tolerance) return true;
  return fx.some((entry) => entry.t === 'sell' && entry.propertyId !== expectation.propertyId);
}

/** 相談役の台本。表示文と音声キーを同じ 1 か所から出す。 */
export interface SellAdviceLines {
  protect_monopoly: { ample: string; one: string; many: string };
  break_monopoly: { ample: string; one_city: string; many_cities: string };
  normal: { ample: string; one: string; many: string };
  short: { near: string; far: string };
}

interface SellAdviceData {
  pairs: Record<string, string>;
  lines: Record<string, SellAdviceLines>;
}

// 並行作業（SellLinesB）が終わるまでは旧 4 行の相談役が混じるので、JSON の推論型とは
// 一度 unknown を挟んで合わせる。全員が場面別になったら `as SellAdviceData` でよい。
const ADVICE = sellAdviceData as unknown as SellAdviceData;

/** そのキャラクターの相談役 ID（未配役は null）。 */
export function sellAdvisorIdFor(characterId: string | undefined): string | null {
  if (!characterId) return null;
  const advisorId = ADVICE.pairs[characterId];
  return advisorId && ADVICE.lines[advisorId] ? advisorId : null;
}

/** 相談役の一言。売却案の分類と場面に合う 1 行を返す（未収録なら null）。 */
export function sellAdviceLine(
  advisorId: string | null | undefined,
  plan: SellAdvicePlanView,
): string | null {
  if (!advisorId) return null;
  const set = ADVICE.lines[advisorId];
  if (!set) return null;
  const situation = sellAdviceSituation(plan);
  const group = set[plan.reason] as Partial<Record<SellAdviceSituation, string>> | undefined;
  return group?.[situation] ?? null;
}

/** 既に相談相手がいるキャラクターの人数。未配役のお知らせに使う。 */
export function implementedSellAdvisorCount(): number {
  return Object.keys(ADVICE.pairs).length;
}

export function sellAdvisorCharacter(
  data: Pick<GameData, 'characters'>,
  characterId: string | undefined,
): Character | null {
  const advisorId = sellAdvisorIdFor(characterId);
  if (!advisorId) return null;
  return data.characters.find((character) => character.id === advisorId) ?? null;
}

/**
 * 売却案を組み立てる。`need` は丸めず、送信順の逐次加算で「払えるか」を判定する。
 * 相談前の状態を読むだけで、state は変更しない。
 */
export function buildSellPlan(data: GameData, state: StateView, playerId: number): SellPlan {
  const player = state.players[playerId];
  const cashBefore = player?.cash ?? 0;
  const need = Math.max(0, -cashBefore);
  const owned = ownedProperties(data, state, playerId);

  if (!player || need <= 0 || owned.length === 0) {
    return emptyPlan(playerId, cashBefore, need);
  }

  const cityById = new Map(data.cities.map((city) => [city.id, city]));
  const monopolyCityIds = new Set(
    data.cities
      .filter((city) => city.properties.length > 0 && monopolises(data, state, playerId, city.id))
      .map((city) => city.id),
  );

  const candidates: Candidate[] = owned.map((ref) => ({
    propertyId: ref.property.id,
    cityId: ref.cityId,
    cityName: ref.city.nameJa,
    propertyName: ref.property.name,
    amount: sellPrice(data, state, ref.property.id),
    monopolyCityId: monopolyCityIds.has(ref.cityId) ? ref.cityId : null,
  }));
  const byId = new Map(candidates.map((candidate) => [candidate.propertyId, candidate]));

  const allSorted = sortCandidates(candidates);
  const allCash = cashAfter(cashBefore, allSorted.map((candidate) => candidate.amount));
  if (allCash < 0) {
    // 全件でも足りない: 全物件を候補にし、理由は不足を最優先。
    return makePlan({
      data,
      state,
      playerId,
      cashBefore,
      need,
      selected: allSorted,
      reason: 'short',
      byId,
      monopolyCityIds,
    });
  }

  const outsideMonopoly = candidates.filter((candidate) => candidate.monopolyCityId === null);
  const outsideCash = cashAfter(cashBefore, sortCandidates(outsideMonopoly).map((candidate) => candidate.amount));

  if (outsideCash >= 0) {
    // 独占外だけで足りる。独占都市には手を付けない。
    const selected = ensureCovered(
      cashBefore,
      chooseProperties(data, state, playerId, cashBefore, outsideMonopoly, monopolyCityIds),
      allSorted,
    );
    return makePlan({
      data,
      state,
      playerId,
      cashBefore,
      need,
      selected,
      reason: monopolyCityIds.size > 0 ? 'protect_monopoly' : 'normal',
      byId,
      monopolyCityIds,
    });
  }

  // 独占を崩すしかない。非独占分を先に引き、残額を満たす最小の都市数を選ぶ。
  const remaining = -(cashAfter(cashBefore, sortCandidates(outsideMonopoly).map((candidate) => candidate.amount)));
  const cityCandidates: CityCandidate[] = [];
  for (const cityId of monopolyCityIds) {
    const city = cityById.get(cityId);
    if (!city) continue;
    const refs = owned.filter((ref) => ref.cityId === cityId);
    if (refs.length === 0) continue;
    const values = refs
      .map((ref) => sellPrice(data, state, ref.property.id))
      .sort((a, b) => b - a);
    const totalAmount = values.reduce((sum, value) => sum + value, 0);
    // 独占の上乗せ収益 = 現在の年間収益（2 倍込み）の半分。
    const bonusLost =
      refs.reduce(
        (sum, ref) => sum + propertyAnnualIncome(data, state, playerId, ref.property, cityId),
        0,
      ) / 2;
    cityCandidates.push({
      cityId,
      cityName: city.nameJa,
      values,
      totalAmount,
      bonusLost,
      bestValue: values[0] ?? 0,
    });
  }

  const outsideValues = sortCandidates(outsideMonopoly).map((candidate) => candidate.amount);
  const selectedCities = chooseMonopolyCitySet(
    cityCandidates,
    cashBefore,
    outsideValues,
    remaining,
  );
  const selectedCityIds = new Set(selectedCities.map((city) => city.cityId));
  const pools = candidates.filter(
    (candidate) =>
      candidate.monopolyCityId === null || selectedCityIds.has(candidate.monopolyCityId),
  );
  const selected = ensureCovered(
    cashBefore,
    chooseProperties(data, state, playerId, cashBefore, pools, monopolyCityIds),
    sortCandidates(pools),
  );

  return makePlan({
    data,
    state,
    playerId,
    cashBefore,
    need,
    selected,
    reason: monopolyCityIds.size > 0 ? 'break_monopoly' : 'normal',
    byId,
    monopolyCityIds,
  });
}

/**
 * 送信順の逐次加算で 1 円でも足りない案を「完済」と見せないための最後の砦。
 * 端数が境界に当たった場合だけ、全物件のうち高額な順から 1 件ずつ足す（通常は何もしない）。
 */
function ensureCovered(
  cashBefore: number,
  selected: readonly Candidate[],
  fallback: readonly Candidate[],
): Candidate[] {
  const covered = (items: readonly Candidate[]): boolean =>
    cashAfter(cashBefore, sortCandidates(items).map((candidate) => candidate.amount)) >= 0;
  if (covered(selected)) return [...selected];
  const chosen = [...selected];
  const ids = new Set(chosen.map((candidate) => candidate.propertyId));
  for (const candidate of sortCandidates(fallback)) {
    if (ids.has(candidate.propertyId)) continue;
    chosen.push(candidate);
    ids.add(candidate.propertyId);
    if (covered(chosen)) return chosen;
  }
  return [...fallback];
}

function emptyPlan(playerId: number, cashBefore: number, need: number): SellPlan {
  return {
    playerId,
    cashBefore,
    need,
    items: [],
    totalAmount: 0,
    cashAfter: cashBefore,
    shortfallAfter: Math.max(0, -cashBefore),
    reason: 'normal',
    annualIncomeLost: 0,
    lostMonopolies: [],
  };
}

function cashAfter(cashBefore: number, amounts: readonly number[]): number {
  let cash = cashBefore;
  for (const amount of amounts) cash += amount;
  return cash;
}

function sortCandidates<T extends { amount: number; propertyId: string }>(candidates: readonly T[]): T[] {
  return [...candidates].sort(
    (a, b) => b.amount - a.amount || a.propertyId.localeCompare(b.propertyId),
  );
}

/**
 * 独占都市の最小数 k を求める。額の大きい都市から足して、残額を初めて満たす数。
 */
function minimalCityCount(cities: readonly CityCandidate[], remaining: number): number {
  const byValue = [...cities].sort(
    (a, b) => b.totalAmount - a.totalAmount || a.cityId.localeCompare(b.cityId),
  );
  let k = 0;
  let sum = 0;
  for (const city of byValue) {
    if (sum >= remaining) break;
    sum += city.totalAmount;
    k += 1;
  }
  return k;
}

/**
 * 独占を崩す都市の組を選ぶ。
 * まず崩す都市数 k を最小にし、その中で「売る件数」が最小になる組を選び、
 * 同数なら失う独占上乗せ収益の小さい組を選ぶ（計画書 §2 の 2.〜3.）。
 *
 * 都市数が少ない局面では k 個の全組合せを列挙して件数を実測する。組合せが
 * `MAX_EXACT_CITY_SETS` を超える大きな局面だけ、高額順・貪欲前進・局所交換などの
 * 複数候補を比較する（件数は各候補で同じ逐次加算の実測）。
 */
function chooseMonopolyCitySet(
  cities: readonly CityCandidate[],
  cashBefore: number,
  outsideValues: readonly number[],
  remaining: number,
): CityCandidate[] {
  if (cities.length === 0) return [];
  const k = minimalCityCount(cities, remaining);
  if (k <= 0) return [];
  const combinations = combinationCount(cities.length, k);
  if (combinations <= MAX_EXACT_CITY_SETS) {
    return enumerateCitySets(cities, k, cashBefore, outsideValues);
  }
  return heuristicCitySet(cities, k, cashBefore, outsideValues);
}

function combinationCount(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  const r = Math.min(k, n - k);
  let count = 1;
  for (let i = 1; i <= r; i += 1) {
    count = (count * (n - r + i)) / i;
    if (count > MAX_EXACT_CITY_SETS) return MAX_EXACT_CITY_SETS + 1;
  }
  return Math.floor(count);
}

interface CitySetKey {
  count: number;
  bonus: number;
  ids: string[];
}

function citySetKey(
  cities: readonly CityCandidate[],
  cashBefore: number,
  outsideValues: readonly number[],
): CitySetKey {
  return {
    count: minCountForCitySet(cities, cashBefore, outsideValues),
    bonus: cities.reduce((sum, city) => sum + city.bonusLost, 0),
    ids: cities.map((city) => city.cityId).sort(),
  };
}

function compareCitySetKey(a: CitySetKey, b: CitySetKey): number {
  if (a.count !== b.count) return a.count - b.count;
  if (differs(a.bonus, b.bonus)) return a.bonus < b.bonus ? -1 : 1;
  const length = Math.min(a.ids.length, b.ids.length);
  for (let index = 0; index < length; index += 1) {
    const cmp = a.ids[index].localeCompare(b.ids[index]);
    if (cmp !== 0) return cmp;
  }
  return a.ids.length - b.ids.length;
}

/**
 * その都市の組だけで（独占外と合わせて）不足を満たす最小件数。
 * 売る順は高い順なので、2 つの降順列をマージしながら実際と同じ順で加算する。
 */
function minCountForCitySet(
  cities: readonly CityCandidate[],
  cashBefore: number,
  outsideValues: readonly number[],
): number {
  const cityValues = cities.flatMap((city) => city.values).sort((a, b) => b - a);
  let outsideIndex = 0;
  let cityIndex = 0;
  let cash = cashBefore;
  let count = 0;
  while (cash < 0 && (outsideIndex < outsideValues.length || cityIndex < cityValues.length)) {
    const outside = outsideIndex < outsideValues.length ? outsideValues[outsideIndex] : -Infinity;
    const owned = cityIndex < cityValues.length ? cityValues[cityIndex] : -Infinity;
    if (owned > outside) {
      cash += owned;
      cityIndex += 1;
    } else {
      cash += outside;
      outsideIndex += 1;
    }
    count += 1;
  }
  return cash >= 0 ? count : Number.POSITIVE_INFINITY;
}

function enumerateCitySets(
  cities: readonly CityCandidate[],
  k: number,
  cashBefore: number,
  outsideValues: readonly number[],
): CityCandidate[] {
  const ordered = [...cities].sort(
    (a, b) => b.totalAmount - a.totalAmount || a.cityId.localeCompare(b.cityId),
  );
  const chosen: CityCandidate[] = [];
  let best: CityCandidate[] = [];
  let bestKey: CitySetKey | null = null;
  const visit = (start: number): void => {
    if (chosen.length === k) {
      const key = citySetKey(chosen, cashBefore, outsideValues);
      if (!bestKey || compareCitySetKey(key, bestKey) < 0) {
        best = [...chosen];
        bestKey = key;
      }
      return;
    }
    const room = k - chosen.length;
    for (let index = start; index <= ordered.length - room; index += 1) {
      chosen.push(ordered[index]);
      visit(index + 1);
      chosen.pop();
    }
  };
  visit(0);
  return best;
}

/**
 * 大きな局面用。全列挙の代わりに、高額順の複数候補と貪欲な前進・後退を比べる。
 * 各候補の件数は `minCountForCitySet` で実際の加算順に測る。
 */
function heuristicCitySet(
  cities: readonly CityCandidate[],
  k: number,
  cashBefore: number,
  outsideValues: readonly number[],
): CityCandidate[] {
  const candidates: CityCandidate[][] = [];
  const add = (set: CityCandidate[]): void => {
    const ids = set.map((city) => city.cityId).join('|');
    if (!candidates.some((entry) => entry.map((city) => city.cityId).join('|') === ids)) {
      candidates.push(set);
    }
  };
  const topBy = (value: (city: CityCandidate) => number): CityCandidate[] =>
    [...cities]
      .sort((a, b) => value(b) - value(a) || a.cityId.localeCompare(b.cityId))
      .slice(0, k);
  add(topBy((city) => city.totalAmount));
  add(topBy((city) => city.bestValue));
  add(topBy((city) => city.values.slice(0, 2).reduce((sum, value) => sum + value, 0)));
  add(topBy((city) => city.values.slice(0, 3).reduce((sum, value) => sum + value, 0)));

  // 前進: 件数 → 上乗せ収益 → ID の順で、1 都市ずつ足す。
  const forward: CityCandidate[] = [];
  const remaining = [...cities].sort((a, b) => a.cityId.localeCompare(b.cityId));
  while (forward.length < k && remaining.length > 0) {
    let bestIndex = -1;
    let bestKey: CitySetKey | null = null;
    for (let index = 0; index < remaining.length; index += 1) {
      const key = citySetKey([...forward, remaining[index]], cashBefore, outsideValues);
      if (!bestKey || compareCitySetKey(key, bestKey) < 0) {
        bestIndex = index;
        bestKey = key;
      }
    }
    forward.push(remaining.splice(bestIndex, 1)[0]);
  }
  add(forward);

  let best: CityCandidate[] = [];
  let bestKey: CitySetKey | null = null;
  for (const set of candidates) {
    const key = citySetKey(set, cashBefore, outsideValues);
    if (!Number.isFinite(key.count)) continue;
    if (!bestKey || compareCitySetKey(key, bestKey) < 0) {
      best = set;
      bestKey = key;
    }
  }
  if (best.length === 0) return cities.slice(0, k);

  // 大きな局面向けの上限付き局所交換。1 都市ずつ、未選択の高額候補と入れ替える。
  const shortlist = [...cities]
    .sort(
      (a, b) =>
        b.totalAmount - a.totalAmount ||
        b.bestValue - a.bestValue ||
        a.cityId.localeCompare(b.cityId),
    )
    .slice(0, Math.min(cities.length, k + 24));
  for (let pass = 0; pass < 2; pass += 1) {
    let improved = false;
    for (let index = 0; index < best.length; index += 1) {
      const selectedIds = new Set(best.map((city) => city.cityId));
      for (const candidate of shortlist) {
        if (selectedIds.has(candidate.cityId)) continue;
        const test = [...best];
        test[index] = candidate;
        const key = citySetKey(test, cashBefore, outsideValues);
        if (!Number.isFinite(key.count)) continue;
        if (!bestKey || compareCitySetKey(key, bestKey) < 0) {
          best = test;
          bestKey = key;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  return best;
}

/**
 * 候補地の中で売る件数を最小にし、収益を残す。
 * 1 件は全候補、2 件は 64 件までの全組、それ以外は高額順の最小件数案から
 * 売る物件と残す物件の一対一交換を 1 巡だけ比較する（計画書 §2 の 3.）。
 */
function chooseProperties(
  data: GameData,
  state: StateView,
  playerId: number,
  cashBefore: number,
  candidates: readonly Candidate[],
  monopolyCityIds: ReadonlySet<string>,
): Candidate[] {
  if (candidates.length === 0) return [];
  const sorted = sortCandidates(candidates);
  // 「足りない額」は丸めず、逐次加算で求める。
  let cash = cashBefore;
  const prefix: Candidate[] = [];
  for (const candidate of sorted) {
    prefix.push(candidate);
    cash += candidate.amount;
    if (cash >= 0) break;
  }
  if (cash < 0) return sorted; // 念のため（呼び出し側で全件でも足りない判定済み）

  const minCount = prefix.length;
  const feasible: Candidate[][] = [];
  if (minCount <= 1) {
    for (const candidate of sorted) {
      if (cashAfter(cashBefore, [candidate.amount]) >= 0) feasible.push([candidate]);
    }
  } else if (minCount === 2 && sorted.length <= 64) {
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        if (cashAfter(cashBefore, [sorted[i].amount, sorted[j].amount]) >= 0) {
          feasible.push([sorted[i], sorted[j]]);
        }
      }
    }
  } else {
    const base = sorted.slice(0, minCount);
    feasible.push(base);
    const kept = sorted.slice(minCount);
    let budget = 4096;
    for (let soldIndex = 0; soldIndex < base.length && budget > 0; soldIndex += 1) {
      for (const spare of kept) {
        if (budget <= 0) break;
        budget -= 1;
        const swapped = [...base];
        swapped[soldIndex] = spare;
        if (cashAfter(cashBefore, sortCandidates(swapped).map((candidate) => candidate.amount)) >= 0) {
          feasible.push(swapped);
        }
      }
    }
  }
  if (feasible.length === 0) {
    // 逐次加算で足りる候補が列挙できなかった場合は高額順の最小件数案を使う。
    return prefix;
  }

  let best: Candidate[] | null = null;
  let bestKey: PlanKey | null = null;
  for (const subset of feasible) {
    const key = planKey(cashBefore, subset, data, state, playerId, monopolyCityIds);
    if (!bestKey || comparePlanKey(key, bestKey) < 0) {
      best = subset;
      bestKey = key;
    }
  }
  return sortCandidates(best ?? prefix);
}

interface PlanKey {
  ratio: number;
  incomeLost: number;
  surplus: number;
  ids: string[];
}

function planKey(
  cashBefore: number,
  subset: readonly Candidate[],
  data: GameData,
  state: StateView,
  playerId: number,
  monopolyCityIds: ReadonlySet<string>,
): PlanKey {
  const sorted = sortCandidates(subset);
  const amounts = sorted.map((candidate) => candidate.amount);
  const finalCash = cashAfter(cashBefore, amounts);
  const total = finalCash - cashBefore;
  const incomeLost = incomeLostFor(data, state, playerId, sorted, monopolyCityIds);
  return {
    // 失う実効年間収益 ÷ 手取り
    ratio: total > 0 ? incomeLost / total : Number.POSITIVE_INFINITY,
    incomeLost,
    // 余分な現金化（必要額を超えて手元に残る分）
    surplus: Math.max(0, finalCash),
    ids: sorted.map((candidate) => candidate.propertyId).sort(),
  };
}

function comparePlanKey(a: PlanKey, b: PlanKey): number {
  if (differs(a.ratio, b.ratio)) return a.ratio < b.ratio ? -1 : 1;
  if (differs(a.incomeLost, b.incomeLost)) return a.incomeLost < b.incomeLost ? -1 : 1;
  if (differs(a.surplus, b.surplus)) return a.surplus < b.surplus ? -1 : 1;
  const length = Math.min(a.ids.length, b.ids.length);
  for (let index = 0; index < length; index += 1) {
    const cmp = a.ids[index].localeCompare(b.ids[index]);
    if (cmp !== 0) return cmp;
  }
  return a.ids.length - b.ids.length;
}

/** 金額の桁が大きいので、固定 epsilon ではなく相対誤差で同率を判定する。 */
function differs(a: number, b: number): boolean {
  if (a === b) return false;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  return Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * 売ることで失う年間収益。売った物件の収益に加え、独占都市の一部だけを売る場合は
 * 残る物件の「2 倍」の上乗せ分も都市ごとに一度だけ数える。
 */
function incomeLostFor(
  data: GameData,
  state: StateView,
  playerId: number,
  sold: readonly Candidate[],
  monopolyCityIds: ReadonlySet<string>,
): number {
  let loss = 0;
  const soldIds = new Set(sold.map((candidate) => candidate.propertyId));
  const cityById = new Map(data.cities.map((city) => [city.id, city]));
  for (const candidate of sold) {
    const city = cityById.get(candidate.cityId);
    const property = city?.properties.find((entry) => entry.id === candidate.propertyId);
    if (city && property) loss += propertyAnnualIncome(data, state, playerId, property, city.id);
  }
  for (const cityId of monopolyCityIds) {
    const city = cityById.get(cityId);
    if (!city) continue;
    const ownedInCity = city.properties.filter((property) => state.owner[property.id] === playerId);
    const soldInCity = ownedInCity.filter((property) => soldIds.has(property.id));
    if (soldInCity.length === 0 || soldInCity.length === ownedInCity.length) continue;
    for (const property of ownedInCity) {
      if (soldIds.has(property.id)) continue;
      loss += propertyAnnualIncome(data, state, playerId, property, city.id) / 2;
    }
  }
  return loss;
}

function makePlan(options: {
  data: GameData;
  state: StateView;
  playerId: number;
  cashBefore: number;
  need: number;
  selected: readonly Candidate[];
  reason: SellReason;
  byId: ReadonlyMap<string, Candidate>;
  monopolyCityIds: ReadonlySet<string>;
}): SellPlan {
  const { data, state, playerId, cashBefore, need, selected, reason, byId, monopolyCityIds } = options;
  const ordered = sortCandidates(selected).map((candidate) => byId.get(candidate.propertyId) ?? candidate);
  let cash = cashBefore;
  const items: SellPlanItem[] = [];
  let totalAmount = 0;
  for (const candidate of ordered) {
    cash += candidate.amount;
    totalAmount += candidate.amount;
    items.push({
      propertyId: candidate.propertyId,
      cityId: candidate.cityId,
      cityName: candidate.cityName,
      propertyName: candidate.propertyName,
      amount: candidate.amount,
      cashAfter: cash,
    });
  }
  const annualIncomeLost = incomeLostFor(data, state, playerId, ordered, monopolyCityIds);

  const cityById = new Map(data.cities.map((city) => [city.id, city]));
  const lostMonopolies: LostMonopoly[] = [];
  for (const cityId of monopolyCityIds) {
    const soldInCity = ordered.filter((candidate) => candidate.cityId === cityId);
    if (soldInCity.length === 0) continue;
    const city = cityById.get(cityId);
    if (!city) continue;
    const ownedInCity = city.properties.filter((property) => state.owner[property.id] === playerId);
    const soldIds = new Set(soldInCity.map((candidate) => candidate.propertyId));
    const remaining = ownedInCity.filter((property) => !soldIds.has(property.id));
    const bonusLost = remaining.reduce(
      (sum, property) => sum + propertyAnnualIncome(data, state, playerId, property, city.id) / 2,
      0,
    );
    lostMonopolies.push({ cityId, cityName: city.nameJa, bonusLost });
  }

  const finalReason: SellReason =
    reason === 'break_monopoly' && lostMonopolies.length === 0
      ? monopolyCityIds.size > 0
        ? 'protect_monopoly'
        : 'normal'
      : reason;

  return {
    playerId,
    cashBefore,
    need,
    items,
    totalAmount,
    cashAfter: cash,
    shortfallAfter: Math.max(0, -cash),
    reason: finalReason,
    annualIncomeLost,
    lostMonopolies,
  };
}
