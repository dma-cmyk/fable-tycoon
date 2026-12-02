// Browser-side Session that runs the authoritative RoomController in-process.
//
// CPU games and local hot-seat share the online code path: the UI still sends ClientMsg / receives
// ServerMsg, and the RoomController enforces turn ownership, seq, timers and communication limits.
// All human seats are owned by this client; actions are routed to the currently acting seat.

import type { PlayerSetup, PublicState } from '../core/types';
import { GAME_DATA } from '../data/index';
import type { ChatLine, ClientMsg, LobbyView, ServerMsg } from './protocol';
import { ALLOWED_YEARS, PROTOCOL_VERSION } from './protocol';
import { BOARD_VERSION } from './board-version';
import type { ConnectionState, Session } from './session-types';
import { scenarioById, type ScenarioDefinition } from '../scenario/definitions';
import { scenarioConfigOf } from '../scenario/engine';
import type { FxTempoLevel } from '../core/fxPacing';
import type { NetDebugSnapshot } from './debug';
import { CPU_MOVE_DELAY_MS, RoomController } from './room';
import type { RoomDeps, TimerHandle } from './room';
import type { LocalSnapshot, SaveMode } from './saveStore';
import {
  LEGACY_SAVE_KEY,
  makeGameId,
  migrateLegacySave,
  newestSave,
  readSave,
  reportSaveIssue,
  saveById,
  writeAutoSave,
  writeManualSave,
} from './saveStore';

const LOCAL_ROOM_ID = 'LOCAL';

export interface LocalSetup {
  players: PlayerSetup[];
  years: number;
  seed?: number;
  /**
   * 今号の取材（CPU戦の任意のお題）。ブラウザ内の起動オプションであり、
   * ロビーの settings・GameConfig・セーブには入れない。
   */
  themeId?: string;
  /** 編集部の記録フック。記録できない場合も対局はそのまま進む。 */
  editorial?: LocalEditorialHook;
  /** Presentation and CPU pacing multiplier (1..16). Used by ?speed= automated playtests. */
  speed?: number;
  /** Live pacing getter (e.g. effectiveFxSpeed) so Settings changes apply to subsequent CPU actions. */
  getSpeed?: () => number;
  /** Live テンポ getter so CPU turns are budgeted exactly as this device plays them. */
  getTempoLevel?: () => FxTempoLevel;
}

/** 通常戦の登録に必要な、セッション側だけが知っている起動情報。 */
export interface LocalEditorialSessionInfo {
  gameId: string;
  createdAt: number;
  years: number;
  themeId?: string;
  /** 特別号ならIDと定義の版。通常戦績・熟練度には入れない。 */
  scenario?: { id: string; revision: number };
  players: PlayerSetup[];
  humanSeats: number[];
  seatToPlayer: (seat: number) => number | null;
  state: PublicState;
  /** true = セーブからの再開。再開は新しい通常戦として登録しない。 */
  resumed: boolean;
}

/**
 * 編集部（記録層）との唯一の接続点。呼び出しはすべて同期で、
 * 記録側の失敗・未完了を対局の処理が待つことはない。
 */
export interface LocalEditorialHook {
  session(info: LocalEditorialSessionInfo): void;
  adopted(msg: Extract<ServerMsg, { t: 'snapshot' | 'update' }>): void;
}

function clampSpeed(value: number | undefined): number {
  return Math.max(1, Math.min(16, Number(value) || 1));
}

function randomIntFromCrypto(n: number): number {
  if (n <= 0) return 0;
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0] % n;
}

/** Small deterministic PRNG so a seeded local game gets a reproducible room seed. */
function seededRandom(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return n <= 0 ? 0 : Math.floor(value * n);
  };
}

function localTimers(): Pick<RoomDeps, 'setTimer' | 'clearTimer'> {
  return {
    setTimer: (ms, fn) => setTimeout(fn, ms),
    // setTimeout returns number in browsers and a Timeout object in Node; clearTimeout accepts both.
    clearTimer: (handle: TimerHandle) => clearTimeout(handle as number),
  };
}

