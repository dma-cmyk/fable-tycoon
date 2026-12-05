// Card definitions the engine implements (DESIGN §2.5), hand limits and shield handling.

import type { CardDef, Fx, GameData, GameState, PerkId } from './types';
import { randInt, weightedPick } from './rng';
import { CARD_SHARK_BONUS, HAND_LIMIT } from './economy';

export const CARD_IDS = [
  'express2',
  'express3',
  'pegasus',
  'carpet',
  'rocket',
  'tariff',
  'subsidy',
  'bailout',
  'stop',
  'takeover',
  'piper_pass',
  'golden_egg',
  'insider',
  'shield',
  'underdog',
  // --- 2026-11-30: 23-card expansion (report 156) ---
  'red_hood_insurance',
  'mirror_objection',
  'pumpkin_relief',
  'straw_liquidation',
  'wolf_monopoly_levy',
  'dwarf_branch_tour',
  'rabbit_deadline',
  'piper_settlement',
] as const;

export type CardId = (typeof CARD_IDS)[number];

const CARD_ID_SET: ReadonlySet<string> = new Set(CARD_IDS);

export type CardTargetKind = 'player' | 'city' | 'airport' | 'property' | null;

/** Target kind required by each engine card (null = resolves immediately). */
export const CARD_TARGETS: Readonly<Record<CardId, CardTargetKind>> = {
  express2: null,
  express3: null,
  pegasus: 'airport',
  carpet: 'city',
  rocket: 'city',
  tariff: null,
  subsidy: null,
  bailout: null,
  stop: 'player',
  takeover: 'property',
  piper_pass: 'player',
  golden_egg: null,
  insider: null,
  shield: null,
  underdog: null,
  red_hood_insurance: null,
  mirror_objection: null,
  pumpkin_relief: null,
  straw_liquidation: 'property',
  wolf_monopoly_levy: 'city',
  dwarf_branch_tour: 'city',
  rabbit_deadline: null,
  piper_settlement: null,
};

export function isCardId(id: string): id is CardId {
  return CARD_ID_SET.has(id);
}

/**
 * 下剋上の豆は年末に最下位へ直接配る専用カード。山札からは引かない。
 * 売り場の「並ぶかもしれないカード」表示もこの同じ規則を使う。
 */
export const UNDRAWABLE_CARD_IDS: Readonly<Record<string, true>> = { underdog: true };

/** Whether `drawCard` may pick this card. Shared with the shop preview list. */
export function isDrawableCard(card: Pick<CardDef, 'id' | 'weight'>): boolean {
  return isCardId(card.id) && card.weight > 0 && UNDRAWABLE_CARD_IDS[card.id] !== true;
}

export function handLimitFor(perk: PerkId): number {
  return HAND_LIMIT + (perk === 'card_shark' ? CARD_SHARK_BONUS : 0);
}

/** Draws one weighted card from the deck (unknown ids are ignored). */
export function drawCard(data: GameData, state: GameState): string | null {
  const candidates = data.cards.filter(isDrawableCard);
  const picked = weightedPick(state, candidates, (c) => c.weight);
  return picked?.id ?? null;
}

export function drawCards(data: GameData, state: GameState, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = drawCard(data, state);
    if (!id) break;
    out.push(id);
  }
  return out;
}

/**
 * Where a shield call came from. The entry point is single (`consumeShield`), but the cards
 * that can pay for it differ: 赤マス = 赤字保険 → 弁護士, 妨害 = 魔法の鏡 → 弁護士,
 * 取り立て = 弁護士 only (report 156 §3 note 2). Cards that do not match are never inspected.
 */
export type ShieldSource = 'red' | 'hostile' | 'piper';

const SHIELD_ORDER: Readonly<Record<ShieldSource, readonly string[]>> = {
  red: ['red_hood_insurance', 'shield'],
  hostile: ['mirror_objection', 'shield'],
  piper: ['shield'],
};

const SHIELD_TOAST: Readonly<Record<string, string>> = {
  red_hood_insurance: '赤字保険が赤マスの出費を肩代わりした！',
  mirror_objection: '魔法の鏡が異議を唱え、妨害を退けた！',
  shield: '弁護士軍団が攻撃を無効化した！',
};

/**
 * Automatically spends the matching passive defense when its holder is hit. Returns true when a
 * card was consumed (the caller must then skip the damage entirely).
 */
export function consumeShield(
  state: GameState,
  playerId: number,
  fx: Fx[],
  source: ShieldSource,
): boolean {
  const player = state.players[playerId];
  if (!player) return false;
  for (const cardId of SHIELD_ORDER[source]) {
    const index = player.cards.indexOf(cardId);
    if (index < 0) continue;
    player.cards.splice(index, 1);
    fx.push({ t: 'card_use', playerId, cardId });
    fx.push({ t: 'toast', text: `${player.name} の${SHIELD_TOAST[cardId] ?? '防御カードが攻撃を無効化した！'}` });
    return true;
  }
  return false;
}

/** Number of cards discarded by a piper mischief (1–2, DESIGN §2.4). */
export function piperDiscardCount(state: GameState): number {
  return randInt(state, 1, 2);
}

/** Remove one instance of a card id from a hand; returns false when absent. */
export function removeCard(cards: string[], cardId: string): boolean {
  const i = cards.indexOf(cardId);
  if (i < 0) return false;
  cards.splice(i, 1);
  return true;
}