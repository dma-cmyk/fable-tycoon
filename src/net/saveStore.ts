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

import { netWorth } from '../core/economy';
import type { PublicState } from '../core/engine';
import { isUnlimitedYears } from '../core/years';
import { GAME_DATA } from '../data/index';
import { BOARD_VERSION } from './board-version';
import { PROTOCOL_VERSION } from './protocol';

export const SAVE_FORMAT_VERSION = 2;
export const AUTO_SLOT_COUNT = 5;
export const MANUAL_SLOT_COUNT = 5;
/** One-line memo the player can type; short enough for a 360 px card. */
export const SAVE_LABEL_MAX = 24;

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

export type ReadResult = { ok: true; payload: SavePayload } | { ok: false; error: SaveError };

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
  skipped: { label: string; reason: string }[];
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

function isSummary(value: unknown): value is SaveSummary {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<SaveSummary>;
  return (
    typeof s.id === 'string' &&
    s.id.length > 0 &&
    (s.kind === 'auto' || s.kind === 'manual') &&
    typeof s.gameId === 'string' &&
    s.gameId.length > 0 &&
    (s.slot === null || typeof s.slot === 'number') &&
    typeof s.label === 'string' &&
    (s.mode === 'solo' || s.mode === 'hotseat') &&
    typeof s.phase === 'string' &&
    typeof s.savedAt === 'number' &&
    Number.isFinite(s.savedAt) &&
    typeof s.createdAt === 'number' &&
    typeof s.formatVersion === 'number' &&
    typeof s.boardVersion === 'string' &&
    typeof s.protocolVersion === 'number' &&
    typeof s.years === 'number' &&
    typeof s.unlimited === 'boolean' &&
    (s.finalYear === null || typeof s.finalYear === 'number') &&
    typeof s.year === 'number' &&
    typeof s.month === 'number' &&
    typeof s.round === 'number' &&
    Array.isArray(s.players) &&
    (s.leaderId === null || typeof s.leaderId === 'number') &&
    typeof s.size === 'number'
  );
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
  for (const entry of raw) {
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

/** A save from another build is listed, explained, and never handed to RoomController.restore. */
export function compatibilityError(summary: SaveSummary): SaveError | null {
  if (summary.formatVersion !== SAVE_FORMAT_VERSION) {
    return {
      code: 'format',
      message: `このセーブは別の形式です（v${summary.formatVersion}）。アプリを最新にしてから読み込んでください。`,
    };
  }
  if (summary.boardVersion !== BOARD_VERSION) {
    return {
      code: 'board',
      message: 'ゲームの盤面が更新されました。このセーブは読み込めません。新しいゲームを始めてください。',
    };
  }
  if (summary.protocolVersion !== PROTOCOL_VERSION) {
    return {
      code: 'protocol',
      message: `ゲームのバージョンが違うセーブです（保存時 v${summary.protocolVersion} / 現在 v${PROTOCOL_VERSION}）。アプリを最新にしてください。`,
    };
  }
  return null;
}

function parseRoomJson(room: string): { ok: true } | { ok: false; error: SaveError } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(room);
  } catch {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  if (!('v' in parsed) || parsed.v !== 1) {
    return { ok: false, error: { code: 'format', message: 'このセーブは対応していない形式です。' } };
  }
  if (!('seats' in parsed) || !Array.isArray(parsed.seats)) {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  return { ok: true };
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  const room = 'room' in parsed ? parsed.room : null;
  const summary = 'summary' in parsed ? parsed.summary : null;
  if (typeof room !== 'string' || !isSummary(summary)) {
    return { ok: false, error: { code: 'corrupt', message: 'セーブデータが壊れています。' } };
  }
  const incompatible = compatibilityError(summary);
  if (incompatible) return { ok: false, error: incompatible };
  const roomCheck = parseRoomJson(room);
  if (!roomCheck.ok) return roomCheck;
  return { ok: true, payload: { formatVersion: summary.formatVersion, summary, room } };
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

/** Oldest autosave that may be thrown away, never the slot currently being written. */
function oldestDroppableAuto(index: SaveIndex, protectId: string): SaveSummary | null {
  const autos = index.saves.filter((save) => save.kind === 'auto' && save.id !== protectId).sort(byNewest);
  return autos[autos.length - 1] ?? null;
}

/**
 * Write one slot payload plus the index. When storage is full, drop the oldest autosave and
 * retry; the newest games (and every manual slot) survive as long as anything can be written.
 */
function commit(
  payloadKey: string,
  payloadJson: string,
  nextIndex: SaveIndex,
  protectId: string,
): { ok: boolean; error?: SaveError; dropped: number } {
  const st = storage();
  if (!st) return { ok: false, error: { code: 'unavailable', message: SAVE_UNAVAILABLE_MESSAGE }, dropped: 0 };
  let index = nextIndex;
  let dropped = 0;
  for (let attempt = 0; attempt <= AUTO_SLOT_COUNT; attempt += 1) {
    try {
      st.setItem(payloadKey, payloadJson);
      st.setItem(INDEX_KEY, JSON.stringify(index));
      return { ok: true, dropped };
    } catch {
      const victim = oldestDroppableAuto(index, protectId);
      if (!victim) {
        writeIndexDirect(index);
        reportSaveIssue(SAVE_QUOTA_MESSAGE);
        return { ok: false, error: { code: 'quota', message: SAVE_QUOTA_MESSAGE }, dropped };
      }
      try {
        st.removeItem(saveKey(victim.id));
      } catch {
        // ignore: the retry below reports the real failure
      }
      index = { ...index, saves: index.saves.filter((save) => save.id !== victim.id) };
      dropped += 1;
      reportSaveIssue('保存容量がいっぱいのため、いちばん古い自動セーブを削除しました。');
    }
  }
  reportSaveIssue(SAVE_QUOTA_MESSAGE);
  return { ok: false, error: { code: 'quota', message: SAVE_QUOTA_MESSAGE }, dropped };
}

/** Replace one summary and keep only the newest AUTO_SLOT_COUNT autosaves. */
function upsertSummary(index: SaveIndex, summary: SaveSummary): SaveIndex {
  const saves = index.saves.filter((save) => save.id !== summary.id);
  saves.push(summary);
  const autos = saves.filter((save) => save.kind === 'auto').sort(byNewest);
  const kept = new Set(autos.slice(0, AUTO_SLOT_COUNT).map((save) => save.id));
  if (summary.kind === 'auto') kept.add(summary.id);
  const st = storage();
  for (const auto of autos) {
    if (kept.has(auto.id) || !st) continue;
    try {
      st.removeItem(saveKey(auto.id));
    } catch {
      // ignore
    }
  }
  return { v: INDEX_VERSION, saves: saves.filter((save) => save.kind !== 'auto' || kept.has(save.id)) };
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
  const result = commit(saveKey(id), JSON.stringify(payload), upsertSummary(index, summary), id);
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
  const result = commit(saveKey(id), JSON.stringify(payload), upsertSummary(index, summary), id);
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
  if (read.ok) {
    const payload: SavePayload = {
      ...read.payload,
      summary: { ...read.payload.summary, label: nextLabel },
    };
    try {
      st.setItem(saveKey(id), JSON.stringify(payload));
    } catch {
      return { code: 'quota', message: SAVE_QUOTA_MESSAGE };
    }
  }
  const nextIndex = {
    ...index,
    saves: index.saves.map((save) => (save.id === id ? { ...save, label: nextLabel } : save)),
  };
  if (!writeIndexDirect(nextIndex)) return { code: 'quota', message: SAVE_QUOTA_MESSAGE };
  return null;
}

export function deleteSave(id: string): void {
  const st = storage();
  if (!st) return;
  const index = readIndex();
  try {
    st.removeItem(saveKey(id));
  } catch {
    // ignore
  }
  writeIndexDirect({ ...index, saves: index.saves.filter((save) => save.id !== id) });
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

interface RoomInfo {
  state: PublicState | null;
  mode: SaveMode;
  years: number;
  hasState: boolean;
}

/** Read only the display fields of a serialized room; RoomController.restore validates the rest. */
export function roomInfo(room: string): RoomInfo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(room);
  } catch {
    return { state: null, mode: 'solo', years: 0, hasState: false };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { state: null, mode: 'solo', years: 0, hasState: false };
  }
  const stateRaw = 'state' in parsed ? parsed.state : null;
  // The room was produced by RoomController.serialize(); only its public state fields are read here.
  const state = stateRaw && typeof stateRaw === 'object' ? (stateRaw as PublicState) : null;
  const hasState = state !== null;
  let humans = 0;
  if ('seats' in parsed && Array.isArray(parsed.seats)) {
    for (const seat of parsed.seats) {
      if (seat && typeof seat === 'object' && 'kind' in seat && seat.kind === 'human') humans += 1;
    }
  }
  let years = state?.config?.years ?? 0;
  if (years === 0 && 'settings' in parsed && parsed.settings && typeof parsed.settings === 'object') {
    if ('years' in parsed.settings && typeof parsed.settings.years === 'number') years = parsed.settings.years;
  }
  return { state, mode: humans > 1 ? 'hotseat' : 'solo', years, hasState };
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
  if (envelope.boardVersion !== BOARD_VERSION) {
    return {
      migrated: false,
      error: {
        code: 'board',
        message: '以前のセーブは盤面が更新されたため引きつげませんでした。新しいゲームを始めてください。',
      },
    };
  }
  const roomCheck = parseRoomJson(envelope.room);
  if (!roomCheck.ok) return { migrated: false, error: roomCheck.error };
  const info = roomInfo(envelope.room);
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
  summary.size = envelope.room.length;
  const payload: SavePayload = { formatVersion: SAVE_FORMAT_VERSION, summary, room: envelope.room };
  const result = commit(
    saveKey(summary.id),
    JSON.stringify(payload),
    upsertSummary(index, summary),
    summary.id,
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
  if (!candidate || typeof candidate !== 'object' || !('summary' in candidate)) return 'セーブ';
  const summary = candidate.summary;
  if (!summary || typeof summary !== 'object' || !('label' in summary)) return 'セーブ';
  return typeof summary.label === 'string' && summary.label.length > 0 ? summary.label : 'セーブ';
}

function importCandidate(
  candidate: unknown,
  freeSlots: number[],
): { ok: true; summary: SaveSummary; room: string } | { ok: false; reason: string } {
  if (!candidate || typeof candidate !== 'object') return { ok: false, reason: 'データの形が違います。' };
  const room = 'room' in candidate ? candidate.room : null;
  const summaryRaw = 'summary' in candidate ? candidate.summary : null;
  if (typeof room !== 'string' || !isSummary(summaryRaw)) {
    return { ok: false, reason: 'セーブの内容が読めません。' };
  }
  if (summaryRaw.formatVersion !== SAVE_FORMAT_VERSION) {
    return { ok: false, reason: `形式が違います（v${summaryRaw.formatVersion}）。` };
  }
  if (summaryRaw.boardVersion !== BOARD_VERSION) {
    return { ok: false, reason: '盤面のバージョンが違います。' };
  }
  if (summaryRaw.protocolVersion !== PROTOCOL_VERSION) {
    return { ok: false, reason: 'ゲームのバージョンが違います。' };
  }
  const parsedRoom = parseRoomJson(room);
  if (!parsedRoom.ok) return { ok: false, reason: parsedRoom.error.message };
  if (!roomInfo(room).hasState) return { ok: false, reason: 'ゲームの状態が入っていません。' };
  const slot = freeSlots.shift();
  if (slot === undefined) return { ok: false, reason: '空きスロットがありません。' };
  return {
    ok: true,
    summary: {
      ...summaryRaw,
      id: manualSaveId(slot),
      kind: 'manual',
      slot,
      label: normalizeLabel(summaryRaw.label) || '読み込み',
      boardVersion: BOARD_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      formatVersion: SAVE_FORMAT_VERSION,
    },
    room,
  };
}

/**
 * Import a downloaded JSON file. Accepts a bundle (`kind: 'saves'`) or one exported save.
 * Each save lands in the lowest free manual slot; incompatible files are skipped with a reason.
 */
export function importSaves(text: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      imported: [],
      skipped: [],
      error: { code: 'invalid', message: 'ファイルが JSON として読めません。' },
    };
  }
  if (!parsed || typeof parsed !== 'object') {
    return {
      ok: false,
      imported: [],
      skipped: [],
      error: { code: 'invalid', message: 'セーブファイルではありません。' },
    };
  }
  let candidates: unknown[] = [];
  const isBundle = 'app' in parsed && parsed.app === 'fable-tycoon' && 'saves' in parsed && Array.isArray(parsed.saves);
  if (isBundle && 'saves' in parsed && Array.isArray(parsed.saves)) {
    candidates = parsed.saves;
  } else if ('room' in parsed && typeof parsed.room === 'string') {
    candidates = [parsed];
  } else if ('saves' in parsed && Array.isArray(parsed.saves)) {
    candidates = parsed.saves;
  }
  if (candidates.length === 0) {
    return {
      ok: false,
      imported: [],
      skipped: [],
      error: { code: 'invalid', message: 'このファイルはセーブデータではありません。' },
    };
  }
  const index = readIndex();
  const used = new Set(index.saves.filter((save) => save.kind === 'manual').map((save) => save.slot));
  const freeSlots: number[] = [];
  for (let slot = 1; slot <= MANUAL_SLOT_COUNT; slot += 1) {
    if (!used.has(slot)) freeSlots.push(slot);
  }
  const imported: SaveSummary[] = [];
  const skipped: { label: string; reason: string }[] = [];
  let workingIndex = index;
  for (const candidate of candidates) {
    const result = importCandidate(candidate, freeSlots);
    if (!result.ok) {
      skipped.push({ label: candidateLabel(candidate), reason: result.reason });
      continue;
    }
    const payload: SavePayload = { formatVersion: SAVE_FORMAT_VERSION, summary: result.summary, room: result.room };
    const nextIndex = upsertSummary(workingIndex, result.summary);
    const write = commit(saveKey(result.summary.id), JSON.stringify(payload), nextIndex, result.summary.id);
    if (!write.ok) {
      skipped.push({ label: result.summary.label || 'セーブ', reason: write.error?.message ?? '保存できませんでした。' });
      continue;
    }
    imported.push(result.summary);
    workingIndex = nextIndex;
  }
  if (imported.length === 0) {
    const reason = skipped[0]?.reason ?? '読み込めるセーブがありませんでした。';
    return {
      ok: false,
      imported,
      skipped,
      error: { code: skipped.length > 0 ? 'invalid' : 'missing', message: reason },
    };
  }
  return { ok: true, imported, skipped };
}