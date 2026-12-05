import { afterEach, describe, expect, it, vi } from 'vitest';
import { reachableInExactly } from '../core/graph';
import { GAME_DATA } from '../data/index';
import { createLocal, resumeLocal } from './local-session';
import legacySave from './__fixtures__/legacy-54c-20y.json';
import { BOARD_VERSION } from './board-version';
import type { PublicState } from './protocol';
import { PROTOCOL_VERSION } from './protocol';
import {
  AUTO_SLOT_COUNT,
  LEGACY_SAVE_KEY,
  MANUAL_SLOT_COUNT,
  SAVE_FORMAT_VERSION,
  SAVE_IMPORT_MAX_CHARS,
  SAVE_KEY_PREFIX,
  SAVE_ROOM_MAX_CHARS,
  buildSummary,
  classifyBoardVersion,
  deleteSave,
  exportSaves,
  formatImportOutcome,
  importIssueText,
  importSaves,
  listBrokenSaves,
  listSaves,
  manualSaveId,
  migrateLegacySave,
  onSaveIssue,
  previewImport,
  readSave,
  renameSave,
  reportSaveIssue,
  saveCompatibilityIssue,
  writeAutoSave,
  writeManualSave,
  type ImportIssue,
  type ImportIssueCode,
  type SaveSummary,
  type WriteResult,
} from './saveStore';

const INDEX_KEY = 'fable.save.v2.index';

// ---------------------------------------------------------------- fake storage

interface FakeStorage {
  storage: Storage;
  map: Map<string, string>;
  ops: string[];
  used(): number;
  setLimit(bytes: number): void;
  failNextIndexWrite(): void;
}

