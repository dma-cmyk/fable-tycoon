/**
 * F13 card-use cut-in.
 *
 * A large printed card (≈74 % of a phone's width) flips in: the card's own square illustration
 * (the same file the hand and the shop use), the name in headline type, the kind strip and a
 * 「発動！」 seal. It then flies to the acting player's token — for a defense card, to the
 * defender named by `playerId` (report 156 §5), not to `.is-current`.
 *
 * 760 ms, overlapping `FX_MS.card_use` (480 ms) and the movement / effect that follows, so the
 * turn does not grow. The card id / kind → colours and sound are pure and unit-tested.
 */

import type { SfxName } from '../../audio/audio';
import type { CardKind } from '../../core/types';
import { cardArtUrl } from '../format';
import { prefetchCardArt } from '../assetPreload';
import { cardVehicle, type VehicleInfo } from '../vehicles';
import { registerFxCue, type FxCueContext } from './fxDirector';
import type { FxCue } from './fxTypes';
import '../../styles/fx-splash.css';

type CardCue = Extract<FxCue, { kind: 'cardUse' }>;

/** Hand-tinted ink families (STYLE.md); no neon, no saturated blue. */
export type CardTone = 'sea' | 'mustard' | 'verm' | 'plum' | 'slate';

const TONE_BY_KIND: Record<CardKind, CardTone> = {
  move: 'sea',
  money: 'mustard',
  attack: 'verm',
  defense: 'slate',
  special: 'plum',
};

const LABEL_BY_KIND: Record<CardKind, string> = {
  move: '移動カード',
  money: '金銭カード',
  attack: '攻撃カード',
  defense: '防御カード',
  special: '特殊カード',
};

/** Vehicles the move cards ride; the sound tells them apart even with the screen off. */
const VEHICLE_SFX: Record<string, SfxName> = {
  express2: 'train_horn',
  express3: 'train_horn',
  pegasus: 'plane_whoosh',
  carpet: 'portal',
  rocket: 'rocket_launch',
};

/** Cards whose own action sound differs from their kind's default. */
const CARD_SFX: Record<string, SfxName> = {
  // Report 156 §5 / CardImpl: the branch tour is a shop inspection, not a train ride.
  dwarf_branch_tour: 'stamp',
};

export function cardToneFor(kind: CardKind): CardTone {
  return TONE_BY_KIND[kind] ?? 'sea';
}

/** The one extra sound for this card (the base `card_use` already plays). Pure. */
export function cardUseSfx(cardId: string, kind: CardKind): SfxName {
  const own = CARD_SFX[cardId];
  if (own) return own;
  if (kind === 'move') return VEHICLE_SFX[cardId] ?? 'train_horn';
  if (kind === 'attack') return 'throw';
  if (kind === 'money') return 'coin_gain';
  return 'stamp';
}

/** Where the card flies at the end: the defending player for a defense card, else the actor. */
function flyTarget(cue: CardCue, ctx: FxCueContext): { x: number; y: number } {
  // §5 (report 156): a defense cut-in flies to fx.playerId (the defender), not `.is-current`,
  // which is still the attacker when an automatic shield is consumed out of turn.
  if (cue.cardKind === 'defense' && cue.playerId !== undefined) {
    const defender = ctx.anchors.playerPoint(cue.playerId);
    if (defender) return defender;
  }
  const current = document.querySelector<HTMLElement>('.rank-row.is-current')?.dataset.seat;
  const id = current !== undefined ? Number(current) : Number.NaN;
  const point = Number.isFinite(id) ? ctx.anchors.playerPoint(id) : null;
  if (point) return point;
  const canvas = ctx.anchors.canvasRect();
  if (canvas) return { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height * 0.55 };
  const bounds = ctx.anchors.safeRect();
  return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height * 0.5 };
}

