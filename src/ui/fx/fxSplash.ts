/**
 * F02 monopoly ribbon + character, F09 buyout cut-in, F10 the piper's fog.
 *
 * The three big story beats that used to be a line of text and a small banner (plan §5). Each
 * one draws inside the wait its own fx already has (`FX_MS.buy` + the purchase lines,
 * `FX_MS.buyout`, `FX_MS.piper`), so the queue never waits for them.
 *
 * 派手 rework (差し戻し1): the monopoly ribbon is a full-width banner at twice the height with a
 * stamp thump and paper confetti, and the fog is an engraved veil rolling in from both edges
 * with a short vignette instead of a flat tint.
 */

import { assetUrl } from '../format';
import { registerFxCue, type FxCueContext } from './fxDirector';
import { modalPanelRect, visibleRectOf } from './fxAnchor';
import { moodSpriteFor, type SpeakerMood } from './fxCharacter';
import type { FxCue } from './fxTypes';
import '../../styles/fx-splash.css';

type MonoCue = Extract<FxCue, { kind: 'monopoly' }>;
type BuyoutCue = Extract<FxCue, { kind: 'buyout' }>;
type PiperCue = Extract<FxCue, { kind: 'piperFog' }>;

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/** Joy / sad variant when the character has one, else the neutral portrait. */
function faceFor(characterId: string | null | undefined, mood: SpeakerMood): string | null {
  if (!characterId) return null;
  return moodSpriteFor(characterId, mood) ?? assetUrl(`assets/chars/${characterId}.webp`);
}

/**
 * The buyout cue carries player seats (the plan's shared contract), and names/faces are display
 * data the screen owns. `GameScreen` hands over one lookup at construction, the same way it
 * wires `dice.onLand`; the fx layer never reaches into the game itself.
 */
export interface FxCastMember {
  name: string;
  characterId: string;
}

export type FxCastLookup = (playerId: number) => FxCastMember | null;

let buyoutCast: FxCastLookup | null = null;

export function provideBuyoutCast(lookup: FxCastLookup | null): void {
  buyoutCast = lookup;
}

// ---------------------------------------------------------------- F02 monopoly ribbon

/**
 * F02: a full-width paper ribbon drops over the purchase sheet's monopoly block (or over the
 * owner's token when no sheet is open) with 「独占！」 「都市名 収益×2」 and the owner's joy
 * portrait. It holds for 0.3 s and leaves by 0.6 s, so nothing below it (a buy button, a row)
 * is ever covered for more than half a second (plan §10.1).
 */