interface ParsedSave {
  roomId?: string;
  chat?: ChatLine[];
}

interface SaveIdentity {
  gameId: string;
  createdAt: number;
  mode: SaveMode;
  years: number;
}

let saveIssue: string | null = null;
/** Set when a save from the previous card-rule revision was upgraded on load (explicit notice). */
let saveNotice: string | null = null;

/** How a migrated save is announced. The source key decides which change is worth explaining. */
export const SAVE_MIGRATION_NOTICE = '以前の版の対局を引きつぎました。このまま続けられます。';
export const SAVE_CARD_MIGRATION_NOTICE =
  'カードルールが更新されたセーブを引きつぎました。以後は新しい23枚のルールで進みます。';
export function saveMigrationNotice(from: string): string {
  return from.includes('-c') ? SAVE_MIGRATION_NOTICE : SAVE_CARD_MIGRATION_NOTICE;
}

/** The legacy single-save key is still consulted so an un-migrated game stays reachable. */
function legacySavePresent(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(LEGACY_SAVE_KEY) !== null;
  } catch {
    return false;
  }
}

/** Narrow the persisted JSON just enough to rebuild the synthetic welcome; RoomController.restore validates the rest. */
function parseSave(raw: string): ParsedSave | null {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') return null;
  const roomId = 'roomId' in parsed && typeof parsed.roomId === 'string' ? parsed.roomId : undefined;
  let chat: ChatLine[] | undefined;
  if ('chat' in parsed && Array.isArray(parsed.chat)) {
    chat = parsed.chat.filter(
      (line): line is ChatLine =>
        !!line &&
        typeof line === 'object' &&
        'id' in line &&
        typeof line.id === 'number' &&
        'text' in line &&
        typeof line.text === 'string' &&
        'seat' in line &&
        typeof line.seat === 'number' &&
        'at' in line &&
        typeof line.at === 'number',
    );
  }
  return { roomId, chat };
}

export class LocalSession implements Session {
  readonly mode = 'local' as const;
  readonly roomId: string;
  /** 特別号の挑戦中だけ入る（定義IDと版）。通常の対局では undefined。 */
  readonly scenario?: { id: string; revision: number };

  private readonly controller: RoomController;
  private readonly connBySeat = new Map<number, string>();
  private readonly humanSeatList: number[];
  private readonly listeners = new Set<(msg: ServerMsg) => void>();
  private readonly connectionListeners = new Set<(state: ConnectionState) => void>();
  private state: ConnectionState = 'open';
  private disposed = false;
  private ready = false;
  /** Newest seq the local screen reported as fully presented (monotonic). */
  private playedSeq = -1;

  private lastWelcome: Extract<ServerMsg, { t: 'welcome' }> | null = null;
  private lastLobby: LobbyView | null = null;
  private lastSnapshot: Extract<ServerMsg, { t: 'snapshot' }> | null = null;
  private lastUpdate: Extract<ServerMsg, { t: 'update' }> | null = null;
  /** Editorial record hook; never awaited and never allowed to throw into the game. */
  private editorial: LocalEditorialHook | null = null;
  readonly gameId: string;
  private readonly saveCreatedAt: number;
  private readonly saveMode: SaveMode;
  private readonly saveYears: number;

  private constructor(
    controller: RoomController,
    humanSeats: number[],
    identity: SaveIdentity,
    scenario?: { id: string; revision: number },
  ) {
    this.controller = controller;
    this.roomId = controller.roomId;
    this.scenario = scenario;
    this.humanSeatList = [...humanSeats];
    this.gameId = identity.gameId;
    this.saveCreatedAt = identity.createdAt;
    this.saveMode = identity.mode;
    this.saveYears = identity.years;
    for (const seat of humanSeats) {
      const conn = controller.connectionIds().find((entry) => entry.seat === seat)?.connId;
      if (conn) this.connBySeat.set(seat, conn);
    }
    queueMicrotask(() => {
      if (this.disposed) return;
      this.ready = true;
      for (const listener of this.listeners) this.replay(listener);
    });
  }

