/**
 * 情報ダイアログの「📜 ログ」— 何が起きたかを 1 行で読める記録。
 *
 * 入力はクライアントが受け取る `Fx` と、そのバッチを適用した後の `PublicState` だけ。通信にも
 * エンジンの決定論にも触れない（ホストとクライアントが同じ fx をそれぞれの端末で同じように
 * 読む）。イベントの選択内容だけは fx に載らないので、エンジンが読み上げる `say`
 * （`src/core/eventSpeech.ts` の `choiceMadeSpeech`）から読む。文言を変えるときは
 * `CHOICE_SAY` も一緒に直す。
 *
 * 粒度は「1 つの行動 = 1 行」。エンジンは 1 つの行動を複数の fx（カード使用 → 各相手の現金
 * 増減 → 合計トースト）に分けて出すので、ここで束ね直す。束ね先は開いている `Draft` の種類と、
 * その行動が吸収できる後続 fx で決まる。
 */

import { formatOkuShort } from '../core/formatMoney';
import { PIPER_FORMS } from '../core/piperLines';
import type { CardDef, Fx, GameData, GameEventDef, PublicState, SquareKind } from '../core/types';
import { displayNumerals } from './displayNumerals';
import { SQUARE_JA } from './format';

/** 絞り込みチップと 1:1 の分類（`all` はチップだけ）。 */
export type LogCategory = 'money' | 'property' | 'card' | 'event' | 'talk';
export type LogFilter = 'all' | 'events' | LogCategory;

export const LOG_FILTERS: readonly { id: LogFilter; label: string; icon: string }[] = [
  { id: 'events', label: '出来事', icon: '🎬' },
  { id: 'all', label: '全部', icon: '📜' },
  { id: 'money', label: 'お金', icon: '💰' },
  { id: 'property', label: '物件', icon: '🏠' },
  { id: 'card', label: 'カード', icon: '🃏' },
  { id: 'event', label: 'イベント', icon: '📰' },
  { id: 'talk', label: '会話', icon: '💬' },
];

export interface LogAmount {
  playerId: number;
  label: string;
  delta: number;
}

/**
 * 行を生んだ記録の種類（表示専用）。資産推移の年表が「イベント」「独占」などを
 * 文面から推測せずに選べるようにする。セーブにも通信にも載らない。
 */
export type GameLogKind =
  | 'move'
  | 'card'
  | 'buy'
  | 'sell'
  | 'buyout'
  | 'goal'
  | 'piper'
  | 'skill'
  | 'event'
  | 'errand'
  | 'settle'
  | 'resume';

export interface GameLogEntry {
  id: number;
  year: number;
  month: number;
  /** 行の種類（`openDraft` が付ける）。裸の現金・会話・システム行は undefined。 */
  kind?: GameLogKind;
  /** その行が起きた手番のプレイヤー。手番に属さない行（決算など）は null。 */
  actorId: number | null;
  /** 見出しに出す手番の名前。本文と同じ規則（CPU はキャラ名、自分の席は「あなた」）。 */
  actorLabel: string | null;
  /** 主分類。左の色帯に使う。 */
  category: LogCategory;
  /** 絞り込み対象の全分類。イベントの現金は `event` と `money` の両方に入る。 */
  cats: LogCategory[];
  icon: string;
  text: string;
  detail: string[];
  amounts: LogAmount[];
  /** 自分（ローカルの人間の席）が関わった行。 */
  mine: boolean;
  /** イベントの行だけ: 元ネタ・出典を後から開くためのイベント id（報告 174d）。 */
  eventId?: string;
}

export interface GameLogOptions {
  data: GameData;
  /** ローカルの席（`myPlayerIds()`）。単独なら 1 件。 */
  localSeats: () => number[];
  /** 上限件数。既定 400。 */
  maxEntries?: number;
}

type DraftKind =
  | 'move'
  | 'card'
  | 'buy'
  | 'sell'
  | 'buyout'
  | 'goal'
  | 'piper'
  | 'skill'
  | 'event'
  | 'errand'
  | 'settle';

type WarpVia = 'plane' | 'rocket' | 'carpet' | 'event' | 'tornado' | 'realm';

const WARP_JA: Record<WarpVia, string> = {
  plane: '飛行機',
  rocket: 'ロケット',
  carpet: '魔法のじゅうたん',
  event: 'イベント効果',
  tornado: '竜巻マス',
  realm: '異世界',
};

/** 行の中に括弧で埋め込むので、`SQUARE_JA` の補足（「（カード）」等）は落とす。 */
const SQUARE_SHORT: Partial<Record<SquareKind, string>> = {
  city: '駅',
  blue: '青マス',
  red: '赤マス',
  yellow: '黄マス',
  news: 'ニュースマス',
  shop: 'カード売り場',
  warp: '竜巻マス',
  portal: '異世界の出口',
};

/** マスの名前として金額の前に出す現金の理由。 */
const SQUARE_NAMES: Readonly<Record<string, true>> = { 青マス: true, 赤マス: true, スリ: true };

/** 現金 fx の `reason` → 記録に出す短い説明。未知の理由はそのまま出す。 */
const CASH_NOTE: Record<string, string> = {
  肩代わり: '肩代わり',
  敵対的買収: '敵対的買収',
  独占追徴: '独占追徴',
  '下剋上の豆（物件）': '下剋上の豆',
  '下剋上の豆（換金）': '下剋上の豆',
  キング被害: '取り立て屋の災害',
  取り立て屋の気まぐれ: '取り立て屋の気まぐれ',
  イベント物件収益: 'イベント（物件収益）',
  目的地ボーナス: '目的地ボーナス',
  物件購入: '物件購入',
  物件売却: '物件売却',
  自動売却: '自動売却',
  カード購入: 'カード購入',
  カード売却: 'カード売却',
  手切れ金: '手切れ金',
  謎の補助金: '謎の補助金',
  金の卵: '金の卵',
  生活給付: '生活給付',
  寄り道の依頼: '寄り道の依頼',
};

