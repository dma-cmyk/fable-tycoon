// Per-card buy/use/defense/sell counts over the 30 fun-metrics seeds (FABLE_SIM=1 only).
// Prints one CSV row per card so report 159 can compare the same seeds before/after.

import { describe, it } from 'vitest';
import type { Fx, GameState } from './types';
import { actorOf, createGame, cpuDecide, step } from './engine';
import { CARD_IDS } from './cards';
import { GAME_DATA } from '../data/index';

const run = process.env.FABLE_SIM === '1' ? describe : describe.skip;
const SEEDS = 30;

run('per-card rates', () => {
  it('prints buy/use/defense/sell per card', () => {
    const counts: Record<string, { buy: number; use: number; defense: number; sell: number; draw: number }> = {};
    for (const id of CARD_IDS) counts[id] = { buy: 0, use: 0, defense: 0, sell: 0, draw: 0 };
    const DEFENSE = new Set(['shield', 'red_hood_insurance', 'mirror_objection']);

    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const created = createGame(GAME_DATA, {
        years: 3,
        seed,
        players: ['momotaro', 'sinbad', 'alice', 'red_hood'].map((characterId, i) => ({
          name: `P${i}`,
          characterId,
          isCpu: true,
          cpuLevel: 3 as const,
        })),
      });
      let state: GameState = created.state;
      const apply = (before: GameState, after: GameState, fx: Fx[]): void => {
        const bought = fx.some((f) => f.t === 'cash' && f.reason === 'カード購入' && f.delta < 0);
        const sold = fx.some((f) => f.t === 'cash' && f.reason === 'カード売却' && f.delta > 0);
        const used = new Set(fx.filter((f): f is Extract<Fx, { t: 'card_use' }> => f.t === 'card_use').map((f) => f.cardId));
        for (const cardId of used) {
          if (!counts[cardId]) continue;
          counts[cardId].use += 1;
          if (DEFENSE.has(cardId)) counts[cardId].defense += 1;
        }
        for (const player of before.players) {
          const next = after.players[player.id];
          if (!next) continue;
          const a = new Map<string, number>();
          const b = new Map<string, number>();
          for (const id of player.cards) a.set(id, (a.get(id) ?? 0) + 1);
          for (const id of next.cards) b.set(id, (b.get(id) ?? 0) + 1);
          for (const [id, n] of a) {
            const gone = n - (b.get(id) ?? 0);
            if (gone <= 0 || !counts[id]) continue;
            if (used.has(id)) continue; // already counted as use
            if (sold) counts[id].sell += gone;
          }
          for (const [id, n] of b) {
            const added = n - (a.get(id) ?? 0);
            if (added <= 0 || !counts[id]) continue;
            if (bought) counts[id].buy += added;
            else counts[id].draw += added;
          }
        }
      };
      apply(state, state, created.fx);
      let guard = 0;
      while (state.phase.t !== 'game_over' && guard < 500_000) {
        guard += 1;
        const actor = actorOf(state);
        if (actor === null) throw new Error(`no actor in ${state.phase.t}`);
        const next = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state));
        apply(state, next.state, next.fx);
        state = next.state;
      }
    }
    console.log('card,buy,use,defense,sell,draw');
    for (const id of CARD_IDS) {
      const c = counts[id];
      console.log([id, c.buy, c.use, c.defense, c.sell, c.draw].join(','));
    }
  }, 240_000);
});
