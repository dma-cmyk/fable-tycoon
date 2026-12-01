import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlayerSetup } from '../core/types';
import { createLocal, type LocalEditorialSessionInfo } from '../net/local-session';
import { PROTOCOL_VERSION } from '../net/protocol';
import { SAVE_FORMAT_VERSION } from '../net/saveStore';

const PLAYERS: PlayerSetup[] = [
  { name: 'あなた', characterId: 'momotaro', isCpu: false },
  { name: '赤ずきん', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
];

let store: Map<string, string>;
let descriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  store = new Map();
  descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(String(key), String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
});

afterEach(() => {
  if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

describe('theme is a browser-only launch option', () => {
  it('never leaks into lobby settings, GameConfig, the normal save payload, or P2P state', () => {
    const seen: { info: LocalEditorialSessionInfo | null } = { info: null };
    const session = createLocal({
      players: PLAYERS,
      years: 1,
      themeId: 'sokutatsu',
      editorial: {
        session: (value) => {
          seen.info = value;
        },
        adopted: () => undefined,
      },
    });
    try {
      const info = seen.info;
      expect(info).not.toBeNull();
      if (!info) throw new Error('editorial session info was not delivered');
      expect(info.themeId).toBe('sokutatsu');
      expect(info.resumed).toBe(false);
      // Lobby settings are the room's own contract (years / timer / visibility only).
      expect(Object.keys(session.lobby()?.settings ?? {}).sort()).toEqual(['turnSeconds', 'visibility', 'years']);
      expect(JSON.stringify(session.lobby()?.settings)).not.toContain('sokutatsu');
      // The public state carries GameConfig without any editorial option.
      expect(JSON.stringify(info.state.config)).not.toContain('sokutatsu');
      expect(JSON.stringify(info.state.config)).not.toContain('theme');
      // The normal save payload (autosave + index) is untouched.
      const saved = [...store.entries()].map(([key, value]) => `${key}\n${value}`).join('\n');
      expect(saved.length).toBeGreaterThan(0);
      expect(saved).not.toContain('sokutatsu');
      expect(saved).not.toContain('themeId');
      // The in-game save capture (room serialization) is also clean.
      expect(JSON.stringify(session.captureLocal())).not.toContain('sokutatsu');
      expect(JSON.stringify(session.captureLocal())).not.toContain('themeId');
      // Constants the editorial layer must not change.
      expect(PROTOCOL_VERSION).toBe(2);
      expect(SAVE_FORMAT_VERSION).toBe(2);
    } finally {
      session.close();
    }
  });

  it('still starts and records a normal save when the editorial hook throws synchronously', () => {
    const session = createLocal({
      players: PLAYERS,
      years: 1,
      themeId: 'sokutatsu',
      editorial: {
        session: () => {
          throw new Error('probe: record layer failed');
        },
        adopted: () => {
          throw new Error('probe: record layer failed');
        },
      },
    });
    try {
      const snapshot = session.appliedOrder();
      expect(snapshot).not.toBeNull();
      expect(store.size).toBeGreaterThan(0);
    } finally {
      session.close();
    }
  });
});