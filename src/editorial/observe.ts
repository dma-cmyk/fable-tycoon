// 「観測した事実」だけを記録用の小さな値へ投影する純粋な走査。
//
// 対象はゲーム画面が採用した snapshot / update と、その state / fx。
//  - 記事: Fx.event_open（CPUが開いた記事・選択なしで閉じた記事を含む）と state.activeEventId
//  - 到着: 本人の Fx.goal.cityId、または本人が現在いる buy フェーズの cityId
//  - 独占: 本人の Fx.buy / Fx.buyout の都市を確定所有と照合。snapshot / 終局では見えている所有を走査
//  - 確定: phase.game_over の順位と economy の未丸め値
//
// Fx.warp（イベント転送・カード移動）は到着にしない。経路途中の駅も、goal と買物確定以外は拾わない。

import type { Fx, PublicState } from '../core/types';
import { GAME_DATA } from '../data/index';
import { findProperty, monopolises, netWorth, ownedProperties } from '../core/economy';
import { nodeForCity } from '../core/graph';
import { CITIES_BY_ID } from './catalog';
import type { EditionFinal, ObservedArticle, ObservedBatch, ObservedCityFact } from './types';

export interface ObservationOptions {
  /** 通常戦として登録された gameId。オンライン・特別号には無い。 */
  gameId: string | null;
  mode: 'local' | 'online';
  /** この端末の人間席の player id。観戦者は空。 */
  myPlayerIds: number[];
  /** 通常戦績の主体（通常CPU戦の人間1席）。 */
  subjectPlayerId: number | null;
  /** 同じ連続プレイ区間の地上3地域を記念印にするか（登録済みの通常CPU戦だけ）。 */
  trackJourney?: boolean;
}

export interface ObserveInput {
  state: PublicState;
  fx: Fx[];
  source: 'snapshot' | 'update';
}

export class ObservationRun {
  private readonly articles = new Set<string>();
  private readonly visits = new Set<string>();
  private readonly monopolies = new Set<string>();
  /** この連続プレイ区間だけの地上地域。再開・巻戻し・別タブを合算しない。 */
  private readonly regions = new Set<string>();
  private journeyEmitted = false;
  private finalSeen = false;
  private final: EditionFinal | null = null;

  constructor(private readonly options: ObservationOptions) {}

  get hasFinal(): boolean {
    return this.finalSeen;
  }

  get finalValue(): EditionFinal | null {
    return this.final;
  }

  get gameId(): string | null {
    return this.options.gameId;
  }

  observe(input: ObserveInput): ObservedBatch {
    const { state, fx, source } = input;
    const mine = new Set(this.options.myPlayerIds);
    const year = state.year;
    const month = state.month;
    const batch: ObservedBatch = { articles: [], cityFacts: [] };

    const addArticle = (eventId: string): void => {
      if (this.articles.has(eventId)) return;
      this.articles.add(eventId);
      const observed: ObservedArticle = { eventId, year, month };
      batch.articles.push(observed);
    };

    const addVisit = (cityId: string, subject: boolean): void => {
      if (!this.visits.has(cityId)) {
        this.visits.add(cityId);
        const observed: ObservedCityFact = { cityId, year, month, visit: true, monopoly: false };
        batch.cityFacts.push(observed);
      }
      if (subject && this.options.trackJourney && !this.journeyEmitted) {
        const city = CITIES_BY_ID.get(cityId);
        if (city && !city.realm) {
          this.regions.add(city.region);
          if (this.regions.size >= 3) {
            this.journeyEmitted = true;
            batch.journeyBadge = 'three-regions-one-run';
          }
        }
      }
    };

    const addMonopoly = (cityId: string): void => {
      if (this.monopolies.has(cityId)) return;
      this.monopolies.add(cityId);
      batch.cityFacts.push({ cityId, year, month, visit: false, monopoly: true });
    };

    for (const effect of fx) {
      if (effect.t === 'event_open') {
        addArticle(effect.eventId);
        continue;
      }
      if (!('playerId' in effect) || typeof effect.playerId !== 'number' || !mine.has(effect.playerId)) continue;
      if (effect.t === 'goal') {
        addVisit(effect.cityId, effect.playerId === this.options.subjectPlayerId);
      } else if (effect.t === 'buy' || effect.t === 'buyout') {
        const ref = findProperty(GAME_DATA, effect.propertyId);
        if (ref && monopolises(GAME_DATA, state, effect.playerId, ref.cityId)) addMonopoly(ref.cityId);
      }
    }

    // 初回snapshot・再接続・終局でも「いま見えている事実」を拾う。
    if (state.activeEventId) addArticle(state.activeEventId);

    // 買物フェーズに入った本人の現在地は、その更新で確定した到着として扱う。
    // snapshot でも update でも同じ判定（同一都市は run 内で1回）。
    if (state.phase.t === 'buy' && mine.has(state.current)) {
      const cityId = state.phase.cityId;
      const nodeId = nodeForCity(GAME_DATA, cityId);
      if (nodeId && state.players[state.current]?.nodeId === nodeId) addVisit(cityId, state.current === this.options.subjectPlayerId);
    }

    if (source === 'snapshot' || state.phase.t === 'game_over') {
      for (const playerId of mine) {
        for (const city of GAME_DATA.cities) {
          if (monopolises(GAME_DATA, state, playerId, city.id)) addMonopoly(city.id);
        }
      }
    }

    if (state.phase.t === 'game_over' && !this.finalSeen) {
      this.observeFinal(state, batch);
    }

    return batch;
  }

  private observeFinal(state: PublicState, batch: ObservedBatch): void {
    // 通常戦績に入るのは、この端末が登録したローカル通常CPU戦の人間1席だけ。
    if (this.options.mode !== 'local' || !this.options.gameId || this.options.subjectPlayerId === null) return;
    this.finalSeen = true;
    const playerId = this.options.subjectPlayerId;
    const player = state.players[playerId];
    if (!player) return;
    const owned = ownedProperties(GAME_DATA, state, playerId);
    const monopolyCities = new Set<string>();
    const tourismCities = new Set<string>();
    for (const ref of owned) {
      if (monopolises(GAME_DATA, state, playerId, ref.cityId)) monopolyCities.add(ref.cityId);
      if (ref.property.industry === 'tourism') tourismCities.add(ref.cityId);
    }
    const ranking = state.phase.t === 'game_over' ? state.phase.ranking : [];
    const index = ranking.indexOf(playerId);
    const final: EditionFinal = {
      characterId: player.characterId,
      rank: index >= 0 ? index + 1 : state.players.length,
      netWorth: netWorth(GAME_DATA, state, playerId),
      cash: player.cash,
      goals: player.goals,
      ownedCount: owned.length,
      monopolyCount: monopolyCities.size,
      tourismCityCount: tourismCities.size,
      skillUsed: player.skillUsedYear !== undefined && player.skillUsedYear !== null,
    };
    this.final = final;
    batch.final = final;
    batch.gameId = this.options.gameId ?? undefined;
  }
}
