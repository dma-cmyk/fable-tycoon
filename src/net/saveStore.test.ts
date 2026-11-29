import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOARD_VERSION } from './board-version';
import type { PublicState } from './protocol';
import { PROTOCOL_VERSION } from './protocol';
import {
  AUTO_SLOT_COUNT,
  LEGACY_SAVE_KEY,
  MANUAL_SLOT_COUNT,
  SAVE_KEY_PREFIX,
  buildSummary,
  deleteSave,
  exportSaves,
  importSaves,
  listSaves,
  manualSaveId,
  migrateLegacySave,
  onSaveIssue,
  readSave,
  renameSave,
  reportSaveIssue,
  writeAutoSave,
  writeManualSave,
  type WriteResult,
} from './saveStore';

// ---------------------------------------------------------------- fake storage

interface FakeStorage {
  storage: Storage;
  map: Map<string, string>;
  used(): number;
  setLimit(bytes: number): void;
}

function installStorage(limit = Number.POSITIVE_INFINITY): FakeStorage {
  const map = new Map<string, string>();
  let usedBytes = 0;
  let cap = limit;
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
      const next = String(value);
      const before = (map.get(key)?.length ?? 0) + key.length;
      const after = next.length + key.length;
      if (usedBytes - before + after > cap) throw new Error('QuotaExceededError');
      map.set(key, next);
      usedBytes = recompute();
    },
    removeItem: (key: string) => {
      map.delete(key);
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
    used: () => usedBytes,
    setLimit: (bytes: number) => {
      cap = bytes;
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
      { id: 0, name: 'ももたろう', characterId: 'momotaro', isCpu: false, cpuLevel: 2, cash: 500, nodeId: 'c:a', cards: [], skipTurns: 0, goals: 2 },
      { id: 1, name: 'アリス', characterId: 'alice', isCpu: true, cpuLevel: 2, cash: 320, nodeId: 'c:b', cards: [], skipTurns: 0, goals: 1 },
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
    seats: seatKinds.map((kind, index) => ({ index, kind, name: `P${index}` })),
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
    const exported = exportSaves();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const before = listSaves().map((save) => `${save.id}:${save.label}`).sort();
    const result = importSaves(exported.text);
    expect(result.ok).toBe(false);
    expect(result.skipped[0]?.reason).toContain('空きスロット');
    expect(listSaves().map((save) => `${save.id}:${save.label}`).sort()).toEqual(before);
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
      id: 'x',
      kind: 'manual',
      slot: null,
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