/** 直前の行（行動）に畳み込める現金。ここに無い理由は独立した「お金」行になる。 */
const ABSORBED_REASONS: Readonly<Record<string, true>> = {
  イベント: true,
  関税: true,
  肩代わり: true,
  敵対的買収: true,
  独占追徴: true,
  取り立て: true,
  示談金: true,
  手切れ金: true,
  謎の補助金: true,
  金の卵: true,
  生活給付: true,
  '下剋上の豆': true,
  '下剋上の豆（物件）': true,
  '下剋上の豆（換金）': true,
  わらしべ換金所: true,
  青マス: true,
  赤マス: true,
  スリ: true,
  'イベント物件収益': true,
};

/** エンジンの `choiceMadeSpeech` が作る 1 文（`src/core/eventSpeech.ts`）。 */
const CHOICE_SAY = /^『(.+)』を選びました。$/;

/** 行が持つ内部メモ（表示には出さない）。後続 fx の吸収先を探すのに使う。 */
interface RowMeta {
  /** 移動の行: 止まったマスの種類（青マス・赤マス…）。金額の見出しに使う。 */
  loose?: 'cash' | 'sell';
  playerId: number;
  reason?: string;
  delta?: number;
  /** 1 行に畳んだ売却の件数（取り立て屋の没収など）。 */
  soldCount?: number;
}

type LogRow = GameLogEntry & { meta?: RowMeta };

interface Draft {
  row: LogRow;
  kind: DraftKind;
  playerId: number | null;
  head: string;
  result: string | null;
  detail: string[];
  cats: Set<LogCategory>;
  involved: Set<number>;
  amounts: LogAmount[];
  /** 効果の箇条（収益倍率・取得カード・移動先など）。 */
  effects: string[];
  // 移動
  toNode?: string;
  via?: WarpVia;
  /** 止まったマスの名前（青マス等）。移動の行の金額の見出しに使う。 */
  square?: string;
  // カード
  cardId?: string;
  cardName?: string;
  price?: number;
  /** 攻撃カードが防御された（この行は攻撃側）。 */
  blocked?: boolean;
  /** 攻撃を無効化した相手の表示名（攻撃側の行に出す）。 */
  blockedBy?: string;
  /** 防御カードの行: 何を無効化したか。 */
  stoppedCardId?: string;
  // 物件
  propertyId?: string;
  soldProperties: string[];
  fromId?: number;
  monopoly?: boolean;
  brokeMonopoly?: boolean;
  // 目的地・寄り道・決算
  cityId?: string;
  bonus?: number;
  // 取り立て屋
  piperLevel?: number;
  fromLevel?: number;
  toLevel?: number;
  // 固有技
  skillName?: string;
  skillTarget?: number;
  // イベント
  eventId?: string;
  choiceLabel?: string;
  final?: boolean;
}

export class GameLog {
  private readonly rows: LogRow[] = [];
  private readonly maxEntries: number;
  private readonly data: GameData;
  private readonly localSeats: () => number[];

  private readonly propertyById = new Map<string, { name: string; cityName: string }>();
  private readonly cityById = new Map<string, string>();
  private readonly cardById = new Map<string, CardDef>();
  private readonly eventById = new Map<string, GameEventDef>();
  private readonly nodeById = new Map<string, { cityId?: string; kind: SquareKind }>();

  private ctx = { year: 1, month: 4, actor: null as number | null };
  private state: PublicState | null = null;
  private draft: Draft | null = null;
  /** イベントは選択待ちで更新をまたぐので、`draft` とは別に event_close まで保持する。 */
  private openEvent: Draft | null = null;
  /** このバッチで作った行の開始位置。直後の fx が行を引き取れるようにする。 */
  private batchStart = 0;
  private nextId = 1;
  private resumeKey: string | null = null;
  /** `ctx` の年月を state から一度仕込んだか（以降は `month` fx が権威）。 */
  private clockSeeded = false;

  constructor(options: GameLogOptions) {
    this.data = options.data;
    this.localSeats = options.localSeats;
    this.maxEntries = Math.max(20, options.maxEntries ?? 400);
    for (const city of options.data.cities) {
      this.cityById.set(city.id, city.nameJa);
      for (const property of city.properties) {
        this.propertyById.set(property.id, { name: property.name, cityName: city.nameJa });
      }
    }
    for (const card of options.data.cards) this.cardById.set(card.id, card);
    for (const event of options.data.events) this.eventById.set(event.id, event);
    for (const node of options.data.board.nodes) {
      this.nodeById.set(node.id, { cityId: node.cityId, kind: node.kind });
    }
  }

  /** 古い順。情報ダイアログはこの配列を新しい順に描く。 */
  get entries(): readonly GameLogEntry[] {
    return this.rows;
  }

  /** 400 行の上限で古い行が落ちたか（資産推移の年表が「記録なし」を示すのに使う）。 */
  get truncated(): boolean {
    return this.rows.length >= this.maxEntries && (this.rows[0]?.id ?? 1) > 1;
  }

  reset(): void {
    this.rows.length = 0;
    this.ctx = { year: 1, month: 4, actor: null };
    this.state = null;
    this.draft = null;
    this.openEvent = null;
    this.batchStart = 0;
    this.nextId = 1;
    this.resumeKey = null;
    this.clockSeeded = false;
  }

  /** fx を持たない状態（snapshot）だけを反映する。 */
  setState(state: PublicState): void {
    this.state = state;
    if (!this.clockSeeded) {
      this.clockSeeded = true;
      this.ctx.year = state.year;
      this.ctx.month = state.month;
    }
    if (state.activeEventId === null) this.closeEvent();
  }

  /**
   * 途中から始まる（セーブの再開・再接続）。ログは端末ローカルの演出なので保存しない
   * （セーブ形式も肥大もしない）。代わりに「ここから記録」の区切りを 1 行だけ置く。
   */
  markResume(state: PublicState): void {
    this.clockSeeded = false;
    this.setState(state);
    const key = `${state.year}-${state.month}`;
    const midGame = state.round > 0 || state.year > 1 || state.month !== 4;
    if (!midGame || this.resumeKey === key) return;
    this.resumeKey = key;
    this.draft = null;
    this.openEvent = null;
    this.pushRow({
      kind: 'resume',
      icon: '✂️',
      category: 'event',
      cats: ['event'],
      text: displayNumerals(`ここから記録（${state.year}年目 ${state.month}月から）`),
      detail: ['セーブ・再接続より前のログは保存していません。'],
      amounts: [],
      involved: new Set(),
    });
  }

