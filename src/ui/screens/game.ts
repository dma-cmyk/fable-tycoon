import { Audio, bgmForEvent, voiceKeyOf, type BgmName } from '../../audio/audio';
import { cardNarrationFor, destination as destinationNarration, errandNarration, NARRATION } from '../../audio/narration';
import { cardHandNote, cardUseBlockReason, isAutoCard } from '../../core/cardRules';
import { piperMessageNarration } from '../../core/eventSpeech';
import {  actorOf, annualIncome, distance, netWorth, type PublicState } from '../../core/engine';
import { canUseSkill, skillRequirementUnmet } from '../../core/skills';
import { sellPrice } from '../../core/economy';
import { saleUpdateDiverged, type SellReason } from '../../core/sellAdvice';
import { REALMS } from '../../core/realm';
import { wrapDx } from '../../core/geo';
import type {Action, Fx, GameEventDef, MoveOption, RealmId, SpeakerRef} from '../../core/types';
import { stepGateAllowed } from '../stepPacing';
import { GAME_DATA } from '../../data/index';
import type { EmoteEvent, LobbyView, ServerMsg } from '../../net/protocol';
import { FX_MS, type ConnectionState, type ReplayedSnapshot, type Session } from '../../net/session-types';
import { MapView, moveKindChip, type MapAssets, type MapCameraState, type SquareInspectEvent } from '../../render/map';
import { loadMapAssets, type AssetProgress } from '../../render/assets';
import { loadingLine, prefetchCardArt, prefetchEventArt } from '../assetPreload';
import {
  assetUrl,
  cardArtUrl,
  characterSprite,
  charsById,
  displayPlayerName,
  citiesById,
  cityNodeId,
  cityOfNode,
  countryFlag,
  emotesById,
  eventsById,
  formatDelta,
  formatOku,
  formatOkuCompact,
  formatOkuCompactShort,
  formatOkuShort,
  formatTurnLabel,
  nodesById,
  nodeLabel,
  playerColor,
  propertiesById,
  realmLabel,
  realmOfNode,
  transportSummary,
  REALM_ICON,
  seatColor,
  speakerName,
  speakerSprite,
} from '../format';
import { avatar, h, iconButton, uiIcon, type ModalHandle } from '../dom';
import { hudDestinations, realmChipModel, type DestTarget, type HudDestinations, type RealmView } from '../realmHud';
import { fullscreenSupported, isFullscreen, toggleFullscreen } from '../fullscreen';
import { rubyName } from '../ruby';
import { tapWord } from '../pointer';
import { fitTextOneLine } from '../fitText';
import { placeDestinationArrow } from '../destArrow';
import {
  effectiveTempoLevel,
  effectiveUiSettings,
  saveUiSettings,
  uiSettings,
  readMute,
  writeMute,
  type MuteFlags,
} from '../settings';
import { isIdenticalResync, type ResyncWatermark } from '../resync';
import { raceWithTimeout, voiceBudgetMs, voicePlaybackRate } from '../../audio/voiceBudget';
import { ChatPanel } from '../components/chatPanel';
import { EmotePalette } from '../components/emotePalette';
import { DiceOverlay } from '../components/diceOverlay';
import { PiperShow } from '../components/piperShow';
import { piperFormScene, piperHandoverScene } from '../piperArt';
import { SkillCutin, openSkillCommand, openSkillTargetDialog } from '../components/skillCutin';
import { OutcomeShow } from '../components/outcomeShow';
import { outcomeHoldMs, summarizeOutcome, type OutcomeSource } from '../outcomeSummary';
import { PIPER_FORMS } from '../../core/piperLines';
import { TurnTimer } from '../components/turnTimer';
import { EventPanel } from '../components/eventPanel';
import { EndingTalkStage } from '../components/endingTalkStage';
import { MessageWindow } from '../components/messageWindow';
import { displayNumerals } from '../displayNumerals';
import { CitySheetHandle, openCitySheet, planBulkPurchase, type PurchaseProgress } from '../components/citySheet';
import { openCardsDialog } from '../components/cardsDialog';
import { openOwnedDialog } from '../components/ownedDialog';
import { openPropertyCatalog } from '../components/propertyCatalog';
import { openInfoDialog, formatLogAmount, type NewsLogEntry } from '../components/infoDialog';
import { openEventMetaDialog } from '../components/eventMeta';
import { openAssetHistory } from '../components/assetHistory';
import { GameLog, type GameLogEntry } from '../gameLog';
import { TurnDigest } from '../components/turnDigest';
import { StepGate, type StepGateAmount, type StepGateInfo, type StepGateLine } from '../components/stepGate';
import { ChronicleLog } from '../chronicleLog';
import { openSquareLegendDialog } from '../components/squareLegend';
import { openYearEndDialog, type YearEndHandle } from '../components/yearEndDialog';
import { openShopDialog, openShopPreview, type ShopHandle } from '../components/shopDialog';
import { FINAL_YEAR_BANNER_MS, showFinalYearBanner, type FinalYearBannerHandle } from '../components/finalYearBanner';
import { showErrandCutin, type ErrandCutinHandle } from '../components/errandCutin';
import { MapScreen } from '../components/mapScreen';
import { isPointOutsideBox, placeEdgeHint } from '../edgeHint';
import { buyoutQuote, canUseUnderdog, finalYearNarration, isFinalYearActive, isFinalStretch } from '../../core/showdown';
import { endGameFinalYear, isUnlimitedYears, plannedFinalYear } from '../../core/years';
import { buildEndingTalk } from '../../core/endingTalk';
import { describeBoardNode, squareInfoOf, squareTileUrl, tileThumb } from '../squareInfo';
import { JOY_SPRITE_IDS, LANDMARK_FILES, SAD_SPRITE_IDS } from '../assetManifest';
import { animateCounter, confettiBurst, motionReduced, watchMotionPreference } from '../motion';
import { extraMapView, type MapViewId } from '../mapMotion';
import { myPlayerIds, playerToSeat, seatToPlayer } from '../session-map';
import { cardDepartureText, vehicleForDice } from '../vehicles';
import {
  openCardTargetDialog,
  openDiscardDialog,
  openSellDialog,
  type SellOmakaseConfirm,
  type SellOmakaseRun,
} from '../components/phaseDialogs';
import { openPlayerMenu, openPlayerRoster, type PlayerView } from '../components/playerMenu';
import { playEmoteVoice, resolveEmoteLines } from '../components/emotePlayback';
import { ResultScreen } from './result';
import { FxPlayer, type FxUpdate, type PlaybackControl, type StepPauseInfo } from '../fxPlayer';
import { decideEventChoicePress, decidePendingChoiceFlush } from '../eventChoiceFlow';
import { FxDirector } from '../fx/fxDirector';
import { createFxAnchors } from '../fx/fxAnchor';
import { cashCue } from '../fx/fxMoney';
import { effectiveFxIntensity } from '../fx/fxIntensity';
import type { CueHandle, FxCue } from '../fx/fxTypes';
// Slice B cues register themselves on module load (fxDirector's registry).
import '../fx/fxEventCue';
import '../fx/fxCardCue';
import { provideBuyoutCast } from '../fx/fxSplash';
// Slice C: board cues + the pan-only camera helper (F08/F17/F19/F20/F22/F24).
import { provideGoalCelebrate, rouletteStepMs } from '../fx/fxWorld';
import { panOnly } from '../fx/fxCamera';
import { bounceSpeakerPlate, lineSpriteFor, speakerMoodForLineKey } from '../fx/fxCharacter';
// Slice D: rank/almanac cues (F06/F11 register their kinds), F18 SE mapping.
import { provideFxSeatLookup, trackLeader, trailClass, type LeaderWatch } from '../fx/fxRank';
import { coronationAfterTalk, GAME_OVER_OPENING, startCoronation } from '../fx/fxCeremony';
import { currentFxProfile } from '../fx/fxIntensity';
import { emoteSfx, shopSfx, trainHornDue, warpSfx } from '../fx/fxSe';
import {
  shouldTapWait,
  compactDramaMs,
  cutsVoice,
  estimateSayVoiceMs,
  EVENT_TAP_TIMEOUT_MS,
  eventReadFloor,
  eventSayBudgetMs,
  eventVoiceTailMs,
  isEventUpdate,
  isUnhurried,
  SAY_VOICE_TAIL_MS,
  CALM_SAY_TAIL_MS,
  playbackTempoLevel,
  sayHoldMs,
} from '../cpuPacing';
import { cityMoveInfo, moveChipPriceLabel, safeMoveRecommendation, shopCardPriceLabel, shopCardPriceInfo, type CityMoveInfo } from '../moveChipInfo';
import {
  countMoveFilters,
  matchesMoveFilter,
  MOVE_QUICK_FILTERS,
  pickShownRecommendation,
  pinErrandFirst,
  type MoveFilterEntry,
  type MoveQuickFilter,
} from '../moveFilters';
import type { App } from '../app';
import type { ScreenHandle } from './types';
import { resetHorizontalScroll } from '../scrollGuard';
import { coalesceHud, fitTextCached, setHidden, setText } from '../hudScheduler';

export interface GameScreenOptions {
  app: App;
  session: Session;
}

type TransientKind = 'target' | 'skill' | 'discard' | 'sell';

interface TransientModal {
  kind: TransientKind;
  cardId: string | null;
  handle: ModalHandle;
}

/** 確認済みのおまかせ売却。1 件ずつ送り、次の状態更新を待ってから次を送る。 */
interface SellQueue {
  playerId: number;
  advisorId: string;
  reason: SellReason;
  advice: string;
  items: { propertyId: string; amount: number }[];
  index: number;
  /** 直前に送った物件。状態更新で所有が外れるまで次を送らない。 */
  lastSentPropertyId: string | null;
  /** 直前に送ったときの seq。受理済みの状態更新より前には進めない。 */
  lastSentSeq: number;
  /** 直前の売却で予想される現金。代行などでずれたら列を捨てる。 */
  expectedCashAfter: number | null;
}

const ERROR_JA: Record<string, string> = {
  bad_version: 'ゲームのバージョンが一致しません。再読み込みしてください。',
  no_room: 'ルームが見つかりません。',
  room_full: 'ルームが満員です。',
  not_host: 'ホストだけが操作できます。',
  not_your_turn: 'いまはあなたの番ではありません。',
  stale: '画面が古くなっていました。同期します…',
  illegal: 'その操作はできません。',
  bad_request: '送信内容に問題がありました。',
  rate_limited: '少し待ってからもう一度送ってください。',
  already_started: 'すでにゲームが始まっています。',
  character_taken: 'そのキャラクターは選ばれています。',
};

/** 背景色が明るいマス種（番号の文字を濃色にする）。moveKindChip の色と対応。 */
const LIGHT_KIND_COLORS = new Set(['#ffc72f', '#ffa63d', '#ffd84a']);

export class GameScreen implements ScreenHandle {
  readonly el: HTMLElement;
  private readonly app: App;
  private readonly session: Session;
  private readonly canvas: HTMLCanvasElement;
  private map: MapView | null = null;
  private state: PublicState | null = null;
  private seq = 0;
  private latestSeq = -1;
  private appliedSeq = -1;
  private latestGen = 0;
  private appliedGen = -1;
  private appliedWatermark: ResyncWatermark | null = null;
  private lastDestinationBannerAt = 0;
  private mapReady = false;
  private readonly pendingMessages: ServerMsg[] = [];
  private deadline: number | null = null;
  private latestDeadline: number | null = null;
  /**
   * A `turn_timer` for a decision whose state is still queued behind fx. The update was sent while
   * the acting seat was catching up (deadline null); the real deadline arrived later, so it must
   * override the update's payload when that state is finally adopted.
   */
  private pendingTurnTimer: { seq: number; deadline: number | null } | null = null;
  private lobby: LobbyView | null = null;
  private mySeat: number | null = null;
  private actionPending = false;
  private pendingTimer = 0;
  private destroyed = false;
  private sessionBound = false;
  private initialFocused = false;
  private fxBusy = false;
  /** Event id whose art has already been started ahead of the stage opening. */
  private prefetchedEventId: string | null = null;
  private lastHumanTurn: number | null = null;
  private readonly unsubscribeFns: (() => void)[] = [];
  private readonly muteCache = new Map<number, MuteFlags>();
  private flaggedSeats = new Set<number>();
  private readonly fxPlayer: FxPlayer;
  private readonly fx: FxDirector;
  private readonly dice: DiceOverlay;
  private readonly piperShow: PiperShow;
  private readonly skillCutin: SkillCutin;
  /** 固有技・イベントの結果を盤面で見せる帯（マップ演出は OutcomeShow が行う）。 */
  private readonly outcomeShow = new OutcomeShow();
  /** 直前に再生した固有技が CPU の小さな帯だったか（結果表示も短くする）。 */
  private lastSkillCompact = false;
  /** 直近に開いたイベント id / 見出し（replay で before が無いとき用）。 */
  private lastOpenedEventId: string | null = null;
  private lastOpenedEventTitle: string | null = null;
  private skillButton: HTMLButtonElement | null = null;
  private readonly timer: TurnTimer;
  private readonly chat: ChatPanel;
  private readonly emotes: EmotePalette;
  private readonly eventPanel: EventPanel;
  private readonly gameLog = new GameLog({
    data: GAME_DATA,
    localSeats: () => this.myPlayerIds(),
  });
  /** 「直前の手番」: the last finished turn's action lines, from `gameLog` verbatim. */
  private readonly turnDigest = new TurnDigest();
  /** 一歩ずつ: the 次へ slip and the log rows of each update it can describe. */
  private readonly stepGate = new StepGate();
  private readonly stepRows = new Map<number, { start: number; end: number }>();
  /** Hotseat seat whose 「▶ X の番をはじめる」 overlay just showed (R7: no second slip). */
  private handoffShownForPlayer: number | null = null;
  private lastPresentedTurn: number | null = null;
  private digestCursorId = 0;
  /** 400行のログ上限に影響されない、年表用の大きな出来事だけの記録（表示専用）。 */
  private readonly chronicle = new ChronicleLog();
  /** 対局中に開いた資産推移。手番の選択が必要になったら閉じる。 */
  private assetChartModal: ModalHandle | null = null;
  private assetChartOpenedOnOwnTurn = false;
  private readonly newsLog: NewsLogEntry[] = [];
  private readonly rankBubbles = new Map<number, { text: string; expires: number }>();
  private citySheet: CitySheetHandle | null = null;
  private citySheetCityId: string | null = null;
  private citySheetBuyMode = false;
  /** 行き先えらびから開いた読み取り専用シートの候補ノード（手番が変わったら閉じる）。 */
  private destPreviewNodeId: string | null = null;
  private shopPreview: ModalHandle | null = null;
  private transient: TransientModal | null = null;
  private sellQueue: SellQueue | null = null;
  private yearEnd: YearEndHandle | null = null;
  /** 復元・再接続のスナップショットで開いた決算は取材を朗読しない（企画 §6）。 */
  private yearEndTextOnly = false;
  private shop: ShopHandle | null = null;
  private bulkBuyCityId: string | null = null;
  private bulkBuyQueue: string[] = [];
  /** Shared single/bulk purchase lock; the sheet disables every buy control while set. */
  private purchase: PurchaseProgress | null = null;
  private purchaseIds: string[] = [];
  private cityPick: { cardId: string; options: Set<string> } | null = null;
  private cityPickMarkers: HTMLElement | null = null;
  private readonly cityPickMarkerByNode = new Map<string, HTMLElement>();
  private cityPickRaf = 0;
  private viewRealm: MapViewId = 'world';
  private manualView = false;
  private playerRealm: RealmId | 'world' = 'world';
  private lastMonthShown: number | null = null;
  /** Last destination rendered into the HUD chips, so the ruby nodes are not rebuilt. */
  private hudDestKey = '';
  private hudPlateDestKey = '';
  /** Realm the always-on realm chip is describing (also the world-map tab it opens). */
  private realmChipRealm: RealmId | 'world' = 'world';
  /** Last ranking roster/order rendered, so an unchanged list is not rebuilt. */
  private rankingSignature = '';
  private readonly lastValues = new Map<string, number>();
  private portraitBaseSrc = '';
  private portraitVariantTimer = 0;
  private turnBannerTimer = 0;
  private monthFlipTimer = 0;
  private stepsTimer = 0;
  private rouletteFinish: ((skipped: boolean) => void) | null = null;
  private rouletteTimer = 0;
  private rouletteInterval = 0;
  private resultScreen: ResultScreen | null = null;
  private activeEventBgm: BgmName | null = null;
  private currentBgm: BgmName | null = null;
  private bannerTimer = 0;
  /**
   * Transient banners/toasts that must not be drawn over the event stage. The stage owns the
   * screen while it is open, so a banner raised then (or already visible when it opened) is kept
   * and shown after `eventPanel.hide()`. Presentation only: no fx order or timing changes.
   */
  private deferredGameBanner: string | null = null;
  private deferredFloatTexts: { nodeId: string; text: string; color: string }[] = [];
  private handoffTimer = 0;
  private hudTimer = 0;
  private returnToActorTimer = 0;
  private mapAssets: MapAssets | null = null;
  private mapScreen: MapScreen | null = null;
  private mapScreenOpen = false;
  private playCameraSnapshot: MapCameraState | null = null;
  private lastActionableMine = false;
  private lastActionableActor = -1;
  private emoteQueue: EmoteEvent[] = [];
  private emotePlaying = false;
  /** 決算パーティー（エンディング会話）を出したか。出した後の win/lose say は重複なので流さない。 */
  private endingTalkPlayed = false;
  private endingTalkStage: EndingTalkStage | null = null;
  private transientMsgPending = false;
  /** F03: the running result stamp of the open event; `event_close` closes it immediately. */
  private eventResultCue: CueHandle | null = null;
  /** F11: the coronation cue; closed before the result screen / on destroy. */
  private coronationCue: CueHandle | null = null;
  /** F06 の「首位交代」帯。結果の帯と重ならないよう、結果表示の直前に閉じる。 */
  private leaderCue: CueHandle | null = null;
  /** 結果の帯を出している間は「自分のコマへ」を出さない（スキップ案内との重なり防止）。 */
  private outcomeShowing = false;
  /** F06: last total-assets leader seen (always updated, even when its banner is suppressed). */
  private leaderWatch: LeaderWatch | null = null;
  /** F18: round of the last rail horn (at most one per three rounds). */
  private lastTrainHornRound: number | null = null;
  /**
   * True once an event's result was offered as a tap-to-continue page. The first result line of
   * the sequence waits for the player; later lines advance on their voice so one event cannot
   * demand a tap per sentence.
   */
  private eventResultTapped = false;
  /** One pick highlight per CPU event (its reply line arrives once). */
  private cpuChoiceHighlighted = false;
  /** True when this client sent the event's choice (a human's own decision). */
  private eventChosenByHuman = false;
  /** The event on screen has choices, and was opened by a CPU (no tap waits for those). */
  private eventHasChoices = false;
  private eventOpenedByCpu = false;
  private suppressMapTapUntil = 0;
  private pendingPhaseEnd: 'end_buy' | 'end_shop' | null = null;
  /** 何も買えない駅の通知: トーストを読ませてから end_buy を送るための保留。 */
  private emptyBuyNudge: { cityId: string; timer: number } | null = null;
  /** Local/solo: a choice clicked while the intro lines played, sent once the fx queue drains. */
  private pendingEventChoice: number | null = null;
  /** The event id the pending press belongs to (null when nothing is pending). */
  private pendingEventChoiceEventId: string | null = null;
  /**
   * The update's own state while its event stage is open (the state the stage was opened with).
   * The adopted `state` still belongs to the previous update during the intro narration, so the
   * event readiness must not read it (報告 172).
   */
  private eventStageState: PublicState | null = null;
  private handoffResolve: (() => void) | null = null;
  private errandCutin: ErrandCutinHandle | null = null;
  /** イベントステージ中に来た寄り道カットイン（閉じてから出す）。 */
  private pendingErrandCutin: (() => void) | null = null;
  private moveOnlyCities = false;

  private readonly yearChip: HTMLElement;
  private readonly turnChip: HTMLElement;
  private readonly destChip: HTMLButtonElement;
  private readonly destText: HTMLElement;
  private readonly destDistance: HTMLElement;
  private readonly errandChip: HTMLButtonElement;
  private readonly errandName: HTMLElement;
  private readonly errandSteps: HTMLElement;
  private readonly errandBonus: HTMLElement;
  private readonly rankingHost: HTMLElement;
  private readonly portraitHost: HTMLElement;
  private readonly portraitImage: HTMLImageElement;
  private readonly portraitName: HTMLElement;
  private readonly portraitSub: HTMLElement;
  private readonly msgWindow: MessageWindow;
  private readonly moneyHost: HTMLElement;
  private readonly primary: HTMLButtonElement;
  private readonly primaryIcon: HTMLElement;
  private readonly primaryLabel: HTMLElement;
  private readonly primaryKeyHint: HTMLElement;
  private readonly moveOptionsHost: HTMLElement;
  private readonly cardBadge: HTMLElement;
  private readonly statusChip: HTMLElement;
  private readonly miniMapCanvas: HTMLCanvasElement;
  private readonly recenterButton: HTMLButtonElement;
  private readonly recenterPortrait: HTMLElement;
  private readonly actorRecenterButton: HTMLButtonElement;
  private readonly recenterDock: HTMLElement;
  private readonly edgeHint: HTMLButtonElement;
  private readonly edgeHintPortrait: HTMLElement;
  private readonly edgeHintArrow: HTMLElement;
  private recenterPortraitId = -1;
  private readonly mapButton: HTMLButtonElement;
  private readonly pcRankingSlot: HTMLElement;
  private readonly pcCommFab: HTMLButtonElement;
  private readonly pcCommBadge: HTMLElement;
  private readonly pcCommDrawer: HTMLElement;
  private readonly pcCommTabChat: HTMLButtonElement;
  private readonly pcCommTabEmote: HTMLButtonElement;
  private readonly pcCommBody: HTMLElement;
  private pcCommTab: 'chat' | 'emote' = 'chat';
  private pcCommUnread = 0;
  private readonly squareInspectCard: HTMLElement;
  private moveSelection: string | null = null;
  private moveOptionsKey = '';
  private moveOptionsCache: MoveOption[] = [];
  /** 目的地（異世界では出口）までの残りホップ数（候補ノードID → 距離、不明は null）。 */
  private moveRemain = new Map<string, number | null>();
  /** 距離の向き先。異世界では最寄りの出口。 */
  private moveRemainTarget: 'destination' | 'exit' = 'destination';
  /** 駅チップの価格・所有者情報（候補ノードID → 情報）。候補か所持金が変わったときだけ作り直す。 */
  private moveChipInfoCache = new Map<string, CityMoveInfo>();
  /** 100件超の候補を絞るクイックフィルタ（「買える駅」「青・カード」「依頼」）。 */
  private moveQuickFilter: MoveQuickFilter = 'all';
  /** スマホでは絞り込みボタン群を畳んでおき、地図を広く見せる（報告182a）。 */
  private moveFiltersOpen = false;
  /** 目的地までの近さ順位（ピン留めした依頼駅でも「近い #N」が正しく出るように）。 */
  private moveNearRank = new Map<string, number>();
  private recommendedMoveNodeId: string | null = null;
  private readonly loading: HTMLElement;
  private readonly loadingText: HTMLElement;
  private readonly loadingBar: HTMLElement;
  private readonly loadingFill: HTMLElement;
  private readonly retryButton: HTMLButtonElement;
  private readonly loadingHome: HTMLButtonElement;
  private readonly connBanner: HTMLElement;
  private readonly connText: HTMLElement;
  private readonly connAction: HTMLButtonElement;
  private readonly gameBanner: HTMLElement;
  private readonly handoffBackdrop: HTMLElement;
  private readonly handoff: HTMLElement;
  private readonly handoffName: HTMLElement;
  private readonly handoffAvatar: HTMLElement;
  private readonly handoffStartBtn: HTMLButtonElement;
  private readonly skipHint: HTMLElement;
  private readonly commDock: HTMLElement;
  private readonly commMergedButton: HTMLButtonElement;
  private commChooser: HTMLElement | null = null;
  private commChooserOutside: ((event: PointerEvent) => void) | null = null;
  private readonly hudIcons: HTMLElement;
  private readonly timerHost: HTMLElement;
  private readonly bottomBar: HTMLElement;
  private readonly topbar: HTMLElement;
  private readonly mapWrap: HTMLElement;
  private readonly emoteHost: HTMLElement;
  private readonly playerPlate: HTMLButtonElement;
  private readonly playerPlateAvatar: HTMLElement;
  private readonly playerPlateName: HTMLElement;
  private readonly playerPlateSub: HTMLElement;
  private readonly playerPlateCash: HTMLElement;
  private readonly playerPlateDest: HTMLElement;
  private readonly playerPlateDestIcon: HTMLElement;
  private readonly playerPlateDestName: HTMLElement;
  private readonly playerPlateDestSteps: HTMLElement;
  private readonly realmChip: HTMLButtonElement;
  private readonly finalYearChip: HTMLElement;
  private finalYearBanner: FinalYearBannerHandle | null = null;
  private readonly turnBanner: HTMLElement;
  private readonly turnBannerAvatar: HTMLElement;
  private readonly turnBannerName: HTMLElement;
  private readonly turnBannerSub: HTMLElement;
  private readonly monthFlip: HTMLElement;
  private readonly monthFlipIcon: HTMLElement;
  private readonly monthFlipValue: HTMLElement;
  private readonly rouletteOverlay: HTMLElement;
  private readonly rouletteImage: HTMLImageElement;
  private readonly rouletteBadge: HTMLElement;
  private readonly rouletteName: HTMLElement;
  private readonly rouletteCountry: HTMLElement;
  private readonly rouletteLandmark: HTMLImageElement;
  private readonly stepsCounter: HTMLElement;
  private readonly destArrow: HTMLElement;
  private readonly confettiHost: HTMLElement;
  private readonly cityPickBanner: HTMLElement;
  private readonly cityPickText: HTMLElement;
  private readonly portraitRank: HTMLElement;

  constructor(options: GameScreenOptions) {
    this.app = options.app;
    this.session = options.session;

    this.canvas = h('canvas', { class: 'map-canvas', attrs: { 'aria-label': '世界地図' } });
    this.mapWrap = h('div', { class: 'map-wrap' }, this.canvas);
    this.yearChip = h('span', { class: 'chip chip-gold game-year-chip', text: '1年目 4月' });
    this.turnChip = h('span', { class: 'chip chip-dark game-turn-chip', text: 'ターン 1 / 36' });
    this.destText = h('span', { class: 'dest-name', text: '目的地' });
    this.destDistance = h(
      'span',
      { class: 'dest-distance' },
      h('span', { class: 'dest-distance-label', text: '・あと' }),
      h('span', { class: 'dest-distance-value', text: '—' }),
      h('span', { class: 'dest-distance-unit', text: 'マス' }),
    );
    this.destChip = h(
      'button',
      {
        class: 'chip chip-blue dest-chip',
        attrs: { type: 'button', 'aria-label': '目的地をマップで表示' },
        on: { click: () => this.focusDestination() },
      },
      h('span', { class: 'dest-icon', text: '🎯', attrs: { 'aria-hidden': 'true' } }),
      this.destText,
      this.destDistance,
    );
    this.errandName = h('span', { class: 'errand-name', text: '依頼' });
    this.errandSteps = h('span', { class: 'errand-steps', text: 'あと—' });
    this.errandBonus = h('span', { class: 'errand-bonus', text: '—' });
    this.errandChip = h(
      'button',
      {
        class: 'chip errand-chip',
        attrs: {
          type: 'button',
          hidden: 'hidden',
          'aria-label': '寄り道の依頼をマップで表示',
          'aria-live': 'polite',
        },
        on: { click: () => this.focusErrand() },
      },
      h('span', { class: 'errand-icon', text: '📜', attrs: { 'aria-hidden': 'true' } }),
      this.errandName,
      this.errandSteps,
      this.errandBonus,
    );
    this.statusChip = h('span', { class: 'chip chip-small status-chip game-turn-label', text: '' });

    this.timer = new TurnTimer();
    this.timerHost = this.timer.el;

    this.playerPlateAvatar = h('span', { class: 'player-plate-avatar' });
    this.playerPlateName = h('span', { class: 'player-plate-name', text: '' });
    this.playerPlateSub = h('span', { class: 'player-plate-sub', text: '所持金' });
    this.playerPlateCash = h('strong', { class: 'player-plate-cash', text: '—' });
    this.playerPlateDestName = h('span', { class: 'player-plate-dest-name', text: '目的地' });
    this.playerPlateDestSteps = h('span', { class: 'player-plate-dest-steps', text: 'あと—マス' });
    this.playerPlateDestIcon = h('span', {
      class: 'player-plate-dest-icon',
      text: '🎯',
      attrs: { 'aria-hidden': 'true' },
    });
    this.playerPlateDest = h(
      'span',
      { class: 'player-plate-dest' },
      this.playerPlateDestIcon,
      this.playerPlateDestName,
      this.playerPlateDestSteps,
    );
    this.playerPlate = h(
      'button',
      {
        class: 'player-plate',
        attrs: { type: 'button', 'aria-label': '手番プレイヤーの詳細' },
        on: { click: () => this.openRoster() },
      },
      this.playerPlateAvatar,
      h('span', { class: 'player-plate-text' }, this.playerPlateName, this.playerPlateSub),
      this.playerPlateCash,
      this.playerPlateDest,
    );
    this.realmChip = h(
      'button',
      {
        class: 'chip realm-chip',
        attrs: { type: 'button', hidden: 'hidden' },
        on: { click: () => this.openMapScreen(this.realmChipRealm) },
      },
    );
    this.finalYearChip = h(
      'span',
      {
        class: 'chip chip-final-year',
        attrs: { hidden: 'hidden', 'aria-live': 'polite' },
      },
      h('span', { text: '🔥', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'final-year-chip-text', text: '最終年！目的地ボーナス×2' }),
    );

    this.turnBannerAvatar = h('span', { class: 'turn-banner-avatar' });
    this.turnBannerName = h('span', { class: 'turn-banner-name', text: '' });
    this.turnBannerSub = h('span', { class: 'turn-banner-sub', text: 'のターン！' });
    this.turnBanner = h(
      'div',
      { class: 'turn-banner', attrs: { hidden: 'hidden', 'aria-live': 'polite' } },
      this.turnBannerAvatar,
      h('div', { class: 'turn-banner-text' }, this.turnBannerName, this.turnBannerSub),
    );
    this.monthFlipIcon = h('span', { class: 'month-flip-icon', text: '📅' });
    this.monthFlipValue = h('span', { class: 'month-flip-value', text: '' });
    this.monthFlip = h(
      'div',
      { class: 'month-flip', attrs: { hidden: 'hidden', 'aria-hidden': 'true' } },
      h('div', { class: 'month-flip-card' }, this.monthFlipIcon, this.monthFlipValue),
    );
    this.rouletteImage = h('img', {
      class: 'roulette-thumb',
      attrs: { alt: '', draggable: 'false', hidden: 'hidden' },
    });
    this.rouletteBadge = h('span', { class: 'roulette-city-badge', text: '🏙️', attrs: { 'aria-hidden': 'true' } });
    this.rouletteName = h('span', { class: 'roulette-name', text: '' });
    this.rouletteCountry = h('span', { class: 'roulette-country', text: '' });
    this.rouletteLandmark = h('img', { class: 'roulette-landmark', attrs: { alt: '', draggable: 'false' } });
    this.rouletteOverlay = h(
      'div',
      { class: 'roulette-overlay', attrs: { hidden: 'hidden', 'aria-live': 'polite' } },
      h(
        'div',
        { class: 'roulette-panel' },
        h('span', { class: 'roulette-kicker', text: '🎯 目的地ルーレット' }),
        h('div', { class: 'roulette-reel' }, this.rouletteBadge, this.rouletteImage, h('span', { class: 'roulette-names' }, this.rouletteName, this.rouletteCountry)),
        this.rouletteLandmark,
        h('span', { class: 'roulette-hint', text: '目的地が決まる…' }),
      ),
    );
    this.stepsCounter = h('div', { class: 'steps-counter', attrs: { hidden: 'hidden' } });
    this.confettiHost = h('div', { class: 'confetti-host', attrs: { 'aria-hidden': 'true' } });
    this.cityPickText = h('span', { class: 'city-pick-text', text: `地図の都市を${tapWord()}して対象を選ぶ` });
    this.cityPickBanner = h(
      'div',
      { class: 'city-pick-banner', attrs: { hidden: 'hidden', role: 'status' } },
      this.cityPickText,
      h('button', {
        class: 'btn btn-ghost btn-small',
        text: 'やめる',
        attrs: { type: 'button' },
        on: {
          click: () => {
            this.clearCityPick();
            this.sendAction({ t: 'cancel' });
          },
        },
      }),
    );
    this.destArrow = h(
      'div',
      { class: 'dest-arrow', attrs: { hidden: 'hidden', 'aria-hidden': 'true' } },
      h('span', { class: 'dest-arrow-icon', text: '➤' }),
      h('span', { class: 'dest-arrow-label', text: '目的地' }),
    );

    this.miniMapCanvas = h('canvas', {
      class: 'game-minimap',
      attrs: { 'aria-label': `ミニマップ。${tapWord()}で now その地点へ移動` },
    });
    this.recenterPortrait = h('span', { class: 'map-home-portrait' });
    this.recenterButton = h(
      'button',
      {
        class: 'btn btn-gold map-home-button',
        attrs: { type: 'button', hidden: 'hidden', 'aria-label': '自分のコマへ戻る' },
        on: { click: () => this.recenterOnOwn() },
      },
      this.recenterPortrait,
      h(
        'span',
        { class: 'map-home-text' },
        h('span', { class: 'map-home-label', text: '📍 自分のコマへ' }),
        h('kbd', { class: 'pc-key-hint map-home-key', text: 'Home / C' }),
      ),
    );
    this.actorRecenterButton = h(
      'button',
      {
        class: 'btn btn-ghost map-home-actor',
        attrs: { type: 'button', hidden: 'hidden' },
        on: { click: () => this.recenterOnActor() },
      },
      uiIcon('flag', '🎯', 'map-home-actor-icon'),
      h('span', { text: '手番のコマへ' }),
    );
    this.recenterDock = h(
      'div',
      { class: 'map-home-dock', attrs: { hidden: 'hidden' } },
      this.actorRecenterButton,
      this.recenterButton,
    );
    this.edgeHintPortrait = h('span', { class: 'map-edge-hint-portrait' });
    this.edgeHintArrow = h('span', { class: 'map-edge-hint-arrow', text: '➤', attrs: { 'aria-hidden': 'true' } });
    this.edgeHint = h(
      'button',
      {
        class: 'map-edge-hint',
        attrs: { type: 'button', hidden: 'hidden', 'aria-label': `自分のコマは画面の外。${tapWord()}で戻る` },
        on: { click: () => this.recenterOnOwn() },
      },
      this.edgeHintPortrait,
      this.edgeHintArrow,
    );

    this.pcRankingSlot = h('div', { class: 'pc-topbar-ranking' });
    this.topbar = h(
      'header',
      { class: 'game-topbar' },
      this.playerPlate,
      h(
        'div',
        { class: 'logo-mini', attrs: { 'aria-hidden': 'true' } },
        h('span', { class: 'logo-mini-crown', text: '👑' }),
        h('span', { class: 'logo-mini-text', text: '寓話大富豪' }),
      ),
      h('div', { class: 'game-chips' }, this.yearChip, this.finalYearChip, this.statusChip, this.destChip, this.errandChip, this.stepsCounter, this.turnChip, this.realmChip),
      this.timerHost,
      this.pcRankingSlot,
      h(
        'div',
        { class: 'top-actions' },
        iconButton('menu', 'メニュー', () => this.openMenu(), { class: 'top-action top-action-menu' }),
        iconButton('gear', '設定', () => this.app.openSettings(), { class: 'top-action top-action-secondary' }),
        iconButton('help', 'ヘルプ', () => this.app.openHelp(), { class: 'top-action top-action-secondary' }),
      ),
    );

    this.rankingHost = h('div', { class: 'ranking-panel', attrs: { 'aria-label': '順位' } });

    this.portraitImage = h('img', {
      class: 'portrait-image',
      attrs: { alt: '', draggable: 'false' },
      on: {
        error: () => {
          this.portraitImage.style.visibility = 'hidden';
        },
        load: () => {
          this.portraitImage.style.visibility = 'visible';
        },
      },
    });
    this.portraitRank = h('span', { class: 'portrait-rank', text: '' });
    this.portraitName = h('span', { class: 'portrait-name', text: '' });
    this.portraitSub = h('span', { class: 'portrait-sub', text: '' });
    this.portraitHost = h(
      'div',
      { class: 'portrait-area', attrs: { 'aria-hidden': 'true' } },
      this.portraitImage,
      this.portraitRank,
      h('div', { class: 'portrait-caption' }, this.portraitName, this.portraitSub),
    );
    this.msgWindow = new MessageWindow({
      speed: () => effectiveUiSettings().fxSpeed,
      // A player sending a line cuts its voice; on a purchase line the sheet lock must end too
      // (the line is the last beat of that purchase's fx batch).
      onPlayerAdvance: () => this.onMessageAdvance(),
      onStateChange: () => {
        this.syncMessageWindowLayer();
        // 行と行の間（メッセージ窓が空の瞬間）も、ステージが「止まって」見えないようにする。
        this.eventPanel?.setWaiting(this.eventPanel.isOpen && !this.msgWindow.visible);
      },
    });

    this.primaryIcon = h('span', { class: 'primary-icon', text: '▶', attrs: { 'aria-hidden': 'true' } });
    this.primaryLabel = h('span', { class: 'primary-label', text: 'サイコロをふる' });
    this.primaryKeyHint = h('kbd', { class: 'pc-key-hint pc-key-primary', text: 'Space / 1' });
    this.primary = h(
      'button',
      {
        class: 'btn btn-gold dice-primary',
        attrs: { type: 'button' },
        on: { click: () => this.onPrimary() },
      },
      this.primaryIcon,
      this.primaryLabel,
      this.primaryKeyHint,
    );
    this.cardBadge = h('span', { class: 'icon-btn-badge', text: '0', attrs: { hidden: 'hidden' } });
    const cardButton = iconButton('cards', 'カード', () => this.openHand(), { class: 'hud-icon hud-cmd-card' });
    cardButton.append(this.cardBadge, h('kbd', { class: 'pc-key-hint', text: '2' }));
    const propertyButton = iconButton('property', '物件', () => this.openCatalog(), { class: 'hud-icon hud-secondary hud-cmd-property' });
    propertyButton.append(h('kbd', { class: 'pc-key-hint', text: '3' }));
    const destButton = iconButton('flag', '目的地', () => this.openDestination(), { class: 'hud-icon hud-secondary hud-cmd-dest' });
    destButton.append(h('kbd', { class: 'pc-key-hint', text: '4' }));
    const mapButton = iconButton('globe', '世界地図', () => this.openMapScreen(), { class: 'hud-icon hud-secondary hud-cmd-map', title: '世界地図をひらく' });
    mapButton.setAttribute('aria-pressed', 'false');
    mapButton.append(h('kbd', { class: 'pc-key-hint', text: '5' }));
    this.mapButton = mapButton;
    const skillButton = h(
      'button',
      {
        class: 'icon-btn hud-icon hud-cmd-skill',
        attrs: { type: 'button', 'aria-label': '固有技', title: '固有技（1 年 1 回）' },
        on: { click: () => this.openSkill() },
      },
      uiIcon('skill', '✨', 'icon-btn-icon'),
      h('span', { class: 'icon-btn-label', text: '固有技' }),
      h('kbd', { class: 'pc-key-hint', text: '6' }),
    );
    this.skillButton = skillButton;
    const otherButton = iconButton('treasure', 'その他', () => this.openOtherMenu(), { class: 'hud-icon hud-other-btn' });
    this.commDock = h('div', { class: 'hud-comm' });
    // スマホはチャットとエモートを 1 ボタンに統合する（固有技を足して 8 個になり、
    // 下部バーが 2 行にはみ出していたため）。PC では CSS で非表示。
    this.commMergedButton = h(
      'button',
      {
        class: 'icon-btn hud-icon hud-comm-button hud-comm-merged',
        attrs: { type: 'button', 'aria-label': 'チャットとエモート', title: 'チャット・エモート' },
        on: { click: () => this.toggleCommChooser() },
      },
      uiIcon('menu', '☰', 'icon-btn-icon'),
      h('span', { class: 'icon-btn-label', text: 'チャット' }),
    );
    const iconRow = h(
      'div',
      { class: 'hud-icons' },
      cardButton,
      propertyButton,
      destButton,
      mapButton,
      skillButton,
      otherButton,
      this.commDock,
    );
    this.hudIcons = iconRow;
    this.moveOptionsHost = h('div', { class: 'move-options', attrs: { hidden: 'hidden' } });
    this.bottomBar = h('div', { class: 'game-bottom-bar' }, this.moveOptionsHost, h('div', { class: 'bottom-primary-row' }, this.primary, iconRow));
    this.moneyHost = h('div', { class: 'money-panel' });

    this.pcCommBadge = h('span', { class: 'icon-btn-badge pc-comm-badge', text: '0', attrs: { hidden: 'hidden' } });
    this.pcCommFab = h(
      'button',
      {
        class: 'pc-comm-fab',
        attrs: { type: 'button', 'aria-label': 'チャットとエモートをひらく', title: 'チャット・エモート' },
        on: { click: () => this.togglePcComm() },
      },
      uiIcon('chat', '💬', 'pc-comm-fab-icon'),
      this.pcCommBadge,
    );
    this.pcCommTabChat = h('button', {
      class: 'pc-comm-tab is-active',
      text: '💬 チャット',
      dataset: { tab: 'chat' },
      attrs: { type: 'button', role: 'tab', 'aria-selected': 'true' },
      on: { click: () => this.openPcComm('chat') },
    });
    this.pcCommTabEmote = h('button', {
      class: 'pc-comm-tab',
      text: '😆 エモート',
      dataset: { tab: 'emote' },
      attrs: { type: 'button', role: 'tab', 'aria-selected': 'false' },
      on: { click: () => this.openPcComm('emote') },
    });
    this.pcCommBody = h('div', { class: 'pc-comm-body' });
    this.pcCommDrawer = h(
      'aside',
      { class: 'pc-comm-drawer', attrs: { hidden: 'hidden', 'aria-label': 'チャットとエモート' } },
      h(
        'header',
        { class: 'pc-comm-head' },
        h('div', { class: 'pc-comm-tabs', attrs: { role: 'tablist' } }, this.pcCommTabChat, this.pcCommTabEmote),
        h('button', {
          class: 'pc-comm-close',
          text: '✕',
          attrs: { type: 'button', 'aria-label': 'チャットとエモートをとじる' },
          on: { click: () => this.closePcComm() },
        }),
      ),
      this.pcCommBody,
    );
    this.squareInspectCard = h('div', {
      class: 'square-inspect-card',
      attrs: { hidden: 'hidden', role: 'tooltip', 'aria-live': 'polite' },
    });

    this.chat = new ChatPanel({
      session: this.session,
      canChat: () => this.session.mySeats().length > 0,
      seatInfo: (seat) => this.chatSeatInfo(seat),
      isMuted: (seat) => this.muteOf(seat).chat,
      showChat: () => uiSettings().showChat,
      onIncoming: (line) => {
        if (!this.chat.isOpen) {
          this.pcCommUnread += 1;
          this.syncPcCommBadge();
        }
        const playerId = this.playerIdOfSeat(line.seat);
        if (playerId === null) return;
        if (!this.session.mySeats().includes(line.seat)) Audio.sfx('chat');
        this.showRankBubble(playerId, line.text);
        this.map?.bubble(playerId, line.text, 4200);
        this.gameLog.note(`💬 ${this.playerName(playerId)}: ${line.text}`, '💬', 'talk', playerId);
      },
      onOpenChange: (open) => {
        if (open) {
          this.pcCommUnread = 0;
          this.syncPcCommBadge();
          if (this.isPcLayout() && this.emotes.isOpen) this.emotes.close();
          this.pcCommTab = 'chat';
        }
        this.syncPcCommUi();
        this.updateMapSafeArea();
      },
      class: 'game-chat-panel',
    });

    this.emotes = new EmotePalette({
      canSend: () => this.emotePlayer() !== null && !this.destroyed,
      ownSeats: () => {
        const playerId = this.emotePlayer();
        return playerId === null ? [] : [playerId];
      },
      ownCharacterId: () => {
        const playerId = this.emotePlayer();
        return playerId !== null ? this.state?.players[playerId]?.characterId ?? null : null;
      },
      seatInfo: (playerId) => this.playerInfo(playerId),
      isMuted: (playerId) => {
        const seat = this.seatOfPlayer(playerId);
        return seat !== null && this.muteOf(seat).emote;
      },
      playerCount: () => this.state?.players.length ?? 4,
      onSend: (emoteId, targetPlayerId) => {
        const targetSeat = targetPlayerId !== null ? this.seatOfPlayer(targetPlayerId) : null;
        this.session.send({ t: 'emote', emoteId, ...(targetSeat !== null ? { target: targetSeat } : {}) });
      },
      onOpenChange: (open) => {
        if (open) {
          if (this.isPcLayout() && this.chat.isOpen) this.chat.close();
          this.pcCommTab = 'emote';
        }
        this.syncPcCommUi();
        this.updateMapSafeArea();
      },
    });

    this.eventPanel = new EventPanel({
      onChoose: (index) => {
        const state = this.state;
        if (!state || this.destroyed) return false;
        const route = decideEventChoicePress({
          stageLive: this.eventPanel.choiceLive,
          interactive: this.interactiveNow(),
          fxBusy: this.fxBusy,
          online: this.session.mode === 'online',
          actionPending: this.actionPending,
          staleBoard: this.appliedGen !== this.latestGen,
        });
        if (route === 'refuse') return false;
        // このイベントを人間が選んだ、という印。タップ待ちはこれがある結果だけに許す
        // （自動適用イベントや CPU の選択で 20 秒止まらないように）。
        this.eventChosenByHuman = true;
        if (route === 'send') {
          this.eventPanel.markChosen();
          this.sendAction({ t: 'choose', index });
          return true;
        }
        // ソロ/ローカル: 台詞の途中で選べる。残りを飛ばし、演出が終わり次第 choice を送る。
        // オンラインはホストの演出タイミングを崩さないよう従来どおり待たせる。
        // 判定は GameScreen.state ではなくステージ自身の状態（choiceLive）で行う:
        // イベント導入のナレーション中は、採用済みの state がまだイベント前の
        // フェーズ（choose_dest / turn_start など）のままで、state で弾くと押下が
        // どこにも送られないまま「選択を送信しました…」で固まる（報告 172）。
        this.pendingEventChoice = index;
        this.pendingEventChoiceEventId = this.eventPanel.eventId;
        this.eventPanel.markChosen();
        this.skipEventIntro();
        return true;
      },
      onSkipFx: () => this.skipEventIntro(),
      onHide: () => this.onEventStageClosed(),
      // ソロ/ローカルのみ: 元ネタを開いている間は次の状態を適用しない（CPU の手番でも待つ）。
      // オンラインは部屋を止められないので、ログから後で読めるようにする（下の openInfo）。
      onMetaHoldChange: (open) => {
        if (this.session.mode === 'online') return;
        if (open) this.fxPlayer.hold('event-meta', EVENT_TAP_TIMEOUT_MS);
        else this.fxPlayer.release('event-meta');
      },
    });

    this.dice = new DiceOverlay();
    this.piperShow = new PiperShow();
    this.skillCutin = new SkillCutin();
    this.emoteHost = h('div', { class: 'game-emote-bubble-host' });

    this.loadingText = h('p', { class: 'loading-text', text: '世界地図をひらいています…' });
    this.loadingFill = h('span');
    this.loadingBar = h('div', { class: 'progress game-loading-bar' }, this.loadingFill);
    this.retryButton = h('button', {
      class: 'btn btn-gold',
      text: 'もう一度読み込む',
      attrs: { type: 'button', hidden: 'hidden' },
      on: { click: () => void this.initMap() },
    });
    this.loadingHome = h('button', {
      class: 'btn btn-ghost',
      text: 'タイトルへ',
      attrs: { type: 'button' },
      on: { click: () => this.app.goTitle() },
    });
    this.loading = h(
      'div',
      { class: 'game-loading' },
      h('div', { class: 'loading-spinner' }),
      this.loadingText,
      this.loadingBar,
      h('div', { class: 'game-loading-actions' }, this.retryButton, this.loadingHome),
    );

    this.connText = h('span', { class: 'conn-text', text: '' });
    this.connAction = h('button', {
      class: 'conn-action',
      text: '再読み込み',
      attrs: { type: 'button', hidden: 'hidden' },
      on: { click: () => location.reload() },
    });
    this.connBanner = h(
      'div',
      { class: 'conn-banner game-conn-banner', attrs: { hidden: 'hidden', role: 'status' } },
      h('span', { class: 'conn-spinner', attrs: { 'aria-hidden': 'true' } }),
      this.connText,
      this.connAction,
    );
    this.gameBanner = h('div', {
      class: 'game-banner',
      attrs: { hidden: 'hidden', role: 'status' },
    });

    this.handoffAvatar = h('span', { class: 'handoff-avatar' });
    this.handoffName = h('span', { class: 'handoff-name', text: '' });
    this.handoffStartBtn = h('button', {
      class: 'btn btn-gold handoff-start-btn',
      text: `▶ ${tapWord()}してはじめる`,
      attrs: { type: 'button' },
      on: {
        click: (event) => {
          event.stopPropagation();
          this.resolveHandoff();
        },
      },
    });
    this.handoff = h(
      'div',
      { class: 'handoff-banner', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-live': 'assertive' } },
      this.handoffAvatar,
      h(
        'div',
        { class: 'handoff-text' },
        this.handoffName,
        h('span', { class: 'handoff-sub', text: `端末を渡して、準備ができたら${tapWord()}してください` }),
      ),
      this.handoffStartBtn,
    );
    this.handoffBackdrop = h(
      'div',
      {
        class: 'handoff-backdrop',
        attrs: { hidden: 'hidden' },
        on: {
          click: () => this.resolveHandoff(),
        },
      },
      this.handoff,
    );
    this.skipHint = h('div', { class: 'skip-hint', attrs: { hidden: 'hidden' }, text: `${tapWord()}でスキップ ▶▶` });
    this.chat.fab.classList.add('hud-comm-button');
    this.emotes.fab.classList.add('hud-comm-button');
    this.commDock.append(this.chat.fab, this.emotes.fab, this.commMergedButton);

    this.el = h(
      'div',
      { class: 'screen game-screen' },
      this.mapWrap,
      h('div', { class: 'map-vignette', attrs: { 'aria-hidden': 'true' } }),
      this.topbar,
      this.recenterDock,
      this.edgeHint,
      this.miniMapCanvas,
      this.rankingHost,
      this.portraitHost,
      this.msgWindow.el,
      this.turnDigest.el,
      this.stepGate.el,
      this.moneyHost,
      this.bottomBar,
      this.eventPanel.el,
      this.emoteHost,
      this.dice.el,
      this.piperShow.el,
      this.skillCutin.el,
      this.outcomeShow.el,
      this.connBanner,
      this.gameBanner,
      this.handoffBackdrop,
      this.turnBanner,
      this.monthFlip,
      this.rouletteOverlay,
      this.destArrow,
      this.squareInspectCard,
      this.confettiHost,
      this.cityPickBanner,
      this.skipHint,
      this.loading,
      this.pcCommFab,
      this.pcCommDrawer,
      this.chat.panel,
      this.emotes.panel,
    );
    this.syncResponsiveLayout();

    this.fxPlayer = new FxPlayer({
      settings: () => effectiveUiSettings(),
      // オンラインでは部屋の時間割り（ホストの上限）より遅くはできないので、じっくりは
      // 部屋のテンポで再生する。ローカルはホストもこの端末なので、そのまま設定を使う。
      tempoLevel: () => this.playbackTempo(),
      handleFx: (fx, state, control) => this.handleFx(fx, state, control),
      applyState: (state, deadline, seq, gen) => this.applyState(state, deadline, seq, false, gen),
      currentState: () => this.state,
      showOutcome: (update, before, control) => this.showOutcome(update, before, control),
      setBusy: (busy) => {
        this.fxBusy = busy;
        if (busy) this.destArrow.hidden = true;
        this.updateHud();
        if (!busy) {
          if (!this.flushPendingEventChoice() && !this.flushPendingPhaseEnd()) {
            this.updateAutoDialogs();
            this.advanceBulkBuy();
            this.advanceSellQueue();
            // A single buy is finished once its whole fx batch (dice-of-cash, buy, speech,
            // voice) has played; a bulk keeps the lock until its queue drains.
            if (this.purchase?.kind === 'single') this.finishPurchase();
          }
          this.syncRecenterUi();
        }
      },
      setSkippable: (skippable) => {
        this.skipHint.hidden = !skippable || !!this.resultScreen || this.stepGate.isOpen;
      },
      onQueueChange: () => undefined,
      // 「大きすぎる固有技はフルで見せる」の物差し。ホストと同じ netWorth を共有する。
      leaderWorth: (state) => {
        let best = 0;
        for (const player of state.players) best = Math.max(best, netWorth(GAME_DATA, state, player.id));
        return best;
      },
      // 一歩ずつ: local only. Online rooms keep their own tempo; the saved setting is not applied
      // there (see `playbackTempoLevel`), and the digest still covers "what happened".
      stepMode: () => this.session.mode !== 'online' && effectiveTempoLevel() === 'step',
      stepOwnSeat: (playerId) => this.myPlayerIds().includes(playerId),
      stepPause: (info) => this.openStepGate(info),
      stepCancel: () => this.stepGate.close(),
      onWatchdog: () => {
        // Adopt-newest (fxSlow / watchdog): the discarded lines' presentation is gone, so their
        // voice stops with a short fade. Logged as `resync` (報告166).
        Audio.resyncVoice();
        this.fx.clearAll();
        this.dice.cancel();
        this.cancelRoulette();
        this.resolveHandoff();
        this.pendingPhaseEnd = null;
        // Keep a queued choice: the forced adoption below applies the newest state, and
        // `flushPendingEventChoice()` sends it once the board is ready (報告 173b).
        if (this.pendingEventChoice === null) this.eventPanel.resetChosen();
        this.map?.cancelAnimations(false);
        this.stopStepsCounter();
        this.transientMsgPending = false;
        this.msgWindow.clear();
        this.syncMessageWindowLayer();
      },
    });

    // Presentation-only effects (purchase stamp, big money, dice landing). Same visual layer
    // on every client; it reads state and fx, never writes them, and never waits on the queue.
    this.fx = new FxDirector({
      anchors: createFxAnchors({
        map: () => this.map,
        canvas: () => this.canvas,
        shake: (strength) => this.map?.shake(strength),
      }),
      sfx: (name) => Audio.sfx(name),
    });
    // F16 must start on the exact frame the dice settle, not when `show()` resolves.
    this.dice.onLand = (values) => {
      this.fx.play({ kind: 'diceLanded', values });
    };
    // F09 needs the two faces for the seats the buyout fx names; the screen owns that display
    // data and hands over one lookup (the cue never reaches into the game).
    provideBuyoutCast((playerId) => {
      const player = this.state?.players[playerId];
      if (!player) return null;
      return { name: displayPlayerName(player), characterId: player.characterId };
    });
    // F06 / F11 need names and faces for seats the cue names; the screen owns that display data.
    provideFxSeatLookup((playerId) => {
      const player = this.state?.players[playerId];
      if (!player) return null;
      return { name: displayPlayerName(player), characterId: player.characterId };
    });
    // F08 waves 2-3: the cue re-fires the map's goal firework (the canvas tracks the goal pan,
    // a DOM spark would stay where the city was when the cue started).
    provideGoalCelebrate((nodeId) => this.map?.celebrate(nodeId, 'goal'));

    this.bindKeyboard();
    this.bindClickToSkip();
    const onConn = this.session.onConnection((state) => this.renderConnection(state));
    this.unsubscribeFns.push(onConn);
    this.unsubscribeFns.push(this.app.modal.onChange(() => {
      this.syncMessageWindowLayer();
      this.syncAmbientPause();
      // A closing sheet can leave its old area as a stale compositor tile over the canvas,
      // which showed as a cream band under the F13 card (報告157). Repaint now and once after
      // the 120 ms close animation.
      this.map?.refresh();
      window.setTimeout(() => this.map?.refresh(), 160);
    }));
    // The event stage is not a modal: it is a sibling panel that adds `is-open` to itself, so
    // watch it directly. Both paths feed the same map pause.
    const stageWatch = new MutationObserver(() => this.syncAmbientPause());
    stageWatch.observe(this.eventPanel.el, { attributes: true, attributeFilter: ['class', 'hidden'] });
    this.unsubscribeFns.push(() => stageWatch.disconnect());
    this.renderConnection(this.session.connection());

    const onUnlocked = () => this.updateBgm();
    document.addEventListener('fable:audio-unlocked', onUnlocked);
    this.unsubscribeFns.push(() => document.removeEventListener('fable:audio-unlocked', onUnlocked));
    this.unsubscribeFns.push(watchMotionPreference(() => this.map?.setReducedMotion(motionReduced())));
    // QA seam: only compiled into dev and `build:qa` bundles. A built app has no HMR, so a
    // headless probe can drive the real UI (event stages included) without the page reloading
    // under it when another agent edits a source file. `__QA_HOOKS__` is `false` in the Pages
    // build, which lets the bundler drop the whole block.
    if (__QA_HOOKS__) {
      (globalThis as { __fableGame?: GameScreen }).__fableGame = this;
      // Event metadata for headless probes; the built app has no `/src/data` to fetch.
      (globalThis as { __fableGameData?: { events: typeof GAME_DATA.events } }).__fableGameData = {
        events: GAME_DATA.events,
      };
      // Screenshot / long-task seam: `__fableFx.play({ kind: 'money', ... })` renders a cue
      // deterministically without waiting for a lucky die roll.
      (globalThis as { __fableFx?: unknown }).__fableFx = {
        play: (cue: FxCue) => this.fx.play(cue),
        clear: () => this.fx.clearAll(),
        intensity: () => effectiveFxIntensity(),
        lastCostMs: () => this.fx.lastCostMs,
        freeze: (atMs: number) => this.fx.freezeAt(atMs),
        nodes: () => document.querySelectorAll('.fx-cue-root *').length,
        particles: () => this.fx.particleCount,
        // F12 / F15 are component-level ceremonies (a modal and a full-screen banner), so the
        // seam opens the real components from a synthesised view instead of duplicating markup.
        yearEndDemo: (totals: number[]) => {
          const base = this.state;
          if (!base) return false;
          const report = {
            year: base.year,
            income: base.players.map((player, index) => ({ playerId: player.id, amount: totals[index] ?? 0 })),
            assets: base.players.map((player, index) => ({ playerId: player.id, total: totals[index] ?? 0 })),
            headline: '世界は今日も格差した。',
          };
          this.yearEnd?.close();
          this.yearEnd = openYearEndDialog({
            modal: this.app.modal,
            state: { ...base, phase: { t: 'year_end', report } },
            canAct: true,
            actorName: 'あなた',
            interviewVoice: false,
            onAck: () => undefined,
          });
          return true;
        },
        closeYearEndDemo: () => {
          this.yearEnd?.close();
          this.yearEnd = null;
        },
        finalYearDemo: (options: { title: string; year: number; rules: string[]; narration: string }) => {
          this.finalYearBanner?.close();
          this.finalYearBanner = showFinalYearBanner({
            host: document.body,
            durationMs: 3000,
            intensity: effectiveFxIntensity(),
            ...options,
          });
          return true;
        },
        closeFinalYearDemo: () => {
          this.finalYearBanner?.close();
          this.finalYearBanner = null;
        },
        // F18 has no visuals: the sheet needs the mapping the screen actually uses.
        se: () => ({
          warp: (['tornado', 'rocket', 'plane', 'carpet', 'realm', 'event'] as const).map((via) => [via, warpSfx(via)]),
          shop: shopSfx(),
          throw: emoteSfx('throw'),
          pop: emoteSfx('jump'),
          horn: trainHornDue(3, 0, 'flashy'),
          hornStandard: trainHornDue(3, 0, 'standard'),
        }),
      };
      // Voice seam for the text/voice sync probe: a headless run can start/cut a line and read
      // the module's own timeline without faking Web Audio.
      (globalThis as { __fableVoice?: unknown }).__fableVoice = {
        play: (key: string, text: string, rate = 1) => Audio.playVoice(key, text, { rate }),
        cut: () => Audio.cutVoice(),
        stop: () => Audio.stopVoice(),
        prepare: (key: string, text: string) => Audio.prepareVoice(key, text),
        state: () => (globalThis as { __audioDebug?: () => unknown }).__audioDebug?.() ?? null,
        log: () => (globalThis as { __fableVoiceLog?: () => readonly unknown[] }).__fableVoiceLog?.() ?? [],
        // The probe can disable prefetch/sync-hold to measure the pre-fix behaviour in the same build.
        module: Audio,
        clearLog: () => (globalThis as { __fableVoiceLogClear?: () => void }).__fableVoiceLogClear?.(),
      };
      // 決算パーティー（エンディング会話）の単体確認用。結果ボードとは独立に開閉できる。
      (globalThis as { __fableEnding?: unknown }).__fableEnding = {
        play: (state?: PublicState) => {
          const target = state ?? this.state;
          if (!target) return false;
          void this.playEndingTalk(target);
          return true;
        },
        skip: () => {
          const stage = this.endingTalkStage;
          if (!stage) return false;
          stage.skip();
          return true;
        },
        isOpen: () => this.endingTalkStage !== null,
        build: (state?: PublicState) => {
          const target = state ?? this.state;
          return target ? buildEndingTalk(GAME_DATA, target) : [];
        },
      };
    }
  }

  async init(): Promise<void> {
    this.bindSession();
    // ブラウザの戻るでサイトの外へ出ないよう、対局中は履歴にガードを 1 枚積む（報告 173g）。
    // スマホの戻るジェスチャ／Android の戻るボタンは popstate として届く。
    try {
      if (!(history.state as { fableGameGuard?: boolean } | null)?.fableGameGuard) {
        const previous = typeof history.state === 'object' && history.state !== null ? history.state : {};
        history.pushState({ ...previous, fableGameGuard: true }, '');
      }
    } catch {
      /* sandboxed documents cannot push state */
    }
    window.addEventListener('popstate', this.onBrowserBack);
    await this.initMap();
  }

  /**
   * The browser back was pressed during the match. The map screen has its own popstate handler
   * (registered later, so this runs first) which closes the map; otherwise the guard is put back
   * and the player is asked before leaving (報告 173g).
   */
  private readonly onBrowserBack = (): void => {
    if (this.destroyed || this.mapScreenOpen) return;
    // Restore the guard entry first: a second back must not leave the site before the answer.
    try {
      const previous = typeof history.state === 'object' && history.state !== null ? history.state : {};
      history.pushState({ ...previous, fableGameGuard: true }, '');
    } catch {
      /* sandboxed documents cannot push state */
    }
    // A sheet/dialog on top closes first (the natural meaning of back inside a dialog).
    if (this.app.modal.isOpen()) {
      this.app.modal.closeAll();
      return;
    }
    this.confirmLeave(true);
  };

  destroy(): void {
    this.destroyed = true;
    window.removeEventListener('popstate', this.onBrowserBack);
    this.resolveHandoff();
    this.sellQueue = null;
    this.pendingPhaseEnd = null;
    this.pendingEventChoice = null;
    this.fxPlayer.destroy();
    this.fx.destroy();
    this.endingTalkStage?.destroy();
    this.endingTalkStage = null;
    this.coronationCue?.close();
    this.coronationCue = null;
    this.timer.destroy();
    this.dice.destroy();
    this.piperShow.hide();
    this.skillCutin.hide();
    this.outcomeShow.hide();
    this.closeCommChooser();
    this.finalYearBanner?.close();
    this.finalYearBanner = null;
    this.msgWindow.destroy();
    this.chat.destroy();
    this.emotes.destroy();
    this.resultScreen?.destroy();
    this.yearEnd?.close();
    this.shop?.close();
    this.shopPreview?.close();
    this.shopPreview = null;
    this.destPreviewNodeId = null;
    this.transient?.handle.close();
    this.citySheet?.close();
    this.hideCityPickMarkers();
    this.mapScreen?.destroy();
    this.mapScreen = null;
    this.mapScreenOpen = false;
    window.removeEventListener('popstate', this.onMapScreenPop);
    this.map?.setMiniMap(null);
    this.map?.destroy();
    for (const unsub of this.unsubscribeFns) unsub();
    window.clearTimeout(this.pendingTimer);
    window.clearTimeout(this.bannerTimer);
    window.clearTimeout(this.handoffTimer);
    window.clearInterval(this.hudTimer);
    window.clearTimeout(this.returnToActorTimer);
    window.clearTimeout(this.portraitVariantTimer);
    window.clearTimeout(this.turnBannerTimer);
    window.clearTimeout(this.monthFlipTimer);
    if (this.stepsTimer) cancelAnimationFrame(this.stepsTimer);
    if (this.emptyBuyNudge) window.clearTimeout(this.emptyBuyNudge.timer);
    this.emptyBuyNudge = null;
    this.clearCityPick();
    this.cancelRoulette();
    this.canvas.removeEventListener('pointerdown', this.onMapInteract);
    this.canvas.removeEventListener('pointerup', this.onMapInteract);
    this.canvas.removeEventListener('wheel', this.onMapInteract);
    window.removeEventListener('resize', this.onWindowResize);
    // Never leave the shared toast host held after this screen goes away.
    this.app.toasts.release();
    Audio.stopVoice('leave');
    this.el.remove();
  }

  // ---------------------------------------------------------------- loading & session

  private async initMap(): Promise<void> {
    if (this.destroyed) return;
    this.loading.hidden = false;
    this.loading.classList.remove('is-error');
    this.loadingText.textContent = '世界地図をひらいています…';
    this.loadingBar.hidden = false;
    this.retryButton.hidden = true;
    this.loadingFill.style.width = '0%';
    try {
      const assets = await loadMapAssets(
        GAME_DATA,
        (progress: AssetProgress) => {
          const ratio = progress.total > 0 ? progress.loaded / progress.total : 0;
          this.loadingFill.style.width = `${Math.round(ratio * 100)}%`;
          this.loadingText.textContent = loadingLine(ratio, 'map');
        },
        {
          // Emotion variants, landmarks and stamps stream in behind the first frame.
          onLateAsset: () => {
            if (!this.destroyed) this.map?.refreshAssets();
          },
        },
      );
      if (this.destroyed) return;
      this.mapAssets = assets;
      this.map?.setMiniMap(null);
      this.map?.destroy();
      this.map = new MapView(this.canvas, GAME_DATA, assets);
      this.map.setReducedMotion(motionReduced());
      // The play view never becomes the whole-world overview; that is the map screen's job.
      this.map.setOverviewEnabled(false);
      this.map.onCityTap((cityId) => this.onCityTap(cityId));
      this.map.onSquareInspect((info) => this.renderSquareInspect(info));
      this.map.setMiniMap(this.miniMapCanvas);
      this.map.resize();
      this.syncRecenterUi();
      // The map may finish a camera tween on a coalesced frame; poll lightly so the
      // 「自分のコマへ」 button and edge indicator always track the final camera.
      window.clearInterval(this.hudTimer);
      this.hudTimer = window.setInterval(() => {
        if (!this.destroyed) this.syncRecenterUi();
      }, 180);
      this.canvas.addEventListener('pointerdown', this.onMapInteract, { passive: true });
      this.canvas.addEventListener('pointerup', this.onMapInteract, { passive: true });
      this.canvas.addEventListener('wheel', this.onMapInteract, { passive: true });
      window.addEventListener('resize', this.onWindowResize);
      this.updateMapSafeArea();
      this.loadingBar.hidden = true;
      this.loadingText.textContent = '盤面を待っています…';
      this.mapReady = true;
      this.flushPendingMessages();
      this.loading.hidden = !!this.state;
      if (this.state) this.map.setState(this.state);
    } catch (error) {
      if (this.destroyed) return;
      this.loading.classList.add('is-error');
      this.loadingText.textContent = `世界地図を読み込めませんでした。${error instanceof Error ? `（${error.message}）` : ''}`;
      this.retryButton.hidden = false;
      this.loadingBar.hidden = true;
    }
  }

  private bindSession(): void {
    if (this.sessionBound) return;
    this.sessionBound = true;
    const unsub = this.session.subscribe((msg) => this.onMessage(msg), { includeStartFx: true });
    this.unsubscribeFns.push(unsub);
    this.updateBgm();
  }

  private messageGen(msg: ServerMsg): number {
    if (msg.t === 'welcome' || msg.t === 'lobby' || msg.t === 'snapshot' || msg.t === 'update') {
      return msg.gen ?? this.latestGen;
    }
    return this.latestGen;
  }

  private isResync(msg: ServerMsg): boolean {
    return msg.t === 'snapshot' && msg.resync === true;
  }

  private beginGeneration(gen: number): void {
    this.interruptInFlightFx();
    this.latestGen = gen;
    this.latestSeq = -1;
    this.appliedSeq = -1;
    this.seq = 0;
    this.latestDeadline = null;
    this.actionPending = false;
    this.sellQueue = null;
    this.pendingPhaseEnd = null;
    this.pendingEventChoice = null;
    this.pendingEventChoiceEventId = null;
    this.clearPendingTimer();
    this.eventPanel.resetChosen();
  }

  private cancelRoulette(): void {
    window.clearTimeout(this.rouletteTimer);
    this.rouletteTimer = 0;
    window.clearInterval(this.rouletteInterval);
    this.rouletteInterval = 0;
    const finish = this.rouletteFinish;
    this.rouletteFinish = null;
    finish?.(true);
    this.rouletteOverlay.hidden = true;
    this.rouletteOverlay.classList.remove('is-spinning', 'is-result');
  }

  /**
   * Cancels everything a re-adopted snapshot invalidates: the running voice line, the 3D dice,
   * pending fx awaits (resolved, not dropped) and the move-option UI. Must run before applying
   * the snapshot, while the old presentation is still coherent.
   */
  private interruptInFlightFx(): void {
    // A host snapshot / resync discards the lines that were playing. Their presentation is gone,
    // so the speaking voice is faded out and every queued clip of a discarded line is dropped
    // (`resync`). The fresh presentation then starts from the new state.
    Audio.resyncVoice();
    this.dice.cancel();
    this.piperShow.hide();
    this.skillCutin.hide();
    this.outcomeShow.hide();
    this.closeCommChooser();
    this.finalYearBanner?.close();
    this.finalYearBanner = null;
    this.cancelRoulette();
    this.resolveHandoff();
    this.sellQueue = null;
    this.pendingPhaseEnd = null;
    // Cancel in-flight move/warp animations BEFORE fxPlayer.reset() so snapshot adoption
    // never leaves an old animation running (even when its endpoint matches the snapshot).
    this.map?.cancelAnimations(false);
    this.fxPlayer.reset();
    this.stopStepsCounter();
    this.transientMsgPending = false;
    this.msgWindow.clear();
    this.syncMessageWindowLayer();
    this.moveSelection = null;
    this.moveOptionsCache = [];
    this.moveOptionsKey = '';
    this.moveOnlyCities = false;
    this.moveRemain.clear();
    this.moveRemainTarget = 'destination';
    this.recommendedMoveNodeId = null;
    this.moveOptionsHost.hidden = true;
    this.moveOptionsHost.replaceChildren();
    this.map?.setMoveOptions(null, () => undefined);
  }

  private flushPendingMessages(): void {
    if (!this.mapReady || this.pendingMessages.length === 0) return;
    const messages = this.pendingMessages.splice(0);
    for (const msg of messages) this.onMessage(msg);
  }

  private onMessage(msg: ServerMsg): void {
    if (!this.mapReady && (msg.t === 'snapshot' || msg.t === 'update')) {
      this.pendingMessages.push(msg);
      return;
    }
    switch (msg.t) {
      case 'welcome': {
        const gen = this.messageGen(msg);
        if (gen > this.latestGen) this.beginGeneration(gen);
        this.mySeat = msg.seat;
        this.lobby = msg.lobby;
        this.syncFlaggedSeats();
        for (const line of msg.chat) this.chat.addLine(line);
        this.renderConnections();
        break;
      }
      case 'snapshot': {
        const gen = this.messageGen(msg);
        if (gen < this.latestGen) break;
        if (gen > this.latestGen) this.beginGeneration(gen);
        const resync = this.isResync(msg);
        // Never allow a delayed lower-seq resync snapshot in the same generation to roll back a
        // newer update already received from the host.
        if (gen === this.latestGen && msg.seq < this.latestSeq) break;
        // A same-(gen, seq) resync that matches what is already on screen (and is not replacing
        // queued fx) must not interrupt a running cutscene.
        if (
          resync &&
          !this.fxPlayer.busy &&
          !this.fxBusy &&
          isIdenticalResync(this.appliedWatermark, { gen, seq: msg.seq, state: msg.state })
        ) {
          this.fxPlayer.dropThrough(gen, msg.seq);
          this.latestDeadline = msg.deadline;
          this.deadline = msg.deadline;
          this.pendingTurnTimer = null;
          this.lobby = msg.lobby;
          this.syncFlaggedSeats();
          this.updateHud();
          break;
        }
        this.interruptInFlightFx();
        // The snapshot supersedes every queued update: never replay a reconnect backlog.
        this.fxPlayer.dropThrough(gen, msg.seq);
        this.latestGen = gen;
        this.latestSeq = Math.max(this.latestSeq, msg.seq);
        if (this.session.mode === 'online') {
          // 採用した snapshot だけ。記事は受け取ったもの、都市は自分の人間席だけ。
          this.app.editorial.observeOnline(this.session, msg.state, [], 'snapshot');
        }
        this.lobby = msg.lobby;
        this.syncFlaggedSeats();
        this.latestDeadline = msg.deadline;
        this.deadline = msg.deadline;
        this.pendingTurnTimer = null;
        this.actionPending = false;
        this.clearPendingTimer();
        this.endingTalkPlayed = false;
        this.stepRows.clear();
        this.gameLog.markResume(msg.state);
        this.turnDigest.clear();
        this.lastPresentedTurn = null;
        this.digestCursorId = 0;
        this.chronicle.observe(this.gameLog.entries);
        if (msg.state.phase.t === 'year_end') this.yearEndTextOnly = true;
        this.applyState(msg.state, msg.deadline, msg.seq, true, gen);
        // A late subscriber's snapshot carries the newest update's fx. Present them exactly like a
        // live update (record, log, voice, playback) so the start-of-game event is not skipped.
        this.presentReplayFx(msg, gen);
        this.eventPanel.resetChosen();
        break;
      }
      case 'update': {
        const gen = this.messageGen(msg);
        if (gen < this.latestGen) break;
        if (gen > this.latestGen) this.beginGeneration(gen);
        if (gen === this.latestGen && msg.seq <= this.latestSeq) break;
        this.noteAuthoritativeUpdate(msg);
        this.latestGen = gen;
        this.latestSeq = msg.seq;
        if (this.session.mode === 'online') {
          this.app.editorial.observeOnline(this.session, msg.state, msg.fx, 'update');
        }
        this.latestDeadline = msg.deadline;
        this.deadline = msg.deadline;
        this.actionPending = false;
        this.clearPendingTimer();
        this.prefetchSayVoices(msg.fx, msg.state);
        // 情報ログは受け取った時点で記録する。演出はスキップ・早送り・watchdog で欠け得るが、
        // ログは「何が起きたか」の記録なので、受け取った fx を 1 つも落とさない。
        const rows = this.gameLog.ingest(msg.fx, msg.state);
        this.rememberStepRows(msg.seq, rows);
        this.chronicle.observe(this.gameLog.entries);
        this.fxPlayer.enqueue({ seq: msg.seq, by: msg.by, fx: msg.fx, state: msg.state, deadline: msg.deadline, gen });
        this.updateHud();
        break;
      }
      case 'turn_timer': {
        // The acting seat's timer started after it caught up (or its catch-up cap fired). The
        // update that started the turn was sent with `deadline: null`, so the real deadline is
        // delivered separately and must win when that state is finally presented.
        if (msg.gen !== undefined && msg.gen < this.latestGen) break;
        if (msg.seq < this.latestSeq) break;
        if (msg.seq <= this.appliedSeq) {
          this.deadline = msg.deadline;
          this.latestDeadline = msg.deadline;
          this.pendingTurnTimer = null;
          if (this.state) this.updateTimer(this.state, actorOf(this.state));
        } else {
          this.pendingTurnTimer = { seq: msg.seq, deadline: msg.deadline };
        }
        break;
      }
      case 'lobby': {
        const gen = this.messageGen(msg);
        if (gen > this.latestGen) this.beginGeneration(gen);
        this.lobby = msg.lobby;
        this.syncFlaggedSeats();
        this.renderConnections();
        break;
      }
      case 'flag': {
        this.flaggedSeats.add(msg.seat);
        const playerId = this.playerIdOfSeat(msg.seat);
        const name = playerId !== null ? this.playerName(playerId) : `席 ${msg.seat + 1}`;
        this.chat.addSystem(`${name} は通報により自動ミュートされました。`);
        this.app.toasts.show(`${name} を自動ミュートしました（通報）`, 'warn', 3600);
        this.chat.refreshLog();
        if (this.state) this.renderRanking(this.state, actorOf(this.state));
        break;
      }
      case 'chat':
        this.chat.addLine(msg.line);
        break;
      case 'emote':
        this.enqueueEmote(msg.emote);
        break;
      case 'system':
        this.chat.addSystem(msg.text);
        this.gameLog.note(msg.text, '📢', 'event');
        this.showGameBanner(msg.text);
        break;
      case 'error':
        this.onServerError(msg.code, msg.message);
        break;
      case 'pong':
        break;
      default:
        break;
    }
  }

  /**
   * The newest update's fx, carried by a snapshot because it was broadcast before this screen
   * subscribed. Recorded and played exactly once, after the adoption of the board it belongs to.
   */
  private presentReplayFx(msg: ReplayedSnapshot, gen: number): void {
    const fx = msg.replayFx;
    if (!fx || fx.length === 0) return;
    if (this.session.mode === 'online') {
      this.app.editorial.observeOnline(this.session, msg.state, fx, 'update');
    }
    this.prefetchSayVoices(fx, msg.state);
    this.gameLog.ingest(fx, msg.state);
    this.chronicle.observe(this.gameLog.entries);
    this.fxPlayer.enqueue({ seq: msg.seq, fx, state: msg.state, deadline: msg.deadline, gen, fromSnapshot: true });
    this.updateHud();
  }

  private onServerError(code: string, message: string): void {
    this.actionPending = false;
    this.sellQueue = null;
    this.pendingPhaseEnd = null;
    // A rejected purchase (insufficient cash, stale, illegal) must release the sheet lock and
    // stop a bulk sequence instead of leaving the controls dead.
    if (this.purchase) {
      this.bulkBuyCityId = null;
      this.bulkBuyQueue = [];
      this.finishPurchase();
    }
    if (code !== 'rate_limited') this.eventPanel.resetChosen();
    this.clearPendingTimer();
    if (code === 'rate_limited') {
      this.chat.notifyRateLimited('レート制限中。少し待ってから送ってください。');
      this.app.toasts.show(ERROR_JA.rate_limited, 'warn');
      return;
    }
    const japanese = ERROR_JA[code] ?? message ?? `エラー: ${code}`;
    this.app.toasts.show(japanese, 'bad', 3400);
    if (code === 'stale') this.session.requestResync?.();
    if (code === 'not_your_turn' || code === 'stale' || code === 'illegal' || code === 'bad_request') {
      this.refreshActionDialogs();
    }
    this.updateHud();
  }

  private refreshActionDialogs(): void {
    this.citySheet?.close();
    this.citySheet = null;
    this.citySheetCityId = null;
    this.citySheetBuyMode = false;
    this.destPreviewNodeId = null;
    this.shopPreview?.close();
    this.shopPreview = null;
    this.transient?.handle.close();
    this.transient = null;
    this.yearEnd?.close();
    this.yearEnd = null;
    this.shop?.close();
    this.shop = null;
    this.updateAutoDialogs();
  }

  // ---------------------------------------------------------------- state & hud

  /**
   * The host names an event in the state the moment it draws it, which is before the movement fx
   * plays; the stage opens afterwards. That gap is the only chance to get the 800×450 art
   * (≈95 KB) and its decode done off the critical path, so start it here.
   */
  private prefetchActiveEventArt(state: PublicState): void {
    const id = state.activeEventId;
    if (!id || id === this.prefetchedEventId) return;
    const event = eventsById.get(id);
    if (!event?.image) return;
    this.prefetchedEventId = id;
    prefetchEventArt(event.image);
  }

  /**
   * 一歩ずつ: keep the log rows each update produced so the slip can quote them verbatim.
   * Bounded — only the recent updates can still be on screen whose slip is up.
   */
  private rememberStepRows(seq: number, rows: { start: number; end: number }): void {
    this.stepRows.set(seq, rows);
    while (this.stepRows.size > 12) {
      const oldest = this.stepRows.keys().next();
      if (oldest.done) break;
      this.stepRows.delete(oldest.value);
    }
  }

  /** 一歩ずつ: the FxPlayer is holding a group; show what just happened and wait for 次へ. */
  private openStepGate(info: StepPauseInfo): Promise<void> {
    if (!stepGateAllowed(info.update.state.phase.t, this.eventPanel.isOpen)) return Promise.resolve();
    const card = this.stepCardFor(info);
    if (!card) return Promise.resolve();
    // R2: the slip is the only advance; never advertise the click-to-skip underneath it.
    this.skipHint.hidden = true;
    return this.stepGate.show(card);
  }

  private stepAmounts(row: GameLogEntry): StepGateAmount[] {
    return row.amounts.map((amount) => ({
      label: amount.label,
      value: formatLogAmount(amount.delta),
      tone: amount.delta > 0 ? 'plus' : amount.delta < 0 ? 'minus' : 'zero',
    }));
  }

  /** R4: a roll shows where the token can go, even before a CPU picks its destination. */
  private stepDiceLine(dice: Extract<Fx, { t: 'dice' }>, state: PublicState): string {
    const head = `出目 ${dice.values.join('・')}`;
    const phase = state.phase;
    if (phase.t !== 'choose_dest' || phase.options.length === 0) return head;
    const steps = Math.max(1, phase.options[0]?.path.length ?? phase.roll);
    const names = [...new Set(phase.options.map((option) => nodeLabel(option.nodeId)))].slice(0, 2);
    const more = phase.options.length > names.length ? ' ほか' : '';
    return `${head}（${steps} マス先${names.length > 0 ? `：${names.join('・')}${more}` : ''}）`;
  }

  private stepCardFor(info: StepPauseInfo): StepGateInfo | null {
    const by = info.update.by ?? this.state?.current ?? 0;
    const actorName = this.playerName(by);
    const label = this.actorLabel(by);
    const range = this.stepRows.get(info.update.seq);
    const rows = range ? this.gameLog.entries.slice(range.start, range.end) : [];
    const turn = info.update.fx.find((fx) => fx.t === 'turn');
    if (info.at === 'mid') {
      // Arrival is the one beat inside an update with its own stop; quote the move row.
      const move = rows.find((row) => row.kind === 'move');
      if (!move) return null;
      const lines = [{ text: move.text, amounts: this.stepAmounts(move) }];
      return {
        title: label,
        actor: actorName,
        lines,
        hasCash: move.amounts.length > 0,
      };
    }
    const result = rows.filter((row) => row.category !== 'talk' && row.kind !== 'resume');
    const resultLines: StepGateLine[] = result.slice(-2).map((row) => ({
      text: row.text,
      amounts: this.stepAmounts(row),
    }));
    const dice = info.update.fx.find((fx) => fx.t === 'dice');
    // R4: the roll's outlook is the point of this stop; keep it even if the roll also produced
    // a toast/row (the latest result line rides along, max two lines).
    const lines: StepGateLine[] = dice
      ? [{ text: this.stepDiceLine(dice, info.update.state) }, ...resultLines.slice(-1)]
      : resultLines;
    // A handoff update has no action rows: its heading names the seat that is starting.
    const handoffTurn = result.length === 0 ? turn : undefined;
    // R7: in hotseat the 「▶ X の番をはじめる」 overlay already asked for this handoff.
    if (handoffTurn && this.handoffShownForPlayer === handoffTurn.playerId) {
      this.handoffShownForPlayer = null;
      return null;
    }
    // R10: dialogue-only handoff — heading only, no repeated spoken line in the body.
    if (lines.length === 0 && !handoffTurn) return null;
    const title = handoffTurn ? `${this.actorLabel(handoffTurn.playerId)} の番` : label;
    const shownRows = dice ? result.slice(-1) : result.slice(-2);
    return {
      title,
      actor: handoffTurn ? this.playerName(handoffTurn.playerId) : actorName,
      lines,
      // R13: the source rows that produced the displayed lines carry cash. Derived from the
      // rows, not the rendered chips, so removing the chip rendering makes the probe fail.
      hasCash: shownRows.some((row) => row.amounts.length > 0),
    };
  }

  private applyState(state: PublicState, deadline: number | null, seq: number, instant = false, gen = this.latestGen): void {
    if (gen < this.appliedGen) return;
    if (gen === this.appliedGen && seq < this.appliedSeq) return;
    if (gen > this.appliedGen) {
      this.appliedGen = gen;
      this.appliedSeq = -1;
      this.seq = 0;
    }
    this.appliedSeq = seq;
    this.seq = Math.max(this.seq, seq);
    this.appliedWatermark = { gen, seq, state };
    this.gameLog.setState(state);
    this.prefetchActiveEventArt(state);
    const previousYear = this.state?.year;
    this.state = state;
    this.dismissAssetChartForTurn(state);
    this.turnDigest.setOwnTurn(state.phase.t !== 'game_over' && this.myPlayerIds().includes(state.current));
    if (state.phase.t === 'game_over') this.turnDigest.clear();
    const pendingTimer = this.pendingTurnTimer && this.pendingTurnTimer.seq === seq ? this.pendingTurnTimer : null;
    if (pendingTimer) this.pendingTurnTimer = null;
    if (gen === this.latestGen && seq < this.latestSeq) {
      this.deadline = this.latestDeadline;
    } else {
      this.deadline = pendingTimer ? pendingTimer.deadline : deadline;
      if (gen === this.latestGen) this.latestDeadline = this.deadline;
    }
    this.loading.hidden = true;
    this.map?.setState(state);
    this.map?.setMonth(state.month);
    if (state.phase.t !== 'card_target') this.map?.clearWarpPreview();
    this.enforcePhaseDialogs(state);
    coalesceHud(() => this.renderHud());
    this.updateAutoDialogs();
    this.updateBgm();
    this.syncMapScreen(state);
    // A press queued while the intro played is sent as soon as this state is usable (報告 173b).
    if (this.pendingEventChoice !== null && !this.actionPending) this.flushPendingEventChoice();
    if (!this.initialFocused) {
      this.initialFocused = true;
      const actor = actorOf(state);
      const player = actor !== null ? state.players[actor] : state.players[0];
      requestAnimationFrame(() => {
        if (player) this.map?.focusNode(player.nodeId, { zoom: 0.82, ms: 0 });
        this.map?.follow(actor);
      });
    }
    if (previousYear !== undefined && state.year > previousYear && !instant) {
      this.showGameBanner(`第 ${state.year} 年 スタート！`);
    }
    if (this.lastMonthShown === null) {
      this.lastMonthShown = state.year * 100 + state.month;
    } else if (this.lastMonthShown !== state.year * 100 + state.month) {
      this.showMonthFlip(state.year, state.month);
    }
    // F06: the total-assets leader changed. A notification that belongs to no fx and waits for
    // nothing — the band lives above the board for 1.8 s. The previous leader is stored even
    // when suppressed so a lead flip behind a sheet never pops up later.
    this.trackLeaderBand(state, instant);
    // This update is now fully presented (every fx played, state adopted). Only online hosts care:
    // the acting seat's turn timer waits for this report so a slow device is never timed out
    // while it is still catching up on narration.
    this.session.reportPlayed?.(seq);
  }

  /**
   * F06: the lead is public information, so every client independently derives it from `netWorth`
   * and shows the same band (decision 10). Suppressed on snapshots, during the event stage, the
   * year-end dialog (F12 tags it there), the result screen, any modal (a purchase sheet covers the
   * board) and at game over.
   */
  private trackLeaderBand(state: PublicState, instant: boolean): void {
    const now = performance.now();
    const seats = state.players.map((player) => ({
      id: player.id,
      worth: netWorth(GAME_DATA, state, player.id),
    }));
    const { next, change } = trackLeader({
      entry: this.leaderWatch,
      seats,
      nowMs: now,
      suppressed:
        instant ||
        this.eventPanel.isOpen ||
        this.yearEnd !== null ||
        this.resultScreen !== null ||
        state.phase.t === 'game_over' ||
        this.app.modal.isOpen(),
    });
    this.leaderWatch = next;
    if (!change) return;
    this.leaderCue?.close();
    this.leaderCue = this.fx.play({
      kind: 'leaderChange',
      fromId: change.fromId,
      toId: change.toId,
      isLocal: this.myPlayerIds().includes(change.toId),
    });
    // A declined cue (no room above the boards / no cast) must not burn the 8 s cooldown.
    if (this.leaderCue) this.leaderWatch = { ...next, shownAt: now };
  }

  private updateHud(): void {
    // While fx play, do not repaint the portrait / move picker from the (older) adopted state.
    // Only the primary button, timer and event choice lock react to busy/pending changes.
    if (this.fxBusy) {
      if (this.state) {
        const actor = actorOf(this.state);
        this.updatePrimary(this.state, actor);
        this.updateTimer(this.state, actor);
        if (this.eventPanel.isOpen) {
          this.eventPanel.setState(this.state, this.eventChoiceReady(this.state), {
            fxPlaying: true,
            isMine: this.isActorMine(this.state),
            earlyChoice: this.session.mode !== 'online',
          });
        }
      }
      return;
    }
    // One refresh per animation frame: at 8x several host updates land in the same frame,
    // and each rebuild used to invalidate the whole HUD's layout.
    coalesceHud(() => this.renderHud());
  }

  private isActorMine(state: PublicState): boolean {
    const actor = actorOf(state);
    return actor !== null && this.myPlayerIds().includes(actor);
  }

  private updateStatusChip(state: PublicState, actor: number | null): void {
    const mine = actor !== null && this.myPlayerIds().includes(actor);
    const hotseat = this.session.mode === 'local' && this.myPlayerIds().length > 1;
    this.statusChip.textContent =
      this.resultScreen !== null
        ? 'ゲーム終了'
        : state.phase.t === 'game_over'
          ? 'ゲーム終了'
          : actor === null
            ? '観戦中'
            : mine && !hotseat
              ? 'あなたの番'
              : `${this.actorLabel(actor)} の番`;
    this.statusChip.classList.toggle(
      'is-mine',
      mine && state.phase.t !== 'game_over',
    );
  }

  /** The tier this device actually plays at (an online じっくり is capped at the room tempo). */
  private playbackTempo() {
    return playbackTempoLevel(effectiveTempoLevel(), this.session.mode === 'online');
  }

  /**
   * The previous seat's turn just left the screen. Keep its action rows (never the dialogue rows,
   * which the message window already showed) at the screen edge while the next turn — often the
   * player's own — begins. Text is the `GameLog` line verbatim, so the summary never invents a
   * second wording for the same event.
   */
  private showPreviousTurnDigest(nextActor: number): void {
    const previous = this.lastPresentedTurn;
    this.lastPresentedTurn = nextActor;
    // While this device plays, keep the digest to one line at the edge (it can be opened).
    const myIds = this.myPlayerIds();
    this.turnDigest.setOwnTurn(myIds.includes(nextActor));
    if (previous === null) return;
    // Solo: the player's own turn needs no recap of what they just did.
    if (myIds.length === 1 && myIds.includes(previous)) return;
    const rows = this.gameLog.entries.filter(
      (entry) =>
        entry.id > this.digestCursorId &&
        entry.actorId === previous &&
        entry.category !== 'talk' &&
        entry.text.length > 0,
    );
    if (rows.length === 0) return;
    this.digestCursorId = rows[rows.length - 1].id;
    // Where the seat went first, then the last two things that happened (max 3 lines).
    const picked = rows.length <= 3 ? rows : [rows[0], ...rows.slice(-2)];
    const label = picked[picked.length - 1].actorLabel ?? this.playerName(previous);
    // 固有技・イベントの金額は行の text ではなく amounts（ダイアログの chips）に入る。
    // 直前の手番のまとめにも金額を残さないと「何が起きたか」が抜ける。
    const lineText = (entry: GameLogEntry): string => {
      if ((entry.kind !== 'skill' && entry.kind !== 'event') || entry.amounts.length === 0) return entry.text;
      const amounts = entry.amounts.map((row) => `${row.label} ${formatDelta(row.delta)}`).join('・');
      return `${entry.text}（${amounts}）`;
    };
    this.turnDigest.show(label, picked.map(lineText));
  }

  /** Keep top turn badge, plate, wallet, ranking and portrait aligned with the speaker on turn handoff. */
  private syncTurnPresentation(playerId: number, state: PublicState): void {
    this.hideGameBanner();
    this.app.toasts.el.replaceChildren();
    this.updateStatusChip(state, playerId);
    const displaySeat = this.session.mode === 'online' ? (this.myPlayerIds()[0] ?? playerId) : playerId;
    this.playerRealm = realmOfNode(state.players[playerId]?.nodeId);
    this.renderPlayerPlate(state, displaySeat, playerId);
    // The destination belongs to the player the plate shows. Updating only the name/cash here
    // left the previous actor's 出口 label on the plate until the next full HUD pass (G6).
    this.renderPlateDest(state, this.destinationTargets(state, playerId, displaySeat).plate);
    this.updateRealmChip(this.myRealmOf(state));
    this.renderMoney(state, displaySeat, playerId);
    this.renderRanking(state, playerId);
    this.setPortraitFor(playerId, state);
  }

  private myRealmOf(state: PublicState): RealmView {
    for (const id of this.myPlayerIds()) {
      const realm = realmOfNode(state.players[id]?.nodeId);
      if (realm !== 'world') return realm;
    }
    return 'world';
  }

  /**
   * Destination of the acting player (top chip / board arrow) and of the plate's owner.
   * `hudDestinations` keeps the two boards separate so a rival's realm cannot relabel my plate.
   */
  private destinationTargets(state: PublicState, turnId: number | null, plateId: number | null): HudDestinations {
    return hudDestinations({
      turnNodeId: turnId !== null ? state.players[turnId]?.nodeId : undefined,
      plateNodeId: plateId !== null ? state.players[plateId]?.nodeId : undefined,
      destinationCityId: state.destination,
      realmOf: realmOfNode,
      cityNodeOf: cityNodeId,
      cityNameOf: (cityId) => citiesById.get(cityId)?.nameJa,
      exitOf: (realm) => portalNodeFor(realm) ?? null,
      distance: (from, to) => distance(GAME_DATA, from, to),
    });
  }

  private renderPlateDest(state: PublicState, target: DestTarget | null): void {
    const isRealm = target?.isRealm ?? false;
    const label = target?.label ?? '目的地';
    const key = `${isRealm ? 'realm' : 'world'}:${label}`;
    if (this.hudPlateDestKey !== key) {
      this.hudPlateDestKey = key;
      const city = !isRealm ? citiesById.get(state.destination) : undefined;
      this.playerPlateDestName.replaceChildren(city ? rubyName(city.nameJa, city.nameKana) : label);
      fitTextCached(this.playerPlateDestName, label, 11);
    }
    this.playerPlateDestIcon.textContent = isRealm ? REALM_ICON[target?.realm ?? 'world'] : '🎯';
    this.playerPlateDestSteps.textContent = target?.stepsLabel ?? '距離不明';
    this.playerPlateDest.classList.toggle('is-realm', isRealm);
    const where = isRealm ? `出口（${realmLabel(target?.realm ?? 'world')}）` : `目的地 ${label}`;
    this.playerPlateDest.title = `${where}、${target?.stepsLabel ?? '距離不明'}`;
    this.playerPlateDest.setAttribute('aria-label', `${where}、${target?.stepsLabel ?? '距離不明'}`);
  }

  private renderHud(): void {
    const state = this.state;
    if (!state) return;
    const actor = actorOf(state);
    const displaySeat = this.displaySeat();
    const privateSeat = this.privateSeat();

    const finalYear = isFinalYearActive(state);
    const unlimited = isUnlimitedYears(state.config.years);
    setText(
      this.yearChip,
      unlimited
        ? finalYear
          ? `${state.year}年目 / 最終年 ${state.month}月`
          : `${state.year}年目 / 無制限 ${state.month}月`
        : `${state.year}年目 ${state.month}月`,
    );
    this.finalYearChip.hidden = !finalYear;
    if (finalYear) {
      const label = isFinalStretch(state) ? '最終盤！目的地ボーナス×2' : '最終年！目的地ボーナス×2';
      const textEl = this.finalYearChip.querySelector('.final-year-chip-text');
      if (textEl && textEl.textContent !== label) textEl.textContent = label;
      this.finalYearChip.setAttribute('aria-label', `${label}。青マスは首位以外+50%`);
    }
    setText(
      this.turnChip,
      `ターン ${formatTurnLabel(state.round, state.config.years, state.finalYear ?? null)}`,
    );
    const focusPlayer = actor !== null ? state.players[actor] : undefined;
    const actorRealm = realmOfNode(focusPlayer?.nodeId);
    this.playerRealm = actorRealm;
    if (!this.manualView && this.viewRealm !== actorRealm) {
      this.viewRealm = actorRealm;
      this.applyMapView();
    }
    const myRealm = this.myRealmOf(state);
    this.renderPlayerPlate(state, displaySeat, actor);
    this.updateRealmChip(myRealm);
    // The top destination chip follows the ACTING player; the plate follows the player it
    // shows (audit 173a G6). In online the plate is mine while a rival is in a realm.
    const destinations = this.destinationTargets(state, actor, displaySeat);
    const boardDest = destinations.board ?? destinations.plate;
    const inRealm = boardDest?.isRealm ?? false;
    const destNode = boardDest?.targetNodeId ?? null;
    const destination = citiesById.get(state.destination);
    // Ruby nodes are re-created only when the destination actually changed: replacing the
    // child forces a layout, and `fitTextOneLine` then reads it back in the same task.
    const destLabel = inRealm ? '出口' : destination ? destination.nameJa : state.destination;
    if (this.hudDestKey !== destLabel) {
      this.hudDestKey = destLabel;
      this.destText.replaceChildren(
        inRealm ? '出口' : destination ? rubyName(destination.nameJa, destination.nameKana) : state.destination,
      );
      fitTextCached(this.destText, destLabel, 10);
    }
    this.destChip.classList.toggle('is-realm', inRealm);
    const steps = boardDest?.steps ?? Infinity;
    const distanceValue = this.destDistance.querySelector('.dest-distance-value');
    if (distanceValue) setText(distanceValue, Number.isFinite(steps) ? String(steps) : '—');
    const destFullName = inRealm ? '出口' : destination ? destination.nameJa : state.destination;
    const stepsLabel = boardDest?.stepsLabel ?? '距離不明';
    this.destChip.title = `${destFullName}（${stepsLabel}）`;
    this.destChip.setAttribute('aria-label', `目的地 ${destFullName}、${stepsLabel}。${tapWord()}でマップ表示`);
    this.renderPlateDest(state, destinations.plate);
    const distanceSeat = actor ?? displaySeat ?? 0;
    this.renderErrandChip(state, distanceSeat);
    if (destNode) this.updateDestArrow(state, actor, destNode);
    else this.destArrow.hidden = true;
    this.updateStatusChip(state, actor);

    const choosing = state.phase.t === 'choose_dest' && actor !== null && this.myPlayerIds().includes(actor);
    this.el.classList.toggle('choosing-dest', choosing);
    this.renderRanking(state, actor);
    this.renderPortrait(state, actor);
    this.renderMoney(state, displaySeat, actor);
    this.renderMoveOptions(state, actor);
    this.updatePrimary(state, actor);
    this.updateTimer(state, actor);
    if (this.eventPanel.isOpen) {
      this.eventPanel.setState(state, this.eventChoiceReady(state), {
        fxPlaying: this.fxBusy,
        isMine: this.isActorMine(state),
        earlyChoice: this.session.mode !== 'online',
      });
    }
    const hand = privateSeat !== null ? state.players[privateSeat]?.cards.length ?? 0 : 0;
    // A card in hand is about to be used: decode its art now, so F13 and the hand never pop in.
    if (privateSeat !== null) {
      for (const cardId of new Set(state.players[privateSeat]?.cards ?? [])) prefetchCardArt(cardId);
    }
    setText(this.cardBadge, String(hand));
    setHidden(this.cardBadge, hand === 0);
    requestAnimationFrame(() => {
      this.updateMapSafeArea();
      this.syncRecenterUi();
    });
  }

  private renderRanking(state: PublicState, actor: number | null): void {
    const order = [...state.players].sort((a, b) => {
      const diff = netWorth(GAME_DATA, state, b.id) - netWorth(GAME_DATA, state, a.id);
      return diff !== 0 ? diff : a.id - b.id;
    });
    // Rebuilding the rows is the single biggest DOM write in the HUD (7 nodes per player)
    // and it forces the measurement right below. When nothing visible changed — the common
    // case while the host streams one update per month — leave the DOM exactly as it is and
    // only let the money counters catch up.
    const signature = order
      .map((p) => `${p.id}:${p.characterId}:${p.isCpu ? p.cpuLevel : 'h'}:${this.seatOfPlayer(p.id)}:${this.flaggedSeats.has(this.seatOfPlayer(p.id) ?? -1) ? 1 : 0}`)
      .join('|') + `|a${actor}` + `|m${this.myPlayerIds().join(',')}`;
    if (this.rankingSignature === signature) {
      for (const player of order) {
        const row = this.rankingHost.querySelector<HTMLElement>(`.rank-row[data-seat="${player.id}"]`);
        const moneyEl = row?.querySelector<HTMLElement>('.rank-money');
        if (moneyEl) this.setCounter(moneyEl, `rank:${player.id}:net`, netWorth(GAME_DATA, state, player.id), formatOkuCompact);
      }
      return;
    }
    this.rankingSignature = signature;
    const oldRects = new Map<number, { x: number; y: number }>();
    const oldIndexes = new Map<number, number>();
    if (!motionReduced()) {
      this.rankingHost.querySelectorAll<HTMLElement>('.rank-row').forEach((row, index) => {
        const seat = Number(row.dataset.seat);
        if (Number.isNaN(seat)) return;
        const rect = row.getBoundingClientRect();
        oldRects.set(seat, { x: rect.left, y: rect.top });
        oldIndexes.set(seat, index);
      });
    }
    this.rankingHost.replaceChildren(h('span', { class: 'ranking-caption', text: '総資産順' }));
    order.forEach((player, index) => {
      const character = charsById.get(player.characterId);
      const displayName = player.isCpu ? character?.nameJa ?? player.name : player.name;
      const net = netWorth(GAME_DATA, state, player.id);
      const isActor = player.id === actor;
      const isMine = this.myPlayerIds().includes(player.id);
      const lobbySeat = this.lobby?.seats[this.seatOfPlayer(player.id) ?? -1];
      const playerSeat = this.seatOfPlayer(player.id);
      const flagged = playerSeat !== null && this.flaggedSeats.has(playerSeat);
      const previousIndex = oldIndexes.get(player.id);
      const moved = previousIndex !== undefined && previousIndex !== index ? (previousIndex > index ? 'up' : 'down') : null;
      const bubble = this.rankBubbles.get(player.id);
      const row = h(
        'button',
        {
          class: `rank-row ${isActor ? 'is-current' : ''} ${isMine ? 'is-mine' : ''}`.trim(),
          attrs: { type: 'button', 'aria-label': `${displayName} の詳細`, style: `--seat-color:${seatColor(player.id)}` },
          dataset: { seat: String(player.id) },
          on: { click: () => this.openRoster() },
        },
        h('span', { class: `rank-badge rank-${index + 1}` }, h('span', { text: String(index + 1) })),
        avatar(characterSprite(character), character?.color ?? playerColor(player), 46, 'rank-avatar'),
        h(
          'span',
          { class: 'rank-main' },
          h(
            'span',
            { class: 'rank-name-line' },
            h('span', { class: 'rank-name', text: displayName }),
            player.isCpu ? h('span', { class: 'rank-tag', text: `Lv${player.cpuLevel}` }) : null,
            flagged ? h('span', { class: 'rank-tag is-flagged', text: '🚩自動ミュート' }) : null,
            isActor ? h('span', { class: 'rank-turn', text: '▶' }) : null,
            realmOfNode(player.nodeId) !== 'world'
              ? h('span', {
                  class: 'rank-realm',
                  text: REALM_ICON[realmOfNode(player.nodeId)],
                  title: realmLabel(realmOfNode(player.nodeId)),
                })
              : null,
            moved ? h('span', { class: `rank-move ${moved}`, text: moved === 'up' ? '▲' : '▼' }) : null,
            this.lobby?.status !== undefined && lobbySeat?.kind === 'human' && lobbySeat.connected === false
              ? h('span', { class: 'rank-tag is-offline', text: '切断' })
              : null,
            lobbySeat?.autoplay ? h('span', { class: 'rank-tag is-autoplay', text: '代行' }) : null,
          ),
          h(
            'span',
            { class: 'rank-money-line' },
            uiIcon('coins', '🪙', 'rank-coin'),
            h('span', { class: 'rank-money', text: '' }),
            state.piper.holder === player.id
              ? h('span', { class: 'rank-piper', text: `🎺 Lv${state.piper.level}` })
              : null,
          ),
        ),
        bubble && bubble.expires > Date.now()
          ? h('span', { class: 'rank-bubble', text: bubble.text })
          : null,
        h(
          'span',
          {
            class: 'rank-menu',
            role: 'button',
            attrs: { 'aria-label': `${displayName} のメニュー`, tabindex: '0' },
            on: {
              click: (event) => {
                event.stopPropagation();
                const seat = this.seatOfPlayer(player.id);
                if (seat !== null) this.openSeatMenu(seat);
              },
            },
          },
          h('span', { text: '…' }),
        ),
      );
      this.rankingHost.append(row);
      const moneyEl = row.querySelector<HTMLElement>('.rank-money');
      if (moneyEl) this.setCounter(moneyEl, `rank:${player.id}:net`, net, formatOkuCompact);
      const arrow = row.querySelector('.rank-move');
      if (arrow) window.setTimeout(() => arrow.remove(), 1300);
      this.markRankTrail(row, moved);
    });
    if (!motionReduced() && oldRects.size > 0) {
      requestAnimationFrame(() => {
        this.rankingHost.querySelectorAll<HTMLElement>('.rank-row').forEach((row) => {
          const seat = Number(row.dataset.seat);
          const old = oldRects.get(seat);
          if (!old) return;
          const rect = row.getBoundingClientRect();
          const dx = old.x - rect.left;
          const dy = old.y - rect.top;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
          row.style.transition = 'none';
          row.style.transform = `translate(${dx}px, ${dy}px)`;
          requestAnimationFrame(() => {
            row.style.transition = 'transform 420ms cubic-bezier(.2,.8,.2,1)';
            row.style.transform = '';
          });
        });
      });
    }
  }

  /**
   * F23: a row that moved carries `is-moved-up` / `is-moved-down` for one 0.42 s after-image
   * (`::before` in fx-ceremony.css — the paper theme owns `::after`). 控えめ keeps the ▲▼ only.
   */
  private markRankTrail(row: HTMLElement, moved: 'up' | 'down' | null): void {
    const trail = trailClass(moved, effectiveFxIntensity());
    if (!trail) return;
    row.classList.add(trail);
    window.setTimeout(() => row.classList.remove('is-moved-up', 'is-moved-down'), 460);
  }

  private renderPortrait(state: PublicState, actor: number | null): void {
    const seat = actor ?? this.displaySeat();
    const player = seat !== null ? state.players[seat] : undefined;
    const character = player ? charsById.get(player.characterId) : undefined;
    if (!player || !character) {
      this.portraitHost.hidden = true;
      return;
    }
    this.portraitHost.hidden = false;
    const src = characterSprite(character);
    this.portraitBaseSrc = src;
    if (this.portraitImage.getAttribute('src') !== src && !this.portraitImage.classList.contains('is-mood')) {
      this.portraitImage.src = src;
      this.portraitImage.alt = character.nameJa;
    }
    this.portraitName.textContent = displayPlayerName(player);
    this.portraitSub.textContent =
      character.nameJa === character.origin
        ? `${character.nameJa} ・ ${character.originRegion}`
        : `${character.nameJa} ・ ${character.origin}`;
    this.portraitHost.dataset.seat = String(player.id);
    const rank = [...state.players]
      .sort((a, b) => netWorth(GAME_DATA, state, b.id) - netWorth(GAME_DATA, state, a.id))
      .findIndex((candidate) => candidate.id === player.id) + 1;
    this.portraitRank.textContent = rank === 1 ? '👑 1位' : `${rank}位`;
    this.portraitRank.className = `portrait-rank rank-${rank}`;
  }

  private renderMoney(state: PublicState, seat: number | null, actor: number | null): void {
    const player = seat !== null ? state.players[seat] : undefined;
    if (!player) {
      this.moneyHost.hidden = true;
      return;
    }
    this.moneyHost.hidden = false;
    const character = charsById.get(player.characterId);
    const income = annualIncome(GAME_DATA, state, player.id);
    const net = netWorth(GAME_DATA, state, player.id);
    this.moneyHost.replaceChildren(
      h(
        'div',
        { class: 'money-head' },
        avatar(characterSprite(character), character?.color ?? playerColor(player), 34),
        uiIcon('moneybag', '💰', 'money-head-icon'),
        h(
          'div',
          { class: 'money-head-text' },
          h('span', { class: 'money-name', text: displayPlayerName(player) }),
          h('span', {
            class: 'money-role',
            text: seat === actor ? '手番プレイヤー' : 'あなた',
          }),
        ),
      ),
      h(
        'div',
        { class: 'money-grid' },
        h(
          'div',
          { class: 'money-cell' },
          h('span', { class: 'money-label', text: player.cash < 0 ? '借金' : '所持金' }),
          h('strong', { class: `money-value ${player.cash < 0 ? 'money-negative' : ''}`.trim(), text: '' }),
        ),
        h(
          'div',
          { class: 'money-cell' },
          h('span', { class: 'money-label', text: '年間収益' }),
          h('strong', { class: 'money-value money-positive', text: '' }),
        ),
        h(
          'div',
          { class: 'money-cell money-cell-net' },
          h('span', { class: 'money-label', text: '総資産' }),
          h('strong', { class: 'money-value', text: '' }),
        ),
      ),
    );
    const cashEl = this.moneyHost.querySelector<HTMLElement>('.money-value.money-negative, .money-cell .money-value');
    const incomeEl = this.moneyHost.querySelectorAll<HTMLElement>('.money-value')[1];
    const netEl = this.moneyHost.querySelectorAll<HTMLElement>('.money-value')[2];
    if (cashEl) this.setCounter(cashEl, `money:${player.id}:cash`, player.cash, formatOkuCompact);
    if (incomeEl) this.setCounter(incomeEl, `money:${player.id}:income`, Math.round(income), (n) => `${n >= 0 ? '+' : ''}${formatOkuCompactShort(n)}`.replace('+▲', '▲'));
    if (netEl) this.setCounter(netEl, `money:${player.id}:net`, net, formatOkuCompact);
  }

  private renderMoveOptions(state: PublicState, actor: number | null): void {
    const canAct = actor !== null && this.myPlayerIds().includes(actor) && !this.fxBusy && !this.actionPending;
    if (state.phase.t !== 'choose_dest' || !canAct) {
      // Only a phase change invalidates the pick. An fx/action lock that clears `canAct` for a
      // beat must not silently drop a chip the player just pressed (report 158 U-15): the tray
      // is hidden here and re-applied with the same pick when the lock clears.
      if (state.phase.t !== 'choose_dest') {
        this.moveSelection = null;
      } else if (this.moveSelection && !state.phase.options.some((option) => option.nodeId === this.moveSelection)) {
        this.moveSelection = null;
      }
      this.syncMoveKeyHints(false);
      this.moveOptionsCache = [];
      this.moveOptionsKey = '';
      this.moveOnlyCities = false;
      this.moveQuickFilter = 'all';
      this.moveFiltersOpen = false;
      this.moveNearRank.clear();
      this.moveRemain.clear();
      this.moveRemainTarget = 'destination';
      this.recommendedMoveNodeId = null;
      this.moveOptionsHost.hidden = true;
      this.moveOptionsHost.classList.remove('is-many', 'is-very-many', 'is-filters-open');
      this.moveOptionsHost.replaceChildren();
      this.map?.setMoveOptions(null, () => undefined);
      this.map?.setListedMoveOptions(null);
      return;
    }
    const options = state.phase.options;
    if (this.moveSelection && !options.some((option) => option.nodeId === this.moveSelection)) this.moveSelection = null;
    const moverId = actor ?? 0;
    const moverCash = state.players[moverId]?.cash ?? 0;
    const key = `${state.destination}#${state.errand?.cityId ?? ''}#${this.playerRealm}#${moverId}:${moverCash}#${options.map((option) => `${option.nodeId}:${option.path.join(',')}`).join('|')}`;
    const freshOptions = key !== this.moveOptionsKey;
    if (freshOptions) {
      this.moveOptionsKey = key;
      this.moveOnlyCities = false;
      this.moveQuickFilter = 'all';
      this.moveFiltersOpen = false;
      this.moveRemain.clear();
      this.moveRemainTarget = 'destination';
      this.moveChipInfoCache.clear();
      for (const option of options) {
        const info = this.map?.getMoveOptionDistanceInfo(option.nodeId) ?? null;
        this.moveRemain.set(option.nodeId, info?.hops ?? null);
        if (info) this.moveRemainTarget = info.target;
        const city = cityOfNode(option.nodeId);
        if (city) this.moveChipInfoCache.set(city.id, cityMoveInfo(GAME_DATA, state, moverId, city));
      }
      const anyKnown = options.some((option) => typeof this.moveRemain.get(option.nodeId) === 'number');
      const ranked = options.map((option, index) => ({
        option,
        index,
        remain: this.moveRemain.get(option.nodeId),
        city: nodesById.get(option.nodeId)?.kind === 'city' ? 0 : 1,
      }));
      if (anyKnown) {
        // 目的地に近い順。同距離は駅を優先し、最後は元の順序で安定させる。
        ranked.sort((a, b) => {
          const aKnown = typeof a.remain === 'number';
          const bKnown = typeof b.remain === 'number';
          if (aKnown !== bKnown) return aKnown ? -1 : 1;
          if (aKnown && bKnown && a.remain !== b.remain) return (a.remain as number) - (b.remain as number);
          if (a.city !== b.city) return a.city - b.city;
          return a.index - b.index;
        });
      }
      const sortedOptions = ranked.map((entry) => entry.option);
      this.moveNearRank.clear();
      sortedOptions.forEach((option, rank) => this.moveNearRank.set(option.nodeId, rank));
      // The reachable errand city is pinned to the top so it survives a 100+ candidate list.
      this.moveOptionsCache = pinErrandFirst(sortedOptions, (option) => {
        const city = cityOfNode(option.nodeId);
        return city !== undefined && state.errand?.cityId === city.id;
      });
      const onSelect = (nodeId: string | null): void => this.selectMoveOption(nodeId, true);
      this.map?.setMoveOptions(this.moveOptionsCache, {
        numbers: this.moveOptionsCache.map((_, index) => index + 1),
        onSelect,
      });
      // 移動先リストが開いたら、自分のコマが画面の外なら一度だけカメラを戻す
      // （候補のフィットを邪魔しないよう、フレーミングの tween が終わってから見る）。
      if (canAct && actor !== null) {
        window.setTimeout(() => {
          if (this.destroyed || this.fxBusy || this.mapScreenOpen) return;
          if (this.state?.phase.t !== 'choose_dest') return;
          const box = this.boardBoxOnScreen();
          if (!box || !this.awayFromBoard(actor, box)) return;
          this.recenterOnPlayer(actor, { zoom: 0.92, ms: 360 });
        }, 500);
      }
      // 目的地順の推奨を基本に、レースが遠いときだけ「買える駅」を最大2歩の寄り道で優先する。
      this.recommendedMoveNodeId =
        safeMoveRecommendation({
          options: this.moveOptionsCache,
          remainOf: (nodeId) => this.moveRemain.get(nodeId) ?? null,
          cityOf: (nodeId) => cityOfNode(nodeId) ?? null,
          infoFor: (city) => this.moveChipInfoCache.get(city.id) ?? cityMoveInfo(GAME_DATA, state, moverId, city),
          errandCityId: state.errand?.cityId ?? null,
          errandBonus: state.errand?.bonus ?? 0,
          kindOf: (nodeId) => nodesById.get(nodeId)?.kind ?? 'blue',
        }) ??
        this.map?.getRecommendedMoveOption() ??
        // Distance data can be missing for a beat (map still resolving the destination, an
        // unreachable candidate set, a realm switch). The tray must still carry one
        // recommendation: fall back to the first candidate rather than showing none.
        this.moveOptionsCache[0]?.nodeId ??
        null;
      // 候補が出た時点で「おすすめ」を選択済みにし、主ボタンを即有効化する（未選択の金枠で迷わせない）。
      // ただしプレイヤーが既に選んだチップは上書きしない: 同じ瞬間に届いた state で
      // 最初のクリックが消えるレース（報告158 U-15）を防ぐ。
      const preferred = this.recommendedMoveNodeId ?? this.moveOptionsCache[0]?.nodeId ?? null;
      if (this.moveSelection) {
        this.map?.selectMoveOption(this.moveSelection, { frame: false });
      } else if (preferred && this.moveOptionsCache.some((option) => option.nodeId === preferred)) {
        this.moveSelection = preferred;
        this.map?.selectMoveOption(preferred, { frame: false });
      }
    }
    this.moveOptionsHost.hidden = false;
    this.moveOptionsHost.classList.toggle('is-filters-open', this.moveFiltersOpen);
    this.syncMoveKeyHints(true);
    const many = this.moveOptionsCache.length >= 7;
    const veryMany = this.moveOptionsCache.length >= 12;
    this.moveOptionsHost.classList.toggle('is-many', many);
    this.moveOptionsHost.classList.toggle('is-very-many', veryMany);
    const cityOptionsCount = this.moveOptionsCache.filter((option) => nodesById.get(option.nodeId)?.kind === 'city').length;
    if (this.moveOnlyCities && cityOptionsCount === 0) this.moveOnlyCities = false;

    const actorNode = actor !== null ? state.players[actor]?.nodeId : undefined;
    const errandCityId = state.errand?.cityId ?? null;
    const scroller = h('div', { class: `move-chip-scroll ${many ? 'is-two-row' : ''}`.trim() });
    const allEntries: MoveFilterEntry[] = this.moveOptionsCache.map((option) => {
      const node = nodesById.get(option.nodeId);
      const kind = node?.kind ?? 'blue';
      const city = cityOfNode(option.nodeId);
      const info = city ? this.moveChipInfoCache.get(city.id) ?? cityMoveInfo(GAME_DATA, state, moverId, city) : null;
      return {
        nodeId: option.nodeId,
        kind,
        cityId: city?.id ?? null,
        affordable: info !== null && info.cheapest !== null && info.affordable,
      };
    });
    const filterCounts = countMoveFilters(allEntries, errandCityId);
    const entryByNode = new Map(allEntries.map((entry) => [entry.nodeId, entry]));
    const pickEntries = (filter: MoveQuickFilter) =>
      this.moveOptionsCache
        .map((option, index) => ({ option, index }))
        .filter(({ option }) => {
          if (this.moveOnlyCities && nodesById.get(option.nodeId)?.kind !== 'city') return false;
          const entry = entryByNode.get(option.nodeId);
          return entry !== undefined && matchesMoveFilter(filter, entry, errandCityId);
        });
    let visibleEntries = pickEntries(this.moveQuickFilter);
    if (visibleEntries.length === 0 && this.moveQuickFilter !== 'all') {
      // Never trap the player in an empty tray: drop the filter and show the full list.
      this.moveQuickFilter = 'all';
      visibleEntries = pickEntries('all');
    }
    // Filtering only narrows which candidates the map numbers; the number itself is always
    // the unfiltered list index + 1, so the tray cards and map pins never disagree (182b).
    const filterActive = this.moveQuickFilter !== 'all' || this.moveOnlyCities;
    this.map?.setListedMoveOptions(filterActive ? visibleEntries.map(({ option }) => option.nodeId) : null);
    // Exactly one recommendation is visible whenever the tray is open. Filters (駅のみ /
    // 買える駅 / 青・カード / 依頼) are allowed to narrow the list, but never to make the
    // recommendation disappear: when the pick is filtered out the tag moves to the first
    // visible chip, and the map flag follows the same node (setRecommendedMoveOption).
    const shownRecommendation = pickShownRecommendation(
      this.recommendedMoveNodeId,
      visibleEntries.map(({ option }) => option.nodeId),
    );
    // 絞り込みで選択中のチップが消えたら、選択も解除する（報告158 U-03）。
    // 見えていない行き先を「ここへ移動」で確定させない。
    if (this.moveSelection && !visibleEntries.some(({ option }) => option.nodeId === this.moveSelection)) {
      this.moveSelection = null;
      this.map?.clearMoveSelection();
      if (this.state) this.updatePrimary(this.state, actorOf(this.state));
    }
    this.map?.setRecommendedMoveOption(shownRecommendation);

    visibleEntries.forEach(({ option, index }) => {
      const summary = transportSummary(actorNode ? [actorNode, ...option.path] : option.path);
      const node = nodesById.get(option.nodeId);
      const nodeKind = node?.kind ?? 'blue';
      const kind = moveKindChip(nodeKind);
      const info = squareInfoOf(nodeKind);
      const remain = this.moveRemain.get(option.nodeId) ?? null;
      // 距離が取れたときはマップが見ている対象（目的地/出口）に合わせ、
      // 取れないときは手番プレイヤーのいる盤面で言い分ける。
      const remainTarget = remain !== null ? this.moveRemainTarget : this.playerRealm === 'world' ? 'destination' : 'exit';
      const remainLabel = remainTarget === 'exit' ? '出口' : '目的地';
      const remainText = remain === null ? `${remainLabel}まで —` : `${remainLabel}まで あと${remain}マス`;
      const isRealmExit = remainTarget === 'exit' && remain === 0;
      const recommended = option.nodeId === shownRecommendation;
      const nearRank = this.moveNearRank.get(option.nodeId) ?? index;
      const topNear = many && !recommended && nearRank < 3;
      const selected = this.moveSelection === option.nodeId;
      const city = cityOfNode(option.nodeId);
      const isErrandCity = city !== undefined && state.errand?.cityId === city.id;
      const chipInfo = city
        ? this.moveChipInfoCache.get(city.id) ?? cityMoveInfo(GAME_DATA, state, moverId, city)
        : null;
      // カード売り場は在庫が着地するまで分からないので、その年の最安カード価格を出す。
      const shopInfo = nodeKind === 'shop' ? shopCardPriceInfo(GAME_DATA, state, moverId) : null;
      const priceLabel = chipInfo ? moveChipPriceLabel(chipInfo) : shopInfo ? shopCardPriceLabel(shopInfo) : null;
      const ownerNames = chipInfo ? chipInfo.otherOwnerIds.map((id) => this.playerName(id)) : [];
      const priceClass = !chipInfo
        ? shopInfo
          ? shopInfo.affordable
            ? 'is-ok'
            : 'is-over'
          : ''
        : chipInfo.cheapest === null
          ? 'is-sold-out'
          : chipInfo.affordable
            ? 'is-ok'
            : 'is-over';
      const nameContent = city ? rubyName(city.nameJa, city.nameKana) : info.name;
      const fullAriaName = city ? `${city.nameJa}（駅）` : info.name;
      const tileSrc = squareTileUrl(nodeKind, true, city);
      const chip = h(
        'button',
        {
          class: `move-chip ${selected ? 'is-selected' : ''} ${recommended ? 'is-recommended' : ''} ${topNear ? 'is-top-near' : ''} ${remainTarget === 'exit' ? 'is-realm-dest' : ''} ${isRealmExit ? 'is-realm-exit' : ''} ${city || nodeKind === 'shop' ? 'has-look' : ''}`.trim(),
          dataset: { nodeId: option.nodeId, kind: nodeKind },
          title: priceLabel ? `${fullAriaName}・${priceLabel}` : fullAriaName,
          attrs: {
            type: 'button',
            'aria-label': `${index + 1}: ${fullAriaName}${isErrandCity ? '（寄り道の依頼の街）' : ''} を選ぶ。${remainText}${priceLabel ? `。${priceLabel}` : ''}${ownerNames.length > 0 ? `。${ownerNames.join('・')}が所有` : ''}`,
            'aria-pressed': String(selected),
            style: `--kind-color:${kind.color}`,
          },
          on: { click: () => this.selectMoveOption(option.nodeId) },
        },
        h(
          'span',
          { class: `move-chip-num ${LIGHT_KIND_COLORS.has(kind.color.toLowerCase()) ? 'is-light' : ''}`.trim() },
          // 番号は絞り込み前の並び（moveOptionsCache の index）で固定。地図のピンも同じ番号。
          String(index + 1),
        ),
        h(
          'span',
          { class: 'move-chip-kind is-tile', attrs: { style: `--kind-color:${kind.color}`, title: info.name, 'aria-hidden': 'true' } },
          tileThumb(tileSrc, 'move-chip-tile', info.name),
        ),
        h(
          'span',
          { class: 'move-chip-main' },
          h(
            'span',
            { class: 'move-chip-name-row' },
            h('span', { class: 'move-chip-name' }, nameContent),
            city ? h('span', { class: 'move-chip-type', text: '駅' }) : null,
            isRealmExit ? h('span', { class: 'move-chip-type is-exit', text: '出口' }) : null,
            isErrandCity ? h('span', { class: 'move-chip-type is-errand', text: '依頼' }) : null,
          ),
          h(
            'span',
            { class: 'move-chip-vehicle' },
            summary.rail > 0 ? h('span', { class: 'move-chip-transport', text: `電車 ${summary.rail}マス` }) : null,
            summary.sea > 0 ? h('span', { class: 'move-chip-transport', text: `船 ${summary.sea}マス` }) : null,
            summary.air > 0 ? h('span', { class: 'move-chip-transport', text: `✈ 空路 ${summary.air}マス` }) : null,
            chipInfo && chipInfo.otherOwnerIds.length > 0
              ? h(
                  'span',
                  {
                    class: 'move-chip-owners',
                    attrs: { title: `${ownerNames.join('・')}が所有`, 'aria-label': `${ownerNames.join('・')}が所有` },
                  },
                  ...chipInfo.otherOwnerIds.map((id) =>
                    h('span', {
                      class: 'move-chip-owner-dot',
                      attrs: { style: `--owner-color:${playerColor(state.players[id])}`, 'aria-hidden': 'true' },
                    }),
                  ),
                )
              : null,
            priceLabel ? h('span', { class: `move-chip-price ${priceClass}`.trim(), text: priceLabel }) : null,
          ),
        ),
        h(
          'span',
          { class: 'move-chip-meta' },
          recommended
            ? h('span', { class: 'move-chip-tag', text: 'おすすめ' })
            : topNear
              ? h('span', { class: 'move-chip-tag is-near', text: `近い #${index + 1}` })
              : null,
          h(
            'span',
            { class: 'move-chip-dest' },
            h('span', { class: 'move-chip-dest-prefix', text: `${remainLabel}まで ` }),
            remain === null ? '—' : `あと${remain}マス`,
          ),
          h('span', { class: 'move-chip-steps', text: `${option.path.length}歩` }),
        ),
      );
      scroller.append(
        city || nodeKind === 'shop'
          ? h(
              'div',
              { class: 'move-chip-wrap' },
              chip,
              h(
                'button',
                {
                  class: 'move-chip-look',
                  dataset: { lookNodeId: option.nodeId },
                  title: `${fullAriaName}の${city ? '物件' : 'カード'}を見る（V）`,
                  attrs: {
                    type: 'button',
                    'aria-label': `${fullAriaName}の${city ? '物件' : 'カード'}を見る`,
                  },
                  on: {
                    click: (event) => {
                      event.stopPropagation();
                      this.openCandidatePreview(option.nodeId);
                    },
                  },
                },
                h('span', { class: 'move-chip-look-label', text: city ? '物件' : 'カード' }),
                h('span', { class: 'move-chip-look-label', text: 'を見る' }),
              ),
            )
          : chip,
      );
    });
    const page = (direction: number): void => {
      scroller.scrollBy({ left: direction * Math.max(240, scroller.clientWidth * 0.88), behavior: 'smooth' });
    };
    const prev = h('button', {
      class: 'move-scroll-btn',
      text: '‹',
      attrs: { type: 'button', 'aria-label': '前の行き先' },
      on: { click: (event) => { event.stopPropagation(); page(-1); } },
    });
    const next = h('button', {
      class: 'move-scroll-btn',
      text: '›',
      attrs: { type: 'button', 'aria-label': '次の行き先' },
      on: { click: (event) => { event.stopPropagation(); page(1); } },
    });
    const jumpTopBtn = veryMany
      ? h('button', {
          class: 'move-filter-btn',
          text: '🎯 近い順',
          attrs: { type: 'button', title: '目的地に近い上位へ戻る' },
          on: {
            click: (event) => {
              event.stopPropagation();
              scroller.scrollTo({ left: 0, behavior: 'smooth' });
              const topNode = this.recommendedMoveNodeId ?? visibleEntries[0]?.option.nodeId;
              if (topNode) this.selectMoveOption(topNode);
            },
          },
        })
      : null;
    const cityFilterBtn =
      many && cityOptionsCount > 0 && cityOptionsCount < this.moveOptionsCache.length
        ? h('button', {
            class: `move-filter-btn ${this.moveOnlyCities ? 'is-active' : ''}`.trim(),
            text: this.moveOnlyCities ? `すべて (${this.moveOptionsCache.length})` : `駅のみ (${cityOptionsCount})`,
            attrs: { type: 'button', 'aria-pressed': String(this.moveOnlyCities) },
            on: {
              click: (event) => {
                event.stopPropagation();
                this.moveOnlyCities = !this.moveOnlyCities;
                if (this.state) this.renderMoveOptions(this.state, actorOf(this.state));
              },
            },
          })
        : null;
    const quickFilterBtns = many
      ? MOVE_QUICK_FILTERS.map((filter) => {
          const count = filterCounts[filter.id];
          const active = this.moveQuickFilter === filter.id;
          return h('button', {
            class: `move-filter-btn move-quick-filter ${active ? 'is-active' : ''}`.trim(),
            text: count > 0 ? `${filter.label} ${count}` : filter.label,
            dataset: { filter: filter.id },
            attrs: {
              type: 'button',
              'aria-pressed': String(active),
              disabled: count === 0,
              title:
                filter.id === 'affordable'
                  ? 'いま買える物件がある駅だけ'
                  : filter.id === 'blue-card'
                    ? '青マス・黄マス・カード売り場だけ'
                    : '寄り道の依頼都市',
            },
            on: {
              click: (event) => {
                event.stopPropagation();
                this.moveQuickFilter = active ? 'all' : filter.id;
                if (this.state) this.renderMoveOptions(this.state, actorOf(this.state));
              },
            },
          });
        })
      : [];
    const targetName = this.moveRemainTarget === 'exit' ? '出口' : '目的地';
    const filterNote =
      this.moveQuickFilter === 'all'
        ? ''
        : ` ・ ${MOVE_QUICK_FILTERS.find((filter) => filter.id === this.moveQuickFilter)?.label ?? ''}のみ`;
    const promptText = many
      ? `${targetName}に近い順（${visibleEntries.length}${this.moveOnlyCities ? `駅 / 全${options.length}` : 'か所'}${filterNote}）`
      : `光るマスをタップで選択（${options.length}か所）`;
    // スマホでは絞り込みを既定で畳み、候補トレイを1段ぶん低くする（報告182a）。
    const filterCluster =
      jumpTopBtn || cityFilterBtn || quickFilterBtns.length > 0
        ? h(
            'div',
            { class: 'move-filter-cluster' },
            jumpTopBtn,
            cityFilterBtn,
            quickFilterBtns.length > 0
              ? h(
                  'div',
                  { class: 'move-quick-filters', attrs: { role: 'group', 'aria-label': '候補の絞り込み' } },
                  ...quickFilterBtns,
                )
              : null,
          )
        : null;
    const activeFilterLabel =
      this.moveQuickFilter === 'all'
        ? null
        : MOVE_QUICK_FILTERS.find((filter) => filter.id === this.moveQuickFilter)?.label ?? null;
    const filterToggle = many
      ? h('button', {
          class: `move-filter-btn move-filter-toggle ${this.moveFiltersOpen || activeFilterLabel ? 'is-active' : ''}`.trim(),
          text: this.moveFiltersOpen ? '絞り込み ▴' : activeFilterLabel ? `${activeFilterLabel} ▾` : '絞り込み ▾',
          attrs: { type: 'button', 'aria-pressed': String(this.moveFiltersOpen), title: '候補の絞り込みを開閉' },
          on: {
            click: (event) => {
              event.stopPropagation();
              this.moveFiltersOpen = !this.moveFiltersOpen;
              if (this.state) this.renderMoveOptions(this.state, actorOf(this.state));
              window.requestAnimationFrame(() => this.updateMapSafeArea());
            },
          },
        })
      : null;
    // 移動先パネル表示中は数字キーがチップ選択になる（コマンドバーの 2〜6 はこの間オフ）。
    // 何が効くかをパネル内に明記し、コマンドバーの数字バッジは syncMoveKeyHints で隠す。
    const keyHintMax = Math.min(8, this.moveOptionsCache.length);
    const hasPreviewable = visibleEntries.some(
      ({ option }) => cityOfNode(option.nodeId) !== undefined || nodesById.get(option.nodeId)?.kind === 'shop',
    );
    const keyHint =
      this.isPcLayout() && keyHintMax > 1
        ? h('span', {
            class: 'move-options-label move-key-hint',
            text: `1〜${keyHintMax} / 地図の番号: 行き先${hasPreviewable ? ' ・ V: 中身' : ''} ・ Space: 決定`,
            attrs: {
              title: '移動先パネル表示中は数字キーが行き先の選択になります（コマンドバーの 2〜6 はこの間オフ）。V は選んだ駅の物件／カード売り場の中身を見ます',
            },
          })
        : null;
    this.moveOptionsHost.replaceChildren(
      h(
        'div',
        { class: 'move-options-head' },
        h('span', { class: 'move-options-label', text: `出目 ${state.phase.roll}` }),
        h('span', {
          class: 'move-options-prompt',
          text: promptText,
        }),
        keyHint,
        filterToggle,
        filterCluster,
        prev,
        next,
      ),
      scroller,
    );
    this.updateMoveSelectionUi();
    // 駅名は 1 行が基本。まず縮小で収め、最小サイズでも入らないときだけ
    // 2 行に折り返す（スマホでも「シュト／ゥット／ガルト」のようには割らない）。
    const chipNames = [...this.moveOptionsHost.querySelectorAll<HTMLElement>('.move-chip-name')];
    chipNames.forEach((name) => name.classList.remove('is-long'));
    chipNames.forEach((name) => fitTextOneLine(name, { minPx: 11 }));
    chipNames
      .filter((name) => name.scrollWidth > name.clientWidth + 0.5)
      .forEach((name) => {
        name.classList.add('is-long');
        fitTextOneLine(name, { minPx: 11 });
      });
    // The tray scrolls horizontally and every rebuild starts at scrollLeft 0, so a pick at
    // rank 6 of a phone-sized list would open off-screen. Bring the 「おすすめ」 chip into view
    // (this runs on every rebuild, which already discards a manual scroll position).
    if (shownRecommendation) {
      const recChip = [...scroller.querySelectorAll<HTMLElement>('.move-chip')].find(
        (chip) => chip.dataset.nodeId === shownRecommendation,
      );
      const trayBox = scroller.getBoundingClientRect();
      const chipBox = recChip?.getBoundingClientRect();
      if (chipBox && trayBox.width > 0) {
        if (chipBox.left < trayBox.left) {
          scroller.scrollLeft += chipBox.left - trayBox.left - 4;
        } else if (chipBox.right > trayBox.right) {
          scroller.scrollLeft += chipBox.right - trayBox.right + 4;
        }
      }
      // A card clipped on its left loses its number and name (the first thing the eye
      // looks for), so snap back to the left edge of the leftmost visible card. A card
      // clipped on the right keeps its number/name and is fine (report 182a follow-up).
      const left = scroller.getBoundingClientRect().left;
      for (const chip of scroller.querySelectorAll<HTMLElement>('.move-chip')) {
        const rect = chip.getBoundingClientRect();
        if (rect.right <= left + 8) continue;
        if (rect.left < left - 1) scroller.scrollLeft = Math.max(0, scroller.scrollLeft + rect.left - left);
        break;
      }
    }
    if (freshOptions) {
      // Measure the newly visible move-options tray immediately and re-frame so candidates
      // never sit behind the bottom option bar or top ranking strip on mobile viewports.
      this.updateMapSafeArea();
      this.map?.reframeMoveOptions();
    }
  }

  /** 行き先えらび中に、候補の駅／カード売り場の中身を読み取り専用で開く。 */
  private openCandidatePreview(nodeId: string): void {
    const state = this.state;
    if (!state || state.phase.t !== 'choose_dest' || !this.interactiveNow()) return;
    if (!this.moveOptionsCache.some((option) => option.nodeId === nodeId)) return;
    if (this.destPreviewNodeId !== null) return;
    const city = cityOfNode(nodeId);
    if (city) {
      this.citySheet?.close();
      this.citySheetCityId = city.id;
      this.citySheetBuyMode = false;
      this.destPreviewNodeId = nodeId;
      this.citySheet = openCitySheet({
        modal: this.app.modal,
        cityId: city.id,
        state,
        buyMode: false,
        canAct: true,
        onBuy: () => undefined,
        onEndBuy: () => undefined,
        onClose: () => {
          this.citySheet = null;
          this.citySheetCityId = null;
          this.citySheetBuyMode = false;
          this.destPreviewNodeId = null;
        },
      });
      return;
    }
    if (nodesById.get(nodeId)?.kind !== 'shop') return;
    this.shopPreview?.close();
    this.destPreviewNodeId = nodeId;
    this.shopPreview = openShopPreview({
      modal: this.app.modal,
      state,
      onClose: () => {
        this.shopPreview = null;
        this.destPreviewNodeId = null;
      },
    });
  }

  /** キーボード V: 選択中の候補の中身を見る。 */
  private openSelectedCandidatePreview(): void {
    const nodeId = this.moveSelection;
    if (!nodeId) return;
    if (cityOfNode(nodeId) === undefined && nodesById.get(nodeId)?.kind !== 'shop') {
      this.app.toasts.show('駅かカード売り場を選ぶと中身を見られます', 'info', 2200);
      return;
    }
    this.openCandidatePreview(nodeId);
  }

  /** シートを閉じるだけで、選択・絞り込み・カメラには触らない。 */
  private closeDestPreview(): void {
    if (this.destPreviewNodeId === null) return;
    this.destPreviewNodeId = null;
    if (this.shopPreview) {
      this.shopPreview.close();
      this.shopPreview = null;
      return;
    }
    if (this.citySheet) {
      this.citySheet.close();
      this.citySheet = null;
      this.citySheetCityId = null;
      this.citySheetBuyMode = false;
    }
  }

  private selectMoveOption(nodeId: string | null, fromMap = false): void {
    if (nodeId === null) {
      this.moveSelection = null;
      this.updateMoveSelectionUi();
      if (this.state) this.updatePrimary(this.state, actorOf(this.state));
      return;
    }
    if (!this.moveOptionsCache.some((option) => option.nodeId === nodeId)) return;
    this.moveSelection = nodeId;
    if (!fromMap) this.map?.selectMoveOption(nodeId);
    this.updateMoveSelectionUi();
    if (this.state) this.updatePrimary(this.state, actorOf(this.state));
  }

  private confirmMoveOption(nodeId?: string): void {
    const target = nodeId ?? this.moveSelection;
    if (!target || !this.moveOptionsCache.some((option) => option.nodeId === target)) return;
    this.closeDestPreview();
    this.moveSelection = null;
    this.moveOptionsCache = [];
    this.moveOptionsKey = '';
    this.moveOptionsHost.hidden = true;
    this.moveOptionsHost.replaceChildren();
    this.moveOptionsHost.classList.remove('is-filters-open');
    this.moveFiltersOpen = false;
    this.syncMoveKeyHints(false);
    this.map?.setMoveOptions(null, () => undefined);
    this.map?.setListedMoveOptions(null);
    this.sendAction({ t: 'move', nodeId: target });
  }

  /** 移動先パネルが数字キーを占有している間、コマンドバーの 2〜6 バッジは隠す。 */
  private syncMoveKeyHints(active: boolean): void {
    this.hudIcons.querySelectorAll<HTMLElement>('kbd.pc-key-hint').forEach((hint) => {
      hint.hidden = active;
    });
  }

  /** チップに振られた番号（move-chip-num）から、いま画面にあるチップを引く。 */
  private moveChipByNumber(num: number): HTMLButtonElement | null {
    const chips = this.moveOptionsHost.querySelectorAll<HTMLButtonElement>('.move-chip');
    for (const chip of chips) {
      if (chip.querySelector('.move-chip-num')?.textContent?.trim() === String(num)) return chip;
    }
    return null;
  }

  private updateMoveSelectionUi(): void {
    this.moveOptionsHost.querySelectorAll<HTMLElement>('.move-chip').forEach((chip) => {
      const nodeId = chip.dataset.nodeId;
      const selected = !!nodeId && nodeId === this.moveSelection;
      chip.classList.toggle('is-selected', selected);
      chip.setAttribute('aria-pressed', String(selected));
    });
  }

  private updatePrimary(state: PublicState, actor: number | null): void {
    const mine = actor !== null && this.myPlayerIds().includes(actor);
    let label = 'サイコロをふる';
    let icon = '▶';
    let disabled = true;
    let className = 'btn btn-gold dice-primary';
    if (state.phase.t === 'game_over' || this.resultScreen) {
      label = 'ゲーム終了';
      disabled = true;
    } else if (this.fxBusy) {
      label = '演出中…';
      icon = '🎬';
    } else if (this.actionPending) {
      label = '送信中…';
      icon = '⏳';
    } else if (!mine) {
      label = actor === null ? '観戦中' : `${this.actorLabel(actor)} の番…`;
      icon = '⌛';
    } else {
      const phase = state.phase;
      switch (phase.t) {
        case 'turn_start':
          label = 'サイコロをふる';
          icon = '▶';
          disabled = false;
          className = 'btn btn-gold dice-primary is-active';
          break;
        case 'choose_dest':
          if (this.moveSelection) {
            const selected = this.moveOptionsCache.find((option) => option.nodeId === this.moveSelection);
            label = selected ? `ここへ移動（${nodeLabel(selected.nodeId)}）` : 'ここへ移動';
            icon = '📍';
            disabled = false;
            className = 'btn btn-gold dice-primary is-active';
          } else {
            label = '行き先を選択';
            icon = '👆';
          }
          break;
        case 'buy':
          label = '物件を選んでください';
          icon = '🏙️';
          break;
        case 'event':
          label = 'ニュースを選択中';
          icon = '📰';
          break;
        case 'card_target':
          label = 'カードの対象を選択中';
          icon = '🎴';
          break;
        case 'skill_target':
          label = '固有技の対象を選択中';
          icon = '✨';
          break;
        case 'discard':
          label = '手札を調整中';
          icon = '🃏';
          break;
        case 'sell':
          label = '支払いのため売却中';
          icon = '💸';
          break;
        case 'year_end':
          label = '決算を確認してください';
          icon = '📊';
          break;
        case 'shop':
          label = 'カード売り場でお買い物';
          icon = '🛒';
          break;
        default:
          label = 'お待ちください';
          break;
      }
    }
    this.primaryIcon.textContent = icon;
    this.primaryLabel.textContent = label;
    this.primary.disabled = disabled;
    this.primary.className = className;
    // 移動先パネル表示中は 1〜8 がチップ選択に割り当てられるので、主ボタンは Space だけ。
    this.primaryKeyHint.textContent = state.phase.t === 'choose_dest' ? 'Space' : 'Space / 1';
    this.primaryKeyHint.hidden = disabled;
    const isGameOver = state.phase.t === 'game_over' || this.resultScreen !== null;
    const isMyTurn = mine && !isGameOver;
    const waitingTurn = !isGameOver && (!mine || this.fxBusy || this.actionPending);
    this.bottomBar.classList.toggle('is-my-turn', isMyTurn);
    this.bottomBar.classList.toggle('is-waiting-turn', waitingTurn);

    // 固有技ボタン: 自分の手番開始で未使用のときだけ光らせる。
    if (this.skillButton) {
      const actorPlayer = actor !== null ? state.players[actor] : undefined;
      const used = actorPlayer !== undefined && actorPlayer.skillUsedYear === state.year;
      const usable = actorPlayer !== undefined && canUseSkill(GAME_DATA, state, actorPlayer);
      const ready = isMyTurn && usable && !this.fxBusy && !this.actionPending && state.phase.t === 'turn_start' && !used;
      this.skillButton.classList.toggle('is-ready', ready);
      this.skillButton.classList.toggle('is-used', used);
      this.skillButton.disabled = isGameOver;
    }
  }

  private updateTimer(state: PublicState, actor: number | null): void {
    const totalSeconds = this.lobby?.settings.turnSeconds ?? 0;
    if (state.phase.t === 'game_over' || this.resultScreen || this.session.mode !== 'online' || totalSeconds <= 0 || this.deadline === null) {
      this.timer.set({ deadline: null, totalSeconds, isMine: false });
      return;
    }
    this.timer.set({
      deadline: this.deadline,
      totalSeconds,
      isMine: actor !== null && this.myPlayerIds().includes(actor),
    });
  }

  private closeCitySheet(): void {
    this.citySheet?.close();
    this.citySheet = null;
    this.citySheetCityId = null;
    this.citySheetBuyMode = false;
    this.bulkBuyCityId = null;
    this.bulkBuyQueue = [];
    this.finishPurchase();
  }

  private closeTransientDialog(): void {
    this.transient?.handle.close();
    this.transient = null;
    this.clearCityPick();
  }

  /** Phase gate runs on every adopted state, even while fx are queued/busy. */
  private enforcePhaseDialogs(state: PublicState): void {
    const phase = state.phase;
    const actor = actorOf(state);
    const actorIsMine = actor !== null && this.myPlayerIds().includes(actor);
    const terminal = phase.t === 'year_end' || phase.t === 'game_over' || this.resultScreen !== null;

    if (this.destPreviewNodeId !== null) {
      // 時間切れ・おまかせ・ホスト交代で手番や候補が変わったら、見ていたシートを閉じる。
      const stillOffered =
        phase.t === 'choose_dest' && phase.options.some((option) => option.nodeId === this.destPreviewNodeId);
      if (terminal || !actorIsMine || !stillOffered) this.closeDestPreview();
    }

    if (this.citySheet) {
      if (terminal || (this.citySheetBuyMode && (phase.t !== 'buy' || phase.cityId !== this.citySheetCityId || !actorIsMine))) {
        this.closeCitySheet();
      }
    }
    if (this.shop && (terminal || phase.t !== 'shop' || !actorIsMine)) {
      this.shop.close();
      this.shop = null;
    }
    if (this.transient) {
      const expected: TransientKind | null =
        phase.t === 'card_target'
          ? 'target'
          : phase.t === 'skill_target'
            ? 'skill'
            : phase.t === 'discard'
              ? 'discard'
              : phase.t === 'sell'
                ? 'sell'
                : null;
      if (terminal || !actorIsMine || expected !== this.transient.kind) this.closeTransientDialog();
    }
    if (this.eventPanel.isOpen) {
      if (terminal || !state.activeEventId || (this.eventPanel.eventId !== null && this.eventPanel.eventId !== state.activeEventId)) {
        this.eventPanel.hide();
        this.syncEventComm();
      }
    }
    if (this.yearEnd) {
      if (phase.t !== 'year_end' || this.resultScreen) {
        this.yearEnd.close();
        this.yearEnd = null;
      } else {
        this.app.modal.closeOthers(this.yearEnd.root);
      }
    }
  }

  private updateAutoDialogs(): void {
    const state = this.state;
    if (!state || this.fxBusy) return;
    const canAct = this.interactiveNow();

    if (state.phase.t === 'buy') {
      if (this.pendingPhaseEnd === 'end_buy') {
        this.flushPendingPhaseEnd();
        return;
      }
      const actor = actorOf(state);
      const actorIsMine = actor !== null && this.myPlayerIds().includes(actor);
      if (!actorIsMine) {
        if (this.citySheetBuyMode) this.closeCitySheet();
        return;
      }
      const cityId = state.phase.cityId;
      const city = citiesById.get(cityId);
      if (!city) {
        if (canAct && !this.actionPending) {
          this.app.toasts.show('この駅は開業準備中です。手番を終了します。', 'warn', 3000);
          this.sendAction({ t: 'end_buy' });
        }
        return;
      }
      // 空き物件が 1 つも買えない駅では購入パネルを開かない（報告158 U-12）。
      // 買収できる相手物件があるときはパネルに意味があるので従来どおり開く。
      // 手番は通常どおり end_buy をホストへ送って終える（フェーズを飛ばさない）。
      const buyer = state.players[state.current];
      const plan = buyer ? planBulkPurchase(city, state, buyer.cash) : null;
      const buyoutPossible =
        state.phase.boughtOut !== true &&
        city.properties.some((property) => {
          const owner = state.owner[property.id];
          if (owner === undefined || owner === state.current) return false;
          const quote = buyoutQuote(GAME_DATA, state, property.id);
          return quote !== null && buyer !== undefined && buyer.cash >= quote.price;
        });
      if (!this.citySheet && plan && plan.vacantCount > 0 && plan.items.length === 0 && !buyoutPossible) {
        // トーストは手番交代（syncTurnPresentation）で消えるため、読める時間だけ置いてから
        // 通常の「購入を終える」経路（requestPhaseEnd）で end_buy を送る。
        if (canAct && !this.actionPending && this.emptyBuyNudge?.cityId !== cityId) {
          this.app.toasts.show(
            `買える物件がありません（不足 ${formatOkuShort(plan.cheapestShortfall)}）。手番を終了します`,
            'warn',
            2600,
          );
          const timer = window.setTimeout(() => {
            this.emptyBuyNudge = null;
            const current = this.state;
            if (this.destroyed || !current || current.phase.t !== 'buy' || current.phase.cityId !== cityId) return;
            // Not a player action: never skip presentation or cut a voice here. If something is
            // still playing (or an action is in flight), queue the end; the idle hook
            // (`setBusy(false)` / `updateAutoDialogs`) flushes it.
            if (this.interactiveNow()) this.requestPhaseEnd('end_buy');
            else this.pendingPhaseEnd = 'end_buy';
          }, 1800);
          this.emptyBuyNudge = { cityId, timer };
        }
        return;
      }
      if (!this.citySheet || this.citySheetCityId !== cityId || !this.citySheetBuyMode) {
        this.citySheet?.close();
        this.citySheetCityId = cityId;
        this.citySheetBuyMode = true;
        this.citySheet = openCitySheet({
          modal: this.app.modal,
          cityId,
          state,
          buyMode: true,
          canAct,
          ownerWillAct: this.myPlayerIds().includes(state.current),
          onBuy: (propertyId) => {
            if (this.actionPending || this.fxBusy) return;
            this.beginPurchase({ kind: 'single', propertyId, done: 0, total: 1 }, [propertyId]);
            this.sendAction({ t: 'buy', propertyId });
          },
          onBuyout: (propertyId) => this.sendAction({ t: 'buyout', propertyId }),
          onBuyAll: (propertyIds) => {
            this.bulkBuyCityId = cityId;
            const current = this.state;
            const actor = current?.players[current.current];
            const currentCity = citiesById.get(cityId);
            const fallback = current && actor && currentCity ? planBulkPurchase(currentCity, current, actor.cash) : null;
            this.bulkBuyQueue = propertyIds.length > 0
              ? [...propertyIds]
              : fallback?.items.map((entry) => entry.property.id) ?? [];
            // Lock the sheet before the first action leaves, so 購入を終える and the other
            // rows cannot be pressed while the bulk sequence is running.
            this.beginPurchase({ kind: 'bulk', done: 0, total: this.bulkBuyQueue.length }, [...this.bulkBuyQueue]);
            this.advanceBulkBuy();
          },
          onEndBuy: () => this.requestPhaseEnd('end_buy'),
          onClose: () => {
            this.citySheet = null;
            this.citySheetCityId = null;
            this.citySheetBuyMode = false;
          },
        });
      } else {
        this.citySheet.update(state, canAct);
      }
    } else if (this.citySheet) {
      if (this.pendingPhaseEnd === 'end_buy') this.pendingPhaseEnd = null;
      this.bulkBuyCityId = null;
      this.bulkBuyQueue = [];
      this.finishPurchase();
      if (this.citySheetBuyMode) {
        this.citySheet.close();
        this.citySheet = null;
        this.citySheetCityId = null;
        this.citySheetBuyMode = false;
      } else {
        this.citySheet.update(state, canAct);
      }
    }

    this.updateTransientDialog(state, canAct);

    if (state.phase.t === 'shop') {
      if (this.pendingPhaseEnd === 'end_shop') {
        this.flushPendingPhaseEnd();
        return;
      }
      const actor = actorOf(state);
      if (actor === null || !this.myPlayerIds().includes(actor)) {
        this.shop?.close();
        this.shop = null;
        return;
      }
      if (!this.shop) {
        this.shop = openShopDialog({
          modal: this.app.modal,
          state,
          canAct,
          onBuy: (cardId) => this.sendAction({ t: 'buy_card', cardId }),
          onSell: (cardId) => this.sendAction({ t: 'sell_card', cardId }),
          onEnd: () => this.requestPhaseEnd('end_shop'),
        });
        // F18: the shop's own door bell (the file shipped but was never played).
        Audio.sfx(shopSfx());
      } else {
        this.shop.update(state, canAct);
      }
    } else if (this.shop) {
      if (this.pendingPhaseEnd === 'end_shop') this.pendingPhaseEnd = null;
      this.shop.close();
      this.shop = null;
    }

    if (state.phase.t === 'year_end') {
      if (!this.yearEnd) {
        this.yearEnd = openYearEndDialog({
          modal: this.app.modal,
          state,
          canAct,
          actorName: this.actorLabel(state.current),
          log: this.chronicle.snapshot(),
          localSeats: this.myPlayerIds(),
          interviewTempo: effectiveTempoLevel(),
          interviewVoice: !this.yearEndTextOnly,
          onAck: () => {
            this.yearEnd?.close();
            this.yearEnd = null;
            this.sendAction({ t: 'ack' });
          },
        });
        this.setBgm('yearend');
      } else {
        this.yearEnd.update(state, canAct);
      }
      this.app.modal.closeOthers(this.yearEnd.root);
    } else if (this.yearEnd) {
      this.yearEnd.close();
      this.yearEnd = null;
      this.yearEndTextOnly = false;
    }

    if (state.activeEventId) {
      const event = eventsById.get(state.activeEventId);
      if (event) {
        if (!this.eventPanel.isOpen) {
          this.openEventPanel(event.id, state);
        } else {
          this.eventPanel.setState(state, this.eventChoiceReady(state), {
            fxPlaying: this.fxBusy,
            isMine: this.isActorMine(state),
            earlyChoice: this.session.mode !== 'online',
          });
        }
      }
    } else if (this.eventPanel.isOpen) {
      this.eventPanel.hide();
      this.syncEventComm();
      this.activeEventBgm = null;
    }

    if (state.phase.t === 'game_over') {
      this.showResult(state);
    } else if (this.resultScreen) {
      this.resultScreen.destroy();
      this.resultScreen = null;
      this.el.querySelector('.result-screen')?.remove();
    }
  }

  private updateTransientDialog(state: PublicState, canAct: boolean): void {
    const phase = state.phase;
    if (this.cityPick) {
      if (phase.t === 'card_target' && phase.cardId === this.cityPick.cardId) return;
      this.clearCityPick();
    }
    const wanted: TransientKind | null =
      phase.t === 'card_target'
        ? 'target'
        : phase.t === 'skill_target'
          ? 'skill'
          : phase.t === 'discard'
            ? 'discard'
            : phase.t === 'sell'
              ? 'sell'
              : null;
    if (!wanted) {
      if (this.transient) {
        this.transient.handle.close();
        this.transient = null;
      }
      return;
    }
    if (this.transient) {
      this.transient.handle.close();
      this.transient = null;
    }
    if (wanted === 'target' && phase.t === 'card_target') {
      const handle = openCardTargetDialog({
        modal: this.app.modal,
        state,
        canAct,
        cardId: phase.cardId,
        options: phase.options,
        onTarget: (target) => this.sendAction({ t: 'card_target', target }),
        onCancel: () => this.sendAction({ t: 'cancel' }),
        onPreview: (target) => {
          if (!this.isPcLayout() || !this.map) return;
          if (!target) {
            this.map.clearWarpPreview();
            this.scheduleReturnToActor(400);
            return;
          }
          const panel = document.querySelector('.warp-target-modal');
          const panelRect = panel?.getBoundingClientRect();
          this.map.previewWarpTarget(target, cityNodeId(state.destination), {
            insetRight: panelRect ? Math.max(0, window.innerWidth - panelRect.left + 16) : 0,
          });
          this.scheduleReturnToActor(3000);
        },
        onPickOnMap: () => {
          const cityTargets = phase.options.filter((target) => nodesById.get(target)?.kind === 'city');
          this.cityPick = { cardId: phase.cardId, options: new Set(cityTargets) };
          this.transient?.handle.close();
          this.transient = null;
          // PC のホバー preview が閉じ際に予約する「現在地へ戻る」が、候補への寄せを打ち消さないように。
          this.cancelReturnToActor();
          this.cityPickText.textContent = `金色の候補を${tapWord()}（${cityTargets.length}）`;
          this.cityPickBanner.hidden = false;
          // 候補は目的地から 5〜10 マス。プレイヤーの現在地を映したままだと
          // スマホでは候補が画面外で「選べない」ように見えるため、目的地周辺へ寄せる。
          this.showCityPickMarkers(cityTargets);
          this.focusCityPickTargets(cityTargets);
        },
      });
      this.transient = { kind: 'target', cardId: phase.cardId, handle };
    } else if (wanted === 'skill' && phase.t === 'skill_target') {
      const handle = openSkillTargetDialog({
        modal: this.app.modal,
        state,
        options: phase.options,
        canAct,
        onTarget: (target) => this.sendAction({ t: 'skill_target', target }),
        onCancel: () => this.sendAction({ t: 'cancel' }),
      });
      this.transient = { kind: 'skill', cardId: null, handle };
    } else if (wanted === 'discard' && phase.t === 'discard') {
      const handle = openDiscardDialog({
        modal: this.app.modal,
        state,
        canAct,
        onDiscard: (cardIdToDiscard) => this.sendAction({ t: 'discard', cardId: cardIdToDiscard }),
      });
      if (handle) this.transient = { kind: 'discard', cardId: null, handle };
    } else if (wanted === 'sell' && phase.t === 'sell') {
      const handle = openSellDialog({
        modal: this.app.modal,
        state,
        canAct,
        isSelf: this.myPlayerIds().includes(state.current),
        onSell: (propertyId) => this.sendAction({ t: 'sell', propertyId }),
        onOmakaseConfirm: (plan) => this.startSellQueue(plan),
        onOmakaseStop: () => this.stopSellQueue(),
        omakaseRun: this.omakaseRunForDialog(),
      });
      if (handle) this.transient = { kind: 'sell', cardId: null, handle };
    }
  }

  // ---------------------------------------------------------------- omakase sell

  private startSellQueue(plan: SellOmakaseConfirm): void {
    const state = this.state;
    if (!state || state.phase.t !== 'sell' || plan.items.length === 0) return;
    if (!this.myPlayerIds().includes(state.current)) return;
    this.sellQueue = {
      playerId: state.current,
      advisorId: plan.advisorId,
      reason: plan.reason,
      advice: plan.advice,
      items: [...plan.items],
      index: 0,
      lastSentPropertyId: null,
      lastSentSeq: -1,
      expectedCashAfter: null,
    };
    this.advanceSellQueue();
  }

  private omakaseRunForDialog(): SellOmakaseRun | null {
    const queue = this.sellQueue;
    if (!queue) return null;
    return {
      advisorId: queue.advisorId,
      reason: queue.reason,
      advice: queue.advice,
      remaining: queue.items.slice(queue.index),
    };
  }

  private stopSellQueue(): void {
    if (!this.sellQueue) return;
    this.sellQueue = null;
    this.app.toasts.show('おまかせ売却を止めました。残りは手で選べます。', 'info', 2800);
    this.closeTransientDialog();
    this.updateAutoDialogs();
  }

  /**
   * 確認した計画を 1 件ずつ送る。毎回、権限・局面・所有者・見積額を検査し、
   * 前の送信が状態に反映され、演出が終わるまで次を送らない。
   */
  private advanceSellQueue(): void {
    const queue = this.sellQueue;
    if (!queue) return;
    const state = this.state;
    if (!state || state.phase.t !== 'sell' || state.current !== queue.playerId) {
      this.sellQueue = null;
      return;
    }
    const player = state.players[queue.playerId];
    if (!player || player.cash >= 0) {
      this.sellQueue = null;
      return;
    }
    if (this.appliedGen !== this.latestGen) {
      this.sellQueue = null;
      return;
    }
    // 直前の売却がまだ状態に反映されていない（または受理されていない）なら待つ。
    if (queue.lastSentPropertyId !== null) {
      if (state.owner[queue.lastSentPropertyId] === queue.playerId) return;
      if (this.appliedSeq <= queue.lastSentSeq) return;
    }
    if (!this.interactiveNow()) return;
    const item = queue.items[queue.index];
    if (!item) {
      this.sellQueue = null;
      return;
    }
    if (state.owner[item.propertyId] !== queue.playerId) {
      this.sellQueue = null;
      return;
    }
    const current = sellPrice(GAME_DATA, state, item.propertyId);
    if (Math.abs(current - item.amount) > 1e-9 * Math.max(1, Math.abs(item.amount))) {
      this.sellQueue = null;
      this.app.toasts.show('価格が変わったため、おまかせ売却を止めました。もう一度確認してください。', 'warn', 3600);
      return;
    }
    const previous = {
      propertyId: queue.lastSentPropertyId,
      seq: queue.lastSentSeq,
      cash: queue.expectedCashAfter,
    };
    const baseSeq = this.seq;
    // ローカル対戦では send が同期的に状態更新を返すことがある。送信前に期待値を
    // 置いてから送り、自分の売却の更新を「代行」と誤認しないようにする。
    queue.index += 1;
    queue.lastSentPropertyId = item.propertyId;
    queue.lastSentSeq = baseSeq;
    queue.expectedCashAfter = player.cash + item.amount;
    if (!this.sendAction({ t: 'sell', propertyId: item.propertyId })) {
      if (this.sellQueue === queue) {
        queue.index -= 1;
        queue.lastSentPropertyId = previous.propertyId;
        queue.lastSentSeq = previous.seq;
        queue.expectedCashAfter = previous.cash;
      }
      if (this.appliedGen !== this.latestGen) this.sellQueue = null;
      return;
    }
  }

  /**
   * 自分の送信によらない更新（ホストの時間切れ代行・別の売却など）を検知したら列を捨てる。
   * 送った売却が状態に反映されていない、現金が予想と違う、別の sell が混ざっている、
   * のいずれでも、確認なしに次の 1 件を送らない。
   */
  private noteAuthoritativeUpdate(msg: Extract<ServerMsg, { t: 'update' }>): void {
    const queue = this.sellQueue;
    if (!queue || queue.lastSentPropertyId === null) return;
    if (msg.seq <= queue.lastSentSeq) return;
    const diverged =
      queue.expectedCashAfter === null ||
      saleUpdateDiverged(
        {
          playerId: queue.playerId,
          propertyId: queue.lastSentPropertyId,
          expectedCashAfter: queue.expectedCashAfter,
        },
        msg.state,
        msg.fx,
      );
    if (diverged) {
      this.sellQueue = null;
      this.app.toasts.show(
        '状況が変わったため、おまかせ売却を止めました。残りは手で選べます。',
        'warn',
        3800,
      );
    }
  }

  /**
   * Finish buy/shop reliably with a single tap even if a purchase fx or prior request is still
   * in flight: close the dialog immediately, fast-forward the purchase fx if playing, and queue
   * the end action so the dialog never pops back open.
   */
  private requestPhaseEnd(kind: 'end_buy' | 'end_shop'): void {
    if (kind === 'end_buy') {
      this.closeCitySheet();
    } else {
      this.shop?.close();
      this.shop = null;
    }
    if (this.interactiveNow()) {
      this.pendingPhaseEnd = null;
      this.sendAction({ t: kind });
      return;
    }
    this.pendingPhaseEnd = kind;
    if (this.fxBusy) {
      Audio.stopVoice('skip');
      this.msgWindow.clear();
      this.fxPlayer.skipUpdate();
    }
  }

  private flushPendingPhaseEnd(): boolean {
    const pending = this.pendingPhaseEnd;
    if (!pending) return false;
    const state = this.state;
    const expectedPhase = pending === 'end_buy' ? 'buy' : 'shop';
    if (!state || state.phase.t !== expectedPhase) {
      this.pendingPhaseEnd = null;
      return false;
    }
    if (!this.interactiveNow()) return true;
    this.pendingPhaseEnd = null;
    this.sendAction({ t: pending });
    return true;
  }

  /**
   * Solo/local events accept a choice while the intro lines are still playing. The click skips
   * the remaining lines; the action itself waits here until the fx queue is idle, because
   * `sendAction` refuses to interleave a new action with unfinished presentation.
   */
  private flushPendingEventChoice(): boolean {
    const pending = this.pendingEventChoice;
    if (pending === null) return false;
    const state = this.state;
    const stageEventId = this.pendingEventChoiceEventId ?? this.eventPanel.eventId;
    const decision = decidePendingChoiceFlush({
      hasPending: true,
      stageLive: this.eventPanel.isOpen && this.eventPanel.eventId !== null && this.eventPanel.eventId === stageEventId,
      phaseIsEvent: state?.phase.t === 'event',
      stateEventId: state?.phase.t === 'event' ? state.phase.eventId : null,
      stageEventId,
      interactive: this.interactiveNow(),
    });
    if (decision === 'drop') {
      // The stage is gone or another event was adopted: the press can never be valid.
      this.pendingEventChoice = null;
      this.pendingEventChoiceEventId = null;
      this.eventPanel.resetChosen();
      return false;
    }
    if (decision === 'wait') {
      // Keep the press (and the 「選択を送信しました…」 lock) until the board is ready. The
      // watchdog / slow-update adoption calls setBusy(false) *before* applyState, so dropping
      // here was exactly how a press during the intro got lost (報告 173b).
      return true;
    }
    this.pendingEventChoice = null;
    this.pendingEventChoiceEventId = null;
    this.eventPanel.markChosen();
    this.sendAction({ t: 'choose', index: pending });
    return true;
  }

  /** True when the event's choices may be pressed right now (local/solo allows an early pick). */
  private eventChoiceReady(state: PublicState): boolean {
    if (this.interactiveNow()) return true;
    // While the stage is open it is the authority: the adopted `state` is still the previous
    // update's during the intro narration, so it would say "not an event yet" (報告 172).
    const stageState = this.eventPanel.isOpen && this.eventStageState ? this.eventStageState : state;
    return (
      !this.destroyed &&
      this.fxBusy &&
      this.session.mode !== 'online' &&
      stageState.phase.t === 'event' &&
      this.isActorMine(stageState) &&
      !this.actionPending
    );
  }

  /**
   * Player sent the current message (tap on the window, ▼, Enter, Space, or a skip control).
   * The voice is cut with a short fade; on a purchase line the fx batch ends so the sheet's
   * controls unlock at once (report 110 left them disabled until the batch finished).
   */
  private onMessageAdvance(): void {
    // A purchase line is the last fx of its update: resolving the line lets the fx player finish
    // that update, and setBusy(false) then releases the sheet lock / starts the next bulk buy.
    Audio.cutVoice();
  }

  private skipEventIntro(): void {
    if (!this.fxBusy) return;
    Audio.stopVoice('skip');
    this.msgWindow.clear();
    this.fxPlayer.skipUpdate();
  }

  /**
   * When manual text advance is active while a modal (such as the full-screen property purchase
   * sheet on mobile) is open, lift the message window out of the `inert` screen-host above the
   * modal layer so the player can read and tap to advance without getting blocked.
   */
  private syncMessageWindowLayer(): void {
    const overModal = !this.destroyed && this.msgWindow.isManualWaiting && this.app.modal.isOpen();
    // 物件購入の台詞は購入シート（モーダル z-index 90）の上・通常の下端位置に出す。シート側は
    // `--msgwin-reserve` の帯を空けておくので、行がボタンや物件行に重ならない（報告166）。
    // ショップも同じ経路（カード購入の note 行）を通るため、購入シートと同じ扱いにする。
    const sheetOpen = this.citySheet !== null || this.shop !== null;
    const overSheet = !this.destroyed && !overModal && sheetOpen && this.msgWindow.visible;
    const reserveForSheet = !this.destroyed && !overModal && sheetOpen && this.app.modal.isOpen();
    this.syncMessageWindowReserve(reserveForSheet);
    const lifted = overModal || overSheet;
    if (lifted) {
      if (this.msgWindow.el.parentElement !== this.app.root) {
        this.app.root.append(this.msgWindow.el);
      }
      this.msgWindow.el.classList.add('is-over-modal');
    } else {
      this.msgWindow.el.classList.remove('is-over-modal');
      if (!this.destroyed && this.msgWindow.el.parentElement !== this.el && this.portraitHost.isConnected) {
        this.portraitHost.after(this.msgWindow.el);
      }
    }
    this.msgWindow.el.classList.toggle('is-over-sheet', overSheet);
    if (this.map) this.syncRecenterUi();
  }

  /**
   * Reserves the bottom band for the purchase line while the sheet is open, whatever the line is
   * doing at this instant (so the sheet never jumps when a line appears or disappears). The
   * default lives in CSS; a taller phone/landscape window raises the variable from its measured
   * height.
   */
  private syncMessageWindowReserve(active: boolean): void {
    const root = this.app.root;
    if (!active) {
      root.classList.remove('reserve-msgwin');
      return;
    }
    root.classList.add('reserve-msgwin');
    // Measure the real box: the reserved band must contain the tallest line this window shows,
    // including a two-page line on a narrow phone.
    const height = this.msgWindow.el.getBoundingClientRect().height;
    if (height > 0) root.style.setProperty('--msgwin-reserve', `${Math.ceil(height + 26)}px`);
  }

  /**
   * The board keeps a 30 fps ambient repaint. Under a full-screen stage or a modal backdrop the
   * compositor has to redo that backdrop's blur every time the canvas changes (measured: 18 fps
   * with the event stage open, 55–60 fps once the canvas is still). Nothing behind those scrims
   * is readable, so the ambient clock stops; state-driven redraws still go through.
   */
  private syncAmbientPause(): void {
    this.map?.setAmbientPaused(this.eventPanel.isOpen || this.app.modal.isOpen());
  }

  // ---------------------------------------------------------------- turn / actions

  private sendAction(action: Action): boolean {
    // 決算の「次の年へ／最終結果を見る」は演出や朗読を待たない（企画 §6）。他の操作は従来どおり
    // 演出が終わるまで送らない。
    if (!this.state || this.actionPending || (this.fxBusy && action.t !== 'ack')) return false;
    if (this.appliedGen !== this.latestGen) {
      this.session.requestResync?.();
      this.app.toasts.show('最新の盤面を同期しています…', 'info', 2500);
      return false;
    }
    this.actionPending = true;
    this.armPendingTimer();
    this.updateHud();
    this.session.send({ t: 'action', seq: this.seq, action });
    return true;
  }

  private advanceBulkBuy(): void {
    const state = this.state;
    const cityId = this.bulkBuyCityId;
    if (!state || !cityId) return;
    if (state.phase.t !== 'buy' || state.phase.cityId !== cityId || !this.interactiveNow()) return;
    const city = citiesById.get(cityId);
    const player = state.players[state.current];
    if (!city || !player) {
      this.bulkBuyCityId = null;
      this.bulkBuyQueue = [];
      this.finishPurchase();
      return;
    }
    // Refresh the lock's progress before the next item leaves (the previous one is now owned).
    this.publishPurchaseProgress();
    let propertyId: string | undefined;
    while (this.bulkBuyQueue.length > 0) {
      const candidate = this.bulkBuyQueue.shift();
      if (!candidate) break;
      const property = city.properties.find((entry) => entry.id === candidate);
      if (!property || state.owner[candidate] !== undefined) continue;
      propertyId = candidate;
      break;
    }
    if (!propertyId) {
      this.bulkBuyCityId = null;
      this.bulkBuyQueue = [];
      this.finishPurchase();
      this.app.toasts.show('まとめて購入できる物件を買い切りました', 'good');
      return;
    }
    this.sendAction({ t: 'buy', propertyId });
  }

  /** Locks the purchase sheet for one single or bulk sequence (see PurchaseProgress). */
  private beginPurchase(progress: PurchaseProgress, propertyIds: string[]): void {
    this.purchase = progress;
    this.purchaseIds = propertyIds;
    this.citySheet?.setPurchase(progress);
  }

  /** Re-counts owned items so the sheet can show 「購入中…（2/4）」. */
  private publishPurchaseProgress(): void {
    if (!this.purchase || this.purchase.kind !== 'bulk') return;
    const state = this.state;
    const done = state ? this.purchaseIds.filter((id) => state.owner[id] !== undefined).length : this.purchase.done;
    this.purchase = { ...this.purchase, done };
    this.citySheet?.setPurchase(this.purchase);
  }

  private finishPurchase(): void {
    if (!this.purchase) return;
    this.purchase = null;
    this.purchaseIds = [];
    this.citySheet?.setPurchase(null);
  }

  private armPendingTimer(): void {
    this.clearPendingTimer();
    this.pendingTimer = window.setTimeout(() => {
      if (!this.actionPending) return;
      this.actionPending = false;
      this.eventPanel.resetChosen();
      this.bulkBuyCityId = null;
      this.bulkBuyQueue = [];
      this.finishPurchase();
      this.updateHud();
      this.session.requestResync?.();
      this.app.toasts.show('操作の応答がありませんでした。もう一度お試しください。', 'warn', 3200);
      this.refreshActionDialogs();
    }, 13_000);
  }

  private clearPendingTimer(): void {
    if (this.pendingTimer !== 0) {
      window.clearTimeout(this.pendingTimer);
      this.pendingTimer = 0;
    }
  }

  private onPrimary(): void {
    const state = this.state;
    if (!state) return;
    if (state.phase.t === 'game_over' || this.fxBusy) return;
    if (state.phase.t === 'turn_start') {
      if (!this.interactiveNow()) {
        this.app.toasts.show(`${this.actorLabel(state.current)} の番です`, 'info');
        return;
      }
      this.sendAction({ t: 'roll' });
      return;
    }
    if (state.phase.t === 'choose_dest') {
      if (this.moveSelection) this.confirmMoveOption(this.moveSelection);
      else this.app.toasts.show(`マップの候補か行き先チップを1回${tapWord()}して選んでください`, 'info');
    }
  }

  private interactiveNow(): boolean {
    const state = this.state;
    if (!state || state.phase.t === 'game_over' || this.actionPending || this.fxBusy) return false;
    const actor = actorOf(state);
    return actor !== null && this.myPlayerIds().includes(actor);
  }

  private canActSeatNow(): boolean {
    const state = this.state;
    if (!state || state.phase.t === 'game_over' || this.actionPending || this.fxBusy) return false;
    const actor = actorOf(state);
    return actor !== null && this.myPlayerIds().includes(actor);
  }

  // ---------------------------------------------------------------- dialogs & panels

  private setCounter(
    el: HTMLElement,
    key: string,
    value: number,
    format: (n: number) => string,
    duration = 620,
  ): void {
    const previous = this.lastValues.get(key);
    this.lastValues.set(key, value);
    if (previous === undefined) {
      el.textContent = format(value);
      return;
    }
    animateCounter(el, previous, value, format, duration);
  }

  private renderPlayerPlate(state: PublicState, seat: number | null, actor: number | null): void {
    const player = seat !== null ? state.players[seat] : undefined;
    if (!player) {
      this.playerPlate.hidden = true;
      return;
    }
    this.playerPlate.hidden = false;
    const character = charsById.get(player.characterId);
    this.playerPlate.style.setProperty('--seat-color', seatColor(player.id));
    this.playerPlate.classList.toggle('is-turn', player.id === actor);
    this.playerPlateAvatar.replaceChildren(
      character
        ? h('img', { attrs: { src: characterSprite(character), alt: '', draggable: 'false' } })
        : h('span', { text: '？' }),
    );
    this.playerPlateName.textContent = displayPlayerName(player);
    this.playerPlateSub.textContent = '所持金';
    this.playerPlate.setAttribute('aria-label', `${displayPlayerName(player)} の詳細`);
    this.setCounter(this.playerPlateCash, `plate:${player.id}:cash`, player.cash, formatOkuCompact);
  }

  /**
   * Always-on, compact realm guide while the acting player / my seat is in a realm (G3).
   * The world name, square multipliers and exit rule are read from REALMS / the square
   * legend so the HUD cannot drift from the rules.
   */
  private updateRealmChip(myRealm: RealmView): void {
    const model = realmChipModel({ turnRealm: this.playerRealm, myRealm, viewRealm: this.viewRealm });
    this.realmChipRealm = model?.realm ?? 'world';
    this.realmChip.hidden = model === null;
    if (!model) return;
    const subject = model.subject === 'turn' ? '手番' : model.subject === 'mine' ? 'あなた' : '表示中';
    this.realmChip.className = `chip realm-chip realm-${model.realm}`;
    this.realmChip.replaceChildren(
      h('span', { class: 'realm-chip-icon', text: REALM_ICON[model.realm], attrs: { 'aria-hidden': 'true' } }),
      h(
        'span',
        { class: 'realm-chip-text' },
        h(
          'span',
          { class: 'realm-chip-line' },
          h('span', { class: 'realm-chip-name', text: model.nameJa }),
          h('span', { class: 'realm-chip-feat', text: model.feature }),
        ),
        h(
          'span',
          { class: 'realm-chip-line realm-chip-exit' },
          h('span', { class: 'realm-chip-exit-label', text: '出口:' }),
          h('span', { class: 'realm-chip-stop', text: model.stopRuleShort }),
        ),
        model.alsoMine
          ? h('span', { class: 'realm-chip-mine', text: `あなた: ${REALM_ICON[model.alsoMine]} ${realmLabel(model.alsoMine)}` })
          : null,
      ),
      h('span', { class: 'realm-chip-tag', text: subject }),
    );
    const label = `${model.nameJa}。${model.feature}。出口は${model.exitWhere}。${model.stopRule}。${subject}。${tapWord()}で世界地図を開く`;
    this.realmChip.setAttribute('aria-label', label);
    this.realmChip.title = label;
  }

  private applyMapView(): void {
    const map = this.map;
    if (!map) return;
    const extra = extraMapView(map);
    extra?.setView?.(this.viewRealm);
    if (this.viewRealm === 'world') void map.fitWorld(420);
    else {
      const first = GAME_DATA.board.nodes.find((node) => node.realm === this.viewRealm);
      if (first) void map.focusNode(first.id, { zoom: 0.9, ms: 420 });
    }
    map.setReducedMotion(motionReduced());
    this.updateBgm();
  }

  private readonly onMapInteract = (): void => {
    this.cancelReturnToActor();
    this.syncRecenterUi();
    // ドラッグやホイールの直後に矢印の位置を合わせ直す（次フレームの描画後）。
    if (this.state) {
      const state = this.state;
      const actor = actorOf(state);
      const nodeId = this.destArrowNodeId(state, actor);
      if (nodeId) requestAnimationFrame(() => this.updateDestArrow(state, actor, nodeId));
    }
  };

  /** いま矢印が向くべきノード（異世界では出口）。 */
  private destArrowNodeId(state: PublicState, actor: number | null): string | null {
    if (actor === null) return null;
    const realm = realmOfNode(state.players[actor]?.nodeId);
    if (realm === 'world') return cityNodeId(state.destination) ?? null;
    return portalNodeFor(realm) ?? null;
  }

  private isPcLayout(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 900px)').matches;
  }

  /** Keep PC-only DOM placements cleanly separated from the mobile vertical/landscape tree. */
  private syncResponsiveLayout(): void {
    const isPc = this.isPcLayout();
    // The rank row lives in the top bar at every size: on PC it is the in-bar column, on
    // phones it is absolutely anchored to the bar's real bottom (CSS), so a wrapped chip
    // row can never cover it.
    if (this.rankingHost.parentElement !== this.pcRankingSlot) {
      this.pcRankingSlot.append(this.rankingHost);
    }
    if (isPc) {
      if (this.chat.panel.parentElement !== this.pcCommBody) {
        this.pcCommBody.append(this.chat.panel);
      }
      if (this.emotes.panel.parentElement !== this.pcCommBody) {
        this.pcCommBody.append(this.emotes.panel);
      }
    } else {
      if (this.chat.panel.parentElement !== this.el) {
        this.el.append(this.chat.panel);
      }
      if (this.emotes.panel.parentElement !== this.el) {
        this.el.append(this.emotes.panel);
      }
      this.pcCommDrawer.hidden = true;
    }
    this.syncPcCommUi();
  }

  /** スマホ用: 統合ボタンからチャット/エモートを選ぶ小さなポップオーバー。 */
  private toggleCommChooser(): void {
    if (this.commChooser) {
      this.closeCommChooser();
      return;
    }
    const choose = (kind: 'chat' | 'emote'): void => {
      this.closeCommChooser();
      if (kind === 'chat') this.chat.openPanel();
      else this.emotes.openPalette();
    };
    const chooser = h(
      'div',
      { class: 'hud-comm-chooser', attrs: { role: 'menu', 'aria-label': 'チャットとエモート' } },
      h(
        'button',
        {
          class: 'hud-comm-choice hud-comm-choice-chat',
          attrs: { type: 'button', role: 'menuitem' },
          on: { click: () => choose('chat') },
        },
        uiIcon('chat', '💬', 'hud-comm-choice-icon'),
        h('span', { text: 'チャット' }),
      ),
      h(
        'button',
        {
          class: 'hud-comm-choice hud-comm-choice-emote',
          attrs: { type: 'button', role: 'menuitem' },
          on: { click: () => choose('emote') },
        },
        uiIcon('emote', '😆', 'hud-comm-choice-icon'),
        h('span', { text: 'エモート' }),
      ),
    );
    this.el.append(chooser);
    this.commChooser = chooser;
    this.commMergedButton.setAttribute('aria-expanded', 'true');
    const onDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (chooser.contains(event.target) || this.commMergedButton.contains(event.target)) return;
      this.closeCommChooser();
    };
    this.commChooserOutside = onDown;
    document.addEventListener('pointerdown', onDown, true);
  }

  private closeCommChooser(): void {
    this.commChooser?.remove();
    this.commChooser = null;
    if (this.commChooserOutside) {
      document.removeEventListener('pointerdown', this.commChooserOutside, true);
      this.commChooserOutside = null;
    }
    this.commMergedButton.setAttribute('aria-expanded', 'false');
  }

  private togglePcComm(): void {
    if (this.chat.isOpen || this.emotes.isOpen) {
      this.closePcComm();
    } else {
      this.openPcComm(this.pcCommTab);
    }
  }

  private openPcComm(tab: 'chat' | 'emote'): void {
    this.pcCommTab = tab;
    if (tab === 'chat') {
      if (this.emotes.isOpen) this.emotes.close();
      if (!this.chat.isOpen) this.chat.openPanel();
    } else {
      if (this.chat.isOpen) this.chat.close();
      if (!this.emotes.isOpen) this.emotes.openPalette();
    }
    this.syncPcCommUi();
  }

  private closePcComm(): void {
    if (this.chat.isOpen) this.chat.close();
    if (this.emotes.isOpen) this.emotes.close();
    this.syncPcCommUi();
  }

  private syncPcCommUi(): void {
    const isPc = this.isPcLayout();
    const anyOpen = this.chat.isOpen || this.emotes.isOpen;
    this.pcCommDrawer.hidden = !isPc || !anyOpen;
    this.pcCommFab.classList.toggle('is-open', isPc && anyOpen);
    this.pcCommFab.setAttribute('aria-expanded', String(isPc && anyOpen));
    const chatActive = this.chat.isOpen || (!this.emotes.isOpen && this.pcCommTab === 'chat');
    this.pcCommTabChat.classList.toggle('is-active', chatActive);
    this.pcCommTabChat.setAttribute('aria-selected', String(chatActive));
    this.pcCommTabEmote.classList.toggle('is-active', !chatActive);
    this.pcCommTabEmote.setAttribute('aria-selected', String(!chatActive));
  }

  private syncPcCommBadge(): void {
    const count = Math.min(99, this.pcCommUnread);
    this.pcCommBadge.textContent = count > 9 ? '9+' : String(count);
    this.pcCommBadge.hidden = count <= 0;
  }

  private hideSquareInspect(): void {
    this.squareInspectCard.hidden = true;
    this.squareInspectCard.classList.remove('is-pinned');
  }

  private renderSquareInspect(info: SquareInspectEvent | null): void {
    if (!info || this.app.modal.isOpen() || this.resultScreen) {
      this.hideSquareInspect();
      return;
    }
    const card = describeBoardNode(info.node, this.state);
    const pinned = info.trigger === 'longpress';
    this.squareInspectCard.classList.toggle('is-pinned', pinned);
    const parts: Node[] = [
      h(
        'div',
        { class: 'square-inspect-head' },
        tileThumb(card.iconUrl, 'square-inspect-icon', card.title),
        h(
          'div',
          { class: 'square-inspect-titles' },
          h('strong', { class: 'square-inspect-title', text: card.title }),
          h('span', { class: 'square-inspect-badge', text: card.badge }),
        ),
        pinned
          ? h('button', {
              class: 'square-inspect-close',
              text: '✕',
              attrs: { type: 'button', 'aria-label': '説明をとじる' },
              on: { click: () => this.hideSquareInspect() },
            })
          : null,
      ),
      h('p', { class: 'square-inspect-desc', text: card.description }),
    ];
    if (card.extra) parts.push(h('p', { class: 'square-inspect-extra', text: card.extra }));
    this.squareInspectCard.replaceChildren(...parts);
    this.squareInspectCard.hidden = false;

    // Position the card cleanly near the square while clamping inside the viewport and HUD.
    const rootRect = this.el.getBoundingClientRect();
    const canvasRect = this.canvas.getBoundingClientRect();
    const cardRect = this.squareInspectCard.getBoundingClientRect();
    const topBound = (this.isLayoutVisible(this.topbar) ? this.topbar.getBoundingClientRect().bottom - rootRect.top : 0) + 10;
    const bottomBound =
      (this.isLayoutVisible(this.bottomBar) ? this.bottomBar.getBoundingClientRect().top - rootRect.top : rootRect.height) - 10;
    const anchorX = canvasRect.left - rootRect.left + info.x;
    const anchorY = canvasRect.top - rootRect.top + info.y;
    const width = Math.max(200, cardRect.width || 260);
    const height = Math.max(76, cardRect.height || 100);
    const left = Math.max(10, Math.min(rootRect.width - width - 10, anchorX - width / 2));
    let top = anchorY - height - 22;
    if (top < topBound) top = anchorY + 26;
    top = Math.max(topBound, Math.min(Math.max(topBound, bottomBound - height), top));
    this.squareInspectCard.style.left = `${Math.round(left)}px`;
    this.squareInspectCard.style.top = `${Math.round(top)}px`;
  }

  private readonly onWindowResize = (): void => {
    this.map?.resize();
    this.syncResponsiveLayout();
    this.syncEventComm();
    this.updateMapSafeArea();
  };

  /** ステージが閉じたときに、遅らせていた寄り道カットインを流す。 */
  private flushPendingErrandCutin(): void {
    const show = this.pendingErrandCutin;
    if (!show) return;
    this.pendingErrandCutin = null;
    show();
  }

  /**
   * イベントステージが閉じた: ステージ中に抑えていたトースト・バナー・マップの浮き文字を流す。
   * 演出の順序やタイミングは変えず、表示だけをステージの後ろへずらしている。
   * （ゲーム画面の破棄時はトーストの保留だけ解除し、画面のないバナーは捨てる。）
   */
  private onEventStageClosed(): void {
    this.eventStageState = null;
    this.pendingEventChoice = null;
    this.pendingEventChoiceEventId = null;
    this.flushPendingErrandCutin();
    this.app.toasts.release();
    if (this.destroyed) return;
    const banner = this.deferredGameBanner;
    this.deferredGameBanner = null;
    if (banner) this.showGameBanner(banner);
    const floats = this.deferredFloatTexts;
    this.deferredFloatTexts = [];
    for (const float of floats) this.map?.floatText(float.nodeId, float.text, float.color);
  }

  /** マップの浮き文字。ステージ中は地図が暗幕の下なので、閉じてから流す。 */
  private floatText(nodeId: string, text: string, color: string): void {
    if (this.eventPanel.isOpen) {
      this.deferredFloatTexts.push({ nodeId, text, color });
      while (this.deferredFloatTexts.length > 12) this.deferredFloatTexts.shift();
      return;
    }
    this.map?.floatText(nodeId, text, color);
  }

  private syncEventComm(): void {
    const narrow = window.matchMedia('(max-width: 899px)').matches;
    if (this.eventPanel.isOpen && narrow) {
      if (this.commDock.parentElement !== this.eventPanel.commHost) this.eventPanel.commHost.append(this.commDock);
    } else if (this.commDock.parentElement !== this.hudIcons) {
      this.hudIcons.append(this.commDock);
    }
  }

  /** The human seat the camera should treat as “mine” (hot-seat: the acting human). */
  private ownPlayerId(): number | null {
    const state = this.state;
    if (!state) return null;
    const mine = this.myPlayerIds();
    if (this.session.mode === 'online') return mine[0] ?? null;
    const actor = actorOf(state);
    if (actor !== null && mine.includes(actor)) return actor;
    return mine[0] ?? null;
  }

  private recenterOnActor(opts: { zoom?: number; ms?: number } = {}): void {
    const state = this.state;
    const actor = state ? actorOf(state) : null;
    if (actor === null) return;
    this.recenterOnPlayer(actor, opts);
  }

  private recenterOnOwn(): void {
    const own = this.ownPlayerId();
    if (own === null) {
      this.recenterOnActor();
      return;
    }
    this.closeMapScreen();
    this.recenterOnPlayer(own, {});
  }

  private recenterOnOwnToken(): void {
    const own = this.ownPlayerId();
    if (own === null) {
      this.recenterOnActor();
      return;
    }
    this.recenterOnPlayer(own, { ms: 460 });
  }

  private recenterOnPlayer(
    playerId: number,
    opts: { zoom?: number; ms?: number },
    actor: number | null = this.state ? actorOf(this.state) : null,
  ): void {
    const state = this.state;
    const player = state?.players[playerId];
    const node = player ? nodesById.get(player.nodeId) : undefined;
    if (!state || !player || !node) return;
    this.cancelReturnToActor();
    const realm = realmOfNode(node.id);
    // Recentring on somebody who is not the actor is the user's own detour; keep
    // renderHud from snapping the view back to the actor until the next turn.
    this.manualView = playerId !== actor;
    this.viewRealm = realm;
    this.map?.setView(realm);
    this.map?.follow(playerId);
    void this.map
      ?.focusNode(node.id, { zoom: opts.zoom ?? (realm === 'world' ? 0.92 : 0.9), ms: opts.ms ?? 420 })
      .then(() => this.syncRecenterUi());
    this.renderHud();
  }

  /**
   * Camera pans made by fx must not strand the player away from the active token.
   * Both the tween and the hold scale with the presentation speed, so an 8x cut-in does not
   * keep the camera parked on a city for longer than several whole updates.
   */
  private panAndReturn(nodeId: string, zoom: number, ms: number, holdMs: number, speed = 1): void {
    const rate = Math.max(1, speed);
    const tweenMs = Math.max(120, Math.round(ms / rate));
    this.map?.focusNode(nodeId, { zoom, ms: tweenMs });
    this.scheduleReturnToActor(tweenMs + Math.round(holdMs / rate));
  }

  /**
   * F19: the same move-and-return without a zoom change. Daily board moments use this so the
   * land layer's zoom bucket never shifts (a re-bucket re-rasters terrain for 100-300 ms on
   * the phone). 標準 / 控えめ keep the camera still, so no return is scheduled either.
   */
  private panToNode(nodeId: string, ms: number, holdMs: number, speed = 1): void {
    const rate = Math.max(1, speed);
    const tweenMs = Math.max(120, Math.round(ms / rate));
    if (!panOnly(this.map, nodeId, { ms: tweenMs, speed })) return;
    this.scheduleReturnToActor(tweenMs + Math.round(holdMs / rate));
  }

  private scheduleReturnToActor(delayMs: number): void {
    window.clearTimeout(this.returnToActorTimer);
    this.returnToActorTimer = window.setTimeout(() => {
      this.returnToActorTimer = 0;
      if (this.destroyed || this.mapScreenOpen) return;
      this.map?.clearWarpPreview();
      this.recenterOnActor({ ms: 520 });
    }, Math.max(300, Math.round(delayMs)));
  }

  private cancelReturnToActor(): void {
    window.clearTimeout(this.returnToActorTimer);
    this.returnToActorTimer = 0;
  }

  // ---------------------------------------------------------------- world map screen

  private syncMapScreen(state: PublicState): void {
    const actor = actorOf(state);
    const myActionable = actor !== null && this.myPlayerIds().includes(actor) && state.phase.t !== 'game_over';
    const becameMine = myActionable && (!this.lastActionableMine || this.lastActionableActor !== actor);
    this.lastActionableMine = myActionable;
    this.lastActionableActor = actor ?? -1;
    if (!this.mapScreenOpen) {
      this.mapScreen?.update(state);
      return;
    }
    if (state.phase.t === 'game_over') {
      this.closeMapScreen();
    } else if (becameMine) {
      this.closeMapScreen();
      this.app.toasts.show('あなたの番です', 'good', 2800);
      this.recenterOnOwnToken();
    }
    this.mapScreen?.update(state);
  }

  private createMapScreen(): void {
    if (this.mapScreen || !this.mapAssets) return;
    this.mapScreen = new MapScreen({
      host: this.el,
      data: GAME_DATA,
      assets: this.mapAssets,
      state: () => this.state,
      myPlayerIds: () => this.myPlayerIds(),
      reducedMotion: () => motionReduced(),
      openCitySheet: (cityId) => this.openReadOnlyCitySheet(cityId),
      onRequestClose: () => this.requestCloseMapScreen(),
    });
  }

  private openMapScreen(realm: MapViewId = 'world'): void {
    if (this.mapScreenOpen || this.destroyed || !this.state) return;
    resetHorizontalScroll();
    this.createMapScreen();
    if (!this.mapScreen) return;
    this.cancelReturnToActor();
    this.mapScreenOpen = true;
    this.playCameraSnapshot = this.map?.captureCameraState() ?? null;
    this.mapScreen.open(realm);
    this.el.classList.add('map-screen-open');
    this.mapButton.classList.add('is-active');
    this.mapButton.setAttribute('aria-pressed', 'true');
    const actor = actorOf(this.state);
    this.lastActionableMine = actor !== null && this.myPlayerIds().includes(actor) && this.state.phase.t !== 'game_over';
    this.lastActionableActor = actor ?? -1;
    try {
      const previous = typeof history.state === 'object' && history.state !== null ? history.state : {};
      history.pushState({ ...previous, fableMapScreen: true }, '');
    } catch {
      /* sandboxed documents cannot push state; Esc and the close button still work */
    }
    window.addEventListener('popstate', this.onMapScreenPop);
    this.hideRecenterUi();
  }

  private readonly onMapScreenPop = (): void => {
    if (!this.mapScreenOpen) return;
    this.closeMapScreen();
  };

  private requestCloseMapScreen(): void {
    if (!this.mapScreenOpen) return;
    const historyState = history.state as { fableMapScreen?: boolean } | null;
    if (historyState?.fableMapScreen) history.back();
    else this.closeMapScreen();
  }

  private closeMapScreen(): void {
    if (!this.mapScreenOpen) return;
    this.mapScreenOpen = false;
    window.removeEventListener('popstate', this.onMapScreenPop);
    this.mapScreen?.close();
    this.el.classList.remove('map-screen-open');
    this.mapButton.classList.remove('is-active');
    this.mapButton.setAttribute('aria-pressed', 'false');
    this.cancelReturnToActor();
    if (this.playCameraSnapshot) {
      this.map?.restoreCameraState(this.playCameraSnapshot);
      this.playCameraSnapshot = null;
    }
    this.syncRecenterUi();
  }

  /** Read-only city sheet used by the map screen (never opens buying). */
  private openReadOnlyCitySheet(cityId: string): void {
    const state = this.state;
    if (!state) return;
    if (!citiesById.has(cityId)) {
      this.app.toasts.show('この駅は開業準備中です', 'warn');
      return;
    }
    this.citySheet?.close();
    this.citySheetCityId = cityId;
    this.citySheetBuyMode = false;
    this.citySheet = openCitySheet({
      modal: this.app.modal,
      cityId,
      state,
      buyMode: false,
      canAct: false,
      onBuy: () => undefined,
      onEndBuy: () => undefined,
      onClose: () => {
        this.citySheet = null;
        this.citySheetCityId = null;
        this.citySheetBuyMode = false;
      },
    });
  }

  // ---------------------------------------------------------------- recenter UI

  private boardBoxOnScreen(): { left: number; top: number; right: number; bottom: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return null;
    return this.destArrowBox(rect);
  }

  private awayFromBoard(playerId: number, box: { left: number; top: number; right: number; bottom: number }): boolean {
    const player = this.state?.players[playerId];
    if (!player) return false;
    const point = this.map?.screenPositionOfNode(player.nodeId) ?? null;
    if (!point) return true; // another realm than the one on screen
    return isPointOutsideBox(box, point.x, point.y, 4);
  }

  private hideRecenterUi(): void {
    this.recenterButton.hidden = true;
    this.actorRecenterButton.hidden = true;
    this.recenterDock.hidden = true;
    this.edgeHint.hidden = true;
  }

  private syncRecenterUi(): void {
    if (this.destroyed) return;
    // 行き先を選んでいる間はカメラが自分のコマも候補も収めている。中央に出る
    // 「自分のコマへ」は地図を隠すだけなので出さない（報告182a）。
    if (this.el.classList.contains('choosing-dest')) {
      this.hideRecenterUi();
      return;
    }
    // 結果をマップで見せている間、およびスキップ案内が出ている演出中は、
    // 「自分のコマへ」を出さない（カメラを寄せた結果とスキップ案内が重なるため）。
    if (this.outcomeShowing || (this.fxBusy && !this.skipHint.hidden)) {
      this.hideRecenterUi();
      return;
    }
    const state = this.state;
    if (!state || !this.map || this.mapScreenOpen) {
      this.hideRecenterUi();
      return;
    }
    const box = this.boardBoxOnScreen();
    if (!box) {
      this.hideRecenterUi();
      return;
    }
    const actor = actorOf(state);
    const ownId = this.ownPlayerId();
    const ownAway = ownId !== null && this.awayFromBoard(ownId, box);
    const actorAway = actor !== null && actor !== ownId && this.awayFromBoard(actor, box);
    this.recenterButton.hidden = !ownAway;
    this.actorRecenterButton.hidden = !actorAway;
    this.updateRecenterDock();
    this.updateEdgeHint(state, ownId, box);
  }

  private updateRecenterDock(): void {
    const dock = this.recenterDock;
    dock.hidden = this.recenterButton.hidden && this.actorRecenterButton.hidden;
    if (dock.hidden) return;
    const root = this.el.getBoundingClientRect();
    const dockWidth = dock.offsetWidth || 220;
    const bandLeft = root.width / 2 - dockWidth / 2;
    const bandRight = root.width / 2 + dockWidth / 2;
    let top = root.height;
    for (const el of [this.msgWindow.el, this.moveOptionsHost, this.bottomBar, this.moneyHost]) {
      if (!this.isLayoutVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      const left = rect.left - root.left;
      const right = rect.right - root.left;
      // 横に重ならないパネル（横長画面の右寄せ所持金など）は高さの基準にしない。
      if (right <= bandLeft || left >= bandRight) continue;
      top = Math.min(top, rect.top - root.top);
    }
    dock.style.bottom = `${Math.max(10, Math.round(root.height - top + 10))}px`;
  }

  private syncRecenterPortrait(playerId: number, state: PublicState): void {
    if (playerId === this.recenterPortraitId) return;
    this.recenterPortraitId = playerId;
    const player = state.players[playerId];
    const src = characterSprite(player ? charsById.get(player.characterId) : undefined);
    this.recenterPortrait.replaceChildren();
    this.edgeHintPortrait.replaceChildren();
    if (!src) return;
    this.recenterPortrait.append(h('img', { attrs: { src, alt: '', draggable: 'false' } }));
    this.edgeHintPortrait.append(h('img', { attrs: { src, alt: '', draggable: 'false' } }));
  }

  private updateEdgeHint(
    state: PublicState,
    ownId: number | null,
    box: { left: number; top: number; right: number; bottom: number },
  ): void {
    const player = ownId !== null ? state.players[ownId] : undefined;
    const node = player ? nodesById.get(player.nodeId) : undefined;
    if (ownId === null || !player || !node) {
      this.edgeHint.hidden = true;
      return;
    }
    const point = this.map?.screenPositionOfNode(node.id) ?? null;
    if (point && !isPointOutsideBox(box, point.x, point.y, 4)) {
      this.edgeHint.hidden = true;
      return;
    }
    this.syncRecenterPortrait(ownId, state);
    const canvasRect = this.canvas.getBoundingClientRect();
    const rootRect = this.el.getBoundingClientRect();
    const offsetX = canvasRect.left - rootRect.left;
    const offsetY = canvasRect.top - rootRect.top;
    this.edgeHint.hidden = false;
    if (!point) {
      // Own token is in another realm: park the chip near the top-right of the board.
      this.edgeHint.classList.add('is-other-realm');
      this.edgeHint.style.left = `${Math.round(offsetX + box.right - 30)}px`;
      this.edgeHint.style.top = `${Math.round(offsetY + box.top + 30)}px`;
      this.edgeHintArrow.hidden = true;
      this.edgeHint.setAttribute('aria-label', `${realmLabel(realmOfNode(node.id))}にいる自分のコマへ戻る`);
      return;
    }
    const placement = placeEdgeHint({
      box,
      dx: point.x - (box.left + box.right) / 2,
      dy: point.y - (box.top + box.bottom) / 2,
      width: 52,
      height: 52,
      margin: 4,
    });
    if (!placement) {
      this.edgeHint.hidden = true;
      return;
    }
    this.edgeHint.classList.remove('is-other-realm');
    this.edgeHint.style.left = `${Math.round(offsetX + placement.x)}px`;
    this.edgeHint.style.top = `${Math.round(offsetY + placement.y)}px`;
    this.edgeHintArrow.hidden = false;
    const reach = 26;
    const ax = Math.cos(placement.angle) * reach;
    const ay = Math.sin(placement.angle) * reach;
    this.edgeHintArrow.style.transform =
      `translate(-50%, -50%) translate(${ax.toFixed(1)}px, ${ay.toFixed(1)}px) rotate(${placement.angle}rad)`;
    this.edgeHint.setAttribute('aria-label', `自分のコマは画面の外。${tapWord()}で戻る`);
    this.liftEdgeHintAbovePanels(box);
  }

  /** The chip sits on the board edge, which can run under HUD panels (money / portrait). Lift it above them. */
  private liftEdgeHintAbovePanels(box: { left: number; top: number; right: number; bottom: number }): void {
    if (this.edgeHint.hidden) return;
    const root = this.el.getBoundingClientRect();
    const hint = this.edgeHint.getBoundingClientRect();
    for (const panel of [this.moneyHost, this.portraitHost]) {
      if (!this.isLayoutVisible(panel)) continue;
      const rect = panel.getBoundingClientRect();
      const intersects =
        hint.right > rect.left + 4 && hint.left < rect.right - 4 && hint.bottom > rect.top + 4 && hint.top < rect.bottom - 4;
      if (!intersects) continue;
      const stackedTop = rect.top - hint.height / 2 - 6 - root.top;
      const minTop = box.top + hint.height / 2 + 4;
      if (stackedTop >= minTop) {
        this.edgeHint.style.top = `${Math.round(stackedTop)}px`;
        return;
      }
      const leftOfPanel = rect.left - hint.width / 2 - 6 - root.left;
      const minLeft = box.left + hint.width / 2 + 4;
      if (leftOfPanel >= minLeft) {
        this.edgeHint.style.left = `${Math.round(leftOfPanel)}px`;
      }
      return;
    }
  }

  /** CSS-hidden elements (display:none, visibility:hidden, no boxes) must not shape the map viewport. */
  private isLayoutVisible(el: HTMLElement | null | undefined): el is HTMLElement {
    if (!el || !el.isConnected || el.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (el.getClientRects().length === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  }

  private updateMapSafeArea(): void {
    const map = this.map;
    if (!map) return;
    const root = this.el.getBoundingClientRect();
    const topbar = this.isLayoutVisible(this.topbar) ? this.topbar.getBoundingClientRect() : null;
    const ranking = this.isLayoutVisible(this.rankingHost) ? this.rankingHost.getBoundingClientRect() : null;
    const bottom = this.isLayoutVisible(this.bottomBar) ? this.bottomBar.getBoundingClientRect() : null;
    const moveOptions =
      !this.moveOptionsHost.hidden && this.isLayoutVisible(this.moveOptionsHost)
        ? this.moveOptionsHost.getBoundingClientRect()
        : null;
    const money = this.isLayoutVisible(this.moneyHost) ? this.moneyHost.getBoundingClientRect() : null;
    const eventPanelVisible = this.eventPanel.isOpen && this.isLayoutVisible(this.eventPanel.el);
    const event = eventPanelVisible ? this.eventPanel.el.getBoundingClientRect() : null;
    const narrow = window.matchMedia('(max-width: 899px)').matches;
    let top = topbar ? Math.max(0, topbar.bottom - root.top + 6) : 0;
    let left = 0;
    let right = 0;
    let bottomInset = bottom ? Math.max(0, root.bottom - bottom.top + 6) : 0;
    if (moveOptions) bottomInset = Math.max(bottomInset, root.bottom - moveOptions.top + 6);
    if (narrow) {
      if (ranking) top = Math.max(top, ranking.bottom - root.top + 6);
      if (money) bottomInset = Math.max(bottomInset, root.bottom - money.top + 6);
      // The errand cut-in, achievement toasts and the game banner sit below this line on
      // phones (theme-paper.css), so a temporary ticket can never cover the rank row.
      if (ranking) this.app.root.style.setProperty('--game-hud-bottom', `${Math.round(ranking.bottom)}px`);
    } else if (event) {
      // On PC (>= 900px) the rank row sits inside the top bar, so the left edge is full-width.
      right = Math.max(0, root.right - event.left + 8);
    }
    if (event && narrow) top = Math.max(top, event.top - root.top + 6);
    // Never collapse the board: keep at least 40% of each axis, or at least 110px vertically
    // while move-options is open on short landscape screens so bottomInset is not clipped.
    const minKeepH = 0.4;
    const minKeepV = moveOptions ? Math.min(0.4, 110 / Math.max(1, root.height)) : 0.4;
    const verticalBudget = root.height * (1 - minKeepV);
    if (top + bottomInset > verticalBudget) {
      const excess = top + bottomInset - verticalBudget;
      if (bottomInset >= top) bottomInset = Math.max(0, bottomInset - excess);
      else top = Math.max(0, top - excess);
      const rest = top + bottomInset - verticalBudget;
      if (rest > 0) {
        top = Math.max(0, top - rest / 2);
        bottomInset = Math.max(0, bottomInset - rest / 2);
      }
    }
    const horizontalBudget = root.width * (1 - minKeepH);
    if (left + right > horizontalBudget) {
      const excess = left + right - horizontalBudget;
      if (right >= left) right = Math.max(0, right - excess);
      else left = Math.max(0, left - excess);
    }
    map.setSafeArea({ top, right, bottom: bottomInset, left });
    const canvasRect = this.canvas.getBoundingClientRect();
    const obstacles: Array<{ x: number; y: number; w: number; h: number }> = [];
    const addObstacle = (el: HTMLElement | null | undefined, visible = true): void => {
      if (!visible || !this.isLayoutVisible(el)) return;
      const rect = el.getBoundingClientRect();
      obstacles.push({
        x: rect.left - canvasRect.left,
        y: rect.top - canvasRect.top,
        w: rect.width,
        h: rect.height,
      });
    };
    addObstacle(this.topbar);
    addObstacle(this.rankingHost);
    addObstacle(this.portraitHost);
    addObstacle(this.moneyHost);
    addObstacle(this.bottomBar);
    addObstacle(this.moveOptionsHost, !this.moveOptionsHost.hidden);
    addObstacle(this.eventPanel.el, this.eventPanel.isOpen);
    addObstacle(this.chat.panel, this.chat.isOpen);
    addObstacle(this.emotes.panel, this.emotes.isOpen);
    addObstacle(this.pcCommFab);
    addObstacle(this.pcCommDrawer, !this.pcCommDrawer.hidden);
    addObstacle(this.recenterDock, !this.recenterDock.hidden);
    addObstacle(this.edgeHint, !this.edgeHint.hidden);
    map.setLabelObstacles(obstacles);
  }

  private updateDestArrow(state: PublicState, actor: number | null, nodeId: string): void {
    // サイコロ後（行き先選択中）と演出中は、下部ボタンや候補の邪魔になるので出さない。
    const choosing = state.phase.t === 'choose_dest';
    if (actor === null || !this.state || choosing || this.fxBusy) {
      this.destArrow.hidden = true;
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) {
      this.destArrow.hidden = true;
      return;
    }
    const extra = extraMapView(this.map);
    const point = extra?.screenPositionOfNode?.(nodeId) ?? null;
    if (point && point.visible !== false && point.x > 24 && point.x < rect.width - 24 && point.y > 24 && point.y < rect.height - 24) {
      this.destArrow.hidden = true;
      return;
    }
    let dx: number;
    let dy: number;
    if (point) {
      dx = point.x - rect.width / 2;
      dy = point.y - rect.height / 2;
    } else {
      const playerNode = nodesById.get(state.players[actor]?.nodeId ?? '');
      const targetNode = nodesById.get(nodeId);
      if (!playerNode || !targetNode || playerNode.realm !== targetNode.realm) {
        this.destArrow.hidden = true;
        return;
      }
      dx = wrapDx(playerNode.x, targetNode.x);
      dy = targetNode.y - playerNode.y;
    }
    if (Math.abs(dx) + Math.abs(dy) < 1) {
      this.destArrow.hidden = true;
      return;
    }
    const placement = placeDestinationArrow({
      width: rect.width,
      height: rect.height,
      box: this.destArrowBox(rect),
      blockers: this.destArrowBlockers(rect),
      dx,
      dy,
    });
    if (!placement) {
      this.destArrow.hidden = true;
      return;
    }
    this.destArrow.hidden = false;
    this.destArrow.style.left = `${Math.round(placement.x)}px`;
    this.destArrow.style.top = `${Math.round(placement.y)}px`;
    this.destArrow.querySelector('.dest-arrow-icon')?.setAttribute('style', `transform:rotate(${placement.angle}rad)`);
    this.destArrow.querySelector('.dest-arrow-label')!.textContent = this.playerRealm !== 'world' ? '出口' : '目的地';
  }

  /** 目的地矢印を置いてよい盤面の矩形（HUD を避けた内側）。canvas ローカル座標。 */
  private destArrowBox(rect: DOMRect): { left: number; top: number; right: number; bottom: number } | null {
    const toLocal = (el: HTMLElement | null | undefined): DOMRect | null => {
      if (!el || el.hidden) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      return r;
    };
    const topbar = toLocal(this.topbar);
    const bottomBar = toLocal(this.bottomBar);
    const ranking = toLocal(this.rankingHost);
    const event = this.eventPanel.isOpen ? toLocal(this.eventPanel.el) : null;
    // 狭い画面では順位表が横一列（上部）、PC版でも上バー右に統合されているため左は全幅使える。
    const narrow = window.matchMedia('(max-width: 899px)').matches;
    const left = 6;
    let right = rect.width - 6;
    let top = Math.max(6, topbar ? topbar.bottom - rect.top + 8 : 6);
    if (narrow && ranking) top = Math.max(top, ranking.bottom - rect.top + 8);
    let bottom = Math.min(rect.height - 6, bottomBar ? bottomBar.top - rect.top - 8 : rect.height - 6);
    if (event) right = Math.min(right, event.left - rect.left - 10);
    if (right - left < 120 || bottom - top < 120) return null;
    return { left, top, right, bottom };
  }

  /** 矢印を避けたい HUD 矩形（canvas ローカル座標）。 */
  private destArrowBlockers(rect: DOMRect): Array<{ left: number; top: number; right: number; bottom: number }> {
    const out: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    const add = (el: HTMLElement | null | undefined, visible = true): void => {
      if (!el || !visible || !this.isLayoutVisible(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      out.push({ left: r.left - rect.left, top: r.top - rect.top, right: r.right - rect.left, bottom: r.bottom - rect.top });
    };
    add(this.portraitHost);
    add(this.moneyHost, !this.moneyHost.hidden);
    add(this.miniMapCanvas);
    add(this.rankingHost);
    add(this.pcCommFab);
    add(this.pcCommDrawer, !this.pcCommDrawer.hidden);
    add(this.recenterDock, !this.recenterDock.hidden);
    return out;
  }

  /** 「マスの種類」+ 継続中の都市効果の一覧。都市を選ぶと地図がその都市へ寄る。 */
  private openCityLegend(): void {
    openSquareLegendDialog(this.app.modal, {
      cityMods: this.state?.cityMods,
      onLocateCity: (cityId) => {
        this.app.modal.closeAll();
        this.manualView = false;
        this.viewRealm = 'world';
        this.map?.setView?.('world');
        void this.map?.focusNode(cityNodeId(cityId), { zoom: 1.4, ms: 620 });
      },
    });
  }

  /**
   * 対局中の資産推移。開いている間も対局（CPU・オンライン）は止めない。自分の手番が始まった、
   * または選択のダイアログが必要になったら閉じて、盤面の操作へ戻す。
   */
  private openAssetChart(): void {
    const state = this.state;
    if (!state || this.assetChartModal) return;
    const actor = actorOf(state);
    const mine = actor !== null && this.myPlayerIds().includes(actor);
    this.assetChartOpenedOnOwnTurn = mine;
    const actorName = actor !== null ? this.actorLabel(actor) : '';
    this.assetChartModal = openAssetHistory({
      state,
      log: this.chronicle.snapshot(),
      localSeats: this.myPlayerIds(),
      modal: this.app.modal,
      initialMode: 'breakdown',
      title: '資産推移（対局中）',
      subtitle: 'その時点までの総資産と、現金・物件の内訳。',
      note: '開いた時点までの記録です。開いている間も対局は進みます。',
      banner: (close) =>
        h(
          'div',
          { class: 'asset-ingame-banner' },
          h('span', {
            class: 'asset-ingame-banner-text',
            text: mine
              ? 'あなたの手番です。読み終えたら閉じて、サイコロか選択へ続けてください。'
              : actorName
                ? `${actorName} の手番中。開いている間も対局は進みます。`
                : '開いている間も対局は進みます。',
          }),
          h(
            'button',
            {
              class: 'btn btn-ghost asset-ingame-close',
              attrs: { type: 'button' },
              on: { click: close },
            },
            '閉じる',
          ),
        ),
      onClose: () => {
        this.assetChartModal = null;
        this.assetChartOpenedOnOwnTurn = false;
      },
    });
  }

  private dismissAssetChartForTurn(state: PublicState): void {
    const handle = this.assetChartModal;
    if (!handle) return;
    if (state.phase.t === 'game_over') {
      this.assetChartModal = null;
      handle.close();
      return;
    }
    const actor = actorOf(state);
    if (actor === null || !this.myPlayerIds().includes(actor)) return;
    // 開いたときから自分の番なら、ターン開始の表示だけでは閉じない（読み終えてから閉じる）。
    if (state.phase.t === 'turn_start' && this.assetChartOpenedOnOwnTurn) return;
    this.assetChartModal = null;
    handle.close();
    this.app.toasts.show(
      state.phase.t === 'turn_start'
        ? 'あなたの手番が始まりました。資産推移を閉じました。'
        : '手番の選択が必要になったため、資産推移を閉じました。',
      'info',
      3400,
    );
  }

  private openOtherMenu(): void {
    let handle: ModalHandle | null = null;
    const item = (icon: string, label: string, desc: string, action: () => void): HTMLElement =>
      h(
        'button',
        {
          class: 'game-menu-item',
          attrs: { type: 'button' },
          on: {
            click: () => {
              handle?.close();
              action();
            },
          },
        },
        h('span', { class: 'game-menu-icon' }, uiIcon(icon, icon)),
        h(
          'span',
          { class: 'game-menu-label' },
          label,
          h('span', { class: 'game-menu-desc', text: desc }),
        ),
        h('span', { class: 'game-menu-arrow', text: '▶', attrs: { 'aria-hidden': 'true' } }),
      );
    const body = h(
      'div',
      { class: 'game-menu' },
      item('property', '持ち物', '所有している物件の一覧', () => this.openOwned()),
      item('chartUp', '資産推移', '現金と物件の内訳・これまでの推移（キーボード 7）', () => this.openAssetChart()),
      item('skill', '固有技', 'キャラクター固有技（1 年 1 回）', () => this.openSkill()),
      item('chart', '情報', '業種の相場・ニュース・行動ログ', () => this.openInfo()),
      item('scroll', 'ログ', '何が起きたかを手番ごとに（絞り込み付き）', () => this.openInfo(true)),
      item(
        'eye',
        this.session.mode === 'online' ? '一歩ずつ（オンラインは部屋のテンポ）' : '一歩ずつ（確認しながら）',
        this.session.mode === 'online'
          ? effectiveTempoLevel() === 'step'
            ? 'オンラインは部屋のテンポ。次の一人・みんなの対局から有効です'
            : '他の人の行動ごとに止め、「次へ」で確認（次の一人・みんなの対局から）'
          : effectiveTempoLevel() === 'step'
            ? 'いま有効：他の人の行動ごとに止まります'
            : '他の人の行動ごとに止め、「次へ」で確認',
        () => {
          const next = effectiveTempoLevel() === 'step' ? 'standard' : 'step';
          saveUiSettings({ pacing: next });
          if (this.session.mode === 'online') {
            this.app.toasts.show(
              next === 'step'
                ? '一歩ずつは次の一人・みんなの対局から。オンラインはいまの部屋のテンポで進みます。'
                : 'テンポを標準に戻しました。',
              'info',
              4400,
            );
          } else {
            this.app.toasts.show(
              next === 'step' ? '一歩ずつ：他の人の行動ごとに止まり、「次へ」で進みます。' : 'テンポを標準に戻しました。',
              'info',
              3600,
            );
          }
        },
      ),
      item('flag', 'マスの種類', '全 8 種類のアイコンと効果・異世界倍率', () => this.openCityLegend()),
      item('globe', '世界地図', '地上・天国・地獄・宇宙を見わたす（読み取り専用）', () => {
        this.openMapScreen('world');
      }),
      item('gear', '設定', '演出速度・チャット表示・ミュート', () => this.app.openSettings()),
      item('help', '遊び方', 'ルールと操作の説明', () => this.app.openHelp()),
      item('trophy', 'クレジット', 'キャラクターと素材の出典', () => this.app.openCredits()),
    );
    handle = this.app.modal.open(body, { title: 'その他', subtitle: '持ち物・資産推移・情報・マスの種類・設定' });
  }

  /** HUD・キーボード 6・その他メニューから開く固有技パネル。 */
  private openSkill(): void {
    const state = this.state;
    if (!state) return;
    const actor = actorOf(state);
    const mine = actor !== null && this.myPlayerIds().includes(actor);
    const viewer = state.players.find((player) => this.myPlayerIds().includes(player.id)) ?? state.players[state.current];
    const canUse = actor !== null && canUseSkill(GAME_DATA, state, state.players[actor]);
    const unmetRequirement =
      mine && actor !== null && skillRequirementUnmet(GAME_DATA, state, state.players[actor])
        ? '自分の物件を持っていると使える'
        : undefined;
    const canAct = mine && canUse && this.interactiveNow() && !this.actionPending;
    let handle: ModalHandle | null = null;
    handle = openSkillCommand({
      modal: this.app.modal,
      state,
      playerId: mine ? (actor as number) : (viewer?.id ?? state.current),
      canAct,
      unmetRequirement,
      waitingForTarget: mine && state.phase.t === 'skill_target',
      onUse: () => {
        handle?.close();
        this.sendAction({ t: 'use_skill' });
      },
    });
  }


  private portraitMood(mood: 'joy' | 'sad', playerId?: number): void {
    if (motionReduced()) return;
    const state = this.state;
    const seat = playerId ?? (state ? actorOf(state) : null);
    const player = state && seat !== null && seat !== undefined ? state.players[seat] : undefined;
    const character = player ? charsById.get(player.characterId) : undefined;
    if (!character) return;
    const available = mood === 'joy' ? JOY_SPRITE_IDS : SAD_SPRITE_IDS;
    if (!available.has(character.id)) {
      this.portraitMotion(mood === 'joy' ? 'jump' : 'shake');
      return;
    }
    window.clearTimeout(this.portraitVariantTimer);
    const src = assetUrl(`assets/chars/${character.id}_${mood}.webp`);
    this.portraitImage.src = src;
    this.portraitImage.classList.add('is-mood');
    this.portraitMoodClass(mood);
    this.portraitVariantTimer = window.setTimeout(() => {
      this.portraitImage.classList.remove('is-mood');
      if (this.portraitBaseSrc) this.portraitImage.src = this.portraitBaseSrc;
    }, 2100);
  }

  private portraitMoodClass(mood: 'joy' | 'sad'): void {
    this.portraitImage.classList.toggle('mood-joy', mood === 'joy');
    this.portraitImage.classList.toggle('mood-sad', mood === 'sad');
    window.setTimeout(() => this.portraitImage.classList.remove('mood-joy', 'mood-sad'), 2100);
  }

  private portraitMotion(kind: 'talk' | 'jump' | 'shake'): void {
    if (motionReduced()) return;
    const cls = kind === 'talk' ? 'is-talking' : kind === 'jump' ? 'is-jumping' : 'is-shaking';
    this.portraitImage.classList.remove('is-talking', 'is-jumping', 'is-shaking');
    // Force restart so rapid consecutive moments retrigger.
    void this.portraitImage.offsetWidth;
    this.portraitImage.classList.add(cls);
    window.setTimeout(() => this.portraitImage.classList.remove(cls), kind === 'talk' ? 600 : 700);
  }

  private confetti(count = 18): void {
    confettiBurst(this.confettiHost, count);
  }

  private showCoinFlow(playerId: number, delta: number): void {
    if (motionReduced() || Math.abs(delta) < 0.5) return;
    const targetEl = this.isLayoutVisible(this.moneyHost) ? this.moneyHost : this.playerPlate;
    const wallet = targetEl.getBoundingClientRect();
    if (wallet.width === 0) return;
    const origin = this.map?.screenPositionOf(playerId) ?? { x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 };
    const targetX = wallet.left + wallet.width / 2;
    const targetY = wallet.top + wallet.height / 2;
    const positive = delta > 0;
    const count = Math.min(14, Math.max(5, Math.round(Math.abs(delta) / 8)));
    for (let i = 0; i < count; i++) {
      const bit = h('span', { class: `coin-particle ${positive ? 'is-coin' : 'is-bill'}`, text: positive ? '🪙' : '📄' });
      bit.style.left = `${origin.x + (Math.random() - 0.5) * 30}px`;
      bit.style.top = `${origin.y + (Math.random() - 0.5) * 30}px`;
      document.body.append(bit);
      const startX = positive ? targetX : wallet.left + wallet.width * (0.2 + Math.random() * 0.6);
      const startY = positive ? targetY : wallet.top;
      const dx = positive ? startX - origin.x : (Math.random() - 0.5) * 200;
      const dy = positive ? startY - origin.y : -80 - Math.random() * 120;
      bit.animate(
        [
          { transform: `translate(${dx * 0.25}px, ${dy * 0.25 - 40}px) scale(1)`, opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(${positive ? 0.5 : 1.1}) rotate(${(Math.random() - 0.5) * 540}deg)`, opacity: 0 },
        ],
        { duration: 620 + Math.random() * 260, easing: 'cubic-bezier(.2,.7,.3,1)', delay: i * 18, fill: 'forwards' },
      ).finished.finally(() => bit.remove());
    }
  }

  private showCardFlash(card: { id: string; name: string; desc: string }, mode: 'draw' | 'use'): void {
    const flash = h(
      'div',
      { class: `card-flash ${mode === 'draw' ? 'is-draw' : 'is-use'}` },
      h(
        'span',
        { class: 'card-flash-art' },
        h('img', { attrs: { src: cardArtUrl(card.id), alt: '', draggable: 'false', decoding: 'async' } }),
      ),
      h('div', { class: 'card-flash-text' }, h('strong', { text: card.name }), h('span', { text: card.desc })),
    );
    this.el.append(flash);
    window.setTimeout(() => flash.classList.add('is-out'), 1000);
    window.setTimeout(() => flash.remove(), 1450);
  }

  private showMonthFlip(year: number, month: number): void {
    const key = year * 100 + month;
    if (this.lastMonthShown === key) return;
    this.lastMonthShown = key;
    const season = monthSeason(month);
    this.monthFlipIcon.textContent = season.icon;
    this.monthFlipValue.textContent = `${month}月`;
    this.monthFlip.hidden = false;
    this.monthFlip.classList.remove('is-flipping');
    void this.monthFlip.offsetWidth;
    this.monthFlip.classList.add('is-flipping');
    Audio.sfx('stamp');
    window.clearTimeout(this.monthFlipTimer);
    this.monthFlipTimer = window.setTimeout(() => {
      this.monthFlip.hidden = true;
      this.monthFlip.classList.remove('is-flipping');
    }, 1050);
  }

  private async showDestinationRoulette(cityId: string, control: PlaybackControl): Promise<void> {
    const city = citiesById.get(cityId);
    const destName = city ? city.nameJa : cityId;
    const announceDestination = async (): Promise<void> => {
      if (control.skipped || this.destroyed) return;
      if (this.transientMsgPending) {
        this.transientMsgPending = false;
        this.msgWindow.skipLine();
      }
      const narrationText = destinationNarration(destName);
      const speed = control.speed;
      const autoAdvance = uiSettings().autoAdvance;
      const waitForVoice = autoAdvance && speed < 4 && control.backlog === 0;
      let voiceStarted = false;
      const voicePromise =
        control.backlog > 0
          ? Promise.resolve()
          : Audio.playVoice('narrator', narrationText, {
              rate: speed,
              onStart: () => {
                voiceStarted = true;
              },
            });
      const boundedVoice = waitForVoice
        ? raceWithTimeout(
            voicePromise,
            voiceBudgetMs(0, narrationText, voicePlaybackRate(speed)) + 3000,
          )
        : undefined;
      const shown = this.msgWindow.show({
        speaker: 'narrator',
        name: 'ナレーター',
        text: `次の目的地は ${destName}！`,
        color: '#ffd23f',
        speed,
        autoAdvance,
        ...(boundedVoice ? { voiceDone: boundedVoice, voiceStarted: () => voiceStarted } : {}),
      });
      control.onSkip(() => {
        Audio.stopVoice('skip');
        this.msgWindow.skipLine();
      });
      if (!autoAdvance) control.setManualWait(true);
      try {
        if (autoAdvance) {
          await control.bound(shown, voiceBudgetMs(0, narrationText, voicePlaybackRate(speed)) + 2500);
        } else {
          await shown;
        }
      } finally {
        if (!autoAdvance) control.setManualWait(false);
      }
    };

    if (!city || motionReduced()) {
      if (city) {
        this.rouletteName.replaceChildren(rubyName(city.nameJa, city.nameKana));
        this.rouletteCountry.textContent = city.countryJa;
      }
      if (this.playerRealm === 'world') this.panToNode(cityNodeId(cityId), 700, 1600, control.speed);
      this.lastDestinationBannerAt = Date.now();
      await announceDestination();

      return;
    }
    const candidates = GAME_DATA.cities
      .filter((candidate) => candidate.id !== cityId)
      .sort(() => Math.random() - 0.5)
      .slice(0, 12);
    this.rouletteOverlay.hidden = false;
    this.rouletteOverlay.classList.add('is-spinning');
    this.rouletteLandmark.hidden = true;
    const { promise, resolve } = Promise.withResolvers<void>();
    let stopped = false;
    let cursor = 0;
    const names = [...candidates.map((candidate) => candidate), city];
    const stampFor = (candidate: typeof city): string =>
      candidate.tier === 1 ? 'metropolis' : candidate.tier === 2 && candidate.port ? 'port_town' : 'town';
    const paint = (candidate: typeof city): void => {
      this.rouletteName.replaceChildren(rubyName(candidate.nameJa, candidate.nameKana));
      fitTextOneLine(this.rouletteName, { minPx: 16 });
      this.rouletteCountry.textContent = `${candidate.countryJa} ・ ${candidate.nameEn}`;
      this.rouletteBadge.textContent = countryFlag(candidate.country);
      this.rouletteBadge.className = `roulette-city-badge tier-${Math.min(3, Math.max(1, candidate.tier))}`;
      this.rouletteBadge.dataset.stamp = stampFor(candidate);
    };
    paint(names[0]);
    // F21: 70 ms while the reel is fast, then a ramp to 180 ms over the closing 420 ms. The
    // spin budget is unchanged (finish still fires at `spinMs`), so nothing waits longer.
    const spinMs = Math.max(160, Math.round(1050 / control.speed));
    const spinStarted = performance.now();
    let tickTimer = 0;
    const scheduleTick = (): void => {
      tickTimer = window.setTimeout(tick, rouletteStepMs(performance.now() - spinStarted, spinMs, control.speed));
      this.rouletteInterval = tickTimer;
    };
    const tick = (): void => {
      cursor = (cursor + 1) % names.length;
      paint(names[cursor]);
      Audio.sfx('click');
      scheduleTick();
    };
    scheduleTick();
    const finish = (skipped: boolean): void => {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(tickTimer);
      window.clearTimeout(this.rouletteTimer);
      this.clearCityPick();
      this.rouletteOverlay.classList.remove('is-spinning');
      this.rouletteOverlay.classList.add('is-result');
      paint(city);
      if (city.landmark && LANDMARK_FILES.has(city.landmark)) {
        this.rouletteLandmark.hidden = false;
        this.rouletteLandmark.src = assetUrl(`assets/landmarks/${city.landmark}.webp`);
      }
      Audio.sfx('stamp');
      if (skipped) Audio.stopVoice('skip');
      resolve();
    };
    this.rouletteFinish = finish;
    control.onSkip(() => finish(true));
    this.rouletteTimer = window.setTimeout(() => finish(false), spinMs);
    // The spin timer is speed-scaled; bound the await so a lost timer cannot hold the queue.
    await control.bound(promise, FX_MS.destination + 1000);
    this.lastDestinationBannerAt = Date.now();
    if (this.playerRealm === 'world') this.panToNode(cityNodeId(cityId), 700, 1600, control.speed);
    if (control.skipped || this.destroyed) {
      this.rouletteOverlay.hidden = true;
      this.rouletteOverlay.classList.remove('is-result');
      this.rouletteFinish = null;
      return;
    }
    // Start voice + caption together as soon as the roulette locks onto the city; dismiss the
    // roulette panel after its short reveal hold while keeping the caption alive until voice ends.
    const announcement = announceDestination();
    const holdMs = Math.max(80, Math.round(500 / control.speed));
    const hideTimer = window.setTimeout(() => {
      this.rouletteOverlay.hidden = true;
      this.rouletteOverlay.classList.remove('is-result');
    }, holdMs);
    try {
      await announcement;
    } finally {
      window.clearTimeout(hideTimer);
      this.rouletteOverlay.hidden = true;
      this.rouletteOverlay.classList.remove('is-result');
      this.rouletteFinish = null;
    }
  }

  private clearCityPick(): void {
    this.cityPick = null;
    this.cityPickBanner.hidden = true;
    this.hideCityPickMarkers();
  }

  /**
   * 地図ピック用の候補リング。マップは canvas に描くので、候補の位置に DOM の輪を重ねる。
   * pointer-events は無効で、タップはそのまま地図の hit 判定へ渡す。
   */
  private showCityPickMarkers(nodes: string[]): void {
    this.hideCityPickMarkers();
    const host = h('div', { class: 'city-pick-markers', attrs: { 'aria-hidden': 'true' } });
    for (const node of nodes) {
      const marker = h('span', { class: 'city-pick-marker', dataset: { node } });
      marker.style.display = 'none';
      this.cityPickMarkerByNode.set(node, marker);
      host.append(marker);
    }
    this.el.append(host);
    this.cityPickMarkers = host;
    let last = 0;
    const tick = (now: number): void => {
      if (!this.cityPick || this.cityPickMarkers !== host) return;
      if (now - last > 80) {
        last = now;
        this.layoutCityPickMarkers();
      }
      this.cityPickRaf = requestAnimationFrame(tick);
    };
    this.cityPickRaf = requestAnimationFrame(tick);
  }

  private layoutCityPickMarkers(): void {
    const map = this.map;
    const host = this.cityPickMarkers;
    if (!map || !host) return;
    const canvasRect = this.canvas.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    const entries: { marker: HTMLElement; x: number; y: number }[] = [];
    // リングは HUD の下に潜るとタップできない。フレーミングと同じ安全領域の外は描かない
    // （パンして領域へ入れば再び出る）。
    const safe = { left: 54, right: 54, top: 190, bottom: 150 };
    const maxX = hostRect.width - safe.right;
    const maxY = hostRect.height - safe.bottom;
    for (const [node, marker] of this.cityPickMarkerByNode) {
      const pos = map.screenPositionOfNode(node);
      if (!pos || pos.visible === false) {
        marker.style.display = 'none';
        continue;
      }
      const x = canvasRect.left + pos.x - hostRect.left;
      const y = canvasRect.top + pos.y - hostRect.top;
      if (x < safe.left || x > maxX || y < safe.top || y > maxY) {
        marker.style.display = 'none';
        continue;
      }
      marker.style.display = '';
      marker.style.left = `${Math.round(x)}px`;
      marker.style.top = `${Math.round(y)}px`;
      entries.push({ marker, x, y });
    }
    // 密集地ではリング同士が重なって 1 つの塊に見える。最寄り候補との画面距離から
    // 直径を決め、重ならない大きさ（11〜32px）に縮める。
    for (const entry of entries) {
      let nearest = Infinity;
      for (const other of entries) {
        if (other === entry) continue;
        nearest = Math.min(nearest, Math.hypot(other.x - entry.x, other.y - entry.y));
      }
      const size = Number.isFinite(nearest) ? Math.min(32, Math.max(11, Math.round(nearest * 0.68))) : 30;
      entry.marker.style.width = `${size}px`;
      entry.marker.style.height = `${size}px`;
      entry.marker.style.margin = `${-size / 2}px 0 0 ${-size / 2}px`;
    }
  }

  private hideCityPickMarkers(): void {
    if (this.cityPickRaf) cancelAnimationFrame(this.cityPickRaf);
    this.cityPickRaf = 0;
    this.cityPickMarkers?.remove();
    this.cityPickMarkers = null;
    this.cityPickMarkerByNode.clear();
  }

  /**
   * 候補は目的地から 5〜10 マスに広がる。目的地だけを映すと端の候補が画面外に残るため、
   * 世界全体を一度収めて候補の広がりを測り、全部が入る倍率へ寄せる。
   */
  private focusCityPickTargets(nodes: string[]): void {
    const map = this.map;
    if (!map) return;
    map.setView('world');
    void this.frameCityPickTargets(map, nodes);
  }

  private async frameCityPickTargets(map: MapView, nodes: string[]): Promise<void> {
    const destNode = this.state ? cityNodeId(this.state.destination) : null;
    // 現在のズームに依存せず候補の広がりを測るため、いったん世界全体を収める。
    await map.fitWorld(0);
    const frame = Promise.withResolvers<void>();
    requestAnimationFrame(() => frame.resolve());
    await frame.promise;
    const positions = nodes
      .map((node) => ({ node, pos: map.screenPositionOfNode(node) }))
      .filter((entry): entry is { node: string; pos: { x: number; y: number } } => !!entry.pos);
    if (positions.length === 0) {
      if (destNode) await map.focusNode(destNode, { zoom: 0.95, ms: 260 });
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const { pos } of positions) {
      minX = Math.min(minX, pos.x);
      maxX = Math.max(maxX, pos.x);
      minY = Math.min(minY, pos.y);
      maxY = Math.max(maxY, pos.y);
    }
    const rect = this.canvas.getBoundingClientRect();
    const spreadX = Math.max(48, maxX - minX);
    const spreadY = Math.max(48, maxY - minY);
    // 上は都市ピックのバナー、左右はランキング/ポートレート、下はコマンドバーを避けた
    // 安全領域へ候補の bbox を収める。リングが HUD の下に潜るとタップできない。
    const safe = { left: 54, right: 54, top: 192, bottom: 150 };
    const availW = Math.max(120, rect.width - safe.left - safe.right);
    const availH = Math.max(140, rect.height - safe.top - safe.bottom);
    const fit = Math.min(availW / spreadX, availH / spreadY);
    const cam = map.captureCameraState();
    // 世界全体の倍率のままだと 39 個が 11px の粒になり、密集地は 1 塊に見える。
    // 収まりきらないときは「読める最小倍率」まで寄せ、密集地の中心を安全領域へ置く。
    const minLegible = cam.zoom * 2.2;
    const fitZoom = cam.zoom * fit;
    const zoom = Math.min(cam.zoom * 3.2, Math.max(fitZoom, minLegible));
    let centerX = (minX + maxX) / 2;
    let centerY = (minY + maxY) / 2;
    if (fitZoom < minLegible) {
      let densest = positions[0];
      let densestGap = Infinity;
      for (const a of positions) {
        let nearest = Infinity;
        for (const b of positions) {
          if (a === b) continue;
          nearest = Math.min(nearest, Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y));
        }
        if (nearest < densestGap) {
          densestGap = nearest;
          densest = a;
        }
      }
      centerX = densest.pos.x;
      centerY = densest.pos.y;
    }
    // 中心を「安全領域の中心」に合わせる（focusNode は画面中央に寄せるため、
    // 上にバナー・下にコマンドバーがあると端の候補が HUD に潜る）。
    const targetX = (safe.left + (rect.width - safe.right)) / 2;
    const targetY = (safe.top + (rect.height - safe.bottom)) / 2;
    const worldX = cam.x + (centerX - targetX) / cam.zoom;
    const worldY = cam.y + (centerY - targetY) / cam.zoom;
    map.restoreCameraState({ view: 'world', x: worldX, y: worldY, zoom });
  }

  private openHand(): void {
    const state = this.state;
    const seat = this.privateSeat();
    if (!state || seat === null) return;
    const canUse =
      this.interactiveNow() && state.phase.t === 'turn_start' && seat === actorOf(state);
    const handle = openCardsDialog({
      modal: this.app.modal,
      state,
      seat,
      canAct: canUse,
      canUseCard: (cardId) => {
        if (cardId === 'underdog') return canUseUnderdog(GAME_DATA, state, seat);
        if (isAutoCard(cardId)) return false;
        return cardUseBlockReason(GAME_DATA, state, seat, cardId) === null;
      },
      cardUseNote: (cardId) => {
        if (cardId === 'underdog') {
          return canUseUnderdog(GAME_DATA, state, seat)
            ? { text: '最下位のときだけ使えます（現在は使用可）', warn: false }
            : { text: '最下位のときだけ使えます', warn: true };
        }
        return cardHandNote(
          GAME_DATA,
          state,
          seat,
          cardId,
          GAME_DATA.cards.find((c) => c.id === cardId)?.needsTarget != null,
        );
      },
      onUse: (cardId) => {
        handle?.close();
        this.sendAction({ t: 'use_card', cardId });
      },
    });
  }

  private openOwned(): void {
    const state = this.state;
    const seat = this.privateSeat();
    if (!state || seat === null) return;
    openOwnedDialog({ modal: this.app.modal, state, seat });
  }

  private openCatalog(): void {
    const state = this.state;
    const seat = this.privateSeat();
    if (!state) return;
    openPropertyCatalog({ modal: this.app.modal, state, seat: seat ?? 0 });
  }

  private openInfo(focusLog = false): void {
    const state = this.state;
    if (!state) return;
    openInfoDialog({
      modal: this.app.modal,
      state,
      newsLog: this.newsLog,
      log: this.gameLog,
      focusLog,
      // 閉じたイベントの元ネタも、ログの行から同じ内容で開ける（報告 174d）。
      onOpenEventMeta: (eventId) => openEventMetaDialog(this.app.modal, eventId),
    });
  }

  /** 目的地チップの隣に出す寄り道依頼のチップ。 */
  private renderErrandChip(state: PublicState, seat: number): void {
    const errand = state.errand ?? null;
    if (!errand) {
      this.errandChip.hidden = true;
      return;
    }
    const city = citiesById.get(errand.cityId);
    const name = city?.nameJa ?? errand.cityId;
    const nodeId = cityNodeId(errand.cityId);
    const player = state.players[seat];
    const steps = player ? distance(GAME_DATA, player.nodeId, nodeId) : Number.NaN;
    const stepsText = Number.isFinite(steps) ? `あと${steps}` : '—';
    const bonusText = `+${formatOkuCompactShort(errand.bonus)}`;
    this.errandChip.hidden = false;
    if (this.errandName.textContent !== name) this.errandName.textContent = name;
    if (this.errandSteps.textContent !== stepsText) this.errandSteps.textContent = stepsText;
    if (this.errandBonus.textContent !== bonusText) this.errandBonus.textContent = bonusText;
    this.errandChip.title = `${errand.title}（${name}・報酬 ${formatOku(errand.bonus)}）`;
    this.errandChip.setAttribute(
      'aria-label',
      Number.isFinite(steps)
        ? `寄り道の依頼 ${errand.title}。${name}まであと${steps}マス、報酬${formatOku(errand.bonus)}。${tapWord()}でマップ表示`
        : `寄り道の依頼 ${errand.title}。${name}、報酬${formatOku(errand.bonus)}。${tapWord()}でマップ表示`,
    );
  }

  /** 寄り道依頼の都市を地図で示す。異世界にいるときは地上へ戻る案内だけ出す。 */
  private focusErrand(): void {
    const state = this.state;
    const errand = state?.errand ?? null;
    if (!state || !errand) return;
    const city = citiesById.get(errand.cityId);
    const name = city?.nameJa ?? errand.cityId;
    if (this.playerRealm !== 'world') {
      this.app.toasts.show('📜 依頼の街は地上にある。出口から戻ろう。', 'info', 2800);
      return;
    }
    const nodeId = cityNodeId(errand.cityId);
    this.map?.focusNode(nodeId, { zoom: 0.95, ms: 500 });
    const seat = actorOf(state) ?? this.displaySeat() ?? 0;
    const player = state.players[seat];
    const steps = player ? distance(GAME_DATA, player.nodeId, nodeId) : Number.NaN;
    const stepsText = Number.isFinite(steps) ? `（あと ${steps} マス）` : '';
    this.app.toasts.show(`📜 寄り道の依頼：${name}${stepsText}`, 'info', 2800);
  }

  private focusDestination(showToast = true): void {
    const state = this.state;
    if (!state) return;
    const inRealm = this.playerRealm !== 'world';
    const nodeId = inRealm ? portalNodeFor(this.playerRealm) : cityNodeId(state.destination);
    if (nodeId) this.map?.focusNode(nodeId, { zoom: 0.95, ms: 500 });
    if (showToast && nodeId) {
      const seat = actorOf(state) ?? this.displaySeat() ?? 0;
      const player = state.players[seat];
      const steps = player ? distance(GAME_DATA, player.nodeId, nodeId) : Number.NaN;
      const stepsText = Number.isFinite(steps) ? `（あと ${steps} マス）` : '';
      const dest = !inRealm ? citiesById.get(state.destination) : undefined;
      const name = inRealm ? '出口' : dest ? dest.nameJa : state.destination;
      this.app.toasts.show(`🎯 目的地：${name}${stepsText}`, 'info', 2600);
    }
  }

  private openDestination(): void {
    const state = this.state;
    if (!state) return;
    if (this.playerRealm !== 'world') {
      const portalId = portalNodeFor(this.playerRealm);
      const actor = actorOf(state);
      const player = actor !== null ? state.players[actor] : undefined;
      const steps = player && portalId ? distance(GAME_DATA, player.nodeId, portalId) : 0;
      this.app.toasts.show(`出口まで ${steps} マス。竪琴…ではなく、出口を目指そう。`, 'info', 3200);
      this.focusDestination(false);
      return;
    }
    const cityId = state.destination;
    if (this.citySheet) return;
    this.citySheetCityId = cityId;
    this.citySheetBuyMode = false;
    this.citySheet = openCitySheet({
      modal: this.app.modal,
      cityId,
      state,
      buyMode: false,
      canAct: this.canActSeatNow(),
      onBuy: () => undefined,
      onEndBuy: () => undefined,
      onClose: () => {
        this.citySheet = null;
        this.citySheetCityId = null;
        this.citySheetBuyMode = false;
      },
    });
  }

  private onCityTap(cityId: string): void {
    if (performance.now() < this.suppressMapTapUntil) return;
    const state = this.state;
    if (!state) return;
    if (!citiesById.has(cityId)) {
      this.app.toasts.show('この駅は開業準備中です', 'warn');
      return;
    }
    if (this.cityPick) {
      const nodeId = cityNodeId(cityId);
      if (this.cityPick.options.has(nodeId)) {
        this.clearCityPick();
        this.sendAction({ t: 'card_target', target: nodeId });
      } else {
        this.app.toasts.show(`その都市は対象に選べません。光っている都市を${tapWord()}してください。`, 'warn', 2600);
      }
      return;
    }
    if (state.phase.t === 'choose_dest' && this.interactiveNow()) {
      // Let the map's move-picker handle the tap; opening the sheet here would fight it.
      return;
    }
    if (state.phase.t === 'buy' && state.phase.cityId === cityId) return;
    if (this.citySheet) return;
    this.citySheetCityId = cityId;
    this.citySheetBuyMode = false;
    this.citySheet = openCitySheet({
      modal: this.app.modal,
      cityId,
      state,
      buyMode: false,
      canAct: this.canActSeatNow(),
      onBuy: () => undefined,
      onEndBuy: () => undefined,
      onClose: () => {
        this.citySheet = null;
        this.citySheetCityId = null;
        this.citySheetBuyMode = false;
      },
    });
  }

  private openSeatMenu(seat: number): void {
    const state = this.state;
    const playerId = this.playerIdOfSeat(seat);
    const player = playerId !== null ? state?.players[playerId] : undefined;
    const lobbySeat = this.lobby?.seats[seat];
    openPlayerMenu({
      modal: this.app.modal,
      toasts: this.app.toasts,
      session: this.session,
      seat,
      name: displayPlayerName(player) || lobbySeat?.name || `席 ${seat + 1}`,
      characterId: player?.characterId ?? lobbySeat?.characterId ?? null,
      color: player ? playerColor(player) : '#9fb3d9',
      canReport: this.session.mode === 'online' && seat !== this.mySeat && !!player && !player.isCpu,
      flagged: this.flaggedSeats.has(seat) || lobbySeat?.flagged === true,
      flags: { ...this.muteOf(seat) },
      onMute: (flags) => {
        this.muteCache.set(seat, flags);
        writeMute(this.session.roomId, seat, flags);
        this.chat.refresh();
        if (this.state) this.renderRanking(this.state, actorOf(this.state));
      },
    });
  }

  private openRoster(): void {
    const state = this.state;
    if (!state) return;
    const rows = this.playerViews(state);
    openPlayerRoster({
      modal: this.app.modal,
      title: 'プレイヤー',
      rows,
      onMenu: (playerId) => {
        const seat = this.seatOfPlayer(playerId);
        if (seat !== null) this.openSeatMenu(seat);
      },
    });
  }

  private openMenu(): void {
    const state = this.state;
    const body = h('div', { class: 'game-menu' });
    let handle: ModalHandle | null = null;
    const item = (icon: string, label: string, desc: string, action: () => void, danger = false): HTMLElement =>
      h(
        'button',
        {
          class: `game-menu-item ${danger ? 'is-danger' : ''}`.trim(),
          attrs: { type: 'button' },
          on: {
            click: () => {
              handle?.close();
              action();
            },
          },
        },
        h('span', { class: 'game-menu-icon' }, uiIcon(icon, icon)),
        h(
          'span',
          { class: 'game-menu-label' },
          label,
          desc ? h('span', { class: 'game-menu-desc', text: desc }) : null,
        ),
        h('span', { class: 'game-menu-arrow', text: '▶', attrs: { 'aria-hidden': 'true' } }),
      );
    body.append(
      h('p', {
        class: 'game-menu-room',
        // ローカル対戦にルーム ID は無い。空欄や「undefined」を出さない。
        text:
          this.session.mode === 'local'
            ? 'モード: ローカル'
            : `モード: オンライン ・ ルーム ${this.session.roomId}`,
      }),
      item('property', '持ち物', '所有している物件の一覧と収益見込み', () => this.openOwned()),
      item('chartUp', '資産推移', '総資産と現金・物件の内訳（キーボード 7）', () => this.openAssetChart()),
      item('chart', '情報', '業種倍率・目的地・経済ニュース・行動ログ', () => this.openInfo()),
      item('scroll', 'ログ', '何が起きたかを手番ごとに（絞り込み付き）', () => this.openInfo(true)),
      item('flag', 'マスの種類', '全 8 種類のアイコンと効果・異世界倍率', () => this.openCityLegend()),
      item('gear', '設定', '音量・演出速度・チャット表示・ミュート', () => this.app.openSettings()),
      // Native append() would print a null child as text, so the optional item is spread in.
      ...(fullscreenSupported()
        ? [
            item(
              isFullscreen() ? 'shrink' : 'expand',
              isFullscreen() ? '全画面をやめる' : '全画面表示',
              'アドレスバーを隠して画面いっぱいに表示（PC は F キー）',
              () => void toggleFullscreen(),
            ),
          ]
        : []),
      item('help', '遊び方', 'ルール・マスの種類・キーボード操作', () => this.app.openHelp()),
      item('trophy', 'クレジット', 'キャラクターと素材の出典', () => this.app.openCredits()),
      item('menu', this.session.mode === 'online' ? '退出してタイトルへ' : 'タイトルへ', '', () => this.confirmLeave(), true),
    );
    if (this.session.mode === 'local' && !this.session.scenario) {
      body.append(item('treasure', 'セーブ', '手動スロットに保存（自動セーブは別）', () => this.app.openSavePicker(this.session)));
    }
    if (
      state &&
      isUnlimitedYears(state.config.years) &&
      state.phase.t !== 'game_over' &&
      this.canEndGame()
    ) {
      body.append(
        item(
          'trophy',
          'ゲームを終える',
          '無制限ゲームの決着（最終年にする / 今すぐ結果発表）',
          () => this.openEndGameMenu(),
          true,
        ),
      );
    }
    if (state?.phase.t === 'game_over') {
      body.append(item('trophy', '結果画面を表示', '最終順位と決算サマリー', () => this.showResult(state)));
    }
    handle = this.app.modal.open(body, { title: '☰ メニュー', subtitle: '持ち物・資産推移・情報・マスの種類・設定' });
  }

  /** 無制限ゲームを終えられるのは、オンラインではホスト、ローカルではどの人間でもよい。 */
  private canEndGame(): boolean {
    if (this.session.mode === 'local') return true;
    const lobby = this.lobby ?? this.session.lobby();
    const seat = this.mySeat;
    return seat !== null && lobby?.seats[seat]?.isHost === true;
  }

  /** 「ゲームを終える」サブメニュー。無限ゲームの終わり方は engine の end_game だけが決める。 */
  private openEndGameMenu(): void {
    const state = this.state;
    if (!state || !isUnlimitedYears(state.config.years) || state.phase.t === 'game_over') return;
    let handle: ModalHandle | null = null;
    const finalYear = plannedFinalYear(state);
    const alreadyFinal = finalYear !== null && state.year >= finalYear;
    const target = endGameFinalYear(state);
    const body = h(
      'div',
      { class: 'modal-copy confirm-dialog' },
      h('p', {
        text: alreadyFinal
          ? 'すでに最終年です。結果はこの年度の決算後に出ます。'
          : `いま決着をつける方法を選んでください。「最終年にする」は第 ${target} 年を最終年にし、目的地ボーナス×2 と最終年イベントを効かせてから、その年度の決算で結果を出します。「今すぐ結果発表」はいまの総資産で順位を確定します。`,
      }),
      h(
        'div',
        { class: 'confirm-actions' },
        h('button', {
          class: 'btn btn-gold',
          text: alreadyFinal ? '最終年を確認する' : `最終年にする（第 ${target} 年）`,
          attrs: { type: 'button', disabled: alreadyFinal },
          on: {
            click: () => {
              handle?.close();
              this.sendEndGame('final_year');
            },
          },
        }),
        h('button', {
          class: 'btn btn-red',
          text: '今すぐ結果発表',
          attrs: { type: 'button' },
          on: {
            click: () => {
              handle?.close();
              this.confirmEndNow();
            },
          },
        }),
        h('button', {
          class: 'btn btn-ghost',
          text: 'やめる',
          attrs: { type: 'button' },
          on: { click: () => handle?.close() },
        }),
      ),
    );
    handle = this.app.modal.open(body, { title: 'ゲームを終える', subtitle: '無制限ゲームの決着' });
  }

  private confirmEndNow(): void {
    let handle: ModalHandle | null = null;
    const body = h(
      'div',
      { class: 'modal-copy confirm-dialog' },
      h('p', {
        text: 'いまの総資産で順位を確定し、結果画面を出します。この操作は取り消せません。',
      }),
      h(
        'div',
        { class: 'confirm-actions' },
        h('button', {
          class: 'btn btn-ghost',
          text: 'やめる',
          attrs: { type: 'button' },
          on: { click: () => handle?.close() },
        }),
        h('button', {
          class: 'btn btn-red',
          text: '結果発表する',
          attrs: { type: 'button' },
          on: {
            click: () => {
              handle?.close();
              this.sendEndGame('now');
            },
          },
        }),
      ),
    );
    handle = this.app.modal.open(body, { title: '今すぐ結果発表' });
  }

  /**
   * テーブル操作（end_game）は手番を持たないホストも送れる。他の update を適用中に送ると
   * seq が古いので、演出が落ち着いてから送る。
   */
  private sendEndGame(mode: 'final_year' | 'now'): void {
    const state = this.state;
    if (!state || state.phase.t === 'game_over' || this.actionPending) return;
    if (this.seq !== this.latestSeq || this.fxBusy) {
      this.app.toasts.show('演出が終わってから、もう一度「ゲームを終える」を押してください。', 'info', 3200);
      return;
    }
    this.actionPending = true;
    this.armPendingTimer();
    this.updateHud();
    this.session.send({ t: 'action', seq: this.seq, action: { t: 'end_game', mode } });
  }

  private confirmLeave(fromBrowserBack = false): void {
    const isOnline = this.session.mode === 'online';
    const isScenario = this.session.scenario !== undefined;
    let handle: ModalHandle | null = null;
    const copy = fromBrowserBack
      ? isOnline
        ? 'ブラウザの戻るで対局を退出します。あなたの席は CPU が引き継ぎ、いまの部屋から抜けます。よろしいですか？'
        : isScenario
          ? 'ブラウザの戻るで特別号を退出します。この号は途中保存がありません。最初からやり直しになります。よろしいですか？'
          : 'ブラウザの戻るでタイトルへ戻ります。対局は自動セーブ済みなので、「つづきから」で再開できます。'
      : isOnline
        ? '退出すると、あなたの席は CPU が引き継ぎます。よろしいですか？'
        : isScenario
          ? 'タイトルへ戻ります。特別号は途中保存がありません。この挑戦は最初からやり直しになります。'
          : 'タイトルへ戻ります。ローカル対戦はこの端末に保存され、「つづきから」で再開できます。';
    const body = h(
      'div',
      { class: 'modal-copy confirm-dialog' },
      h('p', { text: copy }),
      h(
        'div',
        { class: 'confirm-actions' },
        h('button', {
          class: 'btn btn-ghost',
          text: fromBrowserBack ? '戻らない' : 'つづける',
          attrs: { type: 'button' },
          on: { click: () => handle?.close() },
        }),
        h('button', {
          class: 'btn btn-red',
          text: isOnline ? '退出する' : isScenario ? '挑戦をやめる' : 'タイトルへ',
          attrs: { type: 'button' },
          on: {
            click: () => {
              handle?.close();
              this.app.goTitle();
            },
          },
        }),
      ),
    );
    handle = this.app.modal.open(body, {
      title: fromBrowserBack
        ? '戻りますか？'
        : isOnline
          ? '退出しますか？'
          : isScenario
            ? '挑戦をやめますか？'
            : 'タイトルへ戻りますか？',
    });
  }

  private openEventPanel(eventId: string, state: PublicState): void {
    const event = eventsById.get(eventId);
    if (!event) return;
    // The stage shows this update's state, which is not adopted yet while the intro plays.
    this.eventStageState = state;
    // A new stage must never inherit the previous event's stamp (resync / fast skips).
    this.eventResultCue?.close();
    this.eventResultCue = null;
    const currentPlayer = state.players.find((player) => player.id === state.current);
    const playerName = displayPlayerName(currentPlayer);
    // ステージの上にカットインを残さない（エランドは HUD のチップに残る）。
    this.errandCutin?.close();
    // ステージが画面を占有している間は、トースト・バナーを重ねない（閉じたら流す）。
    this.app.toasts.hold();
    if (this.gameBanner.classList.contains('is-visible')) {
      const visible = this.gameBanner.textContent;
      if (visible) this.deferredGameBanner = visible;
      this.hideGameBanner();
    }
    this.eventPanel.show(event, state, playerName);
    // 見出しは「ステージが開いた瞬間」にメッセージ窓へ出す。絵や声の到着を待たないので、
    // 開幕から 1 秒以内に必ず文字がある（最初の say が来たら skipLine で置き換わる）。
    this.transientMsgPending = true;
    void this.msgWindow
      .show({
        speaker: 'narrator',
        name: 'ナレーター',
        text: event.title,
        color: '#ffd23f',
        speed: 1,
      })
      .then(() => {
        this.transientMsgPending = false;
      });
    requestAnimationFrame(() => this.updateMapSafeArea());
    this.eventPanel.setState(state, this.eventChoiceReady(state), {
      fxPlaying: this.fxBusy,
      isMine: this.isActorMine(state),
      earlyChoice: this.session.mode !== 'online',
    });
    this.activeEventBgm = bgmForEvent(event);
    this.setBgm(this.activeEventBgm);
    this.recordNews(eventId, state);
  }

  private showResult(state: PublicState): void {
    if (this.resultScreen) return;
    this.timer.set({ deadline: null, totalSeconds: 0, isMine: false });
    // F03: a result stamp must not float over the result screen.
    this.eventResultCue?.close();
    this.eventResultCue = null;
    // F11: the coronation curtain must be down by the time the result screen is read.
    this.coronationCue?.close();
    this.coronationCue = null;
    this.eventPanel.hide();
    this.syncEventComm();
    requestAnimationFrame(() => this.updateMapSafeArea());
    this.citySheet?.close();
    this.citySheet = null;
    this.citySheetCityId = null;
    this.destPreviewNodeId = null;
    this.shopPreview?.close();
    this.shopPreview = null;
    this.transient?.handle.close();
    this.transient = null;
    this.yearEnd?.close();
    this.yearEnd = null;
    this.shop?.close();
    this.shop = null;
    this.app.modal.closeAll();
    // エンディング会話が何らかの理由で残っていても、結果ボードの下に潜らせない。
    this.endingTalkStage?.destroy();
    this.endingTalkStage = null;
    this.resultScreen = new ResultScreen({
      state,
      mode: this.session.mode,
      editorial: this.app.editorial.resultAddendum(this.session, state),
      onEditorial: () => this.app.showEditorial(),
      onTitle: () => this.app.goTitle(),
      onRematch: () => this.app.rematch(),
      rematchLabel: this.session.scenario ? '同じ特別号を再挑戦' : undefined,
      log: this.chronicle.snapshot(),
      localSeats: this.myPlayerIds(),
      modal: this.app.modal,
    });
    this.app.toasts.el.replaceChildren();
    // The result must live inside the app root so the modal host (z-index 90) can open above it.
    this.app.root.append(this.resultScreen.el);
    this.setBgm('result');
    this.skipHint.hidden = true;
  }

  /**
   * 決算パーティー（エンディング会話）を 1 回だけ再生する。結果ボードが作られる前、
   * game_over の演出列の途中で await される。オンラインでは各クライアントが自分の state から
   * 同じ台本を組んでローカル再生する（ack もホスト待ちもしない）。
   *
   * 戻り値は会話が閉幕の台詞まで進んだときだけ true。スキップ・不成立・画面破棄では false を
   * 返し、呼び出し側は戴冠式を出さない（報告145 M1: 会話より前に優勝者を公表しない）。
   */
  private async playEndingTalk(state: PublicState, control?: PlaybackControl): Promise<boolean> {
    if (this.endingTalkStage) return false;
    // ゲームオーバーの演出がスキップ済みなら、会話も戴冠式も出さずに結果ボードへ。
    if (control?.skipped || state.phase.t !== 'game_over') return false;
    this.msgWindow.clear();
    const lines = buildEndingTalk(GAME_DATA, state);
    if (lines.length === 0) return false;
    this.endingTalkPlayed = true;
    const stage = new EndingTalkStage({
      state,
      lines,
      isVoiceMuted: (playerId) => {
        const seat = this.seatOfPlayer(playerId);
        return seat !== null && this.muteOf(seat).voice;
      },
    });
    this.endingTalkStage = stage;
    document.body.append(stage.el);
    // 会話は読者のタップ（次の行）で進むので、fx の watchdog には数えない。
    const offSkip = control?.onSkip(() => stage.skip());
    control?.setManualWait(true);
    let completed = false;
    try {
      await stage.play();
      completed = !stage.wasSkipped;
    } finally {
      control?.setManualWait(false);
      offSkip?.();
      if (this.endingTalkStage === stage) this.endingTalkStage = null;
      stage.destroy();
    }
    return completed && !control?.skipped && !this.destroyed;
  }

  // ---------------------------------------------------------------- outcome on the map

  /**
   * 固有技・イベント選択の結果を、状態が採用されたあとに盤面で見せる。
   * 何が起きたかは `summarizeOutcome` が前後の公開状態と fx から作り、ここでは
   * カメラ・金額の浮き文字・都市の波紋・短い紙の帯に振り分けるだけ。
   */
  private async showOutcome(
    update: FxUpdate,
    before: PublicState | null,
    control: PlaybackControl,
  ): Promise<void> {
    const after = this.state;
    if (this.destroyed || !after || control.skipped) return;
    const skillIndex = update.fx.findIndex(
      (item): item is Extract<Fx, { t: 'skill' }> => item.t === 'skill',
    );
    const closeIndex = update.fx.findIndex((item) => item.t === 'event_close');
    if (skillIndex < 0 && closeIndex < 0) return;

    let source: OutcomeSource;
    let scoped: Fx[];
    if (skillIndex >= 0) {
      const skill = update.fx[skillIndex] as Extract<Fx, { t: 'skill' }>;
      // 技の直後の台詞・効果だけ。手番送りや決算は同じ update に入らないが、念のため
      // 種別フィルタは summarizeOutcome 側で行う。
      scoped = update.fx.slice(skillIndex + 1);
      source = { kind: 'skill', title: skill.name, actorId: skill.playerId };
    } else {
      // イベントの選択結果は event_close より前（選択の say・返答・効果）。
      // 台詞と event_open は結果ではないので落とす。
      scoped = update.fx
        .slice(0, closeIndex)
        .filter((item) => item.t !== 'event_open');
      const eventId = before?.activeEventId ?? this.lastOpenedEventId;
      const event = eventId ? eventsById.get(eventId) : undefined;
      const actorId = update.by ?? after.current;
      source = { kind: 'event', title: event?.title ?? this.lastOpenedEventTitle ?? 'イベント', actorId };
    }

    // 結果の帯と盤面を隠さないよう、読み終わった台詞の窓はここで片付ける
    // （playSay が声/タップを待ってから次の fx に進むので、内容は失われない）。
    this.msgWindow.clear();
    this.transientMsgPending = false;
    this.outcomeShowing = true;
    this.hideRecenterUi();
    const compact = skillIndex >= 0 && this.lastSkillCompact;
    if (skillIndex >= 0) this.lastSkillCompact = false;
    const summary = summarizeOutcome(before, after, scoped, source, {
      myPlayerIds: this.myPlayerIds(),
    });
    const holdMs = outcomeHoldMs(this.playbackTempo(), compact, control.speed, control.backlog);
    // 同じ更新の後半で出た「〇〇のターン！」「首位交代！」と重ねない。
    // 次の帯が出た瞬間に閉じるのは showGameBanner / showTurnBanner 側でも行う。
    this.hideGameBanner();
    this.hideTurnBanner();
    this.leaderCue?.close();
    this.leaderCue = null;
    control.setManualWait(true);
    try {
      await this.outcomeShow.show(summary, after, {
        holdMs,
        reducedMotion: motionReduced(),
        control,
        map: this.map,
      });
    } finally {
      control.setManualWait(false);
      // 結果を見せたあとは、自分の番なら自分のコマへ戻す（次のサイコロ・移動が画面外で
      // 起きないように）。CPU の手番は次の turn fx が follow する。
      if (
        !this.destroyed &&
        after.phase.t !== 'game_over' &&
        this.myPlayerIds().includes(after.current)
      ) {
        this.recenterOnPlayer(after.current, { ms: 360 });
      }
      this.outcomeShowing = false;
      this.syncRecenterUi();
    }
  }

  // ---------------------------------------------------------------- fx playback

  private async handleFx(fx: Fx, pending: PublicState, control: PlaybackControl): Promise<void> {
    // The message window outlives its own fx: it stays up for its bounded read time while
    // the next step (dice, movement, popups) plays, so lines do not blink out instantly.
    switch (fx.t) {
      case 'turn': {
        this.manualView = false;
        this.handoffShownForPlayer = null;
        this.showPreviousTurnDigest(fx.playerId);
        this.syncTurnPresentation(fx.playerId, pending);
        this.map?.follow(fx.playerId);
        const mine = this.myPlayerIds().includes(fx.playerId);
        // F24: a seat-coloured pool of light under the token, tracking it while the camera
        // follows. The local seat is stronger and gets one stamp thunk; 控えめ has none.
        this.fx.play({ kind: 'turnSpotlight', playerId: fx.playerId, isLocal: mine }, control);
        if (mine) {
          // 自分の番が来たら、演出で動いたカメラを自分のコマへ確実に戻す。
          this.recenterOnPlayer(fx.playerId, { ms: 460 }, actorOf(pending));
        }
        let handoff = false;
        if (this.session.mode === 'local' && this.myPlayerIds().length > 1 && this.myPlayerIds().includes(fx.playerId)) {
          if (this.lastHumanTurn !== null && this.lastHumanTurn !== fx.playerId) {
            handoff = true;
          }
          this.lastHumanTurn = fx.playerId;
        }
        if (handoff) {
          this.handoffShownForPlayer = fx.playerId;
          await this.awaitHandoff(fx.playerId, pending, control);
        } else {
          this.showTurnBanner(fx.playerId, pending);
          await control.wait(FX_MS.turn);
        }
        return;
      }
      case 'dice': {
        Audio.sfx('dice_roll');
        // Cancel() from a resync resolves this show; `bound` also covers a lost rAF and skip.
        const ms = FX_MS.dice / control.speed;
        if (fx.values.length > 1) {
          const vehicle = vehicleForDice(fx.values.length);
          this.showGameBanner(`${vehicle.emoji} ${vehicle.label}で出発！`);
        }
        let cancelled = false;
        control.onSkip(() => {
          cancelled = true;
          this.dice.skip();
        });
        await control.bound(this.dice.show(fx.values, ms), FX_MS.dice + 6000);
        if (!cancelled && !control.skipped && !this.destroyed) Audio.sfx('dice_land');
        return;
      }
      case 'move': {
        Audio.sfx('step');
        // F18: the rail departure horn, 派手 only, at most once per three rounds.
        if ((fx.dice ?? 1) >= 2 && trainHornDue(pending.round, this.lastTrainHornRound, currentFxProfile({ speed: control.speed }).intensity)) {
          this.lastTrainHornRound = pending.round;
          Audio.sfx('train_horn');
        }
        control.onSkip(() => this.map?.cancelAnimations(true));
        const move = this.map?.animateMove(fx.playerId, fx.path, FX_MS.moveStep / control.speed, { dice: fx.dice ?? 1 });
        this.startStepsCounter();
        // `animateMove` resolves from the render loop, which stalls when a frame is dropped or
        // the tab is hidden; the bound keeps one lost frame from wedging the whole turn.
        await control.bound(move, FX_MS.moveStep * Math.max(1, fx.path.length) + 1500);
        this.stopStepsCounter();
        // F17 + F20: the square the token stopped on pops its own colour, the feet puff dust.
        // `pending` is the post-update state, so its nodeId is where the move ended.
        const arrived = pending.players[fx.playerId]?.nodeId;
        const landed = arrived ? nodesById.get(arrived) : undefined;
        if (arrived && landed && !this.destroyed) {
          this.fx.play(
            {
              kind: 'landing',
              nodeId: arrived,
              squareKind: landed.kind,
              playerId: fx.playerId,
              vehicle: (fx.dice ?? 1) >= 2 ? 'train' : 'walk',
            },
            control,
          );
        }
        return;
      }
      case 'warp': {
        const via = fx.via ?? 'event';
        // F18: the vehicle's own recording (tornado / rocket / plane / portal), not one generic
        // `event` for all six.
        Audio.sfx(warpSfx(via));
        if (via === 'tornado') {
          this.showGameBanner('🌪️ オズの竜巻に飛ばされた！');
          this.map?.shake(0.7);
        } else if (via === 'realm') {
          this.showGameBanner('🌀 異世界へ…');
        } else if (via === 'rocket') {
          this.showGameBanner('🚀 ロケットで宇宙へ！');
          this.map?.shake(0.6);
        } else if (via === 'plane') {
          this.showGameBanner('✈️ 飛行機でひとっ飛び！');
        } else if (via === 'carpet') {
          this.showGameBanner('🧞 魔法のじゅうたんで移動！');
        }
        control.onSkip(() => this.map?.cancelAnimations(true));
        await control.bound(this.map?.warp(fx.playerId, fx.nodeId, via, control.speed), FX_MS.warp + 1200);
        return;
      }
      case 'cash': {
        const player = pending.players[fx.playerId];
        // F04/F05: threshold and reason gating live in fxMoney; the cue never waits on the queue.
        const beat = player ? cashCue(fx, player.cash) : null;
        if (beat) this.fx.play(beat, control);
        // The `goal` fx already floats the same 「+N億」 over the destination node; repeating
        // it from the cash bookkeeping looked like the bonus was paid twice (Sol playtest
        // fx-025 / fx-081). The goal popup keeps the number.
        if (player && fx.reason !== '目的地ボーナス') {
          this.floatText(player.nodeId, formatDelta(fx.delta), fx.delta >= 0 ? '#8affb0' : '#ff8a8a');
        }
        Audio.sfx(fx.delta >= 0 ? 'coin_gain' : 'coin_loss');
        this.showCoinFlow(fx.playerId, fx.delta);
        if (fx.delta > 0) {
          this.portraitMood('joy', fx.playerId);
          this.portraitMotion('jump');
          this.map?.celebrate(fx.playerId, 'buy');
        } else if (fx.delta < 0) {
          this.portraitMood('sad', fx.playerId);
          this.portraitMotion('shake');
          // F05 asked for 0.35 + severity; the generic 0.25 would overwrite it.
          if (!beat) this.map?.shake(0.25);
        }
        await control.wait(FX_MS.cash);
        return;
      }
      case 'buy': {
        const monopoly = fx.monopoly;
        const compactMonopoly = control.compact === 'monopoly';
        if (compactMonopoly) {
          // 年の 2 回目以降の CPU 独占。収益 2 倍になるのは人間の競争相手だが、
          // 見物人にカメラも紙吹雪も要らない。バナー 1 枚 + 短い待ちだけ。
          Audio.sfx('monopoly');
          this.showGameBanner(`${this.playerName(fx.playerId)} が都市を独占！ 収益 2 倍`);
          await control.wait(compactDramaMs('monopoly', effectiveTempoLevel()));
          return;
        }
        Audio.sfx('buy');
        // F01: the purchase stamp lands on the sheet row (or the city, for a CPU buy).
        this.fx.play(
          { kind: 'purchase', playerId: fx.playerId, propertyId: fx.propertyId, monopoly: fx.monopoly },
          control,
        );
        this.portraitMood('joy', fx.playerId);
        this.portraitMotion('jump');
        this.map?.setMood(fx.playerId, 'joy', 6000);
        this.map?.celebrate(fx.playerId, monopoly ? 'monopoly' : 'buy');
        // F19: a CPU purchase pans the board to the city (pan only, never a zoom). A human buy
        // has the city sheet covering the map, so the move would be invisible.
        const panCity = propertiesById.get(fx.propertyId)?.city;
        if (panCity && this.playerRealm === 'world' && !this.myPlayerIds().includes(fx.playerId)) {
          this.panToNode(cityNodeId(panCity.id), 350, 420, control.speed);
        }
        if (monopoly) {
          Audio.sfx('monopoly');
          this.showGameBanner(`${this.playerName(fx.playerId)} が都市を独占！ 収益 2 倍`);
          this.confetti(14);
          // F02: the ribbon drops over the sheet's monopoly bar (or the map's top lane for a
          // CPU purchase) with the owner's joy portrait. Inside the purchase lines' wait.
          const boughtCity = propertiesById.get(fx.propertyId)?.city;
          if (boughtCity) {
            const owned = boughtCity.properties.filter((property) => pending.owner[property.id] === fx.playerId).length;
            this.fx.play(
              {
                kind: 'monopoly',
                playerId: fx.playerId,
                cityName: boughtCity.nameJa,
                characterId: pending.players[fx.playerId]?.characterId ?? '',
                propertyCount: owned,
              },
              control,
            );
          }
        }
        await control.wait(FX_MS.buy);
        return;
      }
      case 'sell': {
        Audio.sfx('coin_loss');
        this.portraitMood('sad', fx.playerId);
        this.portraitMotion('shake');
        this.map?.setMood(fx.playerId, 'sad', 6000);
        this.map?.shake(0.3);
        await control.wait(FX_MS.sell);
        return;
      }
      case 'card_get': {
        const card = GAME_DATA.cards.find((c) => c.id === fx.cardId);
        Audio.sfx('card_get');
        if (card) {
          prefetchCardArt(card.id);
          this.showCardFlash(card, 'draw');
        }
        this.app.toasts.show(`🃏 カード獲得: ${card?.name ?? fx.cardId}`, 'good');
        await control.wait(FX_MS.card_get);
        return;
      }
      case 'card_use': {
        const card = GAME_DATA.cards.find((c) => c.id === fx.cardId);
        Audio.sfx('card_use');
        if (card) this.showCardFlash(card, 'use');
        // Report 156 §5: one fixed narrator line per confirmed card_use, started with F13.
        // Never awaited (the 480 ms budget does not grow); takeover/underdog are voiced by the
        // engine after the outcome, so `cardNarrationFor` returns null for them.
        const cardVoice = cardNarrationFor(fx.cardId);
        if (cardVoice && !control.skipped && control.speed < 4) {
          const voiceSeat = this.seatOfPlayer(fx.playerId);
          const voiceMuted = voiceSeat !== null && this.muteOf(voiceSeat).voice;
          if (!voiceMuted) void Audio.playVoice('narrator', cardVoice, { rate: control.speed });
        }
        const departure = cardDepartureText(fx.cardId);
        this.showGameBanner(`🃏 ${departure ?? `${card?.name ?? fx.cardId} 発動！`}`);
        this.fx.play(
          {
            kind: 'cardUse',
            cardId: fx.cardId,
            cardKind: card?.kind ?? 'special',
            name: card?.name ?? fx.cardId,
            playerId: fx.playerId,
            playerName: this.playerName(fx.playerId),
          },
          control,
        );
        await control.wait(FX_MS.card_use);
        return;
      }
      case 'skill': {
        const character = charsById.get(fx.characterId);
        const target = fx.targetId !== undefined ? pending.players[fx.targetId] : undefined;
        const targetCharacter = target ? charsById.get(target.characterId) : undefined;
        const compact = control.compact === 'skill';
        this.lastSkillCompact = compact;
        // CPU だけの技（人間の金・物件・取り立て・休みに触れない小さい技）は短い帯だけ。
        // 予算は fxPacing が決めたもの（ホストの予算と同じ）を使い、声は待たない。
        if (compact) {
          Audio.sfx('stamp');
          this.portraitMood('joy', fx.playerId);
          this.portraitMotion('jump');
          const budgetMs = compactDramaMs('skill', effectiveTempoLevel());
          if (character) {
            await this.skillCutin.play(
              fx,
              { character, compact: true, budgetMs },
              control,
            );
          } else {
            this.app.toasts.show(`✨ ${fx.name}`, 'info', 1600);
            await control.wait(budgetMs);
          }
          return;
        }
        Audio.sfx('goal_fanfare');
        this.portraitMood('joy', fx.playerId);
        this.portraitMotion('jump');
        this.map?.setMood(fx.playerId, 'joy', 6000);
        this.map?.celebrate(fx.playerId, 'goal');
        this.confetti(10);
        if (character) {
          await this.skillCutin.play(
            fx,
            {
              character,
              targetName: target ? `${target.name}（${targetCharacter?.nameJa ?? ''}）` : undefined,
              targetColor: targetCharacter?.color,
            },
            control,
          );
        } else {
          this.showGameBanner(`✨ ${fx.name}`);
          await control.wait(FX_MS.skill);
        }
        return;
      }
      case 'say': {
        await this.playSay(fx, pending, control);
        return;
      }
      case 'event_open': {
        this.updateStatusChip(pending, actorOf(pending));
        this.openEventPanel(fx.eventId, pending);
        // ステージが開いた瞬間に、このイベントの全台詞の音声を取りに行く。遅い回線で
        // 1 行目が「画像のまま」固まるのを防ぐ（再生は従来どおり声の終わりを待つ）。
        this.cpuChoiceHighlighted = false;
        this.eventChosenByHuman = false;
        const openedDef = eventsById.get(fx.eventId);
        this.eventHasChoices = (openedDef?.choices?.length ?? 0) > 0;
        this.lastOpenedEventId = fx.eventId;
        this.lastOpenedEventTitle = openedDef?.title ?? null;
        this.eventOpenedByCpu = pending.players[fx.playerId]?.isCpu === true;
        const openedEvent = eventsById.get(fx.eventId);
        if (openedEvent) this.prefetchEventVoices(openedEvent, pending, fx.playerId);
        // F07: the stage opens like a newspaper extra edition (page wipe + headline slam).
        // It lives inside the 600 ms `event_open` wait, before the first line starts.
        if (openedEvent) {
          this.fx.play({ kind: 'eventEntrance', eventKind: openedEvent.kind, title: openedEvent.title }, control);
        }
        // イベントは等速・声待ちで見せる（導入だけ 1.5 倍にすると、声と文字がずれて
        // 次の台詞に声を切られる）。結果の「タップで次へ」はイベントごとに 1 回だけ。
        this.eventResultTapped = false;
        // 開いた本人が CPU なら、ステージに「誰が考えているか」を出す。
        const drawer = pending.players[fx.playerId];
        this.eventPanel.setCpuActor(drawer?.isCpu === true ? drawer.name : null);
        // CPU のイベントは「自分が選ぶ番」ではないので、早送りの案内を出す（ローカル/ソロ）。
        this.skipHint.textContent =
          this.session.mode !== 'online' && pending.players[fx.playerId]?.isCpu === true
            ? `${tapWord()}で早送り ▶▶`
            : `${tapWord()}でスキップ ▶▶`;
        await control.wait(FX_MS.event_open);
        return;
      }
      case 'event_close': {
        // F03: the result stamp must never outlive its stage.
        this.eventResultCue?.close();
        this.eventResultCue = null;
        // 事実はイベント開始時にナレーターが読み上げ、字幕にも出る。閉じる前の
        // 「元ネタ」タップ待ちページは同じ内容の二度読みになるので置かない。
        this.eventPanel.hide();
        this.syncEventComm();
        this.activeEventBgm = null;
        this.updateBgm();
        await control.wait(FX_MS.event_close);
        return;
      }
      case 'goal': {
        const city = citiesById.get(fx.cityId);
        const compact = control.compact === 'goal';
        const place = city?.nameJa ?? fx.cityId;
        if (compact) {
          // 年の 2 回目以降の CPU ゴール。人間は見物人なので、カメラも紙吹雪も止めて
          // 短いバナー 1 枚で「誰がどこに一番乗りしたか」だけを伝える。
          // The banner sits below the status bar (the toast host covers it on a phone), so the
          // one line that matters stays readable everywhere.
          Audio.sfx('coin_gain');
          this.floatText(cityNodeId(fx.cityId), `+${formatOkuShort(fx.bonus)}`, '#ffd23f');
          this.showGameBanner(
            `🎯 ${this.playerName(fx.playerId)} が ${place} に一番乗り！ +${formatOku(fx.bonus)}`,
          );
          await control.wait(compactDramaMs('goal', effectiveTempoLevel()));
          return;
        }
        Audio.sfx('goal_fanfare');
        this.portraitMood('joy', fx.playerId);
        this.portraitMotion('jump');
        this.map?.celebrate(fx.playerId, 'goal');
        this.map?.setMood(fx.playerId, 'joy', 6000);
        this.confetti(22);
        const goalNode = cityNodeId(fx.cityId);
        // F08 waves 2-3 + the prize placard live inside FX_MS.goal. F19 pans only (a zoom would
        // re-bucket the terrain tiles); 標準 / 控えめ keep the camera where it is.
        this.fx.play(
          { kind: 'goal', playerId: fx.playerId, cityName: place, bonus: fx.bonus, nodeId: goalNode },
          control,
        );
        this.panToNode(goalNode, 600, 1300, control.speed);
        this.floatText(goalNode, `+${formatOkuShort(fx.bonus)}`, '#ffd23f');
        this.app.toasts.show(`🎯 ${this.playerName(fx.playerId)} が ${place} に一番乗り！ +${formatOku(fx.bonus)}`, 'good', 3400);
        await control.wait(FX_MS.goal);
        return;
      }
      case 'destination': {
        await this.showDestinationRoulette(fx.cityId, control);
        return;
      }
      case 'errand': {
        const city = citiesById.get(fx.cityId);
        const requester = charsById.get(fx.requester);
        const cityName = city?.nameJa ?? fx.cityId;
        Audio.sfx('event');
        this.panAndReturn(cityNodeId(fx.cityId), 0.85, 500, 1600, control.speed);
        this.errandCutin?.close();
        const seat = actorOf(pending) ?? pending.players.length - 1;
        const player = pending.players[seat];
        const nodeId = cityNodeId(fx.cityId);
        const steps = player ? distance(GAME_DATA, player.nodeId, nodeId) : Number.NaN;
        if (requester) {
          control.onSkip(() => {
            this.errandCutin?.close();
            Audio.stopVoice('skip');
          });
          // イベントステージの上にはカットインを重ねない。ステージが閉じてから出す。
          const showCutin = (): void => {
            this.errandCutin = showErrandCutin({
              host: this.el,
              requester,
              title: fx.title,
              cityName,
              steps: Number.isFinite(steps) ? steps : null,
              bonus: fx.bonus,
              narration: errandNarration(fx.requester),
              durationMs: Math.max(320, Math.round(FX_MS.errand / control.speed)),
            });
          };
          if (this.eventPanel.isOpen) this.pendingErrandCutin = showCutin;
          else showCutin();
        } else {
          this.showGameBanner(`📜 ${fx.title}`);
          // カットインが無いときだけ、トーストでも依頼を伝える（スマホで文字が重なるのを避ける）。
          this.app.toasts.show(`📜 寄り道の依頼：${cityName}`, 'info', 2600);
        }
        await control.wait(FX_MS.errand);
        return;
      }
      case 'errand_done': {
        const city = citiesById.get(fx.cityId);
        const cityName = city?.nameJa ?? fx.cityId;
        Audio.sfx('goal_fanfare');
        this.portraitMood('joy', fx.playerId);
        this.portraitMotion('jump');
        this.map?.celebrate(fx.playerId, 'goal');
        this.map?.setMood(fx.playerId, 'joy', 6000);
        this.panAndReturn(cityNodeId(fx.cityId), 1.1, 550, 1300, control.speed);
        this.floatText(cityNodeId(fx.cityId), `+${formatOkuShort(fx.bonus)}`, '#7ff0d4');
        this.showCoinFlow(fx.playerId, fx.bonus);
        this.confetti(20);
        this.app.toasts.show(
          `📜 ${this.playerName(fx.playerId)} が ${cityName} の依頼を達成！ +${formatOku(fx.bonus)}`,
          'good',
          3600,
        );
        // 固定のナレーション。音声は事前生成済み（gen-voice の narration グループ）。
        this.transientMsgPending = true;
        const errandVoice = Audio.playVoice('narrator', NARRATION.errandDone, {
          rate: control.speed,
        });
        void this.msgWindow.show({
          speaker: 'narrator',
          name: 'ナレーター',
          text: NARRATION.errandDone,
          color: '#ffd23f',
          speed: control.speed,
          voiceDone: errandVoice,
        }).then(() => { this.transientMsgPending = false; });
        await control.wait(FX_MS.errand_done);
        return;
      }
      case 'piper': {
        Audio.sfx('piper');
        const piperSpeaker = `npc:piper${Math.min(3, Math.max(1, fx.level))}`;
        const piperName = PIPER_FORMS[Math.min(3, Math.max(1, fx.level)) - 1].nameJa;
        if (control.compact === 'piper_mischief') {
          // 年の 2 回目以降の CPU への取り立て。人間の被害ではないので、
          // 窓を出さずログと短いバナーだけ。金額は cash 側の float で見える。
          this.showGameBanner(`🎺 ${piperName}：${fx.message}`);
          await control.wait(compactDramaMs('piper_mischief', effectiveTempoLevel()));
          return;
        }
        if (fx.holder !== null) {
          this.portraitMood('sad', fx.holder);
          this.portraitMotion('shake');
          this.map?.setMood(fx.holder, 'sad', 7000);
          this.map?.shake(0.45);
          // F10: grey fog and red eyes over the board (not over the message window).
          // Routine CPU mischief (compact) stays a banner only.
          const fogLevel: 1 | 2 | 3 = fx.level >= 3 ? 3 : fx.level <= 1 ? 1 : 2;
          this.fx.play({ kind: 'piperFog', level: fogLevel, holderId: fx.holder }, control);
          // F19: the camera pans to the victim's token (pan only; 標準 / 控えめ keep still).
          const piperNode = pending.players[fx.holder]?.nodeId;
          if (piperNode && this.playerRealm === 'world') this.panToNode(piperNode, 420, 480, control.speed);
        }
        this.transientMsgPending = true;
        // 字幕は名前入りの `fx.message` のまま、声は名前を含まない固定ナレーションで読む
        // （事前生成済みの narrator 声。報告97 / EventVoice）。
        const piperNarration = piperMessageNarration(fx.message);
        const piperVoice = Audio.playVoice('narrator', piperNarration, { rate: control.speed });
        // 舞台絵（報告168）: 憑依・押し付けに 1 枚添える。ルーレット・災害・善行は別の絵を持つ。
        if (fx.scene && fx.holder !== null) {
          this.piperShow.showScene(
            fx.scene === 'handover' ? piperHandoverScene() : piperFormScene(fx.level),
            fx.scene === 'handover' ? '取り立て屋の押し付け' : piperName,
          );
        }
        void this.msgWindow.show({
          speaker: piperSpeaker,
          name: piperName,
          text: fx.message,
          sprite: speakerSprite(piperSpeaker),
          color: '#ff8a8a',
          speed: control.speed,
          voiceDone: piperVoice,
        }).then(() => { this.transientMsgPending = false; });
        await control.wait(FX_MS.piper);
        this.piperShow.hideScene();
        return;
      }
      case 'piper_roulette': {
        if (control.compact === 'piper_roulette') {
          // 姿が変わらないルーレットの 2 回目以降。回しても結果は同じなので回さない。
          // 憑き先だけは伝える（誰のところに居座っているかはお金に効く）。
          Audio.sfx('roulette_tick');
          this.showGameBanner(
            `🎺 取り立て屋は ${PIPER_FORMS[fx.to - 1].nameJa} のまま（${this.playerName(fx.holder)}）`,
          );
          await control.wait(compactDramaMs('piper_roulette', effectiveTempoLevel()));
          return;
        }
        Audio.sfx(fx.to > fx.from ? 'roulette_stop' : 'roulette_tick');
        if (fx.to === 3) {
          this.map?.shake(0.6);
          this.portraitMood('sad', fx.holder);
        }
        await this.piperShow.playRoulette(fx, control);
        return;
      }
      case 'piper_disaster': {
        Audio.sfx('bad');
        this.map?.shake(1.1);
        this.portraitMood('sad', fx.holder);
        this.portraitMotion('shake');
        this.map?.setMood(fx.holder, 'sad', 7000);
        this.portraitMood('sad', fx.holder);
        const victim = pending.players[fx.holder];
        const victimCharacter = victim ? charsById.get(victim.characterId) : undefined;
        await this.piperShow.playDisaster(
          fx,
          {
            name: victim ? displayPlayerName(victim) : this.playerName(fx.holder),
            sprite: victimCharacter ? characterSprite(victimCharacter) : undefined,
          },
          control,
        );
        return;
      }
      case 'piper_gift': {
        Audio.sfx('coin_gain');
        this.map?.celebrate(fx.holder, 'buy');
        this.map?.setMood(fx.holder, 'joy', 6000);
        this.portraitMood('joy', fx.holder);
        this.portraitMotion('jump');
        await this.piperShow.playGift(fx, control);
        return;
      }
      case 'industry': {
        Audio.sfx('event');
        this.showGameBanner(`${fx.label}: 収益 ×${fx.mult.toFixed(2)}`);
        await control.wait(FX_MS.industry);
        return;
      }
      case 'city_mod': {
        const city = citiesById.get(fx.cityId);
        const name = city?.nameJa ?? fx.cityId;
        const up = fx.kind === 'bubble' || fx.kind === 'boom';
        const icon = up ? (fx.kind === 'bubble' ? '📈' : '✨') : fx.kind === 'blockade' ? '🚧' : '💥';
        Audio.sfx(up ? 'event' : 'bad');
        this.showGameBanner(`${icon} ${name}に${fx.label}（${up ? '▲' : '▼'}×${fx.mult.toFixed(2)}・${fx.years}年）`);
        this.panAndReturn(cityNodeId(fx.cityId), 1.35, 620, 1700, control.speed);
        this.map?.cityModBurst(fx.cityId);
        this.floatText(
          cityNodeId(fx.cityId),
          `×${fx.mult.toFixed(2)}`,
          up ? '#ffd23f' : '#ff8a8a',
        );
        if (!up) this.map?.shake(0.35);
        await control.wait(FX_MS.city_mod);
        return;
      }
      case 'skip': {
        Audio.sfx('bad');
        this.app.toasts.show(`${this.playerName(fx.playerId)} は 1 回休み`, 'warn');
        this.map?.bubble(fx.playerId, '1回休み…', 3000);
        await control.wait(FX_MS.skip);
        return;
      }
      case 'month': {
        this.app.toasts.el.replaceChildren();
        const length = pending.config.years;
        this.yearChip.textContent =
          length > 0
            ? `${fx.year}年目 ${fx.month}月`
            : `${fx.year}年目 / ${plannedFinalYear(pending) !== null && fx.year >= (plannedFinalYear(pending) ?? 0) ? '最終年' : '無制限'} ${fx.month}月`;
        this.showMonthFlip(fx.year, fx.month);
        // F22: the season's double-rule frame and seal open around the flipping card.
        this.fx.play({ kind: 'monthPulse', month: fx.month }, control);
        await control.wait(FX_MS.month);
        return;
      }
      case 'year_end': {
        Audio.sfx('year_end');
        this.setBgm('yearend');
        await control.wait(FX_MS.year_end);
        return;
      }
      case 'game_over': {
        this.setBgm('result');
        // 報告145 M1: 優勝者の顔・名前・王冠・勝敗SEは会話の `winner` 行まで出さない。
        // 開幕は順位に依存しない「決算発表」の幕だけ（SE も紙のスタンプで、勝敗の音ではない）。
        // イベントの舞台が残っているとバナーが遅延するので、結果ボードと同じ後片付けを先に行う。
        this.eventPanel.hide();
        this.syncEventComm();
        this.showGameBanner(GAME_OVER_OPENING.banner);
        Audio.sfx(GAME_OVER_OPENING.sfx);
        await control.wait(FX_MS.game_over);
        this.hideGameBanner();
        // 決算パーティー（報告書 136）: 下位から優勝者までを会話で発表する。会話中はタップ待ち
        // なので watchdog を止める。結果ボードは、この演出列の state が採用された後に作られる。
        const talkCompleted = await this.playEndingTalk(pending, control);
        // F11 戴冠式は会話の締め。会話が優勝者を公表し終えた後だけ、勝敗SEごと出す。
        // スキップ・不成立なら結果ボードへ直行する（会話も戴冠式も出さない）。
        const plan = coronationAfterTalk(talkCompleted, fx.ranking, this.myPlayerIds());
        if (plan) {
          this.coronationCue?.close();
          const step = startCoronation({
            play: (cue, clock) => this.fx.play(cue, clock),
            cue: plan.cue,
            clock: control,
          });
          this.coronationCue = step.handle;
          Audio.sfx(plan.sfx);
          control.onSkip(() => step.close());
          await step.done;
        }
        this.coronationCue?.close();
        this.coronationCue = null;
        return;
      }
      case 'final_year': {
        Audio.sfx('goal_fanfare');
        this.finalYearBanner?.close();
        // The banner is full-screen: it must close with the fx budget, not on its own 3.2s clock,
        // and a tap / a queued update must be able to dismiss it (backlog compression).
        const banner = showFinalYearBanner({
          host: document.body,
          title: isFinalStretch(pending) ? '最終盤' : '最終年',
          year: fx.year,
          rules: fx.rules,
          narration: finalYearNarration(pending),
          durationMs: Math.max(650, Math.round(FINAL_YEAR_BANNER_MS / control.speed)),
          rate: control.speed,
          intensity: currentFxProfile({ speed: control.speed }).intensity,
        });
        this.finalYearBanner = banner;
        control.onSkip(() => banner.close());
        this.app.toasts.show('🔥 最終年！目的地ボーナス×2', 'good', 4200);
        await control.wait(FX_MS.final_year);
        banner.close();
        return;
      }
      case 'buyout': {
        if (control.compact === 'buyout') {
          // CPU 同士の買収: 人間の街シート・カメラ・紙吹雪は動かさず、トースト 1 枚で済ませる。
          const ref = propertiesById.get(fx.propertyId);
          Audio.sfx('buy');
          this.app.toasts.show(
            `🤝 ${this.playerName(fx.playerId)} が ${this.playerName(fx.fromId)} から ${ref?.property.name ?? fx.propertyId} を ${formatOku(fx.amount)} で買収`,
            'info',
            2800,
          );
          await control.wait(compactDramaMs('buyout', effectiveTempoLevel()));
          return;
        }
        // 買収の掛け合いを見せるため、いったん街のシートを閉じる（演出後に最新状態で開き直る）。
        this.closeCitySheet();
        const ref = propertiesById.get(fx.propertyId);
        Audio.sfx('buy');
        Audio.sfx('coin_loss');
        this.portraitMood('joy', fx.playerId);
        this.portraitMood('sad', fx.fromId);
        this.portraitMotion('shake');
        this.map?.setMood(fx.playerId, 'joy', 6000);
        this.map?.setMood(fx.fromId, 'sad', 6000);
        this.map?.shake(fx.brokeMonopoly ? 0.7 : 0.4);
        // F09: the slash, both faces and the 買収 stamp, exactly over `FX_MS.buyout`.
        this.fx.play(
          {
            kind: 'buyout',
            buyerId: fx.playerId,
            sellerId: fx.fromId,
            propertyName: ref?.property.name ?? fx.propertyId,
            amount: fx.amount,
            brokeMonopoly: fx.brokeMonopoly,
          },
          control,
        );
        if (ref) {
          const nodeId = cityNodeId(ref.city.id);
          // F19: pan only. The old 1.05 zoom re-bucketed the terrain tiles for a daily beat.
          this.panToNode(nodeId, 500, 1300, control.speed);
          this.floatText(nodeId, `買収 ${formatOkuShort(fx.amount)}`, '#ffd23f');
        }
        this.showGameBanner(`🤝 ${this.playerName(fx.playerId)} が ${this.playerName(fx.fromId)} の物件を買収！`);
        this.app.toasts.show(
          `🤝 ${ref?.property.name ?? fx.propertyId} を ${formatOku(fx.amount)} で買収`,
          'good',
          3600,
        );
        if (fx.brokeMonopoly) {
          this.app.toasts.show('👑 都市独占が崩れた！', 'warn', 3800);
          this.confetti(12);
        }
        await control.wait(FX_MS.buyout);
        return;
      }
      case 'toast': {
        // The destination banner already announces this; a second floating toast covers it.
        if (fx.text.startsWith('新しい目的地は') && Date.now() - this.lastDestinationBannerAt < 6000) {
          await control.wait(FX_MS.toast);
          return;
        }
        this.app.toasts.show(fx.text, 'info', 3200);
        await control.wait(FX_MS.toast);
        return;
      }
      default:
        return;
    }
  }

  /** Upper bound for holding a line's text while its voice decodes (text/voice sync). */
  private static readonly VOICE_SYNC_HOLD_MS = 400;
  /** A clip that has not STARTED this long after its text appeared is dropped, not played later. */
  private static readonly VOICE_START_GATE_MS = 1500;

  /** Prefetches the first few spoken lines of an incoming update (small, bounded window). */
  private prefetchSayVoices(fx: readonly Fx[], state: PublicState): void {
    let budget = 3;
    for (const item of fx) {
      if (item.t !== 'say') continue;
      if (budget-- <= 0) return;
      const seat = this.speakerSeat(item.speaker, item.playerId, state);
      const charId = seat !== null ? state.players[seat]?.characterId ?? null : null;
      const key = item.speaker === 'self' ? voiceKeyOf('self', charId ?? undefined) : voiceKeyOf(item.speaker);
      Audio.prefetchVoice(key, item.text);
    }
  }

  /** Prefetches every voiced line of an event so its first line does not wait on the network. */
  private prefetchEventVoices(event: GameEventDef, state: PublicState, actor: number): void {
    const seatChar = state.players[actor]?.characterId ?? null;
    const add = (speaker: SpeakerRef, text: string): void => {
      if (!text) return;
      const key = speaker === 'self' ? voiceKeyOf('self', seatChar ?? undefined) : voiceKeyOf(speaker);
      Audio.prefetchVoice(key, text);
    };
    for (const line of event.lines ?? []) add(line.speaker, line.text);
    for (const choice of event.choices ?? []) for (const line of choice.reply ?? []) add(line.speaker, line.text);
  }

  /**
   * Highlights the choice a CPU picked, once its reply line arrives (about 1 s before the result
   * text). The reply's first line is unique per choice, which is how the client knows the pick
   * without the host sending the index.
   */
  private highlightCpuChoiceFor(text: string): void {
    if (this.cpuChoiceHighlighted) return;
    const id = this.eventPanel.eventId;
    const event = id ? eventsById.get(id) : undefined;
    const choices = event?.choices ?? [];
    for (const [index, choice] of choices.entries()) {
      if ((choice.reply ?? []).some((line) => line.text === text)) {
        this.cpuChoiceHighlighted = true;
        this.eventPanel.highlightChoice(index);
        return;
      }
    }
  }

  private async playSay(
    fx: Extract<Fx, { t: 'say' }>,
    state: PublicState,
    control: PlaybackControl,
  ): Promise<void> {
    const speaker = fx.speaker;
    // 決算パーティーで全員の順位・優勝の台詞を出した後は、engine の win/lose 行を繰り返さない
    // （結果ボードの前にもう一度エンディングが流れるのを防ぐ）。
    if (this.endingTalkPlayed && (fx.lineKey === 'win' || fx.lineKey === 'lose')) return;
    const speakerSeat = this.speakerSeat(speaker, fx.playerId, state);
    const speakerCharId =
      speaker === 'self'
        ? state.players[speakerSeat ?? state.current]?.characterId ?? null
        : speaker.startsWith('char:')
          ? speaker.slice(5)
          : null;
    const displayName =
      speaker === 'self'
        ? displayPlayerName(state.players[speakerSeat ?? state.current])
        : speakerName(speaker);
    const label = speaker === 'self' ? `${displayName}` : speakerName(speaker);
    // Clear any lingering fire-and-forget banner line (destination/piper) so this spoken line
    // appears immediately instead of queueing behind it.
    if (this.transientMsgPending) {
      this.transientMsgPending = false;
      this.msgWindow.skipLine();
    }
    this.portraitMotion('talk');
    // F14: one mood drives both faces — the board portrait and the message window's sprite.
    const mood = speakerMoodForLineKey(fx.lineKey);
    if (mood) this.portraitMood(mood, speakerSeat ?? undefined);
    if (this.eventPanel.isOpen) this.highlightCpuChoiceFor(fx.text);

    const voiceKey: string =
      speaker === 'self'
        ? voiceKeyOf('self', speakerCharId ?? undefined)
        : voiceKeyOf(speaker);
    const speakerLobbySeat = speakerSeat !== null ? this.seatOfPlayer(speakerSeat) : null;
    const muted = speakerLobbySeat !== null && this.muteOf(speakerLobbySeat).voice;
    const speed = control.speed;
    const autoAdvance = uiSettings().autoAdvance;
    const level = this.playbackTempo();
    const update = control.update;
    // イベントの一幕（開幕・掛け合い・結果）は、コンパクト化も早送りもしない。物語そのものが
    // 内容なので、等速・読み切り・声の終わり待ちで見せる。
    const inEvent = isEventUpdate(update) || this.eventPanel.isOpen;
    // 4x/8x は演出の時間が無い。声を途中で切るのではなく、そもそも鳴らさない。
    const fastForward = speed >= 4;
    // CPU のルーチン台詞（turn/buy/blue/red/card）とコンパクト beat も、クリップがあるなら
    // 他と同じ有声行として最後まで読む（ユーザー要望「キャラの声が無いものも」・報告155 §7）。
    // テンポ設計（報告91）の無音扱いはここで解除した。声を出さないのは 4x/8x とミュートだけ。
    // 標準/じっくりは声を切らない: 音声側は直前の台詞が終わるまで待ってから鳴らす。
    // さくさくだけが 180 ms のフェードで受け渡す（読み時間で先へ進むテンポだから）。
    const handover = cutsVoice(level) ? 'fade' : 'wait';
    const speaks = !muted && !fastForward;
    // Voice playback rate is capped at 1.2x for intelligibility; at 4x/8x we do not start a line
    // at all (see `fastForward`).
    // テキストは自分の声が終わるまで残す（報告166の不変条件）。バックログ中でも声を飛ばして
    // 先へ進めない: 待ち時間を縮めるのは行間だけで、声とテキストは離さない。
    const waitForVoice = speaks && autoAdvance && !fastForward;
    // さくさくだけが声を切る: 11 文字/秒の読み時間で送り、クリップは次の台詞が 180 ms で
    // フェードアウトする。イベントの台詞はさくさくでも声を切らない。
    const clipVoice = !inEvent && cutsVoice(level) && autoAdvance && !fastForward && control.backlog === 0;
    const holdMs = clipVoice
      ? sayHoldMs(fx.text, { level, compact: control.compact !== null })
      : null;
    // Text and voice start together: if this line's clip is not decoded yet, hold the first page
    // briefly (bounded) instead of showing text over silence. A prefetched line resolves at once.
    if (speaks) {
      await raceWithTimeout(Audio.prepareVoice(voiceKey, fx.text).then(() => undefined), GameScreen.VOICE_SYNC_HOLD_MS);
    }
    let voiceStarted = false;
    let voiceSettled = !speaks;
    // This line's voice claim: the late-start gate can drop exactly this line if its clip has not
    // begun within `VOICE_START_GATE_MS` of the text appearing. The clip then never plays.
    const voiceClaim: object | null = speaks ? {} : null;
    let lateDropped = false;
    let startGateTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
    const clearStartGate = (): void => {
      if (startGateTimer === null) return;
      globalThis.clearTimeout(startGateTimer);
      startGateTimer = null;
    };
    // The clock starts when the line can actually speak: while its claim is queued behind a line
    // that is still speaking, the clip cannot start and its text is waiting for it (`voiceDone`),
    // so the timer re-arms when this claim reaches the head (see `onHead`).
    const armStartGate = (): void => {
      if (!voiceClaim) return;
      clearStartGate();
      startGateTimer = globalThis.setTimeout(() => {
        startGateTimer = null;
        if (voiceStarted || voiceSettled || lateDropped) return;
        if (Audio.claimIsQueued(voiceClaim)) return;
        lateDropped = true;
        // The clip is dropped for good; `playVoice` settles as soon as it sees the mark, so the
        // window falls back to the reading floor instead of waiting for a voice that never came.
        Audio.abandonVoice(voiceClaim);
      }, GameScreen.VOICE_START_GATE_MS);
    };
    const voicePromise = speaks
      ? Audio.playVoice(voiceKey, fx.text, {
          rate: speed,
          handover,
          ...(voiceClaim ? { claim: voiceClaim } : {}),
          onHead: armStartGate,
          onStart: () => {
            voiceStarted = true;
            clearStartGate();
          },
        }).finally(() => {
          voiceSettled = true;
          clearStartGate();
        })
      : Promise.resolve();
    // テキストが消えるのは声が終わった後だけ（報告166の不変条件）。遅れて届いた声がテキストの
    // 後に鳴ることはない: 声の開始/終了をそのまま待つ。ロード失敗（例外ではなく空）の行だけは
    // 声なしとして進み、後から鳴らさない（Audio 側がその行を failed に固定する）。
    const voiceGate: Promise<void> = voicePromise;
    // 標準: wait for this line's own voice, then advance `SAY_VOICE_TAIL_MS` later. The cap is
    // only a wedged-AudioContext safety net (never a normal tail); じっくり keeps its old budget.
    // イベントの台詞は前の台詞の声が終わるまで待たされることがあるので、その分だけ余裕を取る。
    const voiceCapMs = inEvent
      ? estimateSayVoiceMs(fx.text) + 15_000
      : isUnhurried(level)
        ? voiceBudgetMs(0, fx.text, voicePlaybackRate(speed)) + 3000
        : estimateSayVoiceMs(fx.text) + 4000;
    // 標準: 台詞のテキストは**自分の声が終わるまで**画面に残す（字幕が声より先に進まない）。
    // 上限は音声コンテキストが固まったときの最後の安全網で、発火したらその声も切る
    // （テキストだけ先に消えて声が残るのを防ぐ。ログの reason は 'other'）。
    const boundedVoice = holdMs === null && waitForVoice
      ? raceWithTimeout(voiceGate, voiceCapMs).then(() => {
          if (!voiceSettled && voiceStarted) Audio.stopVoice('other');
        })
      : undefined;
    const voiceDone = boundedVoice ?? voicePromise;
    // The event's outcome line (F03's stamp, and the only line that waits for a tap).
    const isResultSay = this.isEventResultSay(fx, update);
    // 人間が関わるイベントの結果は、自分で読んでから送る（ローカル/ソロ）。オンラインは
    // ターンタイマーがあるのでタップ待ちにしない。
    const manualResult =
      !this.eventResultTapped &&
      shouldTapWait({
        inEvent,
        isResult: isResultSay,
        autoAdvance,
        belowFastForward: !fastForward,
        local: this.session.mode !== 'online',
        chosenByHuman: this.eventChosenByHuman,
        hasChoices: this.eventHasChoices,
        openedByCpu: this.eventOpenedByCpu,
      });
    if (manualResult) this.eventResultTapped = true;
    // F03: the event's outcome beat gets its stamp on the art, at the same moment the result
    // line starts (never waiting for it, never covering the subtitles).
    if (isResultSay && inEvent) {
      const actor = actorOf(state) ?? 0;
      this.eventResultCue?.close();
      this.eventResultCue = this.fx.play(
        { kind: 'eventResult', actorId: actor, update, actorCash: state.players[actor]?.cash ?? 0 },
        control,
      );
    }
    const line = this.messageLineFor(speaker, label, fx.text, state, speakerSeat);
    const windowLine = {
      ...line,
      sprite: lineSpriteFor(speakerCharId, mood, line.sprite),
      speed,
      autoAdvance: autoAdvance && !manualResult,
      ...(holdMs !== null ? { holdMs } : {}),
      // 声が残っているのにテキストが自動で進む最後の経路（さくさくの読み時間・タップ待ちの
      // 安全網）では、その声も同じ瞬間に切る（さくさくは設定、それ以外は安全網=other）。
      ...(speaks
        ? { onHoldCut: () => Audio.stopVoice(holdMs !== null ? 'setting' : 'other') }
        : {}),
      // イベントの台詞は 1 ページごとに読み下限（標準 6 文字/秒）を持ち、最後のページは
      // 自分の声が終わってから 0.6 秒後に送る。
      ...(inEvent ? { readFloor: eventReadFloor(level), tailMs: eventVoiceTailMs(level) } : {}),
      ...(manualResult ? { manualTimeoutMs: EVENT_TAP_TIMEOUT_MS } : {}),
      // 標準/さくさく の小休止は 120 ms。じっくりは声のあと 420 ms 置いてから送る。
      // オンラインのじっくり（部屋のテンポ = 'room'）は従来どおり既定の 220/speed のまま。
      ...(speaks && !inEvent && holdMs === null && level !== 'room'
        ? { tailMs: isUnhurried(level) ? CALM_SAY_TAIL_MS : SAY_VOICE_TAIL_MS }
        : {}),
      // 声の行は、声が終わるまでテキストを消さない（報告166）。声のない行は従来の読み時間。
      ...(speaks ? { voiceDone, voiceStarted: () => voiceStarted } : {}),
    };
    const shown = this.msgWindow.show(windowLine);
    // 文字が出てから `VOICE_START_GATE_MS` 以内に声が始まらなければ、その行の声は捨てる。
    // 遅れて鳴ることはなく、テキストは読み下限で進む（報告166の逆不変条件）。前の声の終了待ち
    // でキューに並んでいる間は数えず、先頭に来た時点で測り直す（`onHead`）。
    armStartGate();
    // F14: the window's face follows the line's mood; the name plate hops once per line.
    if (mood) bounceSpeakerPlate(this.msgWindow.el);
    control.onSkip(() => {
      Audio.stopVoice('skip');
      this.msgWindow.skipLine();
    });
    if (!autoAdvance || manualResult) control.setManualWait(true);
    try {
      // Auto-advance is timer-driven and speed-scaled, so a bound is safe; manual advance
      // intentionally waits for the reader and pauses the watchdog instead.
      if (!autoAdvance) {
        await shown;
      } else if (manualResult) {
        // タップ待ちの安全網だけは等速: 演出の早送り設定で読み時間を削らない。
        await raceWithTimeout(shown, EVENT_TAP_TIMEOUT_MS + 1000);
      } else if (inEvent) {
        // イベントは声と読み下限が主役。速度で割らない実時間の上限だけを置く。
        await raceWithTimeout(shown, eventSayBudgetMs(fx.text, level) + 2000);
      } else {
        // `holdMs` (さくさく) applies to the last page; the typewriter reveal still precedes it.
        // 標準 waits for the voice, so its bound is the same estimate plus a safety margin.
        const budget = holdMs !== null
          ? holdMs + 600
          : isUnhurried(level)
            ? voiceBudgetMs(0, fx.text, voicePlaybackRate(speed)) + 2500
            : estimateSayVoiceMs(fx.text) + 4000;
        await control.bound(shown, budget);
      }
    } finally {
      if (startGateTimer !== null) {
        globalThis.clearTimeout(startGateTimer);
        startGateTimer = null;
      }
      if (!autoAdvance || manualResult) control.setManualWait(false);
    }
  }

  /**
   * True when this say is the last spoken line before `event_close` — the event's result beat.
   * Only that line waits for a tap; the choice-made line and the replies before it play on their
   * voice like the intro (the tap gate must stay on the outcome, not on the selection echo).
   */
  private isEventResultSay(fx: Fx, update: readonly Fx[] | undefined): boolean {
    if (!update) return false;
    let lastSay: Fx | null = null;
    for (const item of update) {
      if (item.t === 'event_close') break;
      if (item.t === 'say') lastSay = item;
    }
    return lastSay === fx;
  }

  /** Speaker portrait / name / accent for the single message window. */
  private messageLineFor(
    speaker: SpeakerRef,
    label: string,
    text: string,
    state: PublicState,
    speakerSeat: number | null,
  ): { speaker: string; name: string; text: string; sprite?: string; color?: string } {
    const seatCharacter =
      speaker === 'self'
        ? charsById.get(state.players[speakerSeat ?? state.current]?.characterId ?? '')
        : speaker.startsWith('char:')
          ? charsById.get(speaker.slice(5))
          : undefined;
    const sprite = seatCharacter ? characterSprite(seatCharacter) : speakerSprite(speaker);
    return {
      speaker,
      name: label,
      text,
      sprite,
      color: seatCharacter?.color ?? (speaker === 'narrator' ? '#ffd23f' : undefined),
    };
  }

  private speakerSeat(speaker: SpeakerRef, playerId: number | undefined, state: PublicState): number | null {
    if (speaker === 'self') return playerId ?? state.current;
    if (speaker.startsWith('char:')) {
      const characterId = speaker.slice(5);
      return state.players.find((player) => player.characterId === characterId)?.id ?? null;
    }
    return null;
  }

  private setPortraitFor(playerId: number, state: PublicState): void {
    if (this.portraitHost.dataset.seat !== String(playerId)) {
      this.portraitImage.classList.remove('is-mood');
    }
    this.renderPortrait(state, playerId);
  }

  // ---------------------------------------------------------------- emotes

  private enqueueEmote(event: EmoteEvent): void {
    if (this.muteOf(event.seat).emote) return;
    if (this.emoteQueue.length >= 2) this.emoteQueue.shift();
    this.emoteQueue.push(event);
    void this.pumpEmotes();
  }

  private async pumpEmotes(): Promise<void> {
    if (this.emotePlaying) return;
    this.emotePlaying = true;
    while (this.emoteQueue.length > 0) {
      const event = this.emoteQueue.shift();
      if (!event) break;
      await this.playEmote(event);
    }
    this.emotePlaying = false;
  }

  private async playEmote(event: EmoteEvent): Promise<void> {
    const state = this.state;
    if (!state) return;
    const def = emotesById.get(event.emoteId);
    const speakerPlayerId = this.playerIdOfSeat(event.seat);
    const targetPlayerId = event.target !== null ? this.playerIdOfSeat(event.target) : null;
    if (speakerPlayerId === null) return;
    const speaker = state.players[speakerPlayerId];
    const victim = targetPlayerId !== null ? state.players[targetPlayerId] : undefined;
    if (!def || !speaker) return;
    const speakerChar = speaker.characterId;
    const victimChar = victim?.characterId ?? null;
    const lines = resolveEmoteLines(def, speakerChar, victimChar);
    this.map?.bubble(speakerPlayerId, lines.speaker, 3000);
    Audio.sfx('emote_pop');
    // F18: a thrown emote lands with the whoosh it never played (throw 絵文字のみ)。
    const extraSfx = emoteSfx(def.anim);
    if (extraSfx) Audio.sfx(extraSfx);
    const anim = this.map?.playEmote(speakerPlayerId, def, targetPlayerId) ?? Promise.resolve();
    void playEmoteVoice(lines, (characterId) => {
      if (characterId === speakerChar) return this.muteOf(event.seat).voice;
      if (event.target !== null && characterId === victimChar) return this.muteOf(event.target).voice;
      return false;
    });
    if (targetPlayerId !== null && lines.hit) {
      const hitText = lines.hit;
      window.setTimeout(() => {
        this.map?.bubble(targetPlayerId, hitText, 2600);
        Audio.sfx('hit');
      }, 650);
    }
    await anim.catch(() => undefined);
  }

  // ---------------------------------------------------------------- chat bubbles & helpers

  private showRankBubble(playerId: number, text: string): void {
    if (!uiSettings().showChat) return;
    this.rankBubbles.set(playerId, { text, expires: Date.now() + 4000 });
    if (this.state) this.renderRanking(this.state, actorOf(this.state));
    window.setTimeout(() => {
      const entry = this.rankBubbles.get(playerId);
      if (entry && entry.expires <= Date.now()) {
        this.rankBubbles.delete(playerId);
        if (this.state) this.renderRanking(this.state, actorOf(this.state));
      }
    }, 4100);
  }

  private showGameBanner(text: string | Node): void {
    // 結果の帯が次の帯と重ならないよう、帯が出た瞬間に閉じる。
    this.outcomeShow.close();
    // 画面だけ数字をアラビア数字にそろえる（報告書 169）。声・キーには触らない。
    const shown = typeof text === 'string' ? displayNumerals(text) : text;
    // ステージ中は絵の上にバナーを重ねない（閉じたら最新の 1 枚を流す）。
    if (this.eventPanel.isOpen) {
      if (typeof shown === 'string') this.deferredGameBanner = shown;
      return;
    }
    this.gameBanner.replaceChildren(shown);
    this.gameBanner.hidden = false;
    this.gameBanner.classList.add('is-visible');
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => {
      this.gameBanner.hidden = true;
      this.gameBanner.classList.remove('is-visible');
    }, 4200);
  }

  private hideGameBanner(): void {
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = 0;
    this.gameBanner.hidden = true;
    this.gameBanner.classList.remove('is-visible');
  }

  private showTurnBanner(playerId: number, state: PublicState): void {
    this.outcomeShow.close();
    const player = state.players[playerId];
    const character = player ? charsById.get(player.characterId) : undefined;
    if (!player || !character) return;
    this.turnBannerAvatar.replaceChildren(
      h('img', { attrs: { src: characterSprite(character), alt: '', draggable: 'false' } }),
    );
    this.turnBannerName.textContent = player.isCpu ? character.nameJa : player.name;
    // CPU は名前の位置にキャラ名が出る。人間も手番のたびにキャラ名が分かるよう、
    // サブ行へ入れる（開始時ランダムで配られたキャラの告知を兼ねる）。
    this.turnBannerSub.textContent = player.isCpu ? 'のターン！' : `（${character.nameJa}）のターン！`;
    this.turnBanner.style.setProperty('--seat-color', seatColor(playerId));
    this.turnBanner.hidden = false;
    this.turnBanner.classList.remove('is-showing');
    void this.turnBanner.offsetWidth;
    this.turnBanner.classList.add('is-showing');
    window.clearTimeout(this.turnBannerTimer);
    this.turnBannerTimer = window.setTimeout(() => {
      this.turnBanner.hidden = true;
      this.turnBanner.classList.remove('is-showing');
    }, 1300);
  }

  private hideTurnBanner(): void {
    window.clearTimeout(this.turnBannerTimer);
    this.turnBanner.hidden = true;
    this.turnBanner.classList.remove('is-showing');
  }

  private startStepsCounter(): void {
    this.stopStepsCounter();
    this.stepsCounter.hidden = false;
    this.el.classList.add('is-moving');
    const render = (remaining: number): void => {
      this.stepsCounter.innerHTML = `<span class="steps-label">移動 あと</span><strong class="steps-value">${remaining}</strong><span class="steps-unit">マス</span>`;
    };
    render(this.map?.getMoveProgress()?.remaining ?? 0);
    const tick = (): void => {
      const progress = this.map?.getMoveProgress();
      if (!progress) {
        this.stepsTimer = 0;
        return;
      }
      render(progress.remaining);
      this.stepsTimer = requestAnimationFrame(tick);
    };
    this.stepsTimer = requestAnimationFrame(tick);
  }

  private stopStepsCounter(): void {
    if (this.stepsTimer) cancelAnimationFrame(this.stepsTimer);
    this.stepsTimer = 0;
    this.stepsCounter.hidden = true;
    this.el.classList.remove('is-moving');
  }

  private resolveHandoff(): void {
    window.clearTimeout(this.handoffTimer);
    this.handoffTimer = 0;
    this.handoffBackdrop.hidden = true;
    const resolve = this.handoffResolve;
    this.handoffResolve = null;
    resolve?.();
  }

  private async awaitHandoff(
    playerId: number,
    state: PublicState,
    control: PlaybackControl,
  ): Promise<void> {
    const player = state.players[playerId];
    const character = player ? charsById.get(player.characterId) : undefined;
    if (!player || !character) return;
    const name = displayPlayerName(player);
    this.handoffName.textContent = `${name} さんの番です`;
    this.handoffStartBtn.textContent = `▶ ${name} の番をはじめる`;
    this.handoffAvatar.replaceChildren(
      h('img', { attrs: { src: characterSprite(character), alt: '', draggable: 'false' } }),
    );
    this.handoffBackdrop.hidden = false;
    requestAnimationFrame(() => this.handoffStartBtn.focus({ preventScroll: true }));

    const { promise, resolve } = Promise.withResolvers<void>();
    this.handoffResolve = resolve;
    control.setManualWait(true);
    try {
      await promise;
    } finally {
      this.handoffBackdrop.hidden = true;
      if (this.handoffResolve === resolve) this.handoffResolve = null;
      control.setManualWait(false);
    }
  }

  private recordNews(eventId: string, state: PublicState): void {
    const last = this.newsLog[this.newsLog.length - 1];
    if (last && last.eventId === eventId && last.year === state.year && last.month === state.month) return;
    this.newsLog.push({ eventId, year: state.year, month: state.month });
    while (this.newsLog.length > 30) this.newsLog.shift();
  }

  private playerViews(state: PublicState): PlayerView[] {
    const order = [...state.players].sort((a, b) => {
      const diff = netWorth(GAME_DATA, state, b.id) - netWorth(GAME_DATA, state, a.id);
      return diff !== 0 ? diff : a.id - b.id;
    });
    const actor = actorOf(state);
    return order.map((player, index) => {
      const character = charsById.get(player.characterId);
      const lobbySeat = this.lobby?.seats[this.seatOfPlayer(player.id) ?? -1];
      const cash = player.cash;
      return {
        seat: player.id,
        name: displayPlayerName(player),
        characterId: player.characterId,
        color: character?.color ?? playerColor(player),
        cash,
        income: annualIncome(GAME_DATA, state, player.id),
        net: netWorth(GAME_DATA, state, player.id),
        rank: index + 1,
        isCurrent: player.id === actor,
        isCpu: player.isCpu,
        flagged: this.flaggedSeats.has(this.seatOfPlayer(player.id) ?? -1),
        connected: lobbySeat?.kind === 'human' ? lobbySeat.connected : null,
        autoplay: lobbySeat?.autoplay ?? false,
        piperLevel: state.piper.holder === player.id ? state.piper.level : null,
        cashText: formatOku(cash),
        incomeText: `${formatOkuShort(Math.round(annualIncome(GAME_DATA, state, player.id)))}`,
        netText: formatOku(netWorth(GAME_DATA, state, player.id)),
        negativeCash: cash < 0,
      };
    });
  }

  private chatSeatInfo(seat: number) {
    const playerId = this.playerIdOfSeat(seat);
    const player = playerId !== null ? this.state?.players[playerId] : undefined;
    const lobbySeat = this.lobby?.seats[seat];
    const character = player ? charsById.get(player.characterId) : lobbySeat?.characterId ? charsById.get(lobbySeat.characterId) : undefined;
    return {
      name: displayPlayerName(player) || lobbySeat?.name || `席 ${seat + 1}`,
      characterId: player?.characterId ?? lobbySeat?.characterId ?? null,
      color: character?.color ?? '#9fb3d9',
    };
  }

  private playerInfo(playerId: number) {
    const player = this.state?.players[playerId];
    const seat = this.seatOfPlayer(playerId);
    const lobbySeat = seat !== null ? this.lobby?.seats[seat] : undefined;
    const character = player ? charsById.get(player.characterId) : lobbySeat?.characterId ? charsById.get(lobbySeat.characterId) : undefined;
    return {
      name: displayPlayerName(player) || lobbySeat?.name || `プレイヤー${playerId + 1}`,
      characterId: player?.characterId ?? lobbySeat?.characterId ?? null,
      color: character?.color ?? '#9fb3d9',
    };
  }

  private playerName(playerId: number): string {
    const player = this.state?.players[playerId];
    return displayPlayerName(player) || `プレイヤー${playerId + 1}`;
  }

  private actorLabel(playerId: number): string {
    const player = this.state?.players[playerId];
    if (!player) return `プレイヤー${playerId + 1}`;
    return `${displayPlayerName(player)}${player.isCpu ? '（CPU）' : ''}`;
  }

  private myPlayerIds(): number[] {
    return myPlayerIds(this.session);
  }

  private playerIdOfSeat(seat: number): number | null {
    return seatToPlayer(this.session, seat);
  }

  private seatOfPlayer(playerId: number): number | null {
    return playerToSeat(this.session, playerId);
  }

  private privateSeat(): number | null {
    const state = this.state;
    const mine = this.myPlayerIds();
    if (!state) return mine[0] ?? null;
    if (this.session.mode === 'online') {
      const myId = mine[0] ?? null;
      return myId !== null && state.players[myId] ? myId : actorOf(state);
    }
    const actor = actorOf(state);
    if (actor !== null && mine.includes(actor)) return actor;
    return mine[0] ?? actor;
  }

  private displaySeat(): number | null {
    const state = this.state;
    const mine = this.myPlayerIds();
    if (!state) return mine[0] ?? null;
    if (this.session.mode === 'online') {
      const myId = mine[0] ?? null;
      return myId !== null && state.players[myId] ? myId : actorOf(state);
    }
    return actorOf(state) ?? mine[0] ?? null;
  }

  private emotePlayer(): number | null {
    const state = this.state;
    const mine = this.myPlayerIds();
    if (!state) return mine[0] ?? null;
    if (this.session.mode === 'online') return mine[0] ?? null;
    const actor = actorOf(state);
    if (actor !== null && mine.includes(actor)) return actor;
    return mine[0] ?? null;
  }

  private muteOf(seat: number): MuteFlags {
    if (this.flaggedSeats.has(seat)) return { chat: true, emote: true, voice: true };
    const cached = this.muteCache.get(seat);
    if (cached) return cached;
    const flags = readMute(this.session.roomId, seat);
    this.muteCache.set(seat, flags);
    return flags;
  }

  private syncFlaggedSeats(): void {
    const seats = this.lobby?.seats;
    if (!seats) return;
    this.flaggedSeats = new Set(seats.filter((seat) => seat.flagged === true).map((seat) => seat.index));
  }

  private renderConnections(): void {
    if (this.state) this.renderRanking(this.state, actorOf(this.state));
  }

  private updateBgm(): void {
    if (!this.state) return;
    if (this.resultScreen || this.state.phase.t === 'game_over') this.setBgm('result');
    else if (this.yearEnd) this.setBgm('yearend');
    else if (this.eventPanel.isOpen && this.activeEventBgm) this.setBgm(this.activeEventBgm);
    else if (this.viewRealm !== 'world') this.setBgm(REALMS[this.viewRealm].bgm as BgmName);
    else this.setBgm(boardTrack(this.state.year));
  }

  private setBgm(name: BgmName): void {
    if (this.currentBgm === name) return;
    this.currentBgm = name;
    Audio.bgm(name);
  }

  private renderConnection(connection: ConnectionState): void {
    if (connection === 'open') {
      this.connBanner.hidden = true;
      this.connAction.hidden = true;
      return;
    }
    this.connBanner.hidden = false;
    this.connBanner.dataset.state = connection;
    if (connection === 'reconnecting') {
      this.connText.textContent = '再接続しています…（操作は自動で復帰します）';
      this.connAction.hidden = true;
    } else if (connection === 'connecting') {
      this.connText.textContent = '接続しています…';
      this.connAction.hidden = true;
    } else {
      this.connText.textContent = '接続が切れました。席に戻るには再読み込みしてください。';
      this.connAction.hidden = false;
    }
  }

  // ---------------------------------------------------------------- input

  private bindClickToSkip(): void {
    this.el.addEventListener(
      'pointerdown',
      (event) => {
        if (!this.fxBusy) return;
        // R2: while the slip is up, only 次へ / Space / Enter advances. A tap anywhere else
        // (including the old click-to-skip area) must not release the held beat.
        if (this.stepGate.isOpen) return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        // The event card and choice sheet are for reading (scrolling the sources, opening 詳細):
        // only a tap on the dimmed backdrop around them skips the intro.
        if (target.closest('button, a, input, textarea, select, .modal-panel, .chat-panel, .emote-palette, .comm-fab, .msgwin, .handoff-backdrop, .event-card, .event-choice-area')) return;
        event.stopPropagation();
        this.suppressMapTapUntil = performance.now() + 300;
        if (this.eventPanel.isOpen) {
          this.skipEventIntro();
          return;
        }
        this.fxPlayer.skip();
      },
      true,
    );
  }

  private bindKeyboard(): void {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target;
      const inText = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (event.key === 'Escape') {
        if (this.app.modal.isOpen()) return;
        if (this.mapScreenOpen) {
          this.requestCloseMapScreen();
          event.preventDefault();
          return;
        }
        if (!this.squareInspectCard.hidden) {
          this.hideSquareInspect();
          event.preventDefault();
          return;
        }
        if (this.emotes.isOpen) {
          this.emotes.close();
          event.preventDefault();
          return;
        }
        if (this.chat.isOpen) {
          this.chat.close();
          event.preventDefault();
        }
        return;
      }
      if (inText) return;
      if (this.app.modal.isOpen()) return;
      if ((event.key === 'Home' || event.key === 'c' || event.key === 'C') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        if (this.mapScreenOpen) {
          this.requestCloseMapScreen();
          this.recenterOnOwnToken();
        } else {
          this.recenterOnOwn();
        }
        return;
      }
      // The world map screen owns its own interactions; game shortcuts stay off while browsing.
      if (this.mapScreenOpen) return;
      // 一歩ずつ: the slip is the only thing to advance. Space/Enter must not fall through to
      // the fx-skip shortcut underneath, or the player would skip the story instead of reading it.
      if (this.stepGate.isOpen && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        this.stepGate.advance();
        return;
      }
      if (this.handoffResolve && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        this.resolveHandoff();
        return;
      }
      if (this.msgWindow.isManualWaiting && (event.key === ' ' || event.key === 'Enter')) {
        if (this.msgWindow.handleKey(event)) return;
      }
      // 移動先パネル表示中は数字キー 1〜8 がチップ選択。コマンドバーの 2〜6 より優先し、
      // パネルのキー案内と主ボタンのヒントから読み取れるようにする（報告158 U-02）。
      const moveKeysActive =
        !this.eventPanel.isOpen &&
        this.state?.phase.t === 'choose_dest' &&
        !this.moveOptionsHost.hidden &&
        this.moveOptionsCache.length > 0;
      if (moveKeysActive && /^[1-8]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const chip = this.moveChipByNumber(Number(event.key));
        const nodeId = chip?.dataset.nodeId;
        if (nodeId) {
          this.selectMoveOption(nodeId);
          chip?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        return;
      }
      if (moveKeysActive && (event.key === 'v' || event.key === 'V') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        this.openSelectedCandidatePreview();
        return;
      }
      const active = document.activeElement;
      // チップにフォーカスが残っていても Space / Enter で確定できるようにする（早期 return の例外）。
      const onMoveChip = active instanceof HTMLElement && active.closest('.move-chip') !== null;
      if (active instanceof HTMLElement && !onMoveChip && active.closest('button, a, [role="button"], input, textarea, select, .modal-panel, .chat-panel, .emote-palette')) return;
      if (this.fxBusy && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        // Finish the window reveal / page first; the next press skips the cutscene.
        if (this.msgWindow.handleKey(event)) return;
        if (this.eventPanel.isOpen) {
          this.skipEventIntro();
          return;
        }
        this.fxPlayer.skip();
        return;
      }
      if (this.eventPanel.isOpen && /^[1-3]$/.test(event.key)) {
        const buttons = this.eventPanel.el.querySelectorAll<HTMLButtonElement>('.event-choice:not(:disabled)');
        const button = buttons[Number(event.key) - 1];
        if (button) {
          event.preventDefault();
          button.click();
        }
        return;
      }
      if (!this.eventPanel.isOpen && !this.fxBusy && !this.bottomBar.classList.contains('is-waiting-turn') && /^[1-7]$/.test(event.key)) {
        event.preventDefault();
        switch (event.key) {
          case '1':
            if (!this.primary.disabled) this.primary.click();
            break;
          case '2':
            this.openHand();
            break;
          case '3':
            this.openCatalog();
            break;
          case '4':
            this.openDestination();
            break;
          case '5':
            this.openMapScreen();
            break;
          case '6':
            this.openSkill();
            break;
          case '7':
            this.openAssetChart();
            break;
        }
        return;
      }
      if ((event.key === ' ' || event.key === 'Enter') && !this.primary.disabled) {
        event.preventDefault();
        this.primary.click();
      }
    };
    document.addEventListener('keydown', onKey);
    this.unsubscribeFns.push(() => document.removeEventListener('keydown', onKey));
  }
}

function boardTrack(year: number): BgmName {
  if (year <= 1) return 'board_a';
  if (year <= 3) return 'board_b';
  return 'board_c';
}


function portalNodeFor(realm: RealmId | 'world'): string | undefined {
  if (realm === 'world') return undefined;
  return GAME_DATA.board.nodes.find((node) => node.realm === realm && node.kind === 'portal')?.id;
}


function monthSeason(month: number): { icon: string; label: string } {
  if (month >= 4 && month <= 5) return { icon: '🌸', label: '春' };
  if (month >= 6 && month <= 8) return { icon: '🌻', label: '夏' };
  if (month >= 9 && month <= 11) return { icon: '🍁', label: '秋' };
  return { icon: '⛄', label: '冬' };
}
