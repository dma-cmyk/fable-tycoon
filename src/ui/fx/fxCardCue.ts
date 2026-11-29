/**
 * F13 card-use cut-in.
 *
 * 差し戻し1: the thin ticket became a real cut-in — a large printed card (≈74 % of a phone's
 * width) flips in, shows the card's own art (the vehicle plate for a move card, an engraved
 * emblem per kind otherwise), the name in headline type, the kind tint and a 「発動！」 seal,
 * then flies to the acting player's token.
 *
 * 760 ms, overlapping `FX_MS.card_use` (480 ms) and the movement / effect that follows, so the
 * turn does not grow. The card id / kind → colours and sound are pure and unit-tested.
 */

import type { SfxName } from '../../audio/audio';
import type { CardKind } from '../../core/types';
import { assetUrl } from '../format';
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

const ICON_BY_KIND: Record<CardKind, string> = {
  move: '🚋',
  money: '🪙',
  attack: '⚔️',
  defense: '🛡️',
  special: '✨',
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

export function cardToneFor(kind: CardKind): CardTone {
  return TONE_BY_KIND[kind] ?? 'sea';
}

/** The one extra sound for this card (the base `card_use` already plays). Pure. */
export function cardUseSfx(cardId: string, kind: CardKind): SfxName {
  if (kind === 'move') return VEHICLE_SFX[cardId] ?? 'train_horn';
  if (kind === 'attack') return 'throw';
  if (kind === 'money') return 'coin_gain';
  return 'stamp';
}

/** Where the card flies at the end: the acting player's token, else the board's centre. */
function flyTarget(ctx: FxCueContext): { x: number; y: number } {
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
  const calm = ctx.profile.intensity === 'calm';
  const bounds = ctx.anchors.safeRect();
  const phone = bounds.width < 520;
  const vehicle: VehicleInfo | undefined = cue.cardKind === 'move' ? cardVehicle(cue.cardId) : undefined;

  let width = Math.round(Math.min(bounds.width * (phone ? 0.74 : 0.34), phone ? 300 : 430));
  let height = Math.round(width * 1.32);
  const maxHeight = Math.round(bounds.height * 0.6);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height / 1.32);
  }
  const centerX = Math.round(bounds.left + bounds.width / 2);
  const centerY = Math.round(bounds.top + bounds.height * 0.34);
  const target = flyTarget(ctx);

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

  const emblem = document.createElement('span');
  emblem.className = 'fx-card-cut-emblem';
  if (vehicle) {
    const img = document.createElement('img');
    img.src = vehicleArt(vehicle);
    img.alt = '';
    img.draggable = false;
    emblem.append(img);
  } else {
    const glyph = document.createElement('span');
    glyph.className = 'fx-card-cut-glyph';
    glyph.textContent = ICON_BY_KIND[cue.cardKind] ?? '🃏';
    emblem.append(glyph);
  }

  const name = document.createElement('strong');
  name.className = 'fx-card-cut-name';
  name.textContent = cue.name;
  const sub = document.createElement('span');
  sub.className = 'fx-card-cut-sub';
  sub.textContent = vehicle ? vehicle.label : '効果を発動';
  const seal = document.createElement('span');
  seal.className = 'fx-card-cut-seal';
  seal.textContent = '発動！';

  card.append(rim, kind, emblem, name, sub, seal);
  ctx.el.append(card);

  if (!calm) ctx.after(200, () => ctx.sfx(cardUseSfx(cue.cardId, cue.cardKind)));
  ctx.after(760, () => ctx.close());
  return true;
}

/** The existing vehicle art, or a muted emoji plate when the file set does not have it. */
function vehicleArt(vehicle: VehicleInfo): string {
  return assetUrl(`assets/vehicles/${vehicle.key}.webp`);
}

registerFxCue('cardUse', playCardUse);