  // ---------------------------------------------------------------- factories

  /** Installed by the factory only after a successful start / restore. */
  private setEditorial(hook: LocalEditorialHook | null): void {
    this.editorial = hook;
  }

  static create(setup: LocalSetup): LocalSession {
    return LocalSession.start(setup, null);
  }

  /** ローカル特別号だけの入口。プレイヤー・年数・開始条件は定義表から構築する。 */
  static createScenario(
    scenario: ScenarioDefinition,
    options: Pick<LocalSetup, 'editorial' | 'speed' | 'getSpeed' | 'getTempoLevel'> = {},
  ): LocalSession {
    return LocalSession.start(
      {
        players: scenarioConfigOf(scenario, GAME_DATA).players,
        years: scenario.years,
        seed: scenario.seed,
        ...options,
      },
      scenario,
    );
  }

  private static start(setup: LocalSetup, scenario: ScenarioDefinition | null): LocalSession {
    if (!Array.isArray(setup.players) || setup.players.length < 2 || setup.players.length > 4) {
      throw new Error('ローカル対戦は 2〜4 人で開始してください');
    }
    if (!setup.players.some((player) => !player.isCpu)) {
      throw new Error('人間のプレイヤーが 1 人以上必要です');
    }
    if (!ALLOWED_YEARS.includes(setup.years as (typeof ALLOWED_YEARS)[number])) {
      throw new Error('年数が不正です');
    }
    if (new Set(setup.players.map((player) => player.characterId)).size !== setup.players.length) {
      throw new Error('キャラクターが重複しています');
    }

    let sessionSink: ((msg: ServerMsg, connId: string | null) => void) | null = null;
    const readSpeed = (): number => clampSpeed(setup.getSpeed ? setup.getSpeed() : setup.speed);
    const deps: RoomDeps = {
      roomId: LOCAL_ROOM_ID,
      now: () => Date.now(),
      fxScale: () => 1 / readSpeed(),
      cpuDelayMs: () => Math.round(CPU_MOVE_DELAY_MS / readSpeed()),
      // A local room has one viewer: budget CPU-only drama exactly as this client plays it.
      tempoLevel: () => setup.getTempoLevel?.() ?? 'standard',
      // Local matches wait for human confirmation on year-end settlement even at 4x/8x fast-forward.
      yearEndAckMs: 0,
      // 無制限ゲームの「ゲームを終える」は、同じ端末のどの人間でも押せる。
      endGamePolicy: 'any-human',
      ...localTimers(),
      randomInt: setup.seed === undefined ? randomIntFromCrypto : seededRandom(setup.seed),
      data: GAME_DATA,
      ...(scenario
        ? {
            scenario: {
              seed: scenario.seed,
              setup: {
                startCityId: scenario.startCityId,
                startingCash: scenario.startingCash,
                startingCards: scenario.startingCards,
              },
            },
          }
        : {}),
      send: (connId, msg) => sessionSink?.(msg, connId),
      broadcast: (msg) => sessionSink?.(msg, null),
    };
    const controller = new RoomController(deps);

    const humanSeats: number[] = [];
    setup.players.forEach((player, index) => {
      if (!player.isCpu) humanSeats.push(index);
    });
    const session = new LocalSession(
      controller,
      humanSeats,
      {
        gameId: makeGameId(),
        createdAt: Date.now(),
        mode: humanSeats.length > 1 ? 'hotseat' : 'solo',
        years: setup.years,
      },
      scenario ? { id: scenario.id, revision: scenario.revision } : undefined,
    );
    sessionSink = (msg, connId) => {
      if (msg.t === 'welcome' && connId !== session.connBySeat.get(humanSeats[0] ?? 0)) return;
      session.onMessage(msg);
    };

    const hostSeat = humanSeats[0];
    const hostConn = `local-${hostSeat}`;

    // 1. Human seats claim themselves.
    for (const seat of humanSeats) {
      const connId = `local-${seat}`;
      session.connBySeat.set(seat, connId);
      controller.connect(connId);
      controller.message(connId, {
        t: 'hello',
        v: PROTOCOL_VERSION,
        roomId: LOCAL_ROOM_ID,
        name: setup.players[seat].name,
      });
      controller.message(connId, { t: 'take_seat', index: seat });
      controller.message(connId, {
        t: 'pick_character',
        characterId: setup.players[seat].characterId,
      });
    }

    // 2. CPU seats and their characters are configured by the host.
    setup.players.forEach((player, index) => {
      if (!player.isCpu) return;
      controller.message(hostConn, {
        t: 'set_seat',
        index,
        kind: 'cpu',
        cpuLevel: player.cpuLevel ?? 2,
      });
      controller.message(hostConn, {
        t: 'pick_character',
        characterId: player.characterId,
        seat: index,
      });
    });

    controller.message(hostConn, {
      t: 'settings',
      settings: { years: setup.years as (typeof ALLOWED_YEARS)[number], turnSeconds: 0, visibility: 'private' },
    });
    controller.message(hostConn, { t: 'start' });
    session.setEditorial(setup.editorial ?? null);
    // 部屋だけ作れて開始できなかった場合は登録しない。初回の成功した snapshot だけを見る。
    const started = session.lastSnapshot;
    if (started && setup.editorial) {
      try {
        setup.editorial.session({
          gameId: session.gameId,
          createdAt: session.saveCreatedAt,
          years: started.state.config.years,
          themeId: setup.themeId,
          ...(scenario ? { scenario: { id: scenario.id, revision: scenario.revision } } : {}),
          players: setup.players,
          humanSeats: [...humanSeats],
          seatToPlayer: (seat) => controller.seatToPlayer(seat),
          state: started.state,
          resumed: false,
        });
        setup.editorial.adopted(started);
        // createGame's initial fx (destination announcement, first monthly article) is sent as
        // the update right after the snapshot; local observation lives here, not in GameScreen.
        if (session.lastUpdate) setup.editorial.adopted(session.lastUpdate);
      } catch {
        /* 記録の失敗は対局を止めない */
      }
    }
    return session;
  }

