import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlayerSetup } from '../core/types';
import { createLocal, createScenarioLocal, type LocalEditorialSessionInfo } from '../net/local-session';
import { SCENARIOS } from './definitions';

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

describe('local scenario factory', () => {
  it('starts a fixed human + Lv2 CPU room from the definition and writes no normal save', () => {
    for (const def of SCENARIOS) {
      const seen: { info: LocalEditorialSessionInfo | null } = { info: null };
      const session = createScenarioLocal(def.id, {
        editorial: {
          session: (value) => {
            seen.info = value;
          },
          adopted: () => undefined,
        },
      });
      try {
        expect(session.scenario).toEqual({ id: def.id, revision: def.revision });
        expect(session.mode).toBe('local');
        expect(session.mySeats()).toEqual([0]);
        expect(session.captureLocal()).toBeNull();
        expect(session.saveToSlot(1, 'probe')).toEqual({
          ok: false,
          error: '特別号は途中保存できません。',
        });
        expect(store.size).toBe(0);
        expect(session.lobby()?.settings).toEqual({ years: def.years, turnSeconds: 0, visibility: 'private' });
        expect(seen.info).not.toBeNull();
        if (!seen.info) throw new Error('editorial session info was not delivered');
        const captured: LocalEditorialSessionInfo = seen.info;
        expect(captured.scenario).toEqual({ id: def.id, revision: def.revision });
        expect(captured.years).toBe(def.years);
        expect(captured.players.map((player: PlayerSetup) => player.characterId)).toEqual(
          def.roster.map((entry) => entry.characterId),
        );
        expect(captured.state.players.map((player) => player.nodeId)).toEqual(
          def.roster.map(() => `c:${def.startCityId}`),
        );
        expect(JSON.stringify(captured.state)).not.toContain(def.id);
        expect(JSON.stringify(captured.state.config)).not.toContain('scenario');
      } finally {
        session.close();
      }
    }
  });

  it('rejects an unknown scenario id and keeps normal local sessions saveable', () => {
    expect(() => createScenarioLocal('not-a-scenario')).toThrow('その特別号はありません。');
    const normal = createLocal({
      players: [
        { name: 'あなた', characterId: 'momotaro', isCpu: false },
        { name: '赤ずきん', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
      ],
      years: 1,
    });
    try {
      expect(normal.scenario).toBeUndefined();
      expect(normal.captureLocal()).not.toBeNull();
      expect(store.size).toBeGreaterThan(0);
    } finally {
      normal.close();
    }
  });
});