  /** 手番の外の 1 行（チャット・システム）。 */
  note(text: string, icon: string, category: LogCategory, playerId?: number): void {
    this.pushRow({
      icon,
      category,
      cats: [category],
      text,
      detail: [],
      amounts: [],
      involved: playerId === undefined ? new Set() : new Set([playerId]),
    });
  }

  /**
   * 1 つの更新の fx 列を読み、行を増やす。`batch` の参照が変わったら更新の境目なので、
   * 前の更新が開いていた行（イベント以外）を閉じる。`state` は更新適用後の状態。
   *
   * 呼び出しは**更新を受け取った時点**（演出の再生前）に行う。スキップ・早送り・
   * watchdog で演出が飛んでも、受け取った fx は 1 つ残らず記録される。
   */
  ingest(fx: readonly Fx[], state: PublicState): { start: number; end: number } {
    this.state = state;
    // 年月は fx の `month` が権威。ここで state を書き戻すと、fx と state のずれで
    // 見出しが巻き戻るので、最初の 1 回だけ state から仕込む（以降は fx に任せる）。
    if (!this.clockSeeded) {
      this.clockSeeded = true;
      this.ctx.year = state.year;
      this.ctx.month = state.month;
    }
    this.batchStart = this.rows.length;
    for (const item of fx) this.apply(item);
    if (this.draft && this.draft.kind !== 'event') this.draft = null;
    if (state.activeEventId === null) this.closeEvent();
    return { start: this.batchStart, end: this.rows.length };
  }

  // ---------------------------------------------------------------- fx

  private apply(fx: Fx): void {
    switch (fx.t) {
      case 'turn':
        this.closeEvent();
        this.ctx.actor = fx.playerId;
        this.draft = null;
        return;
      case 'month':
        this.closeEvent();
        // `month` fx は engine の権威ある年月。state と一致するが、年またぎの更新では
        // state が 1 つ前のバッチを指すことがあるので fx を優先する。
        this.ctx.year = fx.year;
        this.ctx.month = fx.month;
        this.ctx.actor = null;
        this.draft = null;
        return;
      case 'dice':
        this.draft = null;
        return;
      case 'move':
        this.startMove(fx.playerId, fx.path);
        return;
      case 'warp':
        this.startWarp(fx.playerId, fx.nodeId, fx.via ?? 'event');
        return;
      case 'cash':
        this.absorbCash(fx.playerId, fx.delta, fx.reason);
        return;
      case 'buy':
        this.absorbBuy(fx.playerId, fx.propertyId, fx.monopoly);
        return;
      case 'sell':
        this.absorbSell(fx.playerId, fx.propertyId, fx.amount);
        return;
      case 'card_get':
        this.absorbCardGet(fx.playerId, fx.cardId);
        return;
      case 'card_use':
        this.absorbCardUse(fx.playerId, fx.cardId);
        return;
      case 'say':
        this.absorbSay(fx);
        return;
      case 'event_open':
        this.startEvent(fx.eventId, fx.playerId);
        return;
      case 'event_close':
        this.closeEvent();
        return;
      case 'goal':
        this.absorbGoal(fx.playerId, fx.cityId, fx.bonus);
        return;
      case 'destination':
        this.absorbDestination(fx.cityId);
        return;
      case 'piper':
        this.absorbPiper(fx.holder, fx.level, fx.message);
        return;
      case 'piper_roulette':
        this.absorbRoulette(fx.holder, fx.from, fx.to);
        return;
      case 'piper_disaster':
        this.startDisaster(fx.holder, fx.title, fx.amount, fx.propertyIds);
        return;
      case 'piper_gift':
        this.startGift(fx.holder, fx.title, fx.amount);
        return;
      case 'industry':
        this.absorbIndustry(fx.industry, fx.mult, fx.label);
        return;
      case 'skip':
        this.absorbSkip(fx.playerId);
        return;
      case 'year_end':
        this.startSettlement(fx.report);
        return;
      case 'game_over':
        this.startGameOver(fx.ranking);
        return;
      case 'toast':
        this.absorbToast(fx.text);
        return;
      case 'buyout':
        this.startBuyout(fx.playerId, fx.fromId, fx.propertyId, fx.amount, fx.brokeMonopoly);
        return;
      case 'city_mod':
        this.absorbCityMod(fx.cityId, fx.mult, fx.years, fx.label, fx.kind);
        return;
      case 'skill':
        this.startSkill(fx.playerId, fx.name, fx.targetId);
        return;
      case 'final_year':
        this.pushRow({
          icon: '🔥',
          category: 'event',
          cats: ['event'],
          text: `🔥 第 ${fx.year} 年が最終年：${fx.rules.join(' / ')}`,
          detail: [],
          amounts: [],
          involved: new Set(),
        });
        return;
      case 'errand':
        this.pushRow({
          icon: '📜',
          category: 'event',
          cats: ['event'],
          text: `📜 寄り道の依頼：${fx.title}（${this.cityName(fx.cityId)}・${formatOkuShort(fx.bonus)}）`,
          detail: [],
          amounts: [],
          involved: new Set(),
        });
        return;
      case 'errand_done':
        this.startErrandDone(fx.playerId, fx.cityId, fx.bonus);
        return;
      default: {
        // 新しい fx を足したらここで型エラーになる（記録漏れを型で防ぐ）。
        const never: never = fx;
        void never;
        return;
      }
    }
  }

  // ---- movement -----------------------------------------------------------

  private startMove(playerId: number, path: readonly string[]): void {
    const draft = this.openDraft('move', '📍', 'event', playerId);
    draft.toNode = path[path.length - 1] ?? '';
    this.draft = draft;
    this.syncText(draft);
  }

  private startWarp(playerId: number, nodeId: string, via: WarpVia): void {
    const draft = this.draft;
    // カード・イベント・固有技で飛ぶときは、その行動の行に吸収する。
    if (draft && (draft.kind === 'card' || draft.kind === 'event' || draft.kind === 'skill')) {
      draft.effects.push(`${this.nodeName(nodeId)}（${WARP_JA[via]}）へ移動`);
      draft.involved.add(playerId);
      this.syncText(draft);
      return;
    }
    const move = this.openDraft('move', '🌀', 'event', playerId);
    move.toNode = nodeId;
    move.via = via;
    this.draft = move;
    this.syncText(move);
  }