export function playMonopoly(cue: MonoCue, ctx: FxCueContext): boolean | void {
  const calm = ctx.profile.intensity === 'calm';
  const progress = visibleRectOf(document.querySelector<HTMLElement>('.city-monopoly-progress'));
  const panel = progress ? null : modalPanelRect();
  const token = progress || panel ? null : ctx.anchors.playerPoint(cue.playerId);
  const canvas = panel || token ? null : ctx.anchors.canvasRect();
  const bounds = ctx.anchors.safeRect();
  const available = progress ? progress.width + 20 : panel ? panel.width - 12 : bounds.width - 16;
  const width = Math.round(Math.min(Math.max(available, 240), 560));
  const height = Math.round(Math.min(98, Math.max(76, width * 0.2)));
  const left = progress
    ? Math.round(progress.left + (progress.width - width) / 2)
    : panel
      ? Math.round(panel.left + (panel.width - width) / 2)
      : token
        ? Math.round(Math.min(Math.max(token.x - width / 2, bounds.left + 8), bounds.right - width - 8))
        : Math.round(bounds.left + (bounds.width - width) / 2);
  // Over a sheet the banner grows upward from the monopoly bar, over the hero art, so the
  // property rows and their buy buttons stay clear. Never into the header / close button.
  const top = progress
    ? Math.max(
        Math.round(progress.top - height + 12),
        panel ? Math.round(panel.top + 48) : Math.round(bounds.top + 48),
      )
    : panel
      ? Math.round(panel.top + 74)
      : token
        ? Math.round(Math.min(Math.max(token.y - height - 16, bounds.top + 8), bounds.bottom - height - 96))
        : Math.round((canvas?.top ?? bounds.top) + 8);

  const ribbon = document.createElement('div');
  ribbon.className = `fx-mono-ribbon${calm ? ' is-instant' : ''}`;
  ribbon.style.left = `${left}px`;
  ribbon.style.top = `${top}px`;
  ribbon.style.width = `${width}px`;
  ribbon.style.height = `${height}px`;
  ribbon.append(
    span('fx-mono-tag', '独占！'),
    span('fx-mono-city', cue.cityName),
    span('fx-mono-count', `${cue.propertyCount}件`),
    span('fx-mono-mult', '収益 ×2'),
  );
  const face = faceFor(cue.characterId, 'joy');
  if (face) {
    const img = document.createElement('img');
    img.className = 'fx-mono-face';
    img.src = face;
    img.alt = '';
    img.draggable = false;
    ribbon.append(img);
  }
  ctx.el.append(ribbon);
  if (!calm) {
    // The ribbon stops at 0.18 s: a stamp thump plus paper confetti, inside the particle cap.
    ctx.after(180, () => {
      ctx.sfx('stamp');
      ctx.burst(
        { x: left + width / 2, y: top + height / 2 },
        { count: 14, kind: 'paper', spreadPx: Math.round(width * 0.46), risePx: 26, durationMs: 640, sizePx: 9 },
      );
    });
  }
  ctx.after(560, () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F09 buyout cut-in

function facePlate(side: string, member: FxCastMember | null, mood: SpeakerMood): HTMLElement {
  const plate = document.createElement('figure');
  plate.className = `fx-buyout-face ${side}`;
  const sprite = faceFor(member?.characterId, mood);
  if (sprite) {
    const img = document.createElement('img');
    img.src = sprite;
    img.alt = '';
    img.draggable = false;
    plate.append(img);
  }
  plate.append(span('fx-buyout-who', member?.name ?? ''));
  return plate;
}

/**
 * F09: a vermilion slash cuts the screen, the buyer's joy face and the seller's sad face flank
 * the property, and the 買収 stamp lands. 900 ms = `FX_MS.buyout`; the narrator speaks after.
 */
export function playBuyout(cue: BuyoutCue, ctx: FxCueContext): boolean | void {
  const calm = ctx.profile.intensity === 'calm';
  const bounds = ctx.anchors.safeRect();
  const width = Math.round(Math.min(bounds.width - 20, 540));
  const left = Math.round(bounds.left + (bounds.width - width) / 2);
  const centerY = Math.round(bounds.top + bounds.height * 0.4);

  if (!calm) {
    const slash = document.createElement('div');
    slash.className = 'fx-buyout-slash';
    ctx.el.append(slash);
  }

  const slab = document.createElement('div');
  slab.className = `fx-buyout-slab${calm ? ' is-instant' : ''}`;
  slab.style.left = `${left}px`;
  slab.style.top = `${centerY}px`;
  slab.style.width = `${width}px`;

  const mid = document.createElement('div');
  mid.className = 'fx-buyout-mid';
  mid.append(
    span('fx-buyout-kicker', '買収'),
    span('fx-buyout-name', cue.propertyName),
    span('fx-buyout-amount', `買収 ${Math.round(cue.amount)}億`),
  );
  const row = document.createElement('div');
  row.className = 'fx-buyout-row';
  row.append(
    facePlate('is-buyer', buyoutCast?.(cue.buyerId) ?? null, 'joy'),
    mid,
    facePlate('is-seller', buyoutCast?.(cue.sellerId) ?? null, 'sad'),
  );

  const stamp = span('fx-buyout-stamp', '買収');
  slab.append(row, stamp);
  if (cue.brokeMonopoly) slab.append(span('fx-buyout-sub', '独占崩壊'));
  ctx.el.append(slab);

  if (!calm) {
    ctx.sfx('throw');
    ctx.burst(
      { x: left + width / 2, y: centerY },
      { count: 8, kind: 'paper', spreadPx: Math.round(width * 0.55), risePx: 30, durationMs: 560, sizePx: 8 },
    );
  }
  ctx.after(900, () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F10 piper fog

/**
 * F10 (差し戻し1): an engraved veil rolls in from both edges over the board — hatched plumes,
 * a low fog bank and a short dark vignette — and the piper's red eyes open in it. Level 3 adds
 * a third eye and a taller bank. 860 ms, inside `FX_MS.piper`; the map stays readable (thin
 * hatching, alpha below 0.55) and the subtitle lane / command bar are never entered.
 */
export function playPiperFog(cue: PiperCue, ctx: FxCueContext): boolean | void {
  const canvas = ctx.anchors.canvasRect();
  if (!canvas) return false;
  const calm = ctx.profile.intensity === 'calm';
  const msg = ctx.anchors.messageRect();
  const bottomBar = visibleRectOf(document.querySelector<HTMLElement>('.game-bottom-bar'));
  const primary = visibleRectOf(document.querySelector<HTMLElement>('.dice-primary'));
  // Even with no line on screen yet, the bottom lane belongs to the message window (a line can
  // appear while the fog plays); the fog never enters it.
  const bottom = Math.min(
    canvas.bottom - 190,
    msg ? msg.top - 6 : canvas.bottom,
    bottomBar ? bottomBar.top - 4 : canvas.bottom,
    primary ? primary.top - 6 : canvas.bottom,
  );
  const top = Math.round(canvas.top);
  const bandHeight = Math.round(bottom - top);
  if (bandHeight < 120) return false;
  const level3 = cue.level >= 3;
  const bankHeight = Math.round(Math.min(bandHeight * (level3 ? 0.62 : 0.52), 340));

  const veil = document.createElement('div');
  veil.className = `fx-piper-veil${calm ? ' is-instant' : ''}`;
  veil.style.left = `${Math.round(canvas.left)}px`;
  veil.style.width = `${Math.round(canvas.width)}px`;
  veil.style.top = `${top}px`;
  veil.style.height = `${bandHeight}px`;
  const left = span('fx-piper-plume is-left', '');
  const right = span('fx-piper-plume is-right', '');
  veil.append(left, right);

  const vignette = span('fx-piper-vignette', '');
  vignette.style.left = `${Math.round(canvas.left)}px`;
  vignette.style.width = `${Math.round(canvas.width)}px`;
  vignette.style.top = `${top}px`;
  vignette.style.height = `${bandHeight}px`;

  const fog = document.createElement('div');
  fog.className = `fx-piper-fog${calm ? ' is-instant' : ''}`;
  fog.dataset.level = String(cue.level);
  fog.style.left = `${Math.round(canvas.left)}px`;
  fog.style.width = `${Math.round(canvas.width)}px`;
  fog.style.top = `${bottom - bankHeight}px`;
  fog.style.height = `${bankHeight}px`;
  ctx.el.append(veil, vignette, fog);

  const eyeY = Math.round(bottom - bankHeight * 0.66);
  const centerX = canvas.left + canvas.width / 2;
  const offsets = level3 ? [-46, 0, 46] : [-34, 34];
  for (const offset of offsets) {
    const eye = span('fx-piper-eye', '');
    eye.style.left = `${Math.round(centerX + offset)}px`;
    eye.style.top = `${eyeY}px`;
    ctx.el.append(eye);
  }

  const point = ctx.anchors.playerPoint(cue.holderId);
  if (point) {
    const aura = span('fx-piper-aura', '');
    aura.style.left = `${Math.round(point.x)}px`;
    aura.style.top = `${Math.round(point.y)}px`;
    ctx.el.append(aura);
  }
  ctx.after(calm ? 700 : 860, () => ctx.close());
  return true;
}

registerFxCue('monopoly', playMonopoly);
registerFxCue('buyout', playBuyout);
registerFxCue('piperFog', playPiperFog);