function installStorage(limit = Number.POSITIVE_INFINITY): FakeStorage {
  const map = new Map<string, string>();
  const ops: string[] = [];
  let usedBytes = 0;
  let cap = limit;
  let indexWriteFails = false;
  const recompute = (): number => {
    let total = 0;
    for (const [key, value] of map) total += key.length + value.length;
    return total;
  };
  const storage = {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      if (key === INDEX_KEY && indexWriteFails) {
        indexWriteFails = false;
        throw new Error('QuotaExceededError');
      }
      const next = String(value);
      const before = (map.get(key)?.length ?? 0) + key.length;
      const after = next.length + key.length;
      if (usedBytes - before + after > cap) throw new Error('QuotaExceededError');
      map.set(key, next);
      ops.push(`set:${key}`);
      usedBytes = recompute();
    },
    removeItem: (key: string) => {
      if (map.delete(key)) ops.push(`del:${key}`);
      usedBytes = recompute();
    },
    clear: () => {
      map.clear();
      usedBytes = 0;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  return {
    storage: storage as unknown as Storage,
    map,
    ops,
    used: () => usedBytes,
    setLimit: (bytes: number) => {
      cap = bytes;
    },
    failNextIndexWrite: () => {
      indexWriteFails = true;
    },
  };
}

const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

afterEach(() => {
  vi.useRealTimers();
  if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

// ---------------------------------------------------------------- fixtures

function fakeState(overrides: Partial<PublicState> = {}): PublicState {
  const state = {
    version: 1,
    year: 3,
    month: 7,
    round: 21,
    current: 0,
    phase: { t: 'turn_start' },
    config: { years: 20, players: [] },
    players: [
      { id: 0, name: 'ももたろう', characterId: 'momotaro', isCpu: false, cpuLevel: 2, cash: 500, nodeId: 'c:tokyo', cards: [], skipTurns: 0, goals: 2 },
      { id: 1, name: 'アリス', characterId: 'alice', isCpu: true, cpuLevel: 2, cash: 320, nodeId: 'c:osaka', cards: [], skipTurns: 0, goals: 1 },
    ],
    owner: {},
    priceMod: {},
    industryMods: [],
    destination: 'paris',
    piper: { holder: null, level: 1, heldTurns: 0 },
    usedOnceEvents: [],
    activeEventId: null,
    assetHistory: [],
    cityMods: [],
  };
  return { ...state, ...overrides } as unknown as PublicState;
}

function fakeRoom(state: PublicState = fakeState(), seatKinds: string[] = ['human', 'cpu']): string {
  return JSON.stringify({
    v: 1,
    roomId: 'LOCAL',
    status: 'playing',
    settings: { years: 20, turnSeconds: 0, visibility: 'private' },
    seats: seatKinds.map((kind, index) => ({
      index,
      kind,
      name: `P${index}`,
      characterId: state.players[index]?.characterId ?? null,
    })),
    state,
  });
}

function autoSave(gameId: string, size = 1): WriteResult {
  return writeAutoSave({
    gameId,
    room: fakeRoom(fakeState({ year: 3 + size })),
    state: fakeState({ year: 3 + size }),
    context: { mode: 'solo', years: 20, label: '' },
    createdAt: Date.now(),
  });
}

/** A valid room plus inert padding: size-limit tests keep the real snapshot shape. */
function paddedRoom(state: PublicState = fakeState(), chars = 0): string {
  const room = JSON.parse(fakeRoom(state)) as Record<string, unknown>;
  room.pad = 'x'.repeat(chars);
  return JSON.stringify(room);
}

function saveFile(summary: unknown, room: string): string {
  return JSON.stringify({
    app: 'fable-tycoon',
    v: SAVE_FORMAT_VERSION,
    kind: 'saves',
    exportedAt: Date.now(),
    saves: [{ formatVersion: SAVE_FORMAT_VERSION, summary, room }],
  });
}

function manualSummary(slot = 1): SaveSummary {
  return buildSummary({
    id: manualSaveId(slot),
    kind: 'manual',
    slot,
    gameId: `import-${slot}`,
    label: '取り込み',
    createdAt: Date.now(),
    state: fakeState(),
    mode: 'solo',
    years: 20,
  });
}

function fiveAutos(): string[] {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const ids: string[] = [];
  for (let index = 0; index < AUTO_SLOT_COUNT; index += 1) {
    ids.push(`game-${index}`);
    expect(autoSave(ids[index]).ok).toBe(true);
    vi.advanceTimersByTime(1000);
  }
  return ids;
}

// ---------------------------------------------------------------- summary

describe('save summary', () => {
  it('records players, leader, unlimited years and a pinned final year', () => {
    const state = fakeState({
      config: { years: 0, players: [] },
      finalYear: 7,
      year: 5,
      month: 2,
      round: 40,
    });
    state.players[1].cash = 900;
    const summary = buildSummary({
      id: 'manual:1',
      kind: 'manual',
      slot: 1,
      gameId: 'g',
      label: '  20年   最終盤 ',
      createdAt: 1,
      savedAt: 2,
      state,
      mode: 'hotseat',
      years: 0,
    });
    expect(summary.years).toBe(0);
    expect(summary.unlimited).toBe(true);
    expect(summary.finalYear).toBe(7);
    expect(summary.leaderId).toBe(1);
    expect(summary.players[0].worth).toBe(500);
    expect(summary.players[1].worth).toBe(900);
    expect(summary.mode).toBe('hotseat');
    expect(summary.label).toBe('20年 最終盤');
    expect(summary.year).toBe(5);
    expect(summary.month).toBe(2);
    expect(summary.round).toBe(40);
  });
});

// ---------------------------------------------------------------- rotation

describe('autosave rotation', () => {
  it('keeps the newest 5 autosaves and deletes older payloads', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fake = installStorage();
    const ids: string[] = [];
    for (let index = 0; index < AUTO_SLOT_COUNT + 2; index += 1) {
      ids.push(`game-${index}`);
      const result = autoSave(ids[index]);
      expect(result.ok).toBe(true);
      vi.advanceTimersByTime(1000);
    }
    const saves = listSaves();
    expect(saves).toHaveLength(AUTO_SLOT_COUNT);
    expect(saves.map((save) => save.gameId)).toEqual(ids.slice(-AUTO_SLOT_COUNT).reverse());
    for (const dropped of ids.slice(0, 2)) {
      expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:${dropped}`)).toBe(false);
    }
  });

  it('updates one slot while a game is running instead of creating new ones', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    installStorage();
    autoSave('running', 1);
    vi.advanceTimersByTime(1000);
    autoSave('running', 2);
    vi.advanceTimersByTime(1000);
    autoSave('running', 3);
    const saves = listSaves();
    expect(saves).toHaveLength(1);
    expect(saves[0].gameId).toBe('running');
    expect(saves[0].year).toBe(6);
  });

  it('keeps manual slots apart from autosave rotation', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    installStorage();
    const manual = writeManualSave({
      slot: 2,
      gameId: 'manual-game',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '最終盤' },
    });
    expect(manual.ok).toBe(true);
    for (let index = 0; index < AUTO_SLOT_COUNT + 2; index += 1) {
      autoSave(`auto-${index}`);
      vi.advanceTimersByTime(1000);
    }
    const saves = listSaves();
    expect(saves.filter((save) => save.kind === 'auto')).toHaveLength(AUTO_SLOT_COUNT);
    expect(saves.find((save) => save.id === manualSaveId(2))?.label).toBe('最終盤');
  });
});

// ---------------------------------------------------------------- migration

describe('legacy single-save migration', () => {
  it('moves fable.local into manual slot 1 once', () => {
    const fake = installStorage();
    fake.map.set(
      LEGACY_SAVE_KEY,
      JSON.stringify({ v: 1, boardVersion: BOARD_VERSION, room: fakeRoom(fakeState({ year: 9 })) }),
    );
    const first = migrateLegacySave();
    expect(first.migrated).toBe(true);
    expect(fake.map.has(LEGACY_SAVE_KEY)).toBe(false);
    const saves = listSaves();
    expect(saves).toHaveLength(1);
    expect(saves[0].kind).toBe('manual');
    expect(saves[0].slot).toBe(1);
    expect(saves[0].label).toBe('引きつぎ');
    expect(saves[0].mode).toBe('solo');
    expect(saves[0].year).toBe(9);
    const read = readSave(saves[0].id);
    expect(read.ok).toBe(true);

    const second = migrateLegacySave();
    expect(second.migrated).toBe(false);
    expect(listSaves()).toHaveLength(1);
  });

  it('refuses a legacy save from another board without deleting it', () => {
    const fake = installStorage();
    fake.map.set(
      LEGACY_SAVE_KEY,
      JSON.stringify({ v: 1, boardVersion: 'b00000000', room: fakeRoom() }),
    );
    const result = migrateLegacySave();
    expect(result.migrated).toBe(false);
    expect(result.error?.code).toBe('board');
    expect(fake.map.has(LEGACY_SAVE_KEY)).toBe(true);
    expect(listSaves()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- quota

describe('quota fallback', () => {
  it('drops the oldest autosave and retries the write', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fake = installStorage();
    const messages: string[] = [];
    const unsubscribe = onSaveIssue((message) => messages.push(message));
    try {
      autoSave('oldest');
      vi.advanceTimersByTime(1000);
      autoSave('middle');
      vi.advanceTimersByTime(1000);
      // Only the space already used is available: the next payload must evict an autosave.
      fake.setLimit(fake.used() + 800);
      const result = autoSave('newest');
      expect(result.ok).toBe(true);
      expect(result.dropped).toBe(1);
      const saves = listSaves();
      expect(saves.map((save) => save.gameId)).toEqual(['newest', 'middle']);
      expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:oldest`)).toBe(false);
      expect(messages.some((message) => message.includes('古い自動セーブ'))).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('fails with a quota error when nothing can be dropped', () => {
    const fake = installStorage(3000);
    const result = writeManualSave({
      slot: 1,
      gameId: 'huge',
      room: fakeRoom(fakeState({ year: 20 })).repeat(20),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('quota');
    expect(fake.map.has(`${SAVE_KEY_PREFIX}manual:1`)).toBe(false);
  });

  it('does not delete manual saves while making room for an autosave', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fake = installStorage();
    writeManualSave({
      slot: 3,
      gameId: 'manual-game',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '大事' },
    });
    autoSave('a');
    vi.advanceTimersByTime(1000);
    autoSave('b');
    vi.advanceTimersByTime(1000);
    fake.setLimit(fake.used() + 800);
    const result = autoSave('c');
    expect(result.ok).toBe(true);
    expect(listSaves().find((save) => save.id === manualSaveId(3))).toBeTruthy();
    expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:a`)).toBe(false);
  });

  it('keeps all five autosaves when an import cannot fit', () => {
    const fake = installStorage(50_000);
    const ids = fiveAutos();
    const before = listSaves().map((save) => save.id).sort();

    // 60,000 chars is below the per-slot cap but above this storage's quota.
    const result = importSaves(saveFile(manualSummary(1), paddedRoom(fakeState(), 60_000)));

    expect(result.ok).toBe(false);
    expect(result.imported).toHaveLength(0);
    expect(result.error?.code).toBe('quota');
    expect(result.error?.message).toContain('収ま');
    expect(listSaves().map((save) => save.id).sort()).toEqual(before);
    expect(listSaves()).toHaveLength(AUTO_SLOT_COUNT);
    for (const id of ids) {
      expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:${id}`)).toBe(true);
      expect(readSave(`auto:${id}`).ok).toBe(true);
    }
    expect(readSave(manualSaveId(1)).ok).toBe(false);
  });

  it('keeps all five autosaves when an oversized autosave cannot be written', () => {
    const fake = installStorage(50_000);
    const ids = fiveAutos();
    const before = listSaves().map((save) => save.id).sort();

    const result = writeAutoSave({
      gameId: 'huge',
      room: paddedRoom(fakeState(), 60_000),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
      createdAt: Date.now(),
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('quota');
    expect(listSaves().map((save) => save.id).sort()).toEqual(before);
    for (const id of ids) expect(readSave(`auto:${id}`).ok).toBe(true);
    expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:huge`)).toBe(false);
  });

  it('writes the sixth autosave and its index before rotating the oldest out', () => {
    const fake = installStorage();
    fiveAutos();
    fake.ops.length = 0;

    expect(autoSave('sixth').ok).toBe(true);

    const newPayload = fake.ops.indexOf(`set:${SAVE_KEY_PREFIX}auto:sixth`);
    const newIndex = fake.ops.lastIndexOf(`set:${INDEX_KEY}`);
    const droppedOldest = fake.ops.indexOf(`del:${SAVE_KEY_PREFIX}auto:game-0`);
    expect(newPayload).toBeGreaterThanOrEqual(0);
    expect(newIndex).toBeGreaterThan(newPayload);
    expect(droppedOldest).toBeGreaterThan(newIndex);
  });

  it('keeps five autosaves when the sixth needs exactly one quota eviction', () => {
    const fake = installStorage();
    fiveAutos();
    fake.setLimit(fake.used() + 800);

    const result = autoSave('sixth');

    expect(result.ok).toBe(true);
    const saves = listSaves();
    expect(saves).toHaveLength(AUTO_SLOT_COUNT);
    expect(saves.map((save) => save.gameId)).toEqual([
      'sixth',
      'game-4',
      'game-3',
      'game-2',
      'game-1',
    ]);
    expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:game-0`)).toBe(false);
    expect(fake.map.has(`${SAVE_KEY_PREFIX}auto:game-1`)).toBe(true);
  });

  it('rolls the payload back when the index write fails', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'g',
      room: fakeRoom(fakeState({ year: 3 })),
      state: fakeState({ year: 3 }),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const id = manualSaveId(1);
    const key = `${SAVE_KEY_PREFIX}${id}`;
    const previousPayload = fake.map.get(key);
    const previousIndex = fake.map.get(INDEX_KEY);

    fake.failNextIndexWrite();
    const result = writeManualSave({
      slot: 1,
      gameId: 'g',
      room: fakeRoom(fakeState({ year: 9 })),
      state: fakeState({ year: 9 }),
      context: { mode: 'solo', years: 20, label: '失敗' },
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('quota');
    expect(fake.map.get(key)).toBe(previousPayload);
    expect(fake.map.get(INDEX_KEY)).toBe(previousIndex);
    const read = readSave(id);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.payload.summary.year).toBe(3);
  });
});