  private absorbCash(playerId: number, delta: number, reason: string): void {
    // 決算の現金は `year_end` の行が全員分をまとめて出す。
    if (reason === '決算') return;
    const draft = this.draft;
    if (draft && (reason === '物件購入' || reason === 'カード購入')) {
      // 直後の buy / card_get がこの行を「購入しました」に育てる。
      this.pushLooseCash(playerId, delta, reason);
      return;
    }
    if (draft) {
      // 売却の代金はその売却行が金額を持つ。
      if (draft.kind === 'sell' && (reason === '物件売却' || reason === '自動売却')) return;
      // 取り立ての不足分は、売却とは別の損失として独立した行にする。
      if (draft.kind === 'sell' && reason === '取り立て') this.draft = null;
      // 目的地ボーナス・災害・善行の金額は fx 側（goal / piper_disaster / piper_gift）が持つ。
      const ownedByFx =
        (reason === '目的地ボーナス' && draft.kind === 'goal') ||
        (reason === '寄り道の依頼' && draft.kind === 'errand') ||
        (reason === '買収' && draft.kind === 'buyout') ||
        ((reason === 'キング被害' || reason === '取り立て屋の気まぐれ') && draft.kind === 'piper' && draft.bonus !== undefined);
      if (ownedByFx) {
        // 金額の本文表記は廃止したので、fx が持つ金額も chips（amounts）に載せる。
        draft.cats.add('money');
        this.addAmount(draft, playerId, delta);
        this.syncText(draft);
        return;
      }
      if (draft.kind === 'event' || draft.kind === 'move' || ABSORBED_REASONS[reason] === true) {
        this.addAmount(draft, playerId, delta);
        if (draft.kind === 'move' && SQUARE_NAMES[reason] === true) {
          draft.square = CASH_NOTE[reason] ?? reason;
        }
        draft.cats.add('money');
        this.syncText(draft);
        return;
      }
    }
    this.pushLooseCash(playerId, delta, reason);
  }

  private pushLooseCash(playerId: number, delta: number, reason: string): void {
    const name = this.playerName(playerId);
    this.pushRow({
      icon: '💰',
      category: 'money',
      cats: ['money'],
      text: `💰 ${name}：${CASH_NOTE[reason] ?? reason}`,
      detail: [],
      amounts: [{ playerId, label: name, delta }],
      involved: new Set([playerId]),
      meta: { loose: 'cash', playerId, reason, delta },
    });
  }

  // ---- property ------------------------------------------------------------

  private absorbBuy(playerId: number, propertyId: string, monopoly: boolean): void {
    const draft = this.draft;
    if (draft && (draft.kind === 'card' || draft.kind === 'event' || draft.kind === 'skill')) {
      // 敵対的買収・無料物件など、行動の一部としての取得。
      draft.effects.push(`🏠 ${this.propertyLabel(propertyId)}を取得`);
      if (monopoly) draft.effects.push('独占達成');
      draft.involved.add(playerId);
      this.syncText(draft);
      return;
    }
    if (draft && draft.kind === 'buyout') {
      draft.monopoly = monopoly;
      this.syncText(draft);
      return;
    }
    if (draft && draft.kind === 'piper' && draft.bonus !== undefined) {
      draft.effects.push(`🏠 ${this.propertyLabel(propertyId)}を取得`);
      this.syncText(draft);
      return;
    }
    const loose = this.takeLooseRow(
      (row) => row.meta?.loose === 'cash' && row.meta.playerId === playerId && row.meta.reason === '物件購入',
    );
    const buy = loose ? this.adoptLoose('buy', loose, playerId) : this.openDraft('buy', '🏠', 'property', playerId);
    buy.propertyId = propertyId;
    buy.price = loose ? Math.abs(loose.meta?.delta ?? 0) : undefined;
    buy.monopoly = monopoly;
    this.draft = buy;
    this.syncText(buy);
  }

  private absorbSell(playerId: number, propertyId: string, amount: number): void {
    const draft = this.draft;
    if (draft?.kind === 'buyout' && draft.propertyId === propertyId) {
      draft.effects.push(`物件は ${formatOkuShort(amount)}で売却`);
      this.syncText(draft);
      return;
    }
    if (draft && (draft.kind === 'card' || draft.kind === 'event' || draft.kind === 'skill' || draft.kind === 'piper')) {
      draft.effects.push(`${this.propertyLabel(propertyId)}を ${formatOkuShort(amount)}で売却`);
      draft.involved.add(playerId);
      this.syncText(draft);
      return;
    }
    if (draft?.kind === 'sell' && draft.playerId === playerId) {
      // 同じ手番で何件も売る（借金の穴埋め・取り立て屋の没収）→ 1 行にまとめる。
      draft.soldProperties.push(`${this.propertyLabel(propertyId)} ${formatOkuShort(amount)}`);
      if (draft.row.meta) draft.row.meta.soldCount = draft.soldProperties.length;
      this.syncText(draft);
      return;
    }
    const sell = this.openDraft('sell', '🏚️', 'property', playerId);
    sell.propertyId = propertyId;
    sell.price = amount;
    sell.soldProperties.push(`${this.propertyLabel(propertyId)} ${formatOkuShort(amount)}`);
    sell.row.meta = { loose: 'sell', playerId, soldCount: 1 };
    this.draft = sell;
    this.syncText(sell);
  }

  private startBuyout(
    playerId: number,
    fromId: number,
    propertyId: string,
    amount: number,
    brokeMonopoly: boolean,
  ): void {
    const draft = this.openDraft('buyout', '🤝', 'property', playerId);
    draft.propertyId = propertyId;
    draft.price = amount;
    draft.fromId = fromId;
    draft.brokeMonopoly = brokeMonopoly;
    draft.involved.add(fromId);
    this.draft = draft;
    this.syncText(draft);
  }