  static resume(
    raw: string,
    getSpeed?: () => number,
    getTempoLevel?: () => FxTempoLevel,
    identity?: SaveIdentity,
    editorial?: LocalEditorialHook,
  ): LocalSession | null {
    const parsed = parseSave(raw);
    if (!parsed) return null;

    let session: LocalSession | null = null;
    const readSpeed = (): number => clampSpeed(getSpeed ? getSpeed() : 1);
    let controller: RoomController;
    try {
      controller = RoomController.restore(
        raw,
        {
          roomId: parsed.roomId ?? LOCAL_ROOM_ID,
          now: () => Date.now(),
          fxScale: () => 1 / readSpeed(),
          cpuDelayMs: () => Math.round(CPU_MOVE_DELAY_MS / readSpeed()),
          tempoLevel: () => getTempoLevel?.() ?? 'standard',
          yearEndAckMs: 0,
          endGamePolicy: 'any-human',
          ...localTimers(),
          randomInt: randomIntFromCrypto,
          data: GAME_DATA,
          send: (connId, msg) => session?.onOut(msg, connId),
          broadcast: (msg) => session?.onOut(msg, null),
        },
        { connections: true },
      );
    } catch {
      return null;
    }

    // The room only accepts non-hello messages from a connection that completed a hello at this
    // wire version, and a restored connection carries no proof. Local seats are the same device,
    // so they re-hello immediately; this is not a network trust boundary but keeps one rule.
    const restoredLobby = controller.lobbyView();
    for (const { seat, connId } of controller.connectionIds()) {
      controller.message(connId, {
        t: 'hello',
        v: PROTOCOL_VERSION,
        roomId: controller.roomId,
        name: restoredLobby.seats[seat]?.name ?? '',
      });
    }

    const lobby = controller.lobbyView();
    const humans = lobby.seats.filter((seat) => seat.kind === 'human').map((seat) => seat.index);
    if (humans.length === 0) return null;
    session = new LocalSession(
      controller,
      humans,
      identity ?? {
        gameId: makeGameId(),
        createdAt: Date.now(),
        mode: humans.length > 1 ? 'hotseat' : 'solo',
        years: lobby.settings.years,
      },
    );

    session.setEditorial(editorial ?? null);
    const state = controller.publicState();
    if (editorial && state) {
      const players: PlayerSetup[] = [];
      for (const seat of lobby.seats) {
        if ((seat.kind !== 'human' && seat.kind !== 'cpu') || !seat.characterId) continue;
        players.push({
          name: seat.name,
          characterId: seat.characterId,
          isCpu: seat.kind === 'cpu',
          cpuLevel: seat.cpuLevel,
        });
      }
      try {
        editorial.session({
          gameId: session.gameId,
          createdAt: session.saveCreatedAt,
          years: lobby.settings.years,
          players,
          humanSeats: [...humans],
          seatToPlayer: (seat) => controller.seatToPlayer(seat),
          state,
          resumed: true,
        });
      } catch {
        /* 記録の失敗は再開を止めない */
      }
    }
    session.record({
      t: 'welcome',
      roomId: controller.roomId,
      token: '',
      seat: humans[0],
      lobby,
      chat: controller.chatHistory(),
    });
    if (state) {
      session.record({
        t: 'snapshot',
        seq: controller.currentSeq,
        state,
        deadline: controller.currentDeadline,
        lobby,
        gen: 1,
      });
    }
    return session;
  }