// ---------------------------------------------------------------- import validation

describe('year-end interview facts', () => {
  it('round-trips a report with facts and still accepts an older report without them', () => {
    installStorage();
    const income = [
      { playerId: 0, amount: 10 },
      { playerId: 1, amount: 20 },
    ];
    const assets = [
      { playerId: 0, total: 500 },
      { playerId: 1, total: 320 },
    ];
    const facts = [
      { playerId: 0, cash: -50, baseline: 400, monopoly: true, returned: false },
      { playerId: 1, cash: 80, baseline: null, monopoly: false, returned: true },
    ];
    const state = fakeState({
      phase: { t: 'year_end', report: { year: 3, income, assets, headline: '世界は今日も格差した。', facts } },
      yearFacts: {
        year: 3,
        seats: [
          { playerId: 0, baseline: 400, monopoly: true, returned: false },
          { playerId: 1, baseline: null, monopoly: false, returned: true },
        ],
      },
    });
    writeManualSave({
      slot: 1,
      gameId: 'year-end-facts',
      room: fakeRoom(state),
      state,
      context: { mode: 'solo', years: 20, label: '取材' },
    });
    const read = readSave(manualSaveId(1));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const stored = JSON.parse(read.payload.room) as {
      state: { phase: { t: string; report?: { facts?: unknown[] } }; yearFacts?: { seats: unknown[] } };
    };
    expect(stored.state.phase.t).toBe('year_end');
    expect(stored.state.phase.report?.facts).toHaveLength(2);
    expect(stored.state.yearFacts?.seats).toHaveLength(2);

    // A save written by the previous build has a year_end report without facts: still valid.
    const oldState = fakeState({
      phase: { t: 'year_end', report: { year: 3, income, assets, headline: '世界は今日も格差した。' } },
    });
    writeManualSave({
      slot: 2,
      gameId: 'year-end-old',
      room: fakeRoom(oldState),
      state: oldState,
      context: { mode: 'solo', years: 20, label: '旧' },
    });
    expect(readSave(manualSaveId(2)).ok).toBe(true);
  });
});

// ---------------------------------------------------------------- import validation

describe('cash history saves', () => {
  it('keeps a recorded breakdown and accepts an older save without it', () => {
    installStorage();
    const state = fakeState({
      assetHistory: [
        [500, 320],
        [520, 310],
      ],
      cashHistory: [
        [120, 90],
        [null, null],
      ],
    });
    const result = importSaves(saveFile(manualSummary(1), fakeRoom(state)));
    expect(result.ok).toBe(true);
    const read = readSave(manualSaveId(1));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const stored = JSON.parse(read.payload.room) as { state: { cashHistory?: unknown[] } };
    expect(stored.state.cashHistory).toHaveLength(2);

    // 旧版のセーブ（項目なし）もそのまま読める。
    const old = fakeState({
      assetHistory: [
        [500, 320],
        [520, 310],
      ],
    });
    const oldResult = importSaves(saveFile(manualSummary(2), fakeRoom(old)));
    expect(oldResult.ok).toBe(true);
    const oldRead = readSave(manualSaveId(2));
    expect(oldRead.ok).toBe(true);
    if (!oldRead.ok) return;
    const oldStored = JSON.parse(oldRead.payload.room) as { state: { cashHistory?: unknown[] } };
    expect(oldStored.state.cashHistory).toBeUndefined();
  });

  it('thins assetHistory and cashHistory together above the cap', () => {
    installStorage();
    const state = fakeState();
    state.assetHistory = Array.from({ length: 300 }, (_, index) => [index, index + 1]);
    state.cashHistory = Array.from({ length: 300 }, (_, index) => [index - 100, null]);
    const result = importSaves(saveFile(manualSummary(1), fakeRoom(state)));
    expect(result.ok).toBe(true);
    const read = readSave(manualSaveId(1));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const stored = JSON.parse(read.payload.room) as {
      state: { assetHistory: number[][]; cashHistory: Array<Array<number | null>> };
    };
    expect(stored.state.assetHistory.length).toBeLessThanOrEqual(240);
    expect(stored.state.cashHistory).toHaveLength(stored.state.assetHistory.length);
    expect(stored.state.assetHistory[0]).toEqual([0, 1]);
    expect(stored.state.cashHistory[0]).toEqual([-100, null]);
  });

  it('pads a half-written series with unrecorded months instead of rejecting the save', () => {
    installStorage();
    const state = fakeState({
      assetHistory: [
        [500, 320],
        [520, 310],
      ],
      cashHistory: [[120, 90]],
    });
    const result = importSaves(saveFile(manualSummary(1), fakeRoom(state)));
    expect(result.ok).toBe(true);
    const read = readSave(manualSaveId(1));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const stored = JSON.parse(read.payload.room) as { state: { cashHistory?: Array<Array<number | null>> } };
    expect(stored.state.cashHistory).toHaveLength(2);
    expect(stored.state.cashHistory?.[0]).toEqual([120, 90]);
    expect(stored.state.cashHistory?.[1]).toEqual([null, null]);
  });
});

