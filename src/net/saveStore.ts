// Solo / local save slots.
//
// Layout (all localStorage):
//   fable.save.v2.index      tiny summary list the title screen reads without parsing payloads
//   fable.save.v2.<slotId>   one self-contained RoomController snapshot per slot
//
// A 20-year late game serializes to ~25 KB of state plus seats/chat (measured in
// src/core/__size.test.ts and the report116 probe), so 5 autosaves + 5 manual slots stay around
// 300 KB — far below the ~5 MB localStorage quota. One key per slot keeps each write the size of
// one game and lets the quota fallback delete the oldest autosave instead of losing everything.
//
// Every save records the board and protocol version. A save from a different build is refused with
// an explanation instead of reaching RoomController.restore, which would throw.

import { isCardId } from '../core/cards';
import { netWorth } from '../core/economy';
import { ASSET_HISTORY_CAP, type PublicState } from '../core/engine';
import { RECENT_EVENT_HISTORY_CAP } from '../core/events';
import { ALLOWED_YEARS, isUnlimitedYears } from '../core/years';
import { GAME_DATA } from '../data/index';
import {
  BOARD_VERSION,
  CARD_RULES_REVISION,
  CHARACTER_ROSTER_REVISION,
  EVENT_POOL_REVISION,
  SKILL_RULES_REVISION,
  YEAR_FACTS_REVISION,
  isMigratableBoardVersion,
} from './board-version';
import { EDITORIAL_BACKUP_FORMAT } from '../editorial/types';
import { COMM, MAX_SEATS, PROTOCOL_VERSION, type RoomSettings } from './protocol';

export const SAVE_FORMAT_VERSION = 2;
export const AUTO_SLOT_COUNT = 5;
export const MANUAL_SLOT_COUNT = 5;
/** One-line memo the player can type; short enough for a 360 px card. */
export const SAVE_LABEL_MAX = 24;

/**
 * Bounds for imported / stored files. A 20-year late game serializes to ~25 KB, so these leave a
 * wide margin for hand-made or future saves while keeping a hostile file from filling the quota
 * or turning one JSON.parse into a multi-second freeze.
 */
export const SAVE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const SAVE_IMPORT_MAX_CHARS = 2 * 1024 * 1024;
export const SAVE_IMPORT_MAX_SAVES = 50;
/** One slot's room snapshot. Above this a file is rejected before any storage is touched. */
export const SAVE_ROOM_MAX_CHARS = 512 * 1024;
const SAVE_PAYLOAD_MAX_CHARS = SAVE_ROOM_MAX_CHARS + 64 * 1024;
const SAVE_INDEX_MAX_ENTRIES = 64;
const SAVE_ID_MAX = 128;
const SAVE_PLAYER_NAME_MAX = 24;
const SAVE_PHASE_MAX = 48;
/** A game can run for years without an announced end; these only stop absurd values. */
const SAVE_YEAR_MAX = 100_000;
const SAVE_ROUND_MAX = 1_000_000;
/** `reachableInExactly` returns one entry per distinct endpoint node, so the board size bounds it. */
const MAX_MOVE_OPTIONS = GAME_DATA.board.nodes.length;
/** 3 dice x 6 + the sailor's +1 = 19 steps; the extra margin is for future dice bonuses. */
const MAX_MOVE_PATH = 24;
/** `takeover` lists one option per property in the world. */
const MAX_CARD_TARGET_OPTIONS = GAME_DATA.cities.reduce((sum, city) => sum + city.properties.length, 0);
/** Mods expire every year; the caps leave room for every effect definition firing at once. */
const INDUSTRY_MODS_MAX = 200;
const CITY_MODS_MAX = 500;
const USED_ONCE_MAX = 500;
const LAST_FX_MAX = 400;
const RECENT_CHAT_MAX = 20;

export const LEGACY_SAVE_KEY = 'fable.local';
const INDEX_KEY = 'fable.save.v2.index';
export const SAVE_KEY_PREFIX = 'fable.save.v2.';
const INDEX_VERSION = 1;

export type SaveKind = 'auto' | 'manual';
export type SaveMode = 'solo' | 'hotseat';

export interface SavePlayerSummary {
  name: string;
  characterId: string;
  isCpu: boolean;
  cash: number;
  worth: number;
}

export interface SaveSummary {
  id: string;
  kind: SaveKind;
  /** 1..5 for manual slots, null for autosaves. */
  slot: number | null;
  /** One autosave slot per playthrough; also the stable id used after resume. */
  gameId: string;
  label: string;
  savedAt: number;
  createdAt: number;
  mode: SaveMode;
  /** 0 = 無制限 (the years contract), otherwise the configured number of years. */
  years: number;
  unlimited: boolean;
  /** Pinned final year once an unlimited game announces one. */
  finalYear: number | null;
  year: number;
  month: number;
  round: number;
  phase: string;
  players: SavePlayerSummary[];
  leaderId: number | null;
  boardVersion: string;
  protocolVersion: number;
  formatVersion: number;
  /** Serialized room snapshot size in bytes (diagnostics / quota reporting). */
  size: number;
}

interface SavePayload {
  formatVersion: number;
  summary: SaveSummary;
  /** RoomController.serialize() output. */
  room: string;
}

interface SaveIndex {
  v: number;
  saves: SaveSummary[];
}

export type SaveErrorCode =
  | 'unavailable'
  | 'missing'
  | 'corrupt'
  | 'format'
  | 'board'
  | 'protocol'
  | 'quota'
  | 'invalid';

export interface SaveError {
  code: SaveErrorCode;
  message: string;
}

/**
 * Why one candidate in a save file was not imported. The code is a stable label; the UI maps it
 * to a plain sentence with `importIssueText`/`importIssueReason`.
 */
export type ImportIssueCode =
  | 'duplicate'
  | 'not-save'
  | 'unreadable'
  | 'older-format'
  | 'newer-format'
  | 'older-board'
  | 'newer-board'
  | 'different-board'
  | 'older-game'
  | 'newer-game'
  | 'too-large'
  | 'corrupt'
  | 'no-state'
  | 'no-slot'
  | 'quota';

export interface ImportIssue {
  code: ImportIssueCode;
  label: string;
  /** The precise internal message (kept for logs and detailed displays). */
  reason: string;
}

export type ReadResult =
  | { ok: true; payload: SavePayload; migratedFrom?: string }
  | { ok: false; error: SaveError };

export interface WriteResult {
  ok: boolean;
  summary?: SaveSummary;
  error?: SaveError;
  /** Autosaves removed to make room (quota fallback). */
  dropped: number;
}

export interface ImportResult {
  ok: boolean;
  imported: SaveSummary[];
  skipped: ImportIssue[];
  /** Every candidate that was not imported (skipped + duplicate), for one reason-aware message. */
  problems: ImportIssue[];
  /** Candidates in the file, before validation. */
  total?: number;
  /** Candidates skipped because this device already has the same game + save time. */
  duplicates?: number;
  /** How many imported saves came from an older compatibility key and were upgraded. */
  migrated?: number;
  /** Compatibility keys those saves were upgraded from (for a source-specific notice). */
  migratedFrom?: string[];
  error?: SaveError;
}

export interface SaveContext {
  mode: SaveMode;
  years: number;
  label: string;
}

/** What a live LocalSession hands the in-game save-slot picker. */
export interface LocalSnapshot {
  room: string;
  state: PublicState | null;
  gameId: string;
  createdAt: number;
  mode: SaveMode;
  years: number;
  label: string;
}

// ---------------------------------------------------------------- issue reporting

type SaveIssueListener = (message: string) => void;
const issueListeners = new Set<SaveIssueListener>();
let lastIssueMessage = '';
let lastIssueAt = 0;

/** Subscribe to storage problems the UI should show (quota, unreadable import…). */
export function onSaveIssue(listener: SaveIssueListener): () => void {
  issueListeners.add(listener);
  return () => {
    issueListeners.delete(listener);
  };
}

/** Report a save issue to the UI. Repeats of the same message are throttled. */
export function reportSaveIssue(message: string): void {
  const now = Date.now();
  if (message === lastIssueMessage && now - lastIssueAt < 15_000) return;
  lastIssueMessage = message;
  lastIssueAt = now;
  for (const listener of issueListeners) listener(message);
}

// ---------------------------------------------------------------- storage helpers

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function saveKey(id: string): string {
  return `${SAVE_KEY_PREFIX}${id}`;
}

/** JSON shape at the persistence boundary; callers still check every field they use. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isBoundedString(value: unknown, max: number, min = 0): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

const ALLOWED_YEAR_SET: ReadonlySet<number> = new Set(ALLOWED_YEARS);
const CHARACTER_IDS = new Set(GAME_DATA.characters.map((character) => character.id));

function isPlayerSummary(value: unknown): value is SavePlayerSummary {
  return (
    isJsonObject(value) &&
    isBoundedString(value.name, SAVE_PLAYER_NAME_MAX) &&
    isBoundedString(value.characterId, 64, 1) &&
    CHARACTER_IDS.has(value.characterId) &&
    typeof value.isCpu === 'boolean' &&
    isFiniteNumber(value.cash) &&
    isFiniteNumber(value.worth)
  );
}

/**
 * A stored/imported summary must be renderable as-is: the save manager reads every field here.
 * Anything else is skipped from the index instead of throwing while the card is built.
 */