  private startDisaster(holder: number, title: string, amount: number, propertyIds: readonly string[]): void {
    // 直前に出た没収の売却行は、この 1 行に畳む（同じ災害の内訳）。
    this.takeLooseRows((row) => row.meta?.loose === 'sell' && row.meta.playerId === holder);
    const draft = this.openDraft('piper', '👑', 'money', holder);
    draft.bonus = -Math.abs(amount);
    draft.skillName = title;
    if (propertyIds.length > 0) {
      draft.detail.push(`没収・売却: ${propertyIds.map((id) => this.propertyLabel(id)).join('・')}`);
    }
    this.draft = draft;
    this.syncText(draft);
  }

  private startGift(holder: number, title: string, amount: number): void {
    const draft = this.openDraft('piper', '🎁', 'money', holder);
    draft.bonus = amount;
    draft.skillName = title;
    this.draft = draft;
    this.syncText(draft);
  }

  // ---- cards ---------------------------------------------------------------

  private absorbCardGet(playerId: number, cardId: string): void {
    const name = this.cardName(cardId);
    const draft = this.draft;
    if (draft && draft.kind !== 'buy' && draft.kind !== 'sell' && draft.kind !== 'buyout') {
      draft.effects.push(`🃏 「${name}」を獲得`);
      draft.cats.add('card');
      draft.involved.add(playerId);
      this.syncText(draft);
      return;
    }
    const loose = this.takeLooseRow(
      (row) => row.meta?.loose === 'cash' && row.meta.playerId === playerId && row.meta.reason === 'カード購入',
    );
    if (loose) {
      const bought = this.adoptLoose('card', loose, playerId);
      bought.cardName = name;
      bought.price = Math.abs(loose.meta?.delta ?? 0);
      this.draft = bought;
      this.syncText(bought);
      return;
    }
    const row = this.openDraft('card', '🃏', 'card', playerId);
    row.cardName = name;
    this.draft = row;
    this.syncText(row);
  }

  private absorbCardUse(playerId: number, cardId: string): void {
    const card = this.cardById.get(cardId);
    const defense = card?.kind === 'defense';
    const draft = this.draft;
    if (defense && draft?.kind === 'move' && draft.playerId === playerId) {
      // 赤マスの防御は同じ移動の結果なので 1 行に畳む。
      draft.effects.push(`🛡️ 「${card?.name ?? cardId}」が肩代わり`);
      draft.cats.add('card');
      this.syncText(draft);
      return;
    }
    if (defense) {
      // 妨害カードへの防御: 攻撃側の行に「無効化」を書き、防御そのものも 1 行にする。
      const attacker = draft?.kind === 'card' && draft.playerId !== playerId ? draft : null;
      if (attacker) {
        attacker.blocked = true;
        attacker.blockedBy = this.playerName(playerId);
        this.syncText(attacker);
      }
      const row = this.openDraft('card', '🛡️', 'card', playerId);
      row.cardId = cardId;
      row.stoppedCardId = attacker?.cardId;
      this.draft = row;
      this.syncText(row);
      return;
    }
    const row = this.openDraft('card', '🃏', 'card', playerId);
    row.cardId = cardId;
    this.draft = row;
    this.syncText(row);
  }

  // ---- event ---------------------------------------------------------------

  private startEvent(eventId: string, playerId: number): void {
    // 移動とイベントは別の事実なので、行も分ける（移動の行はそのまま残す）。
    const fresh = this.openDraft('event', '📰', 'event', playerId);
    fresh.eventId = eventId;
    // 行そのものにも id を残す（情報ダイアログの「📚 元ネタ」から開く。報告 174d）。
    fresh.row.eventId = eventId;
    this.openEvent = fresh;
    this.draft = fresh;
    this.syncText(fresh);
  }

  private absorbSay(fx: Extract<Fx, { t: 'say' }>): void {
    const match = CHOICE_SAY.exec(fx.text);
    if (match && this.openEvent) {
      this.openEvent.choiceLabel = match[1];
      this.draft = this.openEvent;
      this.syncText(this.openEvent);
      return;
    }
    const seat = fx.playerId ?? null;
    const name =
      fx.speaker === 'self'
        ? this.playerName(seat ?? this.ctx.actor)
        : fx.speaker === 'narrator'
          ? 'ナレーター'
          : this.speakerName(fx.speaker);
    this.pushRow({
      icon: '🗣️',
      category: 'talk',
      cats: ['talk'],
      text: `🗣️ ${name}: ${fx.text}`,
      detail: [],
      amounts: [],
      involved: seat === null ? new Set() : new Set([seat]),
    });
  }

  private absorbIndustry(industry: string, mult: number, label: string): void {
    const years = this.modYears(industry, label);
    const line = `${industryName(industry)} 収益 ×${mult.toFixed(2)}${years === null ? '' : `（${years}年）`}`;
    const draft = this.draft;
    if (draft && (draft.kind === 'event' || draft.kind === 'skill' || draft.kind === 'card')) {
      draft.effects.push(line);
      this.syncText(draft);
      return;
    }
    this.pushRow({
      icon: '📈',
      category: 'event',
      cats: ['event'],
      text: `📈 ${line}${label ? ` — ${label}` : ''}`,
      detail: [],
      amounts: [],
      involved: new Set(),
    });
  }

  private absorbCityMod(cityId: string, mult: number, years: number, label: string, kind: string): void {
    const up = kind === 'bubble' || kind === 'boom';
    const icon = up ? (kind === 'bubble' ? '📈' : '✨') : kind === 'blockade' ? '🚧' : '💥';
    const line = `${this.cityName(cityId)} 物件価格・収益 ×${mult.toFixed(2)}（${years}年）`;
    const draft = this.draft;
    if (draft && (draft.kind === 'event' || draft.kind === 'skill')) {
      draft.effects.push(line);
      this.syncText(draft);
      return;
    }
    this.pushRow({
      icon,
      category: 'event',
      cats: ['event'],
      text: `${icon} ${line}${label ? ` — ${label}` : ''}`,
      detail: [],
      amounts: [],
      involved: new Set(),
    });
  }

  private absorbSkip(playerId: number): void {
    const line = `${this.playerName(playerId)}は 1 回休み`;
    const draft = this.draft;
    if (draft && (draft.kind === 'event' || draft.kind === 'card' || draft.kind === 'skill')) {
      draft.effects.push(`🚫 ${line}`);
      draft.involved.add(playerId);
      this.syncText(draft);
      return;
    }
    this.pushRow({
      icon: '🚫',
      category: 'event',
      cats: ['event'],
      text: `🚫 ${line}`,
      detail: [],
      amounts: [],
      involved: new Set([playerId]),
    });
  }