// ---------------------------------------------------------------- import validation

describe('import validation', () => {
  it('rejects a summary whose player entry is not an object', () => {
    installStorage();
    const summary = manualSummary(1);
    (summary as unknown as { players: unknown[] }).players = [null];

    const result = importSaves(saveFile(summary, fakeRoom()));

    expect(result.ok).toBe(false);
    expect(result.imported).toHaveLength(0);
    expect(result.skipped[0]?.reason).toContain('読めません');
    expect(listSaves()).toHaveLength(0);
  });

  it('rejects a room whose state is an empty object', () => {
    installStorage();
    const room = JSON.stringify({ ...(JSON.parse(fakeRoom()) as Record<string, unknown>), state: {} });

    const result = importSaves(saveFile(manualSummary(1), room));

    expect(result.ok).toBe(false);
    expect(result.imported).toHaveLength(0);
    expect(result.skipped[0]?.reason).toContain('壊れています');
    expect(listSaves()).toHaveLength(0);
  });

  it('requires the bundle envelope to be fable-tycoon v2 saves', () => {
    installStorage();
    const envelopes = [
      { app: 'other', v: SAVE_FORMAT_VERSION, kind: 'saves', saves: [] },
      { app: 'fable-tycoon', v: SAVE_FORMAT_VERSION + 1, kind: 'saves', saves: [] },
      { app: 'fable-tycoon', v: SAVE_FORMAT_VERSION, kind: 'backup', saves: [] },
      { app: 'fable-tycoon', v: SAVE_FORMAT_VERSION, kind: 'saves', saves: 'x' },
    ];
    for (const envelope of envelopes) {
      const result = importSaves(JSON.stringify(envelope));
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain('形式');
    }
    expect(listSaves()).toHaveLength(0);
  });

  it('enforces the file, slot and count caps before writing', () => {
    const fake = installStorage();
    const before = new Map(fake.map);

    const tooBig = importSaves('x'.repeat(SAVE_IMPORT_MAX_CHARS + 1));
    expect(tooBig.ok).toBe(false);
    expect(tooBig.error?.message).toContain('大きすぎ');

    const tooTall = importSaves(saveFile(manualSummary(1), paddedRoom(fakeState(), SAVE_ROOM_MAX_CHARS + 1)));
    expect(tooTall.ok).toBe(false);
    expect(tooTall.skipped[0]?.reason).toContain('大きすぎ');

    const tooMany = importSaves(
      JSON.stringify({ app: 'fable-tycoon', v: SAVE_FORMAT_VERSION, kind: 'saves', saves: new Array(51).fill(null) }),
    );
    expect(tooMany.ok).toBe(false);
    expect(tooMany.error?.message).toContain('件数');

    expect(fake.map).toEqual(before);
  });

  it('skips a malformed stored entry instead of breaking the save list', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'g',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '元気' },
    });
    const badId = manualSaveId(2);
    const badSummary = manualSummary(2);
    (badSummary as unknown as { players: unknown[] }).players = [null];
    fake.map.set(
      `${SAVE_KEY_PREFIX}${badId}`,
      JSON.stringify({ formatVersion: SAVE_FORMAT_VERSION, summary: badSummary, room: fakeRoom() }),
    );
    const rawIndex = JSON.parse(fake.map.get(INDEX_KEY) as string) as { saves: unknown[] };
    rawIndex.saves.push(badSummary);
    fake.map.set(INDEX_KEY, JSON.stringify(rawIndex));

    expect(() => listSaves()).not.toThrow();
    const saves = listSaves();
    expect(saves).toHaveLength(1);
    expect(saves[0].id).toBe(manualSaveId(1));
    expect(readSave(badId).ok).toBe(false);

    expect(listBrokenSaves().map((entry) => entry.id)).toContain(badId);

    deleteSave(badId);
    expect(fake.map.has(`${SAVE_KEY_PREFIX}${badId}`)).toBe(false);
    expect(listBrokenSaves()).toHaveLength(0);
    expect(listSaves()).toHaveLength(1);
  });

  it('accepts a real local game snapshot through the deep validator', () => {
    installStorage();
    const session = createLocal({
      players: [
        { name: '検証', characterId: 'momotaro', isCpu: false },
        { name: 'CPU', characterId: 'alice', isCpu: true, cpuLevel: 2 },
      ],
      years: 3,
    });
    session.close();

    const saves = listSaves();
    expect(saves).toHaveLength(1);
    const read = readSave(saves[0].id);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.payload.summary.players).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- live-version compatibility

describe('live build (54c788a) saves', () => {
  it('migrates and resumes a genuine 20-year live-era save', () => {
    const fake = installStorage();
    fake.map.set(LEGACY_SAVE_KEY, JSON.stringify(legacySave));

    const result = migrateLegacySave();

    expect(result.migrated).toBe(true);
    const saves = listSaves();
    expect(saves).toHaveLength(1);
    const read = readSave(saves[0].id);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const stored = JSON.parse(read.payload.room) as { state: { recentEvents: string[]; assetHistory: unknown[] } };
    const original = JSON.parse(legacySave.room).state.recentEvents as string[];
    expect(stored.state.recentEvents).toHaveLength(24);
    expect(stored.state.recentEvents.at(-1)).toBe(original.at(-1));
    expect(stored.state.assetHistory.length).toBeLessThanOrEqual(240);
    const session = resumeLocal({ saveId: saves[0].id });
    expect(session).not.toBeNull();
    session?.close();
  });

  it('imports the same live-era room and trims its unbounded history', () => {
    installStorage();
    const room = JSON.parse(legacySave.room) as {
      state: PublicState & { recentEvents: string[]; assetHistory: number[][] };
    };
    // A 20-year live save is at 240 points; append rows to prove thinning works above the cap.
    while (room.state.assetHistory.length <= 300) {
      room.state.assetHistory.push([...room.state.assetHistory[0]]);
    }
    const summary = buildSummary({
      id: manualSaveId(1),
      kind: 'manual',
      slot: 1,
      gameId: 'legacy-import',
      label: '旧版',
      createdAt: Date.now(),
      state: room.state,
      mode: 'solo',
      years: 20,
    });

    const result = importSaves(saveFile(summary, JSON.stringify(room)));

    expect(result.ok).toBe(true);
    const read = readSave(manualSaveId(1));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const stored = JSON.parse(read.payload.room) as { state: { recentEvents: string[]; assetHistory: unknown[] } };
    expect(stored.state.recentEvents).toHaveLength(24);
    expect(stored.state.assetHistory.length).toBeLessThanOrEqual(240);
    expect(stored.state.assetHistory.length).toBeGreaterThan(0);
  });

  it('rejects broken history content after normalization', () => {
    installStorage();
    const room = JSON.parse(legacySave.room) as { state: Record<string, unknown> };
    room.state.recentEvents = [1, 2, 3];
    const result = importSaves(saveFile(manualSummary(1), JSON.stringify(room)));
    expect(result.ok).toBe(false);
    expect(result.imported).toHaveLength(0);
    expect(listSaves()).toHaveLength(0);
  });
});

describe('engine-produced phase shapes', () => {
  it('accepts the 54-option move phase the live board produces at 南京 / dice 5', () => {
    installStorage();
    const options = reachableInExactly(GAME_DATA, 'c:nanjing', 5);
    expect(options.length).toBe(54);
    const state = fakeState({
      phase: { t: 'choose_dest', roll: 5, options, dice: 1 } as PublicState['phase'],
    });
    const result = writeManualSave({
      slot: 1,
      gameId: 'options',
      room: fakeRoom(state),
      state,
      context: { mode: 'solo', years: 20, label: '' },
    });
    expect(result.ok).toBe(true);
    expect(readSave(manualSaveId(1)).ok).toBe(true);
  });

  it('accepts a takeover target list covering every property', () => {
    installStorage();
    const options = GAME_DATA.cities.flatMap((city) =>
      city.properties.map((property) => `p:${property.id}`),
    );
    const state = fakeState({
      phase: { t: 'card_target', cardId: 'takeover', options } as PublicState['phase'],
    });
    const result = writeManualSave({
      slot: 1,
      gameId: 'takeover',
      room: fakeRoom(state),
      state,
      context: { mode: 'solo', years: 20, label: '' },
    });
    expect(result.ok).toBe(true);
    expect(readSave(manualSaveId(1)).ok).toBe(true);
  });
});

// ---------------------------------------------------------------- versions

describe('version checks', () => {
  it('lists but refuses a save from another board', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'g',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const id = manualSaveId(1);
    const key = `${SAVE_KEY_PREFIX}${id}`;
    const payload = JSON.parse(fake.map.get(key) as string) as { summary: { boardVersion: string } };
    payload.summary.boardVersion = 'b-deadbeef';
    fake.map.set(key, JSON.stringify(payload));
    // The index still carries the old version too, so the list can explain it.
    const index = JSON.parse(fake.map.get('fable.save.v2.index') as string) as {
      saves: { boardVersion: string }[];
    };
    for (const entry of index.saves) entry.boardVersion = 'b-deadbeef';
    fake.map.set('fable.save.v2.index', JSON.stringify(index));

    const saves = listSaves();
    expect(saves).toHaveLength(1);
    const read = readSave(id);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.code).toBe('board');
      expect(read.error.message).toContain('盤面');
    }
  });

  it('refuses a save from another protocol version with both versions in the message', () => {
    const fake = installStorage();
    const summary = buildSummary({
      id: manualSaveId(1),
      kind: 'manual',
      slot: 1,
      gameId: 'g',
      label: '',
      createdAt: Date.now(),
      state: fakeState(),
      mode: 'solo',
      years: 20,
    });
    summary.protocolVersion = PROTOCOL_VERSION - 1;
    fake.map.set(
      `${SAVE_KEY_PREFIX}${summary.id}`,
      JSON.stringify({ formatVersion: 2, summary, room: fakeRoom() }),
    );
    fake.map.set('fable.save.v2.index', JSON.stringify({ v: 1, saves: [summary] }));
    const read = readSave(summary.id);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.code).toBe('protocol');
      expect(read.error.message).toContain(`v${PROTOCOL_VERSION}`);
    }
  });
});