function isSummary(value: unknown): value is SaveSummary {
  if (!isJsonObject(value)) return false;
  const s = value;
  if (!isBoundedString(s.id, SAVE_ID_MAX, 1)) return false;
  if (s.kind !== 'auto' && s.kind !== 'manual') return false;
  if (s.kind === 'auto' ? s.slot !== null : !isIntegerIn(s.slot, 1, MANUAL_SLOT_COUNT)) return false;
  if (!isBoundedString(s.gameId, SAVE_ID_MAX, 1)) return false;
  if (!isBoundedString(s.label, SAVE_LABEL_MAX)) return false;
  if (s.mode !== 'solo' && s.mode !== 'hotseat') return false;
  if (!isBoundedString(s.phase, SAVE_PHASE_MAX, 1)) return false;
  if (!isFiniteNumber(s.savedAt) || s.savedAt < 0) return false;
  if (!isFiniteNumber(s.createdAt) || s.createdAt < 0) return false;
  if (!isIntegerIn(s.formatVersion, 0, 10_000)) return false;
  if (!isBoundedString(s.boardVersion, 64, 1)) return false;
  if (!isIntegerIn(s.protocolVersion, 0, 10_000)) return false;
  if (!isIntegerIn(s.years, 0, 999) || !ALLOWED_YEAR_SET.has(s.years)) return false;
  if (typeof s.unlimited !== 'boolean') return false;
  if (!(s.finalYear === null || isIntegerIn(s.finalYear, 1, SAVE_YEAR_MAX))) return false;
  if (!isIntegerIn(s.year, 0, SAVE_YEAR_MAX)) return false;
  if (!isIntegerIn(s.month, 0, 12)) return false;
  if (!isIntegerIn(s.round, 0, SAVE_ROUND_MAX)) return false;
  if (!Array.isArray(s.players) || s.players.length > MAX_SEATS) return false;
  if (!s.players.every(isPlayerSummary)) return false;
  if (s.leaderId !== null && !isIntegerIn(s.leaderId, 0, s.players.length - 1)) return false;
  if (!isFiniteNumber(s.size) || s.size < 0) return false;
  return true;
}

/**
 * Read the slot index only. Writes run on every game update, so this stays a single parse;
 * `listSaves()` prunes entries whose payload vanished (quota cleanup, another tab).
 */
function readIndex(): SaveIndex {
  const st = storage();
  if (!st) return { v: INDEX_VERSION, saves: [] };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(st.getItem(INDEX_KEY) ?? 'null');
  } catch {
    parsed = null;
  }
  const raw =
    parsed && typeof parsed === 'object' && 'saves' in parsed && Array.isArray(parsed.saves)
      ? parsed.saves
      : [];
  const seen = new Set<string>();
  const saves: SaveSummary[] = [];
  for (const entry of raw.slice(0, SAVE_INDEX_MAX_ENTRIES)) {
    if (saves.length >= SAVE_INDEX_MAX_ENTRIES) break;
    if (!isSummary(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    saves.push(entry);
  }
  return { v: INDEX_VERSION, saves };
}

function writeIndexDirect(index: SaveIndex): boolean {
  const st = storage();
  if (!st) return false;
  try {
    st.setItem(INDEX_KEY, JSON.stringify(index));
    return true;
  } catch {
    return false;
  }
}

/** Raw index rows, including malformed ones the strict reader skipped. Used for cleanup/listing. */
function readRawIndexRows(): unknown[] {
  const st = storage();
  if (!st) return [];
  try {
    const parsed: unknown = JSON.parse(st.getItem(INDEX_KEY) ?? 'null');
    return isJsonObject(parsed) && Array.isArray(parsed.saves)
      ? parsed.saves.slice(0, SAVE_INDEX_MAX_ENTRIES)
      : [];
  } catch {
    return [];
  }
}

const byNewest = (a: SaveSummary, b: SaveSummary): number => b.savedAt - a.savedAt;

// ---------------------------------------------------------------- reading

/** Every slot whose payload still exists, newest first. Prunes index rows with no payload. */
export function listSaves(): SaveSummary[] {
  const st = storage();
  const index = readIndex();
  if (!st) return index.saves.sort(byNewest);
  const live: SaveSummary[] = [];
  let pruned = false;
  for (const entry of index.saves) {
    let present = false;
    try {
      present = st.getItem(saveKey(entry.id)) !== null;
    } catch {
      present = false;
    }
    if (!present) {
      pruned = true;
      continue;
    }
    live.push(entry);
  }
  if (pruned) writeIndexDirect({ ...index, saves: live });
  return live.sort(byNewest);
}

export function newestSave(): SaveSummary | null {
  return listSaves()[0] ?? null;
}

export function saveById(id: string): SaveSummary | null {
  return readIndex().saves.find((save) => save.id === id) ?? null;
}

/**
 * A save from another build is listed, explained, and never handed to RoomController.restore.
 * The classification is shared with file import (`saveCompatibilityIssue`), so a stored save and
 * an exported copy of it are always accepted or refused for the same reason.
 */
export function compatibilityError(summary: SaveSummary): SaveError | null {
  const issue = saveCompatibilityIssue(summary);
  if (issue === null) return null;
  switch (issue) {
    case 'older-format':
    case 'newer-format':
      return {
        code: 'format',
        message: `このセーブは別の形式です（v${summary.formatVersion}）。アプリを最新にしてから読み込んでください。`,
      };
    case 'older-board':
    case 'newer-board':
    case 'different-board':
      return {
        code: 'board',
        message: 'ゲームの盤面またはカードルールが更新されました。このセーブは読み込めません。新しいゲームを始めてください。',
      };
    case 'older-game':
    case 'newer-game':
      // Check the wire version independently: a migratable board key must never bypass it.
      return {
        code: 'protocol',
        message: `ゲームのバージョンが違うセーブです（保存時 v${summary.protocolVersion} / 現在 v${PROTOCOL_VERSION}）。アプリを最新にしてください。`,
      };
    default:
      return null;
  }
}

/**
 * How a saved compatibility key relates to this build, from the key alone (pure):
 * `current`, an older published key we can upgrade (`migratable`), an older key we cannot
 * upgrade (`older`), a key written by a newer build (`newer`), or a different board
 * (`different`). Newer builds append revision segments; a key with an unknown segment is
 * treated as newer because we cannot know what it added.
 */
export type BoardVersionClass = 'current' | 'migratable' | 'older' | 'newer' | 'different';

const BOARD_REVISIONS: Record<'c' | 'y' | 'r' | 'e' | 's', number> = {
  c: CARD_RULES_REVISION,
  y: YEAR_FACTS_REVISION,
  r: CHARACTER_ROSTER_REVISION,
  e: EVENT_POOL_REVISION,
  s: SKILL_RULES_REVISION,
};
const CURRENT_BOARD_HASH = BOARD_VERSION.slice(0, BOARD_VERSION.indexOf('-'));

export function classifyBoardVersion(version: string): BoardVersionClass {
  if (version === BOARD_VERSION) return 'current';
  if (isMigratableBoardVersion(version)) return 'migratable';
  const dash = version.indexOf('-');
  const hash = dash < 0 ? version : version.slice(0, dash);
  if (hash !== CURRENT_BOARD_HASH) return 'different';
  if (dash < 0) return 'older';
  const seen = new Set<string>();
  let newer = false;
  for (const part of version.slice(dash + 1).split('-')) {
    const match = /^([cyres])(\d+)$/.exec(part);
    if (!match) return 'newer';
    const key = match[1] as 'c' | 'y' | 'r' | 'e' | 's';
    if (seen.has(key)) return 'different';
    seen.add(key);
    if (Number(match[2]) > BOARD_REVISIONS[key]) newer = true;
  }
  return newer ? 'newer' : 'older';
}

/**
 * The first incompatibility of a save summary, in plain-reason form. `null` means it can be
 * imported/read (a migratable key is upgraded, never rejected). Pure; used by import and tests.
 */
export function saveCompatibilityIssue(input: {
  formatVersion: number;
  boardVersion: string;
  protocolVersion: number;
}): ImportIssueCode | null {
  if (input.formatVersion < SAVE_FORMAT_VERSION) return 'older-format';
  if (input.formatVersion > SAVE_FORMAT_VERSION) return 'newer-format';
  const board = classifyBoardVersion(input.boardVersion);
  if (board === 'older') return 'older-board';
  if (board === 'newer') return 'newer-board';
  if (board === 'different') return 'different-board';
  if (input.protocolVersion < PROTOCOL_VERSION) return 'older-game';
  if (input.protocolVersion > PROTOCOL_VERSION) return 'newer-game';
  return null;
}

/**
 * Wording for one reason. `text` is the full sentence used when nothing could be imported;
 * `because` completes 「M 件は…読めませんでした」 when some saves were imported; `hint` is the
 * extra action for a newer build, kept outside the sentence so both forms read naturally;
 * `reason` is the short cause used by the pre-import dialog.
 */
const IMPORT_ISSUE_TEXT: Record<ImportIssueCode, { text: string; because: string; hint?: string; reason: string }> = {
  duplicate: {
    text: '同じセーブが既にあるため飛ばしました',
    because: '同じセーブが既にあるため',
    reason: '同じセーブが既にある',
  },
  'not-save': { text: 'セーブデータの形が違います', because: 'セーブデータの形が違うため', reason: 'セーブデータの形の違い' },
  unreadable: { text: 'セーブの内容が読めません', because: 'セーブの内容が読めないため', reason: 'セーブの内容が読めない' },
  'older-format': {
    text: '古すぎて引きつげない形式のセーブです',
    because: '古すぎて引きつげない形式のセーブのため',
    reason: '古すぎて引きつげない形式',
  },
  'newer-format': {
    text: 'このアプリより新しい形式のセーブです',
    because: 'このアプリより新しい形式のセーブのため',
    hint: '（ページを更新すると読めるかもしれません）',
    reason: 'このアプリより新しい形式',
  },
  'older-board': {
    text: '古すぎて引きつげない版の対局です',
    because: '古すぎて引きつげない版の対局のため',
    reason: '古すぎて引きつげない版の対局',
  },
  'newer-board': {
    text: 'このアプリより新しい版で作られた対局です',
    because: 'このアプリより新しい版で作られた対局のため',
    hint: '（ページを更新すると読めるかもしれません）',
    reason: 'このアプリより新しい版で作られた対局',
  },
  'different-board': {
    text: 'このアプリとは盤面の違う版の対局です',
    because: 'このアプリとは盤面の違う版の対局のため',
    reason: '盤面の違う版の対局',
  },
  'older-game': {
    text: '古すぎて引きつげないゲームの版の対局です',
    because: '古すぎて引きつげないゲームの版の対局のため',
    reason: '古すぎて引きつげないゲームの版の対局',
  },
  'newer-game': {
    text: 'このアプリより新しいゲームの版で作られた対局です',
    because: 'このアプリより新しいゲームの版で作られた対局のため',
    hint: '（ページを更新すると読めるかもしれません）',
    reason: 'このアプリより新しいゲームの版で作られた対局',
  },
  'too-large': { text: 'セーブデータが大きすぎます', because: 'セーブデータが大きすぎるため', reason: 'セーブデータのサイズ超過' },
  corrupt: { text: 'セーブデータが壊れています', because: 'セーブデータが壊れているため', reason: 'セーブデータの破損' },
  'no-state': { text: '対局の状態が入っていません', because: '対局の状態が入っていないため', reason: '対局の状態の欠落' },
  'no-slot': {
    text: '空いている手動スロットがありません',
    because: '空いている手動スロットがないため',
    reason: '手動スロットの空き不足',
  },
  quota: { text: 'この端末の保存領域に収まりません', because: 'この端末の保存領域が足りないため', reason: '保存領域の不足' },
};

export function importIssueText(code: ImportIssueCode): string {
  return IMPORT_ISSUE_TEXT[code].text;
}

/** Cause fragment for 「M 件は（…）のため読めませんでした」. */
export function importIssueReason(code: ImportIssueCode): string {
  return IMPORT_ISSUE_TEXT[code].reason;
}

export interface ImportIssueGroup {
  code: ImportIssueCode;
  text: string;
  count: number;
}

/** Group issues by reason in first-seen order, so mixed files read as one sentence per reason. */
export function groupImportIssues(issues: readonly ImportIssue[]): ImportIssueGroup[] {
  const counts = new Map<ImportIssueCode, number>();
  for (const issue of issues) counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1);
  return [...counts.entries()].map(([code, count]) => ({ code, text: importIssueText(code), count }));
}