  private absorbDestination(cityId: string): void {
    const name = this.cityName(cityId);
    const draft = this.draft;
    if (draft && (draft.kind === 'goal' || draft.kind === 'card' || draft.kind === 'event')) {
      draft.effects.push(`次の目的地 ${name}`);
      this.syncText(draft);
      return;
    }
    this.pushRow({
      icon: '🎯',
      category: 'event',
      cats: ['event'],
      text: `🎯 新しい目的地は ${name}`,
      detail: [],
      amounts: [],
      involved: new Set(),
    });
  }

  // ---- goal / errand / piper -------------------------------------------------

  private absorbGoal(playerId: number, cityId: string, bonus: number): void {
    const draft = this.openDraft('goal', '🎯', 'money', playerId);
    draft.cityId = cityId;
    draft.bonus = bonus;
    this.draft = draft;
    this.syncText(draft);
  }

  private startErrandDone(playerId: number, cityId: string, bonus: number): void {
    const draft = this.openDraft('errand', '📜', 'money', playerId);
    draft.cityId = cityId;
    draft.bonus = bonus;
    this.draft = draft;
    this.syncText(draft);
  }

  private absorbPiper(holder: number | null, level: number, message: string): void {
    const draft = this.draft;
    if (holder === null) {
      if (draft && (draft.kind === 'card' || draft.kind === 'event')) {
        draft.effects.push('🎺 取り立て屋が去った');
        this.syncText(draft);
        return;
      }
      this.pushRow({
        icon: '🎺',
        category: 'event',
        cats: ['event'],
        text: `🎺 ${message}`,
        detail: [],
        amounts: [],
        involved: new Set(),
      });
      return;
    }
    if (draft && draft.kind !== 'piper') {
      draft.effects.push(`🎺 取り立て屋 → ${this.playerName(holder)}`);
      draft.involved.add(holder);
      this.syncText(draft);
      return;
    }
    if (draft?.kind === 'piper' && draft.bonus === undefined) {
      draft.piperLevel = level;
      this.syncText(draft);
      return;
    }
    const fresh = this.openDraft('piper', '🎺', 'event', holder);
    fresh.piperLevel = level;
    this.draft = fresh;
    this.syncText(fresh);
  }

  private absorbRoulette(holder: number, from: number, to: number): void {
    const draft = this.draft;
    if (draft && draft.kind === 'piper' && draft.bonus === undefined) {
      draft.fromLevel = from;
      draft.toLevel = to;
      draft.piperLevel = to;
      this.syncText(draft);
      return;
    }
    const fresh = this.openDraft('piper', '🎺', 'event', holder);
    fresh.fromLevel = from;
    fresh.toLevel = to;
    fresh.piperLevel = to;
    this.draft = fresh;
    this.syncText(fresh);
  }

  // ---- skill / settlement / end ---------------------------------------------

  private startSkill(playerId: number, name: string, targetId?: number): void {
    const draft = this.openDraft('skill', '✨', 'event', playerId);
    draft.skillName = name;
    if (targetId !== undefined) {
      // 金額の行に出る対象なら、本文では繰り返さない（対象と結果が二度並ぶ）。
      draft.skillTarget = targetId;
      draft.involved.add(targetId);
    }
    this.draft = draft;
    this.syncText(draft);
  }

  private startSettlement(report: Extract<Fx, { t: 'year_end' }>['report']): void {
    this.closeEvent();
    const draft = this.openDraft('settle', '📊', 'money', null, null);
    draft.bonus = report.year;
    const ranking = [...report.assets].sort((a, b) => b.total - a.total || a.playerId - b.playerId);
    if (ranking[0]) {
      draft.effects.push(`首位 ${this.playerName(ranking[0].playerId)}（総資産 ${formatOkuShort(ranking[0].total)}）`);
    }
    draft.detail.push(
      `資産 ${report.assets.map((row) => `${this.playerName(row.playerId)} ${formatOkuShort(row.total)}`).join('・')}`,
    );
    if (report.headline) draft.detail.push(report.headline);
    for (const row of report.income) {
      draft.amounts.push({ playerId: row.playerId, label: this.playerName(row.playerId), delta: row.amount });
    }
    for (const row of report.assets) draft.involved.add(row.playerId);
    this.draft = draft;
    this.syncText(draft);
  }

  private startGameOver(ranking: readonly number[]): void {
    this.closeEvent();
    const draft = this.openDraft('settle', '🏁', 'event', null, null);
    draft.final = true;
    draft.effects.push(ranking.map((id, index) => `${index + 1}位 ${this.playerName(id)}`).join('・'));
    for (const id of ranking) draft.involved.add(id);
    this.draft = draft;
    this.syncText(draft);
  }

  private absorbToast(text: string): void {
    const draft = this.draft;
    if (draft) {
      if (!draft.detail.includes(text)) draft.detail.push(text);
      return;
    }
    const last = this.rows[this.rows.length - 1];
    if (last && this.rows.length > this.batchStart) {
      if (!last.detail.includes(text)) last.detail.push(text);
      return;
    }
    this.pushRow({
      icon: '📢',
      category: 'event',
      cats: ['event'],
      text: `📢 ${text}`,
      detail: [],
      amounts: [],
      involved: new Set(),
    });
  }

  // ---------------------------------------------------------------- rows

  private openDraft(
    kind: DraftKind,
    icon: string,
    category: LogCategory,
    playerId: number | null,
    actorId: number | null = this.ctx.actor,
  ): Draft {
    this.draft = null;
    const row = this.pushRow({
      actorId,
      kind,
      icon,
      category,
      cats: [category],
      text: '',
      detail: [],
      amounts: [],
      involved: playerId === null ? new Set() : new Set([playerId]),
    });
    return {
      row,
      kind,
      playerId,
      head: '',
      result: null,
      detail: [],
      cats: new Set([category]),
      involved: new Set(playerId === null ? [] : [playerId]),
      amounts: [],
      effects: [],
      soldProperties: [],
    };
  }