// ---------------------------------------------------------------- export / import

describe('export and import', () => {
  it('round-trips every save through a JSON file', () => {
    const first = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'manual-game',
      room: fakeRoom(fakeState({ year: 12 })),
      state: fakeState({ year: 12 }),
      context: { mode: 'solo', years: 20, label: 'スロット1' },
    });
    writeAutoSave({
      gameId: 'auto-game',
      room: fakeRoom(fakeState({ year: 8 })),
      state: fakeState({ year: 8 }),
      context: { mode: 'solo', years: 20, label: '' },
      createdAt: Date.now(),
    });
    const exported = exportSaves();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.count).toBe(2);
    const rooms = listSaves().map((save) => {
      const read = readSave(save.id);
      return read.ok ? read.payload.room : '';
    });

    first.storage.clear();
    const imported = importSaves(exported.text);
    expect(imported.ok).toBe(true);
    expect(imported.imported).toHaveLength(2);
    const importedRooms = listSaves().map((save) => {
      const read = readSave(save.id);
      return read.ok ? read.payload.room : '';
    });
    expect(importedRooms.sort()).toEqual(rooms.sort());
  });

  it('rejects garbage and incompatible files with reasons', () => {
    installStorage();
    expect(importSaves('not json').ok).toBe(false);
    expect(importSaves('{"hello":1}').error?.code).toBe('invalid');

    installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'g',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const exported = exportSaves();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const file = JSON.parse(exported.text) as { saves: { summary: { boardVersion: string } }[] };
    file.saves[0].summary.boardVersion = 'b-other';
    const result = importSaves(JSON.stringify(file));
    expect(result.ok).toBe(false);
    expect(result.skipped[0]?.reason).toContain('盤面');
  });

  it('reports full manual slots instead of overwriting one', () => {
    installStorage();
    for (let slot = 1; slot <= MANUAL_SLOT_COUNT; slot += 1) {
      writeManualSave({
        slot,
        gameId: `g${slot}`,
        room: fakeRoom(),
        state: fakeState(),
        context: { mode: 'solo', years: 20, label: `slot ${slot}` },
      });
    }
    const before = listSaves().map((save) => `${save.id}:${save.label}`).sort();
    // A save this device does not have yet: there is no free manual slot for it.
    const result = importSaves(saveFile(manualSummary(1), fakeRoom()));
    expect(result.ok).toBe(false);
    expect(result.skipped[0]?.reason).toContain('空きスロット');
    expect(listSaves().map((save) => `${save.id}:${save.label}`).sort()).toEqual(before);
  });

  it('does not duplicate a save when its own export is imported back', () => {
    installStorage();
    writeManualSave({
      slot: 2,
      gameId: 'same-game',
      room: fakeRoom(fakeState({ year: 5 })),
      state: fakeState({ year: 5 }),
      context: { mode: 'solo', years: 20, label: 'スロット2' },
    });
    writeAutoSave({
      gameId: 'same-game',
      room: fakeRoom(fakeState({ year: 5 })),
      state: fakeState({ year: 5 }),
      context: { mode: 'solo', years: 20, label: '' },
      createdAt: Date.now(),
    });
    const exported = exportSaves();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const before = listSaves().map((save) => `${save.id}:${save.gameId}:${save.savedAt}`).sort();

    // The manual save and the auto save of the same run are both already registered.
    expect(previewImport(exported.text)).toMatchObject({
      ok: true,
      total: 2,
      importable: 0,
      duplicates: 2,
      invalid: 0,
    });
    const result = importSaves(exported.text);
    expect(result.ok).toBe(true);
    expect(result.imported).toHaveLength(0);
    expect(result.duplicates).toBe(2);
    expect(listSaves().map((save) => `${save.id}:${save.gameId}:${save.savedAt}`).sort()).toEqual(before);
  });

  it('imports the same file only once across repeated imports', () => {
    installStorage();
    const file = saveFile(manualSummary(1), fakeRoom());
    const first = importSaves(file);
    expect(first.ok).toBe(true);
    expect(first.imported).toHaveLength(1);
    const second = importSaves(file);
    expect(second.ok).toBe(true);
    expect(second.imported).toHaveLength(0);
    expect(second.duplicates).toBe(1);
    expect(listSaves()).toHaveLength(1);
  });

  it('validates the room JSON inside an imported save', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'g',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const summary = buildSummary({
      id: 'manual:1',
      kind: 'manual',
      slot: 1,
      gameId: 'g',
      label: '',
      createdAt: Date.now(),
      state: fakeState(),
      mode: 'solo',
      years: 20,
    });
    const text = JSON.stringify({ formatVersion: 2, summary, room: '{"v":2}' });
    const result = importSaves(text);
    expect(result.ok).toBe(false);
    expect(result.skipped[0]?.reason).toContain('形式');
    expect(fake.map.size).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- rename / delete

describe('rename and delete', () => {
  it('renames the index and the payload, then deletes both', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 4,
      gameId: 'g',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const id = manualSaveId(4);
    expect(renameSave(id, '  20年  最終盤  ')).toBeNull();
    expect(listSaves()[0].label).toBe('20年 最終盤');
    const read = readSave(id);
    expect(read.ok && read.payload.summary.label).toBe('20年 最終盤');

    deleteSave(id);
    expect(listSaves()).toHaveLength(0);
    expect(fake.map.has(`${SAVE_KEY_PREFIX}${id}`)).toBe(false);
    expect(readSave(id).ok).toBe(false);
  });

  it('throttles repeated identical issue messages', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const messages: string[] = [];
    const unsubscribe = onSaveIssue((message) => messages.push(message));
    try {
      reportSaveIssue('同じ問題');
      reportSaveIssue('同じ問題');
      expect(messages).toHaveLength(1);
      vi.advanceTimersByTime(16_000);
      reportSaveIssue('同じ問題');
      expect(messages).toHaveLength(2);
    } finally {
      unsubscribe();
    }
  });
});
// ---------------------------------------------------------------- card-rule revision