/**
 * One outcome sentence for the save import: full success, partial success, or nothing imported.
 * `note` is an optional parenthetical such as the legacy-migration notice.
 */
export function formatImportOutcome(imported: number, issues: readonly ImportIssue[], note = ''): string {
  const duplicates = issues.filter((issue) => issue.code === 'duplicate').length;
  // Duplicates are not a failure: the save is readable and this device already has it.
  const duplicateText = duplicates > 0 ? `${duplicates} 件は同じセーブが既にあるため飛ばしました。` : '';
  const failures = issues.filter((issue) => issue.code !== 'duplicate');
  if (failures.length === 0) {
    return imported === 0
      ? duplicateText
      : `${imported} 件のセーブを読み込みました${note}。${duplicateText}`;
  }
  const groups = groupImportIssues(failures);
  if (imported === 0) {
    const list = groups
      .map((group) => `${group.count} 件は${group.text}${IMPORT_ISSUE_TEXT[group.code].hint ?? ''}`)
      .join('。');
    return `読み込めるセーブがありませんでした。${list}。${duplicateText}`;
  }
  const failuresText = groups
    .map((group) => {
      const wording = IMPORT_ISSUE_TEXT[group.code];
      return `${group.count} 件は${wording.because}読めませんでした${wording.hint ?? ''}`;
    })
    .join('。');
  return `${imported} 件を読み込みました${note}。${failuresText}。${duplicateText}`;
}

// ---------------------------------------------------------------- growth-field normalization

/**
 * Trim the history fields a legitimate long game grows without bound, the way the engine itself
 * trims them in play. The live build (`54c788a`) kept every `recentEvents` entry and had no
 * `assetHistory` cap, so an old save is not malformed just because it exceeds today's caps.
 * Only these known growth fields are touched; every structural check still runs afterwards.
 */
function normalizeState(state: Record<string, unknown>): boolean {
  let changed = false;
  const recent = state.recentEvents;
  if (Array.isArray(recent) && recent.length > RECENT_EVENT_HISTORY_CAP) {
    // The engine keeps the newest entries (splice from the front).
    state.recentEvents = recent.slice(-RECENT_EVENT_HISTORY_CAP);
    changed = true;
  }
  const history = state.assetHistory;
  const cash = state.cashHistory;
  if (Array.isArray(cash)) {
    if (!Array.isArray(history)) {
      // The breakdown is display-only; a half-written series must not make the whole save invalid.
      delete state.cashHistory;
      changed = true;
    } else if (cash.length > history.length || cash.length < history.length) {
      // cashHistory is a prefix of the months. An old host that took over appended assetHistory
      // without cash rows, so keep the recorded prefix and pad the missing tail with null rows.
      const playerCount = Array.isArray(state.players) ? state.players.length : 0;
      const padded = cash.slice(0, history.length);
      while (padded.length < history.length) padded.push(Array.from({ length: playerCount }, () => null));
      state.cashHistory = padded;
      changed = true;
    }
  }
  if (Array.isArray(history) && history.length > ASSET_HISTORY_CAP) {
    // Same thinning as pushAssetHistory: keep every other point until it fits, so the curve shape
    // survives instead of truncating the early years. cashHistory keeps the same months.
    let rows = history;
    let cashRows = Array.isArray(state.cashHistory) ? state.cashHistory : null;
    while (rows.length > ASSET_HISTORY_CAP) {
      rows = rows.filter((_, index) => index % 2 === 0);
      if (cashRows) cashRows = cashRows.filter((_, index) => index % 2 === 0);
    }
    state.assetHistory = rows;
    if (cashRows) state.cashHistory = cashRows;
    changed = true;
  }
  return changed;
}

/**
 * Normalize a serialized room before validating it (legacy `fable.local` and imported files).
 * Returns the canonical JSON to store. Structurally broken input is returned unchanged so the
 * validator can explain why it was rejected.
 */
function normalizeRoom(room: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(room);
  } catch {
    return room;
  }
  if (!isJsonObject(parsed)) return room;
  let changed = false;
  if (isJsonObject(parsed.state)) changed = normalizeState(parsed.state) || changed;
  return changed ? JSON.stringify(parsed) : room;
}

// ---------------------------------------------------------------- room snapshot validation

const PHASE_TYPES: Record<string, true> = {
  turn_start: true,
  choose_dest: true,
  buy: true,
  shop: true,
  event: true,
  card_target: true,
  discard: true,
  sell: true,
  year_end: true,
  skill_target: true,
  game_over: true,
};
const SEAT_KINDS: Record<string, true> = { human: true, cpu: true, open: true };
const ROOM_STATUSES: Record<string, true> = { lobby: true, playing: true, finished: true };
const TURN_SECONDS = new Set([0, 20, 30, 60]);
const CITY_MOD_KINDS: Record<string, true> = {
  bubble: true,
  damage: true,
  blockade: true,
  boom: true,
};
const NODE_IDS = new Set(GAME_DATA.board.nodes.map((node) => node.id));
const CITY_IDS = new Set(GAME_DATA.cities.map((city) => city.id));

function isArrayOf(value: unknown, max: number, check: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= max && value.every(check);
}

function isStringArray(value: unknown, max: number, maxLength: number): value is string[] {
  return isArrayOf(value, max, (entry) => isBoundedString(entry, maxLength));
}

function isCardArray(value: unknown, max: number): value is string[] {
  return isArrayOf(value, max, (entry) => isBoundedString(entry, 64, 1) && isCardId(entry));
}

function isNodeId(value: unknown): value is string {
  return isBoundedString(value, 128, 1) && NODE_IDS.has(value);
}

function isGameConfig(value: unknown): boolean {
  if (!isJsonObject(value)) return false;
  if (!isIntegerIn(value.years, 0, 999) || !ALLOWED_YEAR_SET.has(value.years)) return false;
  if (!isArrayOf(value.players, MAX_SEATS, (setup) => {
    if (!isJsonObject(setup)) return false;
    if (!isBoundedString(setup.name, SAVE_PLAYER_NAME_MAX)) return false;
    if (!isBoundedString(setup.characterId, 64, 1) || !CHARACTER_IDS.has(setup.characterId)) return false;
    if (typeof setup.isCpu !== 'boolean') return false;
    return !('cpuLevel' in setup) || isIntegerIn(setup.cpuLevel, 1, 3);
  })) {
    return false;
  }
  return !('seed' in value) || Number.isInteger(value.seed);
}

function isPlayerSnapshot(value: unknown, index: number): boolean {
  if (!isJsonObject(value)) return false;
  if (value.id !== index) return false;
  if (!isBoundedString(value.name, SAVE_PLAYER_NAME_MAX)) return false;
  if (!isBoundedString(value.characterId, 64, 1) || !CHARACTER_IDS.has(value.characterId)) return false;
  if (typeof value.isCpu !== 'boolean') return false;
  if (!isIntegerIn(value.cpuLevel, 1, 3)) return false;
  if (!isFiniteNumber(value.cash)) return false;
  if (!isNodeId(value.nodeId)) return false;
  if ('prevNodeId' in value && value.prevNodeId !== null && !isNodeId(value.prevNodeId)) return false;
  if (!isCardArray(value.cards, 30)) return false;
  if (!isIntegerIn(value.skipTurns, 0, 999)) return false;
  if (!isIntegerIn(value.goals, 0, 100_000)) return false;
  return !('skillUsedYear' in value) || value.skillUsedYear === undefined || isIntegerIn(value.skillUsedYear, 1, 999);
}

function isYearFacts(value: unknown, playerCount: number): boolean {
  if (!isJsonObject(value)) return false;
  if (!isIntegerIn(value.year, 1, SAVE_YEAR_MAX)) return false;
  if (!Array.isArray(value.seats) || value.seats.length !== playerCount) return false;
  return isArrayOf(value.seats, MAX_SEATS, (seat) => {
    if (!isJsonObject(seat)) return false;
    return (
      isIntegerIn(seat.playerId, 0, MAX_SEATS - 1) &&
      (seat.baseline === null || isFiniteNumber(seat.baseline)) &&
      typeof seat.monopoly === 'boolean' &&
      typeof seat.returned === 'boolean'
    );
  });
}

function isYearReport(value: unknown, playerCount: number): boolean {
  if (!isJsonObject(value)) return false;
  if (!isIntegerIn(value.year, 1, SAVE_YEAR_MAX)) return false;
  if (!isBoundedString(value.headline, 500)) return false;
  if ('facts' in value && value.facts !== undefined) {
    if (!isArrayOf(value.facts, playerCount * 2, (fact) => {
      if (!isJsonObject(fact)) return false;
      return (
        isIntegerIn(fact.playerId, 0, playerCount - 1) &&
        isFiniteNumber(fact.cash) &&
        (fact.baseline === null || isFiniteNumber(fact.baseline)) &&
        typeof fact.monopoly === 'boolean' &&
        typeof fact.returned === 'boolean'
      );
    })) {
      return false;
    }
  }
  const entries = (list: unknown, amountKey: 'amount' | 'total'): boolean =>
    isArrayOf(list, playerCount * 2, (entry) => {
      if (!isJsonObject(entry)) return false;
      return isIntegerIn(entry.playerId, 0, playerCount - 1) && isFiniteNumber(entry[amountKey]);
    });
  return entries(value.income, 'amount') && entries(value.assets, 'total');
}