  /** 直前の「裸の」行（現金）を、同じ行として行動の行に育てる。 */
  private adoptLoose(kind: DraftKind, row: LogRow, playerId: number): Draft {
    const index = this.rows.lastIndexOf(row);
    if (index >= 0) this.rows.splice(index, 1);
    const entry: LogRow = {
      ...row,
      kind,
      icon: kind === 'buy' ? '🏠' : '🃏',
      category: kind === 'buy' ? 'property' : 'card',
      cats: [kind === 'buy' ? 'property' : 'card'],
      detail: [],
      meta: undefined,
    };
    this.rows.push(entry);
    return {
      row: entry,
      kind,
      playerId,
      head: '',
      result: null,
      detail: [],
      cats: new Set(entry.cats),
      involved: new Set([playerId]),
      amounts: [],
      effects: [],
      soldProperties: [],
    };
  }

  /** このバッチで作った裸の行を 1 つ取り出す（無ければ null）。 */
  private takeLooseRow(match: (row: LogRow) => boolean): LogRow | null {
    for (let i = this.rows.length - 1; i >= this.batchStart; i -= 1) {
      const row = this.rows[i];
      if (!row.meta || !match(row)) continue;
      this.rows.splice(i, 1);
      return row;
    }
    return null;
  }

  /** このバッチで作った裸の行を全部取り除く（災害の行に畳む）。 */
  private takeLooseRows(match: (row: LogRow) => boolean): void {
    for (let i = this.rows.length - 1; i >= this.batchStart; i -= 1) {
      const row = this.rows[i];
      if (!row.meta || !match(row)) continue;
      this.rows.splice(i, 1);
    }
  }

  private pushRow(input: {
    actorId?: number | null;
    kind?: GameLogKind;
    icon: string;
    category: LogCategory;
    cats: LogCategory[];
    text: string;
    detail: string[];
    amounts: LogAmount[];
    involved: Set<number>;
    meta?: RowMeta;
  }): LogRow {
    const seats = this.localSeats();
    const row: LogRow = {
      id: this.nextId++,
      year: this.ctx.year,
      month: this.ctx.month,
      kind: input.kind,
      actorId: input.actorId === undefined ? this.ctx.actor : input.actorId,
      actorLabel: null,
      category: input.category,
      cats: input.cats,
      icon: input.icon,
      text: displayNumerals(input.text),
      detail: input.detail.map(displayNumerals),
      amounts: input.amounts,
      mine: [...input.involved].some((id) => seats.includes(id)),
    };
    row.actorLabel = row.actorId === null ? null : this.playerName(row.actorId);
    if (input.meta) row.meta = input.meta;
    this.rows.push(row);
    while (this.rows.length > this.maxEntries) this.rows.shift();
    return row;
  }

  private closeEvent(): void {
    if (this.openEvent) {
      this.syncText(this.openEvent);
      this.openEvent = null;
    }
    if (this.draft?.kind === 'event') this.draft = null;
  }

  private addAmount(draft: Draft, playerId: number, delta: number): void {
    const existing = draft.amounts.find((amount) => amount.playerId === playerId);
    if (existing) existing.delta += delta;
    else draft.amounts.push({ playerId, label: this.playerName(playerId), delta });
    draft.involved.add(playerId);
  }

  // ---------------------------------------------------------------- text