describe('card-rule revision saves', () => {
  it('migrates the previous same-board key without refilling a held card_target card', () => {
    const fake = installStorage();
    const phase = { t: 'card_target', cardId: 'takeover', options: ['p:tokyo-tower'] } as PublicState['phase'];
    const state = fakeState({ phase });
    state.players[0].cards = ['shield'];
    const written = writeManualSave({
      slot: 1,
      gameId: 'migrate-card-target',
      room: fakeRoom(state),
      state,
      context: { mode: 'solo', years: 20, label: '' },
    });
    expect(written.ok).toBe(true);
    const previousKey = BOARD_VERSION.replace(/-s\d+$/, '').replace(/-e\d+$/, '').replace(/-r\d+$/, '');
    const id = manualSaveId(1);
    const key = `${SAVE_KEY_PREFIX}${id}`;
    const payload = JSON.parse(fake.map.get(key) as string) as { summary: { boardVersion: string } };
    payload.summary.boardVersion = previousKey;
    fake.map.set(key, JSON.stringify(payload));
    const index = JSON.parse(fake.map.get('fable.save.v2.index') as string) as {
      saves: { boardVersion: string }[];
    };
    for (const entry of index.saves) entry.boardVersion = previousKey;
    fake.map.set('fable.save.v2.index', JSON.stringify(index));

    const read = readSave(id);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.migratedFrom).toBe(previousKey);
    expect(read.payload.summary.boardVersion).toBe(BOARD_VERSION);
    const stored = JSON.parse(read.payload.room) as { state: { players: { cards: string[] }[]; phase: { t: string } } };
    // The held card was already removed from the hand; migration must not add it back.
    expect(stored.state.players[0].cards).toEqual(['shield']);
    expect(stored.state.phase.t).toBe('card_target');
    const promoted = JSON.parse(fake.map.get(key) as string) as { summary: { boardVersion: string } };
    expect(promoted.summary.boardVersion).toBe(BOARD_VERSION);
    const promotedIndex = JSON.parse(fake.map.get('fable.save.v2.index') as string) as {
      saves: { boardVersion: string }[];
    };
    expect(promotedIndex.saves[0]?.boardVersion).toBe(BOARD_VERSION);
  });

  it('still refuses a different board, and allows an explicit import from the previous key', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'migrate-import',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: 'old' },
    });
    const id = manualSaveId(1);
    const key = `${SAVE_KEY_PREFIX}${id}`;
    const payload = JSON.parse(fake.map.get(key) as string) as {
      summary: { boardVersion: string };
      room: string;
    };
    const previousKey = BOARD_VERSION.replace(/-s\d+$/, '').replace(/-e\d+$/, '').replace(/-r\d+$/, '');

    const other = structuredClone(payload);
    other.summary.boardVersion = 'b-deadbeef';
    fake.map.set(key, JSON.stringify(other));
    expect(readSave(id).ok).toBe(false);

    const imported = importSaves(
      JSON.stringify({
        app: 'fable-tycoon',
        v: SAVE_FORMAT_VERSION,
        kind: 'saves',
        exportedAt: Date.now(),
        saves: [{ ...payload, summary: { ...payload.summary, id: 'manual:5', slot: 5, boardVersion: previousKey } }],
      }),
    );
    expect(imported.ok).toBe(true);
    expect(imported.migrated).toBe(1);
    expect(listSaves().some((save) => save.boardVersion === BOARD_VERSION)).toBe(true);
  });
});

// ---------------------------------------------------------------- character roster revision