function isPhase(value: unknown, playerCount: number): boolean {
  if (!isJsonObject(value) || typeof value.t !== 'string' || PHASE_TYPES[value.t] !== true) return false;
  switch (value.t) {
    case 'turn_start':
    case 'discard':
    case 'sell':
      return true;
    case 'choose_dest':
      if (!isIntegerIn(value.roll, 0, 100)) return false;
      if ('dice' in value && !isIntegerIn(value.dice, 1, 3)) return false;
      return isArrayOf(value.options, MAX_MOVE_OPTIONS, (option) => {
        if (!isJsonObject(option)) return false;
        if (!isNodeId(option.nodeId)) return false;
        return isArrayOf(option.path, MAX_MOVE_PATH, isNodeId);
      });
    case 'buy':
      return (
        isBoundedString(value.cityId, 96, 1) &&
        CITY_IDS.has(value.cityId) &&
        (!('boughtOut' in value) || typeof value.boughtOut === 'boolean')
      );
    case 'shop':
      return isCardArray(value.stock, 30);
    case 'event':
      return isBoundedString(value.eventId, 96, 1);
    case 'card_target':
      return (
        isBoundedString(value.cardId, 64, 1) &&
        isCardId(value.cardId) &&
        isStringArray(value.options, MAX_CARD_TARGET_OPTIONS, 96)
      );
    case 'year_end':
      return isYearReport(value.report, playerCount);
    case 'skill_target':
      return isStringArray(value.options, 20, 96);
    case 'game_over':
      return (
        Array.isArray(value.ranking) &&
        value.ranking.length <= playerCount &&
        value.ranking.every((id) => isIntegerIn(id, 0, playerCount - 1))
      );
    default:
      return false;
  }
}

function isIndustryModSnapshot(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    isBoundedString(value.industry, 32, 1) &&
    isFiniteNumber(value.mult) &&
    isIntegerIn(value.yearsLeft, 0, 100) &&
    isBoundedString(value.label, 80)
  );
}

function isCityModSnapshot(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    isBoundedString(value.cityId, 96, 1) &&
    CITY_IDS.has(value.cityId) &&
    isFiniteNumber(value.mult) &&
    isIntegerIn(value.yearsLeft, 0, 100) &&
    isBoundedString(value.label, 80) &&
    typeof value.kind === 'string' &&
    CITY_MOD_KINDS[value.kind] === true
  );
}

function isErrandSnapshot(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    isBoundedString(value.cityId, 96, 1) &&
    CITY_IDS.has(value.cityId) &&
    isFiniteNumber(value.bonus) &&
    isBoundedString(value.requester, 64, 1) &&
    CHARACTER_IDS.has(value.requester) &&
    isBoundedString(value.title, 200) &&
    isIntegerIn(value.drawnRound, 0, 100_000)
  );
}

/** The public/authoritative state a save resumes into. Rejects an empty object before restore. */
function isStateSnapshot(value: unknown): boolean {
  if (!isJsonObject(value)) return false;
  if (value.version !== 1) return false;
  if ('rng' in value && !Number.isInteger(value.rng)) return false;
  if (!isGameConfig(value.config)) return false;
  if (!isIntegerIn(value.year, 1, SAVE_YEAR_MAX)) return false;
  if (!isIntegerIn(value.month, 1, 12)) return false;
  if (!isIntegerIn(value.round, 0, SAVE_ROUND_MAX)) return false;
  if ('finalYear' in value && value.finalYear !== null && !isIntegerIn(value.finalYear, 1, SAVE_YEAR_MAX)) return false;
  if (!Array.isArray(value.players) || value.players.length < 1 || value.players.length > MAX_SEATS) return false;
  if (!value.players.every((player, index) => isPlayerSnapshot(player, index))) return false;
  if (!isIntegerIn(value.current, 0, value.players.length - 1)) return false;
  if (!isPhase(value.phase, value.players.length)) return false;
  if (!isJsonObject(value.owner)) return false;
  for (const [propertyId, ownerId] of Object.entries(value.owner)) {
    if (!isBoundedString(propertyId, 96, 1) || !isIntegerIn(ownerId, 0, value.players.length - 1)) {
      return false;
    }
  }
  if (!isJsonObject(value.priceMod) || !Object.values(value.priceMod).every(isFiniteNumber)) return false;
  if (!isArrayOf(value.industryMods, INDUSTRY_MODS_MAX, isIndustryModSnapshot)) return false;
  if (!isBoundedString(value.destination, 96, 1) || !CITY_IDS.has(value.destination)) return false;
  if ('destinationStartDistance' in value && !isIntegerIn(value.destinationStartDistance, 0, 9999)) return false;
  if (
    !isJsonObject(value.piper) ||
    !(value.piper.holder === null || isIntegerIn(value.piper.holder, 0, value.players.length - 1)) ||
    !isIntegerIn(value.piper.level, 1, 3) ||
    !isIntegerIn(value.piper.heldTurns, 0, 10_000)
  ) {
    return false;
  }
  if (!isStringArray(value.usedOnceEvents, USED_ONCE_MAX, 96)) return false;
  if ('recentEvents' in value && !isStringArray(value.recentEvents, RECENT_EVENT_HISTORY_CAP, 96)) return false;
  if (!(value.activeEventId === null || isBoundedString(value.activeEventId, 96, 1))) return false;
  const playerCount = value.players.length;
  const assetHistoryRows = value.assetHistory;
  if (!isArrayOf(assetHistoryRows, ASSET_HISTORY_CAP, (row) => isArrayOf(row, playerCount, isFiniteNumber))) {
    return false;
  }
  if ('cashHistory' in value && value.cashHistory !== undefined) {
    const cash = value.cashHistory;
    if (
      !Array.isArray(cash) ||
      !isArrayOf(cash, ASSET_HISTORY_CAP, (row) =>
        isArrayOf(row, playerCount, (entry) => entry === null || isFiniteNumber(entry)),
      ) ||
      cash.length !== (assetHistoryRows as unknown[]).length
    ) {
      return false;
    }
  }
  if (!isArrayOf(value.cityMods, CITY_MODS_MAX, isCityModSnapshot)) return false;
  if ('errand' in value && value.errand !== null && !isErrandSnapshot(value.errand)) return false;
  if ('eventFlags' in value) {
    if (!isJsonObject(value.eventFlags) || Object.keys(value.eventFlags).length > 50) return false;
    for (const flag of Object.values(value.eventFlags)) {
      if (!(typeof flag === 'boolean' || isFiniteNumber(flag) || isBoundedString(flag, 100))) return false;
    }
  }
  if ('yearFacts' in value && value.yearFacts !== undefined && !isYearFacts(value.yearFacts, playerCount)) {
    return false;
  }
  return !('pendingTurnStart' in value) || typeof value.pendingTurnStart === 'boolean';
}

function isTokenBucket(value: unknown): boolean {
  return isJsonObject(value) && isFiniteNumber(value.tokens) && isFiniteNumber(value.at);
}

function isSeatSnapshot(value: unknown): boolean {
  if (!isJsonObject(value)) return false;
  if ('index' in value && !isIntegerIn(value.index, 0, MAX_SEATS - 1)) return false;
  if (typeof value.kind !== 'string' || SEAT_KINDS[value.kind] !== true) return false;
  if (!isBoundedString(value.name, 32)) return false;
  if ('characterId' in value && value.characterId !== null) {
    if (!isBoundedString(value.characterId, 64, 1) || !CHARACTER_IDS.has(value.characterId)) return false;
  }
  if ('cpuLevel' in value && !isIntegerIn(value.cpuLevel, 1, 3)) return false;
  for (const key of ['token', 'reclaimToken', 'connId']) {
    if (key in value && value[key] !== null && !isBoundedString(value[key], 128, 1)) return false;
  }
  if ('autoplay' in value && typeof value.autoplay !== 'boolean') return false;
  if ('disconnectedAt' in value && value.disconnectedAt !== null && !isFiniteNumber(value.disconnectedAt)) {
    return false;
  }
  if ('chatBucket' in value && !isTokenBucket(value.chatBucket)) return false;
  if ('emoteBucket' in value && !isTokenBucket(value.emoteBucket)) return false;
  if ('lastEmoteAt' in value) {
    if (!isJsonObject(value.lastEmoteAt) || !Object.values(value.lastEmoteAt).every(isFiniteNumber)) return false;
  }
  if ('recentChat' in value) {
    if (!isArrayOf(value.recentChat, RECENT_CHAT_MAX, (entry) => {
      return (
        isJsonObject(entry) &&
        isBoundedString(entry.text, COMM.chatMaxChars * 2) &&
        isFiniteNumber(entry.at)
      );
    })) {
      return false;
    }
  }
  if ('playedSeq' in value && !(value.playedSeq === null || Number.isInteger(value.playedSeq))) return false;
  if ('playedAt' in value && !isFiniteNumber(value.playedAt)) return false;
  return !('flagged' in value) || typeof value.flagged === 'boolean';
}

function isConnectionSnapshot(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    isBoundedString(value.id, 128, 1) &&
    isBoundedString(value.name, 64) &&
    isBoundedString(value.token, 128, 1) &&
    (value.seat === null || isIntegerIn(value.seat, 0, MAX_SEATS - 1)) &&
    typeof value.helloSent === 'boolean'
  );
}

function isRoomSettings(value: unknown): value is RoomSettings {
  return (
    isJsonObject(value) &&
    isIntegerIn(value.years, 0, 999) &&
    ALLOWED_YEAR_SET.has(value.years) &&
    typeof value.turnSeconds === 'number' &&
    TURN_SECONDS.has(value.turnSeconds) &&
    (value.visibility === 'private' || value.visibility === 'public')
  );
}

interface RoomInfo {
  state: PublicState | null;
  mode: SaveMode;
  years: number;
  hasState: boolean;
}