  // ---------------------------------------------------------------- Session

  mySeats(): number[] {
    return [...this.humanSeatList];
  }

  seatToPlayer(seat: number): number | null {
    return this.controller.seatToPlayer(seat);
  }

  playerToSeat(playerId: number): number | null {
    return this.controller.playerToSeat(playerId);
  }

  lobby(): LobbyView | null {
    return this.lastLobby ?? this.lastWelcome?.lobby ?? this.controller.lobbyView();
  }

  connection(): ConnectionState {
    return this.state;
  }

  subscribe(
    listener: (msg: ServerMsg) => void,
    _options?: { includeStartFx?: boolean },
  ): () => void {
    this.listeners.add(listener);
    if (this.ready) this.replay(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onConnection(listener: (state: ConnectionState) => void): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  appliedOrder(): { gen: number; seq: number } | null {
    const msg = this.lastUpdate ?? this.lastSnapshot;
    if (!msg) return null;
    return { gen: 1, seq: msg.seq };
  }

  debugSnapshot(): NetDebugSnapshot {
    const applied = this.appliedOrder();
    return {
      roomId: this.roomId,
      clientId: 'local',
      role: 'host',
      seat: this.humanSeatList[0] ?? null,
      connection: this.state,
      generation: 1,
      highestGenerationSeen: 1,
      lastReceived: applied,
      applied,
      pendingAction: null,
      deferredAction: null,
      switchingAuthority: false,
      authority: {
        ready: true,
        promotionConfirmed: true,
        quorumOk: true,
        requiredAcks: 0,
        acks: 0,
        frozen: this.controller.isFrozen,
      },
      controller: this.controller.debugSnapshot(),
      broker: null,
      mirrors: [],
    };
  }

  send(msg: ClientMsg): void {
    if (this.disposed) return;
    if (msg.t === 'ping') return;
    const conn = this.routeConn(msg);
    if (!conn) return;
    this.controller.message(conn, msg);
  }

  /**
   * The local screen has finished presenting `seq`. A local room has one viewer (every human seat
   * is the same device), so the report goes out for each seat — it is what lets the room start a
   * CPU's next decision as soon as the story it narrated is actually over instead of waiting out
   * the (longer) budget estimate.
   */
  reportPlayed(seq: number): void {
    if (this.disposed) return;
    if (!Number.isInteger(seq) || seq < 0 || seq <= this.playedSeq) return;
    this.playedSeq = seq;
    for (const conn of this.connBySeat.values()) {
      this.controller.message(conn, { t: 'progress', seq });
    }
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.dispose();
    this.state = 'closed';
    for (const listener of this.connectionListeners) listener('closed');
  }

  // ---------------------------------------------------------------- internals

  private routeConn(msg: ClientMsg): string | null {
    const actor = this.controller.actorSeat();
    const actorConn = actor === null ? null : this.connBySeat.get(actor);
    const first = this.humanSeatList
      .map((seat) => this.connBySeat.get(seat))
      .find((conn): conn is string => !!conn);
    if (msg.t === 'action' || msg.t === 'chat' || msg.t === 'emote' || msg.t === 'report') {
      return actorConn ?? first ?? null;
    }
    return first ?? null;
  }

  private stampGeneration(msg: ServerMsg): ServerMsg {
    if (msg.t === 'welcome' || msg.t === 'snapshot') {
      return { ...msg, gen: msg.gen ?? 1, boardVersion: BOARD_VERSION };
    }
    if ((msg.t === 'lobby' || msg.t === 'update' || msg.t === 'turn_timer') && msg.gen === undefined) {
      return { ...msg, gen: 1 };
    }
    return msg;
  }

  private onMessage(raw: ServerMsg): void {
    const msg = this.stampGeneration(raw);
    this.record(msg);
    if (!this.ready) return;
    for (const listener of this.listeners) listener(msg);
  }

  private onOut(msg: ServerMsg, connId: string | null): void {
    const primary = this.connBySeat.get(this.humanSeatList[0] ?? 0);
    if (msg.t === 'welcome' && connId !== primary) return;
    this.onMessage(msg);
  }

  private record(msg: ServerMsg): void {
    switch (msg.t) {
      case 'welcome':
        this.lastWelcome = msg;
        this.lastLobby = msg.lobby;
        break;
      case 'lobby':
        this.lastLobby = msg.lobby;
        break;
      case 'snapshot':
        this.lastSnapshot = msg;
        this.lastLobby = msg.lobby;
        break;
      case 'update':
        this.lastUpdate = msg;
        break;
      default:
        break;
    }
    if (msg.t === 'update' || msg.t === 'snapshot' || msg.t === 'lobby') this.persist();
    if (msg.t === 'snapshot' || msg.t === 'update') {
      // 記録は対局の採用状態だけを見る。例外も非同期の拒否もここで対局へ返さない。
      try {
        this.editorial?.adopted(msg);
      } catch {
        /* isolated */
      }
    }
  }

  private persist(): void {
    if (this.disposed) return;
    // 特別号は途中保存なし。通常の「つづきから」・自動セーブ・手動枠に一切書かない。
    if (this.scenario) return;
    const state = this.controller.publicState();
    // Before the host starts, a lobby has no state worth resuming.
    if (!state) return;
    const result = writeAutoSave({
      gameId: this.gameId,
      room: this.controller.serialize(),
      state,
      context: { mode: this.saveMode, years: this.saveYears, label: '' },
      createdAt: this.saveCreatedAt,
    });
    if (!result.ok && result.error) reportSaveIssue(result.error.message);
  }

  /** Current room snapshot for the in-game save-slot picker. */
  captureLocal(): LocalSnapshot | null {
    if (this.disposed || this.scenario) return null;
    return {
      room: this.controller.serialize(),
      state: this.controller.publicState(),
      gameId: this.gameId,
      createdAt: this.saveCreatedAt,
      mode: this.saveMode,
      years: this.lastLobby?.settings.years ?? this.saveYears,
      label: '',
    };
  }

  /** Write the live game into manual slot 1..5. */
  saveToSlot(slot: number, label: string): { ok: boolean; error?: string } {
    if (this.scenario) return { ok: false, error: '特別号は途中保存できません。' };
    if (this.disposed) return { ok: false, error: 'ゲームが終了しています。' };
    const result = writeManualSave({
      slot,
      gameId: this.gameId,
      room: this.controller.serialize(),
      state: this.controller.publicState(),
      context: { mode: this.saveMode, years: this.lastLobby?.settings.years ?? this.saveYears, label },
    });
    if (!result.ok) return { ok: false, error: result.error?.message ?? 'セーブに失敗しました。' };
    return { ok: true };
  }

  private replay(listener: (msg: ServerMsg) => void): void {
    if (this.lastWelcome) listener(this.lastWelcome);
    const snapshot = this.lastSnapshot;
    const update = this.lastUpdate;
    if (!snapshot && !update && this.lastLobby) {
      listener({ t: 'lobby', lobby: this.lastLobby });
      return;
    }
    if (snapshot) listener(snapshot);
    if (update && (!snapshot || (update.gen ?? 1) > (snapshot.gen ?? 1) || update.seq > snapshot.seq)) {
      listener(update);
    }
  }
}

export function createLocal(setup: LocalSetup): LocalSession {
  saveIssue = null;
  return LocalSession.create(setup);
}

export type ScenarioSessionOptions = Pick<
  LocalSetup,
  'editorial' | 'speed' | 'getSpeed' | 'getTempoLevel'
>;

/**
 * CPU専用「特別号」の唯一の起動口。定義表にあるIDだけを解決し、人間1席＋固定CPU2席で
 * 新品の対局を作る。途中保存・自動セーブ・通常の戦績は一切作らない。
 */
export function createScenarioLocal(id: string, options: ScenarioSessionOptions = {}): LocalSession {
  const scenario = scenarioById(id);
  if (!scenario) throw new Error('その特別号はありません。');
  saveIssue = null;
  return LocalSession.createScenario(scenario, options);
}

/** True when any solo/local save can be resumed (a slot, or the pre-slot legacy key). */
export function hasLocalSave(): boolean {
  if (newestSave() !== null) return true;
  return legacySavePresent();
}

/** Why the stored local game could not be restored (null when there is no issue). */
export function localSaveIssue(): string | null {
  return saveIssue;
}

/** Shown once after an explicitly migrated save; null when nothing was upgraded. */
export function localSaveNotice(): string | null {
  return saveNotice;
}

export interface ResumeTarget {
  /** Save slot id; omit to resume the newest one. */
  saveId?: string;
  getSpeed?: () => number;
  getTempoLevel?: () => FxTempoLevel;
  /** 編集部の記録フック（再開は新しい通常戦として登録しない）。 */
  editorial?: LocalEditorialHook;
}

/**
 * Resume a local game from a save slot. Without `saveId` the newest save wins, which is what
 * 「つづきから」 does. A legacy `fable.local` game is migrated into a slot first.
 */
export function resumeLocal(target: ResumeTarget = {}): LocalSession | null {
  saveIssue = null;
  saveNotice = null;
  const migration = migrateLegacySave();
  const summary = target.saveId ? saveById(target.saveId) : newestSave();
  if (!summary) {
    saveIssue = migration.error?.message ?? 'セーブデータが見つかりませんでした。';
    return null;
  }
  const read = readSave(summary.id);
  if (!read.ok) {
    saveIssue = read.error.message;
    return null;
  }
  const payload = read.payload;
  if (read.migratedFrom) saveNotice = saveMigrationNotice(read.migratedFrom);
  const session = LocalSession.resume(
    payload.room,
    target.getSpeed,
    target.getTempoLevel,
    {
      gameId: payload.summary.gameId,
      createdAt: payload.summary.createdAt,
      mode: payload.summary.mode,
      years: payload.summary.years,
    },
    target.editorial,
  );
  if (!session) saveIssue = 'セーブデータを復元できませんでした。新しいゲームを始めてください。';
  return session;
}