describe('character roster revision saves', () => {
  const olderKeys = (): string[] => {
    // 技の作り直し前（-e2）と記事プール追加前の 91 人版（-r2）、実際に公開した 68 人版（-r1）。
    const publishedBeforeSkills = BOARD_VERSION.replace(/-s\d+$/, '');
    const publishedBeforeEvents = publishedBeforeSkills.replace(/-e\d+$/, '');
    const withoutRoster = publishedBeforeEvents.replace(/-r\d+$/, '');
    const publishedRoster = `${withoutRoster}-r1`;
    const withoutYearFacts = withoutRoster.replace(/-y\d+$/, '');
    const bare = withoutYearFacts.replace(/-c\d+$/, '');
    return [
      publishedBeforeSkills,
      `${publishedBeforeEvents}-e1`,
      publishedBeforeEvents,
      publishedRoster,
      withoutRoster,
      withoutYearFacts,
      bare,
    ];
  };

  it('upgrades every published same-board key, including the bare, -c1, -y1, -r1, -r2, -e1 and -e2 builds', () => {
    const fake = installStorage();
    const keys = olderKeys();
    keys.forEach((boardVersion, index) => {
      // 手動スロットは 5 つだけなので、1 つずつ書いては消し、全部のキーを読み直す。
      const slot = 1;
      writeManualSave({
        slot,
        gameId: `migrate-roster-${index}`,
        room: fakeRoom(),
        state: fakeState(),
        context: { mode: 'solo', years: 20, label: '' },
      });
      const id = manualSaveId(slot);
      const key = `${SAVE_KEY_PREFIX}${id}`;
      const payload = JSON.parse(fake.map.get(key) as string) as { summary: { boardVersion: string } };
      payload.summary.boardVersion = boardVersion;
      fake.map.set(key, JSON.stringify(payload));
      const indexRaw = JSON.parse(fake.map.get(INDEX_KEY) as string) as { saves: { id: string; boardVersion: string }[] };
      for (const entry of indexRaw.saves) if (entry.id === id) entry.boardVersion = boardVersion;
      fake.map.set(INDEX_KEY, JSON.stringify(indexRaw));

      const read = readSave(id);
      expect(read.ok, boardVersion).toBe(true);
      if (!read.ok) return;
      expect(read.migratedFrom).toBe(boardVersion);
      expect(read.payload.summary.boardVersion).toBe(BOARD_VERSION);
      deleteSave(id);
    });
  });

  it('does not let a migratable board key skip the wire-version check', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'protocol-hole',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const id = manualSaveId(1);
    const key = `${SAVE_KEY_PREFIX}${id}`;
    const payload = JSON.parse(fake.map.get(key) as string) as {
      summary: { boardVersion: string; protocolVersion: number };
    };
    payload.summary.boardVersion = BOARD_VERSION.replace(/-s\d+$/, '').replace(/-e\d+$/, '').replace(/-r\d+$/, '');
    payload.summary.protocolVersion = PROTOCOL_VERSION - 1;
    fake.map.set(key, JSON.stringify(payload));

    const read = readSave(id);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.code).toBe('protocol');
  });

  it('refuses a save whose state names an unknown character, and still reads known ids', () => {
    const fake = installStorage();
    writeManualSave({
      slot: 1,
      gameId: 'unknown-character',
      room: fakeRoom(),
      state: fakeState(),
      context: { mode: 'solo', years: 20, label: '' },
    });
    const id = manualSaveId(1);
    const key = `${SAVE_KEY_PREFIX}${id}`;
    const payload = JSON.parse(fake.map.get(key) as string) as { room: string };
    const room = JSON.parse(payload.room) as { state: { players: { characterId: string }[] } };
    room.state.players[0].characterId = 'unknown_hero';
    payload.room = JSON.stringify(room);
    fake.map.set(key, JSON.stringify(payload));

    const read = readSave(id);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.code).toBe('corrupt');

    // A new-roster character is a known id now, so the summary, seat and state agree.
    const newState = fakeState({
      players: fakeState().players.map((player, index) =>
        index === 0 ? { ...player, characterId: 'otohime' } : player,
      ),
    });
    writeManualSave({
      slot: 1,
      gameId: 'known-new-character',
      room: fakeRoom(newState),
      state: newState,
      context: { mode: 'solo', years: 20, label: '' },
    });
    const newRead = readSave(manualSaveId(1));
    expect(newRead.ok).toBe(true);
    if (!newRead.ok) return;
    expect(newRead.payload.summary.players[0]?.characterId).toBe('otohime');
    const newRoom = JSON.parse(newRead.payload.room) as {
      seats: { characterId: string | null }[];
      state: { players: { characterId: string }[] };
    };
    expect(newRoom.seats[0]?.characterId).toBe('otohime');
    expect(newRoom.state.players[0]?.characterId).toBe('otohime');

    // An in-progress errand's requester is a character id too: unknown values are refused
    // without changing the stored slot.
    const errandState = fakeState({
      errand: { cityId: 'tokyo', bonus: 20, requester: 'cheshire', title: 'チェシャ猫の頼み', drawnRound: 3 },
    } as Partial<PublicState>);
    writeManualSave({
      slot: 2,
      gameId: 'old-errand',
      room: fakeRoom(errandState),
      state: errandState,
      context: { mode: 'solo', years: 20, label: '' },
    });
    const oldErrandRead = readSave(manualSaveId(2));
    expect(oldErrandRead.ok).toBe(true);
    if (!oldErrandRead.ok) return;
    expect(JSON.parse(oldErrandRead.payload.room).state.errand.requester).toBe('cheshire');

    const slot2Key = `${SAVE_KEY_PREFIX}${manualSaveId(2)}`;
    const broken = JSON.parse(fake.map.get(slot2Key) as string) as { room: string };
    const brokenRoom = JSON.parse(broken.room) as { state: { errand: { requester: string } } };
    brokenRoom.state.errand.requester = 'unknown_hero';
    broken.room = JSON.stringify(brokenRoom);
    fake.map.set(slot2Key, JSON.stringify(broken));
    const before = fake.map.get(slot2Key);
    const refused = readSave(manualSaveId(2));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.code).toBe('corrupt');
    expect(fake.map.get(slot2Key)).toBe(before); // 原本は無変更

    // The same broken payload is refused by file import.
    const brokenPayload = JSON.parse(fake.map.get(slot2Key) as string) as {
      formatVersion: number;
      summary: unknown;
    };
    const file = JSON.stringify({
      app: 'fable-tycoon',
      v: SAVE_FORMAT_VERSION,
      kind: 'saves',
      exportedAt: Date.now(),
      saves: [{ formatVersion: brokenPayload.formatVersion, summary: brokenPayload.summary, room: broken.room }],
    });
    const imported = importSaves(file);
    expect(imported.ok).toBe(false);
    expect(imported.imported).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- import reason wording