/** F13: a printed card flips in, the 発動！ seal lands, and it flies to the player. */
export function playCardUse(cue: CardCue, ctx: FxCueContext): boolean | void {
  // Only one F13 may exist. A card use that lands on the tail of the previous cut-in (or a
  // replay seam) would otherwise stack a second card and mat; drop the old layers first.
  for (const stale of document.querySelectorAll('.fx-card-cut, .fx-card-mat, .fx-card-veil')) {
    stale.remove();
  }
  const calm = ctx.profile.intensity === 'calm';
  const bounds = ctx.anchors.safeRect();
  const phone = bounds.width < 520;
  const vehicle: VehicleInfo | undefined = cue.cardKind === 'move' ? cardVehicle(cue.cardId) : undefined;

  let width = Math.round(Math.min(bounds.width * (phone ? 0.74 : 0.34), phone ? 300 : 430));
  const chrome = phone ? 104 : 118;
  let height = width + chrome;
  const maxHeight = Math.round(bounds.height * 0.6);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.max(150, height - chrome);
  }
  const centerX = Math.round(bounds.left + bounds.width / 2);
  const centerY = Math.round(bounds.top + bounds.height * 0.34);
  const target = flyTarget(cue, ctx);

  // A paper wash over the board. Map labels are painted on the canvas (cream plaques) and
  // otherwise peek out beside the card as apparent empty bands; the veil mutes them so the
  // cut-in reads as a printed card, not a broken overlay.
  const veil = document.createElement('div');
  veil.className = 'fx-card-veil';
  veil.style.left = `${bounds.left}px`;
  veil.style.top = `${bounds.top}px`;
  veil.style.width = `${bounds.width}px`;
  veil.style.height = `${bounds.height}px`;

  // An opaque paper mat immediately behind the card. The 88% veil still lets canvas stamps
  // and plaques show as a faint rounded ghost at the card's sides; the mat covers exactly
  // that area without blacking out the whole board.
  const padX = Math.max(32, Math.round(width * 0.15));
  const padY = Math.max(24, Math.round(height * 0.07));
  const mat = document.createElement('div');
  mat.className = 'fx-card-mat';
  mat.style.left = `${centerX}px`;
  mat.style.top = `${centerY}px`;
  mat.style.width = `${width + padX * 2}px`;
  mat.style.height = `${height + padY * 2}px`;

  const card = document.createElement('div');
  card.className = `fx-card-cut${calm ? ' is-instant' : ''}`;
  card.dataset.tone = cardToneFor(cue.cardKind);
  card.style.left = `${centerX}px`;
  card.style.top = `${centerY}px`;
  card.style.width = `${width}px`;
  card.style.height = `${height}px`;
  // The exit keyframes read these; the card keeps its own centre transform.
  card.style.setProperty('--fx-fly-x', `${Math.round(target.x - centerX)}px`);
  card.style.setProperty('--fx-fly-y', `${Math.round(target.y - centerY)}px`);

  const rim = document.createElement('span');
  rim.className = 'fx-card-cut-rim';
  const kind = document.createElement('span');
  kind.className = 'fx-card-cut-kind';
  kind.textContent = LABEL_BY_KIND[cue.cardKind] ?? 'カード';

  // The card's own illustration, the same file the hand and the shop use. It is already in the
  // shared decoded cache (prefetchCardArt on acquire / hand / shelf), so this never pops in late.
  prefetchCardArt(cue.cardId);
  const art = document.createElement('span');
  art.className = 'fx-card-cut-art';
  const img = document.createElement('img');
  img.src = cardArtUrl(cue.cardId);
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  art.append(img);

  const name = document.createElement('strong');
  name.className = 'fx-card-cut-name';
  name.textContent = cue.name;
  const sub = document.createElement('span');
  sub.className = 'fx-card-cut-sub';
  sub.textContent = cue.playerName
    ? `${cue.playerName} が ${cue.name} を使った！`
    : vehicle
      ? vehicle.label
      : '効果を発動';
  const seal = document.createElement('span');
  seal.className = 'fx-card-cut-seal';
  seal.textContent = '発動！';

  card.append(rim, kind, art, name, sub, seal);
  ctx.el.append(veil, mat, card);

  if (!calm) ctx.after(200, () => ctx.sfx(cardUseSfx(cue.cardId, cue.cardKind)));
  ctx.after(760, () => ctx.close());
  return true;
}

registerFxCue('cardUse', playCardUse);