type RoomInspection = { ok: true; info: RoomInfo } | { ok: false; error: SaveError };

/**
 * Parse and validate one serialized room. The checks stop at the shapes the UI/resume index into:
 * seats, settings, the full public state (players, phase, board references), and the room arrays
 * replayed on resume. Unknown future fields are allowed, so an older reader stays forward-compatible.
 */
function inspectRoom(room: string): RoomInspection {
  const corrupt: SaveError = { code: 'corrupt', message: 'セーブデータが壊れています。' };
  if (room.length > SAVE_ROOM_MAX_CHARS) {
    return { ok: false, error: { code: 'invalid', message: 'セーブデータが大きすぎます。' } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(room);
  } catch {
    return { ok: false, error: corrupt };
  }
  if (!isJsonObject(parsed)) return { ok: false, error: corrupt };
  if (parsed.v !== 1) {
    return { ok: false, error: { code: 'format', message: 'このセーブは対応していない形式です。' } };
  }
  if (typeof parsed.status !== 'string' || ROOM_STATUSES[parsed.status] !== true) {
    return { ok: false, error: corrupt };
  }
  if (!isRoomSettings(parsed.settings)) return { ok: false, error: corrupt };
  if (!Array.isArray(parsed.seats) || parsed.seats.length < 1 || parsed.seats.length > MAX_SEATS) {
    return { ok: false, error: corrupt };
  }
  if (!parsed.seats.every(isSeatSnapshot)) return { ok: false, error: corrupt };

  const stateRaw = 'state' in parsed ? parsed.state : null;
  const hasState = stateRaw !== null && stateRaw !== undefined;
  if (hasState && !isStateSnapshot(stateRaw)) return { ok: false, error: corrupt };
  if (!hasState && parsed.status !== 'lobby') return { ok: false, error: corrupt };

  if ('hostSeat' in parsed && parsed.hostSeat !== null && !isIntegerIn(parsed.hostSeat, 0, MAX_SEATS - 1)) {
    return { ok: false, error: corrupt };
  }
  if ('seq' in parsed && !isIntegerIn(parsed.seq, 0, Number.MAX_SAFE_INTEGER)) return { ok: false, error: corrupt };
  for (const key of ['deadlineSeq', 'turnStartedAt', 'turnFxMs', 'turnHoldCapAt']) {
    if (key in parsed && !isFiniteNumber(parsed[key])) return { ok: false, error: corrupt };
  }
  for (const key of ['deadline', 'deadlineActor', 'lastBy', 'turnHoldSeq', 'turnHoldCappedSeq']) {
    if (key in parsed && parsed[key] !== null && !isFiniteNumber(parsed[key])) return { ok: false, error: corrupt };
  }
  if ('connections' in parsed && !isArrayOf(parsed.connections, MAX_SEATS, isConnectionSnapshot)) {
    return { ok: false, error: corrupt };
  }
  if ('chat' in parsed) {
    if (!isArrayOf(parsed.chat, COMM.historySize, (line) => {
      return (
        isJsonObject(line) &&
        isIntegerIn(line.id, 0, Number.MAX_SAFE_INTEGER) &&
        isIntegerIn(line.seat, -1, MAX_SEATS - 1) &&
        isBoundedString(line.text, COMM.chatMaxChars * 2) &&
        isFiniteNumber(line.at)
      );
    })) {
      return { ok: false, error: corrupt };
    }
  }
  if ('lastFx' in parsed) {
    if (!isArrayOf(parsed.lastFx, LAST_FX_MAX, (fx) => isJsonObject(fx) && isBoundedString(fx.t, SAVE_PHASE_MAX, 1))) {
      return { ok: false, error: corrupt };
    }
  }
  if ('tasks' in parsed) {
    if (!isArrayOf(parsed.tasks, 100, (task) => {
      return (
        isJsonObject(task) &&
        isBoundedString(task.key, 128, 1) &&
        isFiniteNumber(task.at) &&
        (!('token' in task) || isIntegerIn(task.token, 0, Number.MAX_SAFE_INTEGER))
      );
    })) {
      return { ok: false, error: corrupt };
    }
  }
  if ('reporters' in parsed) {
    if (!isJsonObject(parsed.reporters)) return { ok: false, error: corrupt };
    for (const [seat, reportees] of Object.entries(parsed.reporters)) {
      if (!/^\d+$/.test(seat) || !isArrayOf(reportees, MAX_SEATS, (id) => isIntegerIn(id, 0, MAX_SEATS - 1))) {
        return { ok: false, error: corrupt };
      }
    }
  }
  for (const key of ['playerIdBySeat', 'seatByPlayerId']) {
    if (key in parsed && !isArrayOf(parsed[key], MAX_SEATS, (id) => isIntegerIn(id, 0, MAX_SEATS - 1))) {
      return { ok: false, error: corrupt };
    }
  }

  let humans = 0;
  let occupied = 0;
  for (const seat of parsed.seats as Record<string, unknown>[]) {
    if (seat.kind === 'human') humans += 1;
    if (seat.kind !== 'open') occupied += 1;
  }
  const playerCount = hasState && isJsonObject(stateRaw) && Array.isArray(stateRaw.players) ? stateRaw.players.length : 0;
  if (hasState && playerCount !== occupied) return { ok: false, error: corrupt };

  // isStateSnapshot above checked every field the UI/resume reads from this object.
  const state = hasState ? (stateRaw as unknown as PublicState) : null;
  const years = state?.config?.years ?? parsed.settings.years;
  return { ok: true, info: { state, mode: humans > 1 ? 'hotseat' : 'solo', years, hasState } };
}

/**
 * The one handover from any stored or imported room to today's engine: trim the fields an old
 * live build grew past today's caps, then validate against today's snapshot rules. `readSave`
 * (the in-place update path), `migrateLegacySave` and file import all call this, so an old save
 * cannot be accepted in one path and refused in another.
 */
function loadRoomSnapshot(room: string): { ok: true; room: string; info: RoomInfo } | { ok: false; error: SaveError } {
  const normalized = normalizeRoom(room);
  const inspected = inspectRoom(normalized);
  if (!inspected.ok) return { ok: false, error: inspected.error };
  return { ok: true, room: normalized, info: inspected.info };
}

/**
 * Upgrade a same-board save's compatibility key in place. The room is copied verbatim: a card
 * held in `phase.card_target` was already removed from the hand before the save, so migration
 * must not refill it (report 156 §3 note 5).
 */
function promoteSaveVersion(id: string, summary: SaveSummary, room: string): SaveSummary {
  const promoted: SaveSummary = { ...summary, boardVersion: BOARD_VERSION, size: room.length };
  const st = storage();
  if (!st) return promoted;
  let wrote = false;
  try {
    st.setItem(
      saveKey(id),
      JSON.stringify({ formatVersion: promoted.formatVersion, summary: promoted, room }),
    );
    wrote = true;
  } catch {
    // Quota can reject the rewrite; the in-memory migration still lets this load proceed.
  }
  if (wrote) {
    const index = readIndex();
    writeIndexDirect({
      ...index,
      saves: index.saves.map((entry) => (entry.id === id ? promoted : entry)),
    });
  }
  return promoted;
}

export function readSave(id: string): ReadResult {
  const st = storage();
  if (!st) {
    return { ok: false, error: { code: 'unavailable', message: 'この環境ではセーブを読み込めません。' } };
  }
  let raw: string | null = null;
  try {
    raw = st.getItem(saveKey(id));
  } catch {
    raw = null;
  }
  if (raw === null) {
    return { ok: false, error: { code: 'missing', message: 'セーブデータが見つかりません。' } };
  }
  if (raw.length > SAVE_PAYLOAD_MAX_CHARS) {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが大きすぎます。' } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  if (!isJsonObject(parsed)) {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  const room = 'room' in parsed ? parsed.room : null;
  const summary = 'summary' in parsed ? parsed.summary : null;
  if (typeof room !== 'string' || !isSummary(summary)) {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  const incompatible = compatibilityError(summary);
  if (incompatible) return { ok: false, error: incompatible };
  // A payload written by an older build may predate today's growth caps; resume from the trimmed
  // copy rather than refusing a save that is otherwise intact.
  const loaded = loadRoomSnapshot(room);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  if (summary.boardVersion !== BOARD_VERSION) {
    const promoted = promoteSaveVersion(summary.id, summary, loaded.room);
    return {
      ok: true,
      payload: { formatVersion: promoted.formatVersion, summary: promoted, room: loaded.room },
      migratedFrom: summary.boardVersion,
    };
  }
  return { ok: true, payload: { formatVersion: summary.formatVersion, summary, room: loaded.room } };
}

// ---------------------------------------------------------------- summaries

export function makeGameId(): string {
  return `${Date.now()}:${Math.floor(Math.random() * 1_000_000).toString(36)}`;
}

export function autoSaveId(gameId: string): string {
  return `auto:${gameId}`;
}

export function manualSaveId(slot: number): string {
  return `manual:${slot}`;
}

export function formatSavedAt(savedAt: number): string {
  const date = new Date(savedAt);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('ja-JP', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface SummaryInput {
  id: string;
  kind: SaveKind;
  slot: number | null;
  gameId: string;
  label: string;
  createdAt: number;
  savedAt?: number;
  state: PublicState | null;
  mode: SaveMode;
  years: number;
}

/** Build the small display summary stored alongside the room snapshot. */
export function buildSummary(input: SummaryInput): SaveSummary {
  const state = input.state;
  const players: SavePlayerSummary[] = [];
  if (state) {
    for (const player of state.players) {
      let worth = player.cash;
      try {
        worth = netWorth(GAME_DATA, state, player.id);
      } catch {
        worth = player.cash;
      }
      players.push({
        name: player.name,
        characterId: player.characterId,
        isCpu: player.isCpu,
        cash: player.cash,
        worth,
      });
    }
  }
  let leaderId: number | null = null;
  for (let id = 0; id < players.length; id += 1) {
    if (leaderId === null || players[id].worth > players[leaderId].worth) leaderId = id;
  }
  return {
    id: input.id,
    kind: input.kind,
    slot: input.slot,
    gameId: input.gameId,
    label: normalizeLabel(input.label),
    savedAt: input.savedAt ?? Date.now(),
    createdAt: input.createdAt,
    mode: input.mode,
    years: state?.config.years ?? input.years,
    unlimited: isUnlimitedYears(state?.config.years ?? input.years),
    finalYear: state?.finalYear ?? null,
    year: state?.year ?? 0,
    month: state?.month ?? 0,
    round: state?.round ?? 0,
    phase: state?.phase?.t ?? 'lobby',
    players,
    leaderId,
    boardVersion: BOARD_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    formatVersion: SAVE_FORMAT_VERSION,
    size: 0,
  };
}

export function normalizeLabel(label: string): string {
  return label.replace(/\s+/g, ' ').trim().slice(0, SAVE_LABEL_MAX);
}

// ---------------------------------------------------------------- writing

const SAVE_QUOTA_MESSAGE = '端末の保存領域がいっぱいです。古いセーブを削除してから、もう一度セーブしてください。';
const SAVE_UNAVAILABLE_MESSAGE = 'この端末ではセーブできません（ブラウザの保存が無効になっています）。';

function readStored(st: Storage, key: string): string | null {
  try {
    return st.getItem(key);
  } catch {
    return null;
  }
}

function removeStored(st: Storage, key: string): void {
  try {
    st.removeItem(key);
  } catch {
    // Best effort: a removal that fails is reported by the following write.
  }
}

function restoreStored(st: Storage, key: string, value: string | null): void {
  try {
    if (value === null) st.removeItem(key);
    else st.setItem(key, value);
  } catch {
    // Rollback is best effort; the caller reports the original failure.
  }
}

interface CommitOptions {
  /** Imports must never evict an existing save to fit a new one. */
  evictAutos: boolean;
  quotaMessage?: string;
}

/**
 * Write one payload and the index as a pair.
 *
 * The index is written only after the payload write succeeded, so a failure leaves the previous
 * index intact. When space is short, autosaves (never the slot being written) are removed **one at
 * a time**, oldest first, and the pair is retried after each removal; the first success stops the
 * eviction, so a write never frees more slots than it needed. Autosaves rotated out by the
 * AUTO_SLOT_COUNT cap are removed in that same one-at-a-time order and, if the write still fails,
 * everything removed is restored — a failed save or import never destroys existing saves.
 */
function commit(
  payloadKey: string,
  payloadJson: string,
  plan: { index: SaveIndex; rotationDrops: string[] },
  protectId: string,
  options: CommitOptions,
): { ok: boolean; error?: SaveError; dropped: number } {
  const st = storage();
  if (!st) return { ok: false, error: { code: 'unavailable', message: SAVE_UNAVAILABLE_MESSAGE }, dropped: 0 };
  const previousPayload = readStored(st, payloadKey);
  const previousIndex = readStored(st, INDEX_KEY);
  const rotation = plan.rotationDrops.filter((id) => id !== protectId);
  const rotationSet = new Set(rotation);
  let index = plan.index;
  const evicted: { key: string; value: string; rotation: boolean }[] = [];

  const fail = (message: string): { ok: false; error: SaveError; dropped: number } => {
    restoreStored(st, payloadKey, previousPayload);
    for (let i = evicted.length - 1; i >= 0; i -= 1) {
      restoreStored(st, evicted[i].key, evicted[i].value);
    }
    restoreStored(st, INDEX_KEY, previousIndex);
    reportSaveIssue(message);
    // Everything evicted for this attempt was restored, so nothing was actually dropped.
    return { ok: false, error: { code: 'quota', message }, dropped: 0 };
  };

  // Oldest-first: the rotation victims are the oldest autos anyway, then the rest of the autos.
  const candidates: string[] = [...rotation];
  const autosOldestFirst = index.saves
    .filter((save) => save.kind === 'auto' && save.id !== protectId)
    .sort((a, b) => a.savedAt - b.savedAt);
  for (const auto of autosOldestFirst) {
    if (!rotationSet.has(auto.id)) candidates.push(auto.id);
  }

  for (let attempt = 0; ; attempt += 1) {
    if (attempt > candidates.length) break;
    try {
      st.setItem(payloadKey, payloadJson);
      st.setItem(INDEX_KEY, JSON.stringify(index));
      const removed = new Set(evicted.map((entry) => entry.key));
      for (const id of rotation) {
        if (!removed.has(saveKey(id))) removeStored(st, saveKey(id));
      }
      const dropped = evicted.filter((entry) => !entry.rotation).length;
      if (dropped > 0) {
        reportSaveIssue('保存容量がいっぱいのため、いちばん古い自動セーブを削除しました。');
      }
      return { ok: true, dropped };
    } catch {
      // The payload and/or the index did not fit; free exactly one more autosave and retry.
    }
    if (!options.evictAutos) break;
    const victimId = candidates[attempt];
    if (victimId === undefined) break;
    const key = saveKey(victimId);
    const value = readStored(st, key);
    const isRotation = rotationSet.has(victimId);
    if (value !== null) {
      removeStored(st, key);
      evicted.push({ key, value, rotation: isRotation });
    }
    if (!isRotation) index = { ...index, saves: index.saves.filter((save) => save.id !== victimId) };
  }
  return fail(options.quotaMessage ?? SAVE_QUOTA_MESSAGE);
}

/** Replace one summary and choose autos beyond the cap; deletion happens after a successful write. */
function upsertSummary(
  index: SaveIndex,
  summary: SaveSummary,
): { index: SaveIndex; rotationDrops: string[] } {
  const saves = index.saves.filter((save) => save.id !== summary.id);
  saves.push(summary);
  const autos = saves.filter((save) => save.kind === 'auto').sort(byNewest);
  const kept = new Set(autos.slice(0, AUTO_SLOT_COUNT).map((save) => save.id));
  if (summary.kind === 'auto') kept.add(summary.id);
  return {
    index: { v: INDEX_VERSION, saves: saves.filter((save) => save.kind !== 'auto' || kept.has(save.id)) },
    rotationDrops: autos.filter((auto) => !kept.has(auto.id)).map((auto) => auto.id),
  };
}

export interface AutoSaveArgs {
  gameId: string;
  room: string;
  state: PublicState | null;
  context: SaveContext;
  createdAt: number;
}

/** Autosave the running game into its own slot. Same slot for the whole game, also after resume. */
export function writeAutoSave(args: AutoSaveArgs): WriteResult {
  if (!args.state) {
    return { ok: false, error: { code: 'invalid', message: 'ゲームが始まってから自動セーブします。' }, dropped: 0 };
  }
  if (args.room.length > SAVE_ROOM_MAX_CHARS) {
    return { ok: false, error: { code: 'invalid', message: 'セーブデータが大きすぎます。' }, dropped: 0 };
  }
  if (!isBoundedString(args.gameId, SAVE_ID_MAX - 8, 1)) {
    return { ok: false, error: { code: 'invalid', message: 'ゲームIDが不正です。' }, dropped: 0 };
  }
  const index = readIndex();
  const id = autoSaveId(args.gameId);
  const previous = index.saves.find((save) => save.id === id);
  const summary = buildSummary({
    id,
    kind: 'auto',
    slot: null,
    gameId: args.gameId,
    label: previous?.label ?? args.context.label,
    createdAt: previous?.createdAt ?? args.createdAt,
    state: args.state,
    mode: args.context.mode,
    years: args.context.years,
  });
  summary.size = args.room.length;
  const payload: SavePayload = { formatVersion: SAVE_FORMAT_VERSION, summary, room: args.room };
  const plan = upsertSummary(index, summary);
  const result = commit(saveKey(id), JSON.stringify(payload), plan, id, { evictAutos: true });
  return { ...result, summary: result.ok ? summary : undefined };
}

export interface ManualSaveArgs {
  slot: number;
  gameId: string;
  room: string;
  state: PublicState | null;
  context: SaveContext;
}

export function writeManualSave(args: ManualSaveArgs): WriteResult {
  if (!Number.isInteger(args.slot) || args.slot < 1 || args.slot > MANUAL_SLOT_COUNT) {
    return { ok: false, error: { code: 'invalid', message: 'スロット番号が不正です。' }, dropped: 0 };
  }
  if (!args.state) {
    return { ok: false, error: { code: 'invalid', message: 'ゲームが始まってからセーブできます。' }, dropped: 0 };
  }
  if (args.room.length > SAVE_ROOM_MAX_CHARS) {
    return { ok: false, error: { code: 'invalid', message: 'セーブデータが大きすぎます。' }, dropped: 0 };
  }
  if (!isBoundedString(args.gameId, SAVE_ID_MAX - 8, 1)) {
    return { ok: false, error: { code: 'invalid', message: 'ゲームIDが不正です。' }, dropped: 0 };
  }
  const id = manualSaveId(args.slot);
  const index = readIndex();
  const previous = index.saves.find((save) => save.id === id);
  const summary = buildSummary({
    id,
    kind: 'manual',
    slot: args.slot,
    gameId: args.gameId,
    label: args.context.label,
    createdAt: previous?.createdAt ?? Date.now(),
    state: args.state,
    mode: args.context.mode,
    years: args.context.years,
  });
  summary.size = args.room.length;
  const payload: SavePayload = { formatVersion: SAVE_FORMAT_VERSION, summary, room: args.room };
  const plan = upsertSummary(index, summary);
  const result = commit(saveKey(id), JSON.stringify(payload), plan, id, { evictAutos: true });
  return { ...result, summary: result.ok ? summary : undefined };
}

export function renameSave(id: string, label: string): SaveError | null {
  const st = storage();
  if (!st) return { code: 'unavailable', message: SAVE_UNAVAILABLE_MESSAGE };
  const index = readIndex();
  const entry = index.saves.find((save) => save.id === id);
  if (!entry) return { code: 'missing', message: 'セーブデータが見つかりません。' };
  const nextLabel = normalizeLabel(label);
  const read = readSave(id);
  const key = saveKey(id);
  const previousPayload = readStored(st, key);
  if (read.ok) {
    const payload: SavePayload = {
      ...read.payload,
      summary: { ...read.payload.summary, label: nextLabel },
    };
    try {
      st.setItem(key, JSON.stringify(payload));
    } catch {
      return { code: 'quota', message: SAVE_QUOTA_MESSAGE };
    }
  }
  const nextIndex = {
    ...index,
    saves: index.saves.map((save) => (save.id === id ? { ...save, label: nextLabel } : save)),
  };
  if (!writeIndexDirect(nextIndex)) {
    // The payload and the index must agree; restore the old label instead of half-renaming.
    restoreStored(st, key, previousPayload);
    return { code: 'quota', message: SAVE_QUOTA_MESSAGE };
  }
  return null;
}

export function deleteSave(id: string): void {
  const st = storage();
  if (!st) return;
  removeStored(st, saveKey(id));
  // Keep the other raw rows (valid or broken) and drop only this id; readIndex re-validates.
  const rows = readRawIndexRows().filter((row) => !(isJsonObject(row) && row.id === id));
  writeIndexDirect({ v: INDEX_VERSION, saves: rows as SaveSummary[] });
}

export interface BrokenSave {
  id: string;
  reason: string;
}

/**
 * Entries the strict index reader skipped but that still occupy storage (an old/hand-edited index
 * or payload). The save manager lists them as deletable instead of failing to render.
 */
export function listBrokenSaves(): BrokenSave[] {
  const st = storage();
  if (!st) return [];
  const valid = new Set(readIndex().saves.map((save) => save.id));
  const seen = new Set<string>();
  const broken: BrokenSave[] = [];
  for (const row of readRawIndexRows()) {
    const id = isJsonObject(row) && isBoundedString(row.id, SAVE_ID_MAX, 1) ? row.id : null;
    if (!id || valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    broken.push({ id, reason: 'セーブの情報が壊れているため、読み込めません。' });
  }
  for (const id of storageIds(st)) {
    if (valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    const read = readSave(id);
    if (read.ok) continue;
    broken.push({ id, reason: read.error.message });
  }
  return broken;
}

function storageIds(st: Storage): string[] {
  const ids: string[] = [];
  let total = 0;
  try {
    total = st.length;
  } catch {
    return ids;
  }
  for (let index = 0; index < total && index < SAVE_INDEX_MAX_ENTRIES * 4; index += 1) {
    let key: string | null = null;
    try {
      key = st.key(index);
    } catch {
      key = null;
    }
    if (!key || key === INDEX_KEY || !key.startsWith(SAVE_KEY_PREFIX)) continue;
    ids.push(key.slice(SAVE_KEY_PREFIX.length));
  }
  return ids;
}

// ---------------------------------------------------------------- legacy migration

export interface LegacyMigration {
  migrated: boolean;
  error?: SaveError;
}

function legacyEnvelope(raw: string): { boardVersion: string; room: string } | { error: SaveError } {
  const corrupt: SaveError = {
    code: 'corrupt',
    message: '以前のセーブデータが壊れていたため、引きつげませんでした。',
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: corrupt };
  }
  if (!parsed || typeof parsed !== 'object') return { error: corrupt };
  if (!('boardVersion' in parsed) || typeof parsed.boardVersion !== 'string') return { error: corrupt };
  if (!('room' in parsed) || typeof parsed.room !== 'string') return { error: corrupt };
  return { boardVersion: parsed.boardVersion, room: parsed.room };
}

/** Display fields of a serialized room, after the same validation used for every stored save. */
export function roomInfo(room: string): RoomInfo {
  const inspected = inspectRoom(normalizeRoom(room));
  return inspected.ok ? inspected.info : { state: null, mode: 'solo', years: 0, hasState: false };
}

/**
 * Move the pre-slot `fable.local` save into a manual slot (「引きつぎ」) once.
 * A save from an older board is left untouched so the legacy reader can still explain it.
 */
export function migrateLegacySave(): LegacyMigration {
  const st = storage();
  if (!st) return { migrated: false };
  let raw: string | null = null;
  try {
    raw = st.getItem(LEGACY_SAVE_KEY);
  } catch {
    return { migrated: false };
  }
  if (!raw) return { migrated: false };
  const envelope = legacyEnvelope(raw);
  if ('error' in envelope) return { migrated: false, error: envelope.error };
  if (envelope.boardVersion !== BOARD_VERSION && !isMigratableBoardVersion(envelope.boardVersion)) {
    return {
      migrated: false,
      error: {
        code: 'board',
        message: '以前のセーブは盤面またはカードルールが更新されたため引きつげませんでした。新しいゲームを始めてください。',
      },
    };
  }
  // The live build grew recentEvents/assetHistory without bound; trim them the way the engine
  // does today before validating, so a normal old save is migrated instead of rejected.
  const loaded = loadRoomSnapshot(envelope.room);
  if (!loaded.ok) return { migrated: false, error: loaded.error };
  const room = loaded.room;
  const info = loaded.info;
  if (!info.hasState) {
    return {
      migrated: false,
      error: { code: 'corrupt', message: '以前のセーブにゲームの状態がありませんでした。' },
    };
  }
  const index = readIndex();
  const used = new Set(index.saves.filter((save) => save.kind === 'manual').map((save) => save.slot));
  // A previous migration leaves a 「引きつぎ」 slot behind. Reuse it (the legacy key can reappear
  // when an old build writes one more time) instead of consuming another manual slot.
  const previousMigration = index.saves.find(
    (save) => save.kind === 'manual' && save.gameId.startsWith('legacy:'),
  );
  let slot = previousMigration?.slot ?? 0;
  if (slot === 0) {
    for (let candidate = 1; candidate <= MANUAL_SLOT_COUNT; candidate += 1) {
      if (!used.has(candidate)) {
        slot = candidate;
        break;
      }
    }
  }
  if (slot === 0) {
    return {
      migrated: false,
      error: { code: 'invalid', message: '手動セーブの空きがないため、以前のセーブを引きつげませんでした。' },
    };
  }
  const gameId = `legacy:${index.saves.length}:${Date.now()}`;
  const summary = buildSummary({
    id: manualSaveId(slot),
    kind: 'manual',
    slot,
    gameId,
    label: '引きつぎ',
    createdAt: Date.now(),
    state: info.state,
    mode: info.mode,
    years: info.years,
  });
  summary.size = room.length;
  const payload: SavePayload = { formatVersion: SAVE_FORMAT_VERSION, summary, room };
  const result = commit(
    saveKey(summary.id),
    JSON.stringify(payload),
    upsertSummary(index, summary),
    summary.id,
    { evictAutos: true },
  );
  if (!result.ok) return { migrated: false, error: result.error };
  try {
    st.removeItem(LEGACY_SAVE_KEY);
  } catch {
    // the copy is already in a slot; a leftover legacy key is harmless
  }
  return { migrated: true };
}

// ---------------------------------------------------------------- export / import

interface ExportFile {
  app: 'fable-tycoon';
  v: number;
  kind: 'saves';
  exportedAt: number;
  saves: SavePayload[];
}

/** Bundle every compatible save into one JSON document for download. */
export function exportSaves(): { ok: true; text: string; count: number } | { ok: false; error: SaveError } {
  const saves: SavePayload[] = [];
  for (const summary of listSaves()) {
    const read = readSave(summary.id);
    if (read.ok) saves.push(read.payload);
  }
  if (saves.length === 0) {
    return { ok: false, error: { code: 'missing', message: '書き出せるセーブデータがありません。' } };
  }
  const file: ExportFile = {
    app: 'fable-tycoon',
    v: SAVE_FORMAT_VERSION,
    kind: 'saves',
    exportedAt: Date.now(),
    saves,
  };
  return { ok: true, text: JSON.stringify(file, null, 1), count: saves.length };
}

function candidateLabel(candidate: unknown): string {
  if (!isJsonObject(candidate) || !isJsonObject(candidate.summary)) return 'セーブ';
  const label = candidate.summary.label;
  return isBoundedString(label, SAVE_LABEL_MAX, 1) ? label : 'セーブ';
}

type CandidateResult =
  | { ok: true; summary: SaveSummary; room: string; migrated: boolean; from: string }
  | { ok: false; code: ImportIssueCode; reason: string };

function importCandidate(candidate: unknown, freeSlots: number[]): CandidateResult {
  if (!isJsonObject(candidate)) {
    return { ok: false, code: 'not-save', reason: 'データの形が違います。' };
  }
  const room = candidate.room;
  const summaryRaw = candidate.summary;
  if (typeof room !== 'string' || !isSummary(summaryRaw)) {
    return { ok: false, code: 'unreadable', reason: 'セーブの内容が読めません。' };
  }
  const compatibility = saveCompatibilityIssue(summaryRaw);
  if (compatibility) {
    // Keep the store's existing precise reason for logs; the player sees importIssueText.
    const reason =
      compatibility === 'older-format' || compatibility === 'newer-format'
        ? `形式が違います（v${summaryRaw.formatVersion}）。`
        : compatibility === 'older-board' || compatibility === 'newer-board' || compatibility === 'different-board'
          ? '盤面またはカードルールのバージョンが違います。'
          : 'ゲームのバージョンが違います。';
    return { ok: false, code: compatibility, reason };
  }
  const migrated = summaryRaw.boardVersion !== BOARD_VERSION;
  if (room.length > SAVE_ROOM_MAX_CHARS) {
    return { ok: false, code: 'too-large', reason: 'セーブデータが大きすぎます。' };
  }
  // Same handover as the update path: trim old growth fields, then validate the snapshot.
  const loaded = loadRoomSnapshot(room);
  if (!loaded.ok) {
    return {
      ok: false,
      code: loaded.error.code === 'format' ? 'unreadable' : 'corrupt',
      reason: loaded.error.message,
    };
  }
  if (!loaded.info.hasState || !loaded.info.state) {
    return { ok: false, code: 'no-state', reason: 'ゲームの状態が入っていません。' };
  }
  const slot = freeSlots.shift();
  if (slot === undefined) {
    return { ok: false, code: 'no-slot', reason: '空きスロットがありません。' };
  }
  // Display fields come from the validated room, never from the file's own summary.
  const summary = buildSummary({
    id: manualSaveId(slot),
    kind: 'manual',
    slot,
    gameId: summaryRaw.gameId.startsWith('legacy:')
      ? summaryRaw.gameId.replace(/^legacy:/, 'import:')
      : summaryRaw.gameId,
    label: normalizeLabel(summaryRaw.label) || '読み込み',
    createdAt: summaryRaw.createdAt,
    savedAt: summaryRaw.savedAt,
    state: loaded.info.state,
    mode: loaded.info.mode,
    years: loaded.info.years,
  });
  summary.size = loaded.room.length;
  return { ok: true, summary, room: loaded.room, migrated, from: summaryRaw.boardVersion };
}

/**
 * Import a downloaded JSON file. Accepts a bundle (`kind: 'saves'`) or one exported save.
 * The envelope, size and save count are checked before anything is read; each save lands in the
 * lowest free manual slot. A candidate that cannot be written leaves every existing save intact.
 *
 * A save point already registered on this device is skipped: identity is `gameId` + `savedAt`
 * (the identifiers the save format already carries). Exporting a bundle and importing it back
 * therefore does not duplicate the manual save into another slot, and the auto save of the same
 * run is not turned into a second manual copy. A save of the same game at a different time is a
 * different version and is still imported.
 */
export function importSaves(text: string): ImportResult {
  const plan = planImport(text);
  if (!plan.ok) {
    return {
      ok: false,
      imported: [],
      skipped: [],
      problems: [],
      duplicates: 0,
      total: 0,
      error: plan.error,
    };
  }
  const imported: SaveSummary[] = [];
  const skipped = plan.skipped;
  const problems: ImportIssue[] = [...plan.duplicates, ...plan.skipped];
  let migratedCount = 0;
  const migratedFrom: string[] = [];
  let quotaFailure = false;
  let workingIndex = readIndex();
  for (const result of plan.candidates) {
    // The index can change between the preview and the write; never overwrite a slot that
    // another save took in the meantime.
    if (result.summary.slot !== null && workingIndex.saves.some((save) => save.kind === 'manual' && save.slot === result.summary.slot)) {
      const issue: ImportIssue = {
        code: 'no-slot',
        label: result.summary.label || 'セーブ',
        reason: '空きスロットがありません。',
      };
      skipped.push(issue);
      problems.push(issue);
      continue;
    }
    const payload: SavePayload = { formatVersion: SAVE_FORMAT_VERSION, summary: result.summary, room: result.room };
    const upsert = upsertSummary(workingIndex, result.summary);
    const write = commit(saveKey(result.summary.id), JSON.stringify(payload), upsert, result.summary.id, {
      evictAutos: false,
      quotaMessage: '取り込むセーブがこの端末の保存領域に収まりません。既存のセーブは残しています。',
    });
    if (!write.ok) {
      if (write.error?.code === 'quota') quotaFailure = true;
      const issue: ImportIssue = {
        code: write.error?.code === 'quota' ? 'quota' : 'corrupt',
        label: result.summary.label || 'セーブ',
        reason: write.error?.message ?? '保存できませんでした。',
      };
      skipped.push(issue);
      problems.push(issue);
      continue;
    }
    imported.push(result.summary);
    if (result.migrated) {
      migratedCount += 1;
      migratedFrom.push(result.from);
    }
    workingIndex = upsert.index;
  }
  if (imported.length === 0) {
    // Every candidate was already on this device: that is a successful no-op, not a failure.
    if (plan.duplicates.length > 0 && skipped.length === 0) {
      return {
        ok: true,
        imported,
        skipped,
        problems,
        duplicates: plan.duplicates.length,
        total: plan.total,
        migrated: 0,
        migratedFrom,
      };
    }
    return {
      ok: false,
      imported,
      skipped,
      problems,
      duplicates: plan.duplicates.length,
      total: plan.total,
      migrated: migratedCount,
      migratedFrom,
      error: {
        code: quotaFailure ? 'quota' : skipped.length > 0 ? 'invalid' : 'missing',
        message: formatImportOutcome(0, problems),
      },
    };
  }
  return {
    ok: true,
    imported,
    skipped,
    problems,
    duplicates: plan.duplicates.length,
    total: plan.total,
    migrated: migratedCount,
    migratedFrom,
  };
}

/** What the file picker can tell the player before anything is written. */
export interface ImportPreview {
  ok: boolean;
  total: number;
  importable: number;
  duplicates: number;
  invalid: number;
  /** Duplicates and rejected candidates, each with a reason code for the UI. */
  issues: ImportIssue[];
  error?: SaveError;
}

/**
 * Read a save file without writing: the UI confirms the counts (imported / duplicate / invalid)
 * before `importSaves` applies it.
 */
export function previewImport(text: string): ImportPreview {
  const plan = planImport(text);
  if (!plan.ok) {
    return { ok: false, total: 0, importable: 0, duplicates: 0, invalid: 0, issues: [], error: plan.error };
  }
  return {
    ok: true,
    total: plan.total,
    importable: plan.candidates.length,
    duplicates: plan.duplicates.length,
    invalid: plan.skipped.length,
    issues: [...plan.duplicates, ...plan.skipped],
  };
}

/** `gameId` + `savedAt` is the save-point identity already stored in every summary. */
function saveIdentity(gameId: string, savedAt: number): string {
  return `${gameId}\u0000${savedAt}`;
}

interface ImportPlan {
  ok: boolean;
  total: number;
  candidates: Array<{ summary: SaveSummary; room: string; migrated: boolean; from: string }>;
  skipped: ImportIssue[];
  duplicates: ImportIssue[];
  error?: SaveError;
}

/** Parse the envelope and classify every candidate without touching storage. */
function planImport(text: string): ImportPlan {
  const fail = (message: string, code: SaveErrorCode = 'invalid'): ImportPlan => ({
    ok: false,
    total: 0,
    candidates: [],
    skipped: [],
    duplicates: [],
    error: { code, message },
  });
  if (text.length > SAVE_IMPORT_MAX_CHARS) {
    return fail(`ファイルが大きすぎます（上限 ${Math.round(SAVE_IMPORT_MAX_CHARS / 1024 / 1024)}MB）。`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('JSON として読めませんでした。');
  }
  if (!isJsonObject(parsed)) return fail('セーブファイルではありません。');
  if (parsed.format === EDITORIAL_BACKUP_FORMAT) {
    return fail('寓話経済新聞の記録ファイルです。セーブデータではありません。編集部の「記録のバックアップ」から取り込んでください。');
  }
  let candidates: unknown[];
  if ('saves' in parsed || 'app' in parsed || 'kind' in parsed) {
    if (parsed.app !== 'fable-tycoon' || parsed.kind !== 'saves') {
      const version = parsed.v;
      if (typeof version === 'number' && version > SAVE_FORMAT_VERSION) {
        return fail('このアプリより新しい形式のセーブファイルです。ページを更新すると読めるかもしれません。', 'format');
      }
      if (typeof version === 'number' && version < SAVE_FORMAT_VERSION) {
        return fail('このアプリより古い形式のセーブファイルです。', 'format');
      }
      return fail('セーブファイルの形式が違います。');
    }
    if (typeof parsed.v === 'number' && parsed.v > SAVE_FORMAT_VERSION) {
      return fail('このアプリより新しい形式のセーブファイルです。ページを更新すると読めるかもしれません。', 'format');
    }
    if (typeof parsed.v === 'number' && parsed.v < SAVE_FORMAT_VERSION) {
      return fail('このアプリより古い形式のセーブファイルです。', 'format');
    }
    if (parsed.v !== SAVE_FORMAT_VERSION) return fail('セーブファイルの形式が違います。');
    if (!Array.isArray(parsed.saves)) return fail('セーブファイルの形式が違います（セーブデータの一覧がありません）。');
    if (parsed.saves.length > SAVE_IMPORT_MAX_SAVES) {
      return fail(`セーブの件数が多すぎます（上限 ${SAVE_IMPORT_MAX_SAVES} 件）。`);
    }
    candidates = parsed.saves;
  } else if (typeof parsed.room === 'string') {
    const version = parsed.formatVersion;
    if (typeof version === 'number' && version > SAVE_FORMAT_VERSION) {
      return fail('このアプリより新しい形式のセーブです。ページを更新すると読めるかもしれません。', 'format');
    }
    if (typeof version === 'number' && version < SAVE_FORMAT_VERSION) {
      return fail('このアプリより古い形式のセーブです。', 'format');
    }
    if ('formatVersion' in parsed && parsed.formatVersion !== SAVE_FORMAT_VERSION) {
      return fail(`形式が違います（v${String(parsed.formatVersion)}）。`, 'format');
    }
    candidates = [parsed];
  } else {
    return fail('このファイルはセーブデータではありません。');
  }
  if (candidates.length === 0) return fail('セーブデータが入っていません。');
  const index = readIndex();
  const used = new Set(index.saves.filter((save) => save.kind === 'manual').map((save) => save.slot));
  const freeSlots: number[] = [];
  for (let slot = 1; slot <= MANUAL_SLOT_COUNT; slot += 1) {
    if (!used.has(slot)) freeSlots.push(slot);
  }
  const existingByIdentity = new Map(index.saves.map((save) => [saveIdentity(save.gameId, save.savedAt), save]));
  // Identity alone is not "the same save": the bytes must match too. A file for the same game
  // and save time with different content is a distinct save (e.g. a repaired or migrated copy)
  // and is validated/imported normally.
  const plannedRooms = new Map<string, string>();
  const planned: ImportPlan['candidates'] = [];
  const skipped: ImportPlan['skipped'] = [];
  const duplicates: ImportPlan['duplicates'] = [];
  for (const candidate of candidates) {
    const result = importCandidate(candidate, freeSlots);
    if (!result.ok) {
      skipped.push({ code: result.code, label: candidateLabel(candidate), reason: result.reason });
      continue;
    }
    const key = saveIdentity(result.summary.gameId, result.summary.savedAt);
    let duplicate = plannedRooms.get(key) === result.room;
    if (!duplicate && !plannedRooms.has(key)) {
      const existing = existingByIdentity.get(key);
      if (existing) {
        const read = readSave(existing.id);
        duplicate = read.ok && read.payload.room === result.room;
      }
    }
    if (duplicate) {
      // importCandidate took a slot while validating; give it back for the next candidate.
      if (result.summary.slot !== null) freeSlots.push(result.summary.slot);
      freeSlots.sort((a, b) => a - b);
      duplicates.push({
        code: 'duplicate',
        label: candidateLabel(candidate),
        reason: '同じセーブが既に登録されています。',
      });
      continue;
    }
    plannedRooms.set(key, result.room);
    planned.push(result);
  }
  return { ok: true, total: candidates.length, candidates: planned, skipped, duplicates };
}