describe('import reason classification', () => {
  const CURRENT_BOARD = BOARD_VERSION;
  const HASH = CURRENT_BOARD.slice(0, CURRENT_BOARD.indexOf('-'));
  const issue = (code: ImportIssue['code']): ImportIssue => ({ code, label: 'セーブ', reason: '' });

  it('separates a current key, a migratable old key, an unsupported old key, a newer key and another board', () => {
    expect(classifyBoardVersion(CURRENT_BOARD)).toBe('current');
    expect(classifyBoardVersion(CURRENT_BOARD.replace(/-s\d+$/, ''))).toBe('migratable');
    expect(classifyBoardVersion(`${HASH}-c0`)).toBe('older');
    expect(classifyBoardVersion(`${HASH}-c1-y1-r2-e2-s2`)).toBe('newer');
    // A segment this build does not know can only have been appended by a later build.
    expect(classifyBoardVersion(`${HASH}-c1-y1-r2-e2-s1-z1`)).toBe('newer');
    expect(classifyBoardVersion('bdeadbeef-c1-y1-r2')).toBe('different');
  });

  it('turns the version triple into one plain reason, keeping migratable keys importable', () => {
    const base = {
      formatVersion: SAVE_FORMAT_VERSION,
      boardVersion: CURRENT_BOARD,
      protocolVersion: PROTOCOL_VERSION,
    };
    expect(saveCompatibilityIssue(base)).toBeNull();
    expect(
      saveCompatibilityIssue({ ...base, boardVersion: CURRENT_BOARD.replace(/-s\d+$/, '') }),
    ).toBeNull();
    expect(saveCompatibilityIssue({ ...base, boardVersion: `${HASH}-c0` })).toBe('older-board');
    expect(saveCompatibilityIssue({ ...base, boardVersion: `${HASH}-c1-y1-r2-e2-s2` })).toBe('newer-board');
    expect(saveCompatibilityIssue({ ...base, boardVersion: 'bdeadbeef-c1-y1-r2' })).toBe('different-board');
    expect(saveCompatibilityIssue({ ...base, formatVersion: SAVE_FORMAT_VERSION + 1 })).toBe('newer-format');
    expect(saveCompatibilityIssue({ ...base, formatVersion: SAVE_FORMAT_VERSION - 1 })).toBe('older-format');
    expect(saveCompatibilityIssue({ ...base, protocolVersion: PROTOCOL_VERSION + 1 })).toBe('newer-game');
    expect(saveCompatibilityIssue({ ...base, protocolVersion: PROTOCOL_VERSION - 1 })).toBe('older-game');
  });

  it('writes full, partial and zero-import outcomes as one sentence per reason', () => {
    expect(formatImportOutcome(2, [])).toBe('2 件のセーブを読み込みました。');
    expect(
      formatImportOutcome(3, [issue('older-board'), issue('older-board'), issue('corrupt')]),
    ).toBe(
      '3 件を読み込みました。2 件は古すぎて引きつげない版の対局のため読めませんでした。1 件はセーブデータが壊れているため読めませんでした。',
    );
    expect(formatImportOutcome(0, [issue('older-board'), issue('newer-board')])).toBe(
      '読み込めるセーブがありませんでした。1 件は古すぎて引きつげない版の対局です。1 件はこのアプリより新しい版で作られた対局です（ページを更新すると読めるかもしれません）。',
    );
    expect(formatImportOutcome(1, [], '（1 件は以前の版から引きつぎました）')).toBe(
      '1 件のセーブを読み込みました（1 件は以前の版から引きつぎました）。',
    );
    expect(importIssueText('duplicate')).toBe('同じセーブが既にあるため飛ばしました');
    expect(formatImportOutcome(0, [issue('duplicate'), issue('duplicate')])).toBe(
      '2 件は同じセーブが既にあるため飛ばしました。',
    );
    // A duplicate is not a failure: it is reported after the real reason, in its own sentence.
    expect(formatImportOutcome(1, [issue('newer-board'), issue('duplicate')])).toBe(
      '1 件を読み込みました。1 件はこのアプリより新しい版で作られた対局のため読めませんでした（ページを更新すると読めるかもしれません）。1 件は同じセーブが既にあるため飛ばしました。',
    );
    expect(formatImportOutcome(0, [issue('older-board'), issue('duplicate')])).toBe(
      '読み込めるセーブがありませんでした。1 件は古すぎて引きつげない版の対局です。1 件は同じセーブが既にあるため飛ばしました。',
    );
  });

  it('reads naturally for every reason when some saves were imported', () => {
    const sentences: Record<ImportIssueCode, string> = {
      duplicate: '1 件のセーブを読み込みました。1 件は同じセーブが既にあるため飛ばしました。',
      'not-save': '1 件を読み込みました。1 件はセーブデータの形が違うため読めませんでした。',
      unreadable: '1 件を読み込みました。1 件はセーブの内容が読めないため読めませんでした。',
      'older-format': '1 件を読み込みました。1 件は古すぎて引きつげない形式のセーブのため読めませんでした。',
      'newer-format':
        '1 件を読み込みました。1 件はこのアプリより新しい形式のセーブのため読めませんでした（ページを更新すると読めるかもしれません）。',
      'older-board': '1 件を読み込みました。1 件は古すぎて引きつげない版の対局のため読めませんでした。',
      'newer-board':
        '1 件を読み込みました。1 件はこのアプリより新しい版で作られた対局のため読めませんでした（ページを更新すると読めるかもしれません）。',
      'different-board': '1 件を読み込みました。1 件はこのアプリとは盤面の違う版の対局のため読めませんでした。',
      'older-game': '1 件を読み込みました。1 件は古すぎて引きつげないゲームの版の対局のため読めませんでした。',
      'newer-game':
        '1 件を読み込みました。1 件はこのアプリより新しいゲームの版で作られた対局のため読めませんでした（ページを更新すると読めるかもしれません）。',
      'too-large': '1 件を読み込みました。1 件はセーブデータが大きすぎるため読めませんでした。',
      corrupt: '1 件を読み込みました。1 件はセーブデータが壊れているため読めませんでした。',
      'no-state': '1 件を読み込みました。1 件は対局の状態が入っていないため読めませんでした。',
      'no-slot': '1 件を読み込みました。1 件は空いている手動スロットがないため読めませんでした。',
      quota: '1 件を読み込みました。1 件はこの端末の保存領域が足りないため読めませんでした。',
    };
    for (const [code, expected] of Object.entries(sentences)) {
      expect(formatImportOutcome(1, [issue(code as ImportIssueCode)]), code).toBe(expected);
    }
    // Multiple reasons stay separate sentences, without a nested parenthetical.
    expect(formatImportOutcome(1, [issue('older-board'), issue('no-slot'), issue('newer-board')])).toBe(
      '1 件を読み込みました。1 件は古すぎて引きつげない版の対局のため読めませんでした。1 件は空いている手動スロットがないため読めませんでした。1 件はこのアプリより新しい版で作られた対局のため読めませんでした（ページを更新すると読めるかもしれません）。',
    );
  });

  it('explains an editorial backup and a broken file instead of one generic sentence', () => {
    installStorage();
    const editorial = previewImport(
      JSON.stringify({ format: 'fable-tycoon.editorial', version: 2, clippings: [], cities: [], editions: [] }),
    );
    expect(editorial.ok).toBe(false);
    expect(editorial.error?.message).toContain('寓話経済新聞の記録ファイル');
    expect(editorial.error?.message).toContain('記録のバックアップ');

    expect(previewImport('{ not json').error?.message).toBe('JSON として読めませんでした。');

    const futureEnvelope = previewImport(
      JSON.stringify({ app: 'fable-tycoon', kind: 'saves', v: SAVE_FORMAT_VERSION + 1, saves: [] }),
    );
    expect(futureEnvelope.error?.message).toContain('新しい形式');
  });

  it('keeps per-candidate reasons and reports a future board key as newer, not as a generic board error', () => {
    installStorage();
    const summary = manualSummary(1);
    const future = JSON.stringify({
      app: 'fable-tycoon',
      v: SAVE_FORMAT_VERSION,
      kind: 'saves',
      exportedAt: Date.now(),
      saves: [
        {
          formatVersion: SAVE_FORMAT_VERSION,
          summary: {
            ...summary,
            boardVersion: `${HASH}-c1-y1-r2-e2-s2`,
            savedAt: Date.now(),
          },
          room: fakeRoom(),
        },
      ],
    });
    const preview = previewImport(future);
    expect(preview.ok).toBe(true);
    expect(preview.importable).toBe(0);
    expect(preview.issues[0]?.code).toBe('newer-board');
    const result = importSaves(future);
    expect(result.ok).toBe(false);
    expect(result.problems[0]?.code).toBe('newer-board');
    expect(result.error?.message).toContain('ページを更新');
  });
});