  private syncText(draft: Draft): void {
    const name = draft.playerId === null ? '' : this.playerName(draft.playerId);
    switch (draft.kind) {
      case 'move': {
        const where = draft.toNode ? this.nodeName(draft.toNode) : '?';
        draft.head = draft.via ? `🌀 ${name} → ${where}（${WARP_JA[draft.via]}）` : `📍 ${name} → ${where}`;
        const parts: string[] = [];
        parts.push(...draft.effects);
        draft.result = parts.length > 0 ? parts.join('・') : null;
        break;
      }
      case 'card': {
        if (draft.stoppedCardId !== undefined) {
          draft.head = `🛡️ ${name}の「${draft.cardId ? this.cardName(draft.cardId) : '防御カード'}」が「${this.cardName(draft.stoppedCardId)}」を無効化`;
          draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
          break;
        }
        if (draft.cardId !== undefined && this.cardById.get(draft.cardId)?.kind === 'defense') {
          // 赤マス・取り立ての防御など、攻撃カードを伴わない防御。
          draft.head = `🛡️ ${name}の「${this.cardName(draft.cardId)}」が被害を無効化`;
          draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
          break;
        }
        if (draft.cardId !== undefined) {
          // 使用したカード。結果は「→」でつなぐ（原因 → 結果の順に読める）。
          const parts: string[] = [];
          if (draft.blocked) {
            parts.push(draft.blockedBy ? `${draft.blockedBy}の防御カードに無効化された` : '防御カードに無効化された');
          }
          parts.push(...draft.effects);
          draft.head = `🃏 ${name}が「${this.cardName(draft.cardId)}」を使用${parts.length > 0 ? ` → ${parts.join('・')}` : ''}`;
          draft.result = null;
          break;
        }
        // 売り場で買ったカード。
        const price = draft.price === undefined ? '' : ` ${formatOkuShort(draft.price)}で`;
        draft.head = `🃏 ${name}が「${draft.cardName ?? 'カード'}」を${price}購入`;
        draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
        break;
      }
      case 'buy': {
        draft.head = `🏠 ${name}が ${this.propertyLabel(draft.propertyId)}を${draft.price === undefined ? '' : ` ${formatOkuShort(draft.price)}で`}購入`;
        const notes: string[] = [];
        if (draft.monopoly) notes.push('独占達成・決算収益2倍');
        notes.push(...draft.effects);
        draft.result = notes.length > 0 ? notes.join('・') : null;
        break;
      }
      case 'sell': {
        if (draft.soldProperties.length > 1) {
          const total = draft.soldProperties.length;
          draft.head = `🏚️ ${name}が物件${total}件を売却`;
          draft.result = draft.soldProperties.join('・');
        } else {
          draft.head = `🏚️ ${name}が ${this.propertyLabel(draft.propertyId)}を ${formatOkuShort(draft.price ?? 0)}で売却`;
          draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
        }
        break;
      }
      case 'buyout': {
        const from = draft.fromId === undefined ? '' : `${this.playerName(draft.fromId)}から `;
        draft.head = `🤝 ${name}が ${from}${this.propertyLabel(draft.propertyId)}を ${formatOkuShort(draft.price ?? 0)}で買収`;
        const notes: string[] = [];
        if (draft.brokeMonopoly) notes.push('独占崩壊');
        if (draft.monopoly) notes.push('独占達成');
        notes.push(...draft.effects);
        draft.result = notes.length > 0 ? notes.join('・') : null;
        break;
      }
      case 'goal': {
        draft.head = `🎯 ${name}が ${this.cityName(draft.cityId)} に一番乗り`;
        draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
        break;
      }
      case 'errand': {
        draft.head = `📜 ${name}が ${this.cityName(draft.cityId)} の寄り道依頼を達成`;
        draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
        break;
      }
      case 'piper': {
        if (draft.bonus !== undefined && draft.skillName) {
          draft.head = `${draft.bonus < 0 ? '👑' : '🎁'} ${name}：${draft.skillName}`;
          draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
          break;
        }
        if (draft.fromLevel !== undefined && draft.toLevel !== undefined) {
          draft.head =
            draft.fromLevel === draft.toLevel
              ? `🎺 ${PIPER_FORMS[draft.toLevel - 1].nameJa}のまま（${name}）`
              : `🎺 取り立て屋が ${PIPER_FORMS[draft.fromLevel - 1].nameJa} → ${PIPER_FORMS[draft.toLevel - 1].nameJa} に変身（${name}）`;
          draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
          break;
        }
        const form = PIPER_FORMS[Math.min(3, Math.max(1, draft.piperLevel ?? 1)) - 1];
        draft.head = `🎺 ${name} に ${form.nameJa} が憑いた`;
        draft.result = draft.effects.length > 0 ? draft.effects.join('・') : null;
        break;
      }
      case 'skill': {
        const parts = draft.effects.slice();
        if (draft.skillTarget !== undefined && !draft.amounts.some((row) => row.playerId === draft.skillTarget)) {
          parts.unshift(`対象 ${this.playerName(draft.skillTarget)}`);
        }
        draft.head = `✨ ${name}が固有技「${draft.skillName ?? '?'}」を発動${parts.length > 0 ? ` → ${parts.join('・')}` : ''}`;
        draft.result = null;
        break;
      }
      case 'event': {
        const title = draft.eventId === undefined ? '?' : this.eventById.get(draft.eventId)?.title ?? draft.eventId;
        draft.head = `📰 イベント「${title}」`;
        const parts: string[] = [];
        if (draft.choiceLabel) parts.push(`${name}は「${draft.choiceLabel}」を選択`);
        parts.push(...draft.effects);
        draft.result = parts.length > 0 ? parts.join(' → ') : null;
        break;
      }
      case 'settle': {
        if (draft.final) {
          draft.head = '🏁 ゲーム終了';
          draft.result = draft.effects.join('・');
          break;
        }
        draft.head = `📊 ${draft.bonus}年目の決算`;
        draft.result = draft.effects.join(' ／ ');
        break;
      }
      default:
        break;
    }
    const joiner =
      draft.kind === 'event' || draft.kind === 'settle' ? '：' : '（';
    draft.row.icon = draft.head.slice(0, 2) || draft.row.icon;
    draft.row.text =
      draft.result === null || draft.result === ''
        ? draft.head
        : joiner === '：'
          ? `${draft.head}：${draft.result}`
          : `${draft.head}（${draft.result}）`;
    draft.row.detail = dedupe(draft.detail).map(displayNumerals);
    draft.row.amounts = draft.amounts.slice();
    draft.row.cats = [...draft.cats];
    const seats = this.localSeats();
    draft.row.mine = [...draft.involved].some((id) => seats.includes(id));
  }

  // ---------------------------------------------------------------- lookups

  private playerName(playerId: number | null | undefined): string {
    if (playerId === null || playerId === undefined) return '誰か';
    const seats = this.localSeats();
    if (seats.length === 1 && seats[0] === playerId) return 'あなた';
    const player = this.state?.players[playerId];
    if (!player) return `プレイヤー${playerId + 1}`;
    if (!player.isCpu) return player.name;
    return this.data.characters.find((entry) => entry.id === player.characterId)?.nameJa ?? player.name;
  }

  private nodeName(nodeId: string): string {
    const node = this.nodeById.get(nodeId);
    if (!node) return nodeId;
    if (node.cityId) return this.cityName(node.cityId);
    return SQUARE_SHORT[node.kind] ?? SQUARE_JA[node.kind] ?? node.kind;
  }

  private cityName(cityId: string | undefined): string {
    if (!cityId) return 'どこか';
    return this.cityById.get(cityId) ?? cityId;
  }

  private propertyLabel(propertyId: string | undefined): string {
    if (!propertyId) return '物件';
    const ref = this.propertyById.get(propertyId);
    return ref ? `${ref.cityName}の「${ref.name}」` : `「${propertyId}」`;
  }

  private cardName(cardId: string): string {
    return this.cardById.get(cardId)?.name ?? cardId;
  }

  private modYears(industry: string, label: string): number | null {
    const mods = this.state?.industryMods ?? [];
    for (let i = mods.length - 1; i >= 0; i -= 1) {
      if (mods[i].industry === industry && mods[i].label === label) return mods[i].yearsLeft;
    }
    return null;
  }

  private speakerName(speaker: string): string {
    if (speaker.startsWith('char:')) {
      const id = speaker.slice(5);
      return this.data.characters.find((entry) => entry.id === id)?.nameJa ?? 'ゲスト';
    }
    if (speaker.startsWith('npc:')) {
      const id = speaker.slice(4);
      return this.data.npcs.find((entry) => entry.id === id)?.nameJa ?? id;
    }
    return speaker;
  }
}

const INDUSTRY_JA: Record<string, string> = {
  agri: '農林水産',
  food: '食品・飲食',
  tourism: '観光・ホテル',
  industry: '工業・製造',
  tech: 'IT・AI',
  finance: '金融',
  energy: '資源・エネルギー',
  shipping: '物流・海運',
  media: '娯楽・メディア',
};

function industryName(industry: string): string {
  return INDUSTRY_JA[industry] ?? industry;
}

function dedupe(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) if (!out.includes(value)) out.push(value);
  return out;
}
