/**
 * F07 event entrance (page wipe + headline slam) and F03 event result stamp.
 *
 * The event stage is the largest surface in the game and, until now, the stillest: the art is
 * frozen (ken-burns is disabled), the title never arrives, and the outcome was a single line of
 * subtitles. These cues give the opening a 「号外」 front page and the outcome a big stamp,
 * inside `FX_MS.event_open` and the result line's own voice time, so neither adds a millisecond.
 *
 * F03 is deliberately silent (plan §12 decision 5): the result narration is the one line that
 * must be heard, so the stamp is drawn without a sound.
 */

import type { Fx } from '../../core/types';
import { formatDelta, KIND_JA } from '../format';
import { registerFxCue, type FxCueContext } from './fxDirector';
import { safeViewportRect, visibleRectOf } from './fxAnchor';
import type { FxCue } from './fxTypes';
import '../../styles/fx-event.css';

type EntranceCue = Extract<FxCue, { kind: 'eventEntrance' }>;
type ResultCue = Extract<FxCue, { kind: 'eventResult' }>;

/** Newspaper ink per kind (STYLE.md: no blue; news is the calm sea turquoise). */
const KIND_INK: Record<EntranceCue['eventKind'], string> = {
  news: 'var(--sea, #3f9a9a)',
  history: 'var(--terra, #c4623f)',
  fable: 'var(--mustard, #d9a62e)',
};

const ENTRANCE_MS = 560;

/**
 * F07: the page wipe crosses the stage and the headline plate lands over the title, then lifts
 * to reveal the real title. Everything lives in the cue root (the event panel itself is only
 * read for geometry), so `freeze()` can scrub any frame and the panel stays untouched.
 */
export function playEventEntrance(cue: EntranceCue, ctx: FxCueContext): boolean | void {
  const panel = document.querySelector<HTMLElement>('.event-panel.is-open');
  if (!panel) return false;
  const calm = ctx.profile.intensity === 'calm';
  const hero = visibleRectOf(panel.querySelector('.event-hero'));
  const title = visibleRectOf(panel.querySelector('.event-title'));
  if (!hero && !title) return false;
  const bounds = safeViewportRect(4);
  const msg = ctx.anchors.messageRect();

  if (!calm) {
    // A printed band sweeping across the page. When a line is still on screen the band keeps to
    // the upper half so the subtitles are only crossed for a few dozen milliseconds.
    const band = document.createElement('div');
    band.className = 'fx-evt-wipe';
    band.style.setProperty('--fx-evt-ink', KIND_INK[cue.eventKind] ?? KIND_INK.news);
    const height = Math.round(Math.min(bounds.height * 0.32, 280));
    const top = msg ? bounds.top + 6 : Math.round(bounds.top + bounds.height * 0.2);
    band.style.top = `${top}px`;
    band.style.height = `${height}px`;
    const rule = document.createElement('span');
    rule.className = 'fx-evt-wipe-rule';
    const halftone = document.createElement('span');
    halftone.className = 'fx-evt-wipe-halftone';
    band.append(rule, halftone);
    ctx.el.append(band);
  }

  // Headline plate: sits exactly on the title's line, slams down and lifts away.
  const plate = document.createElement('div');
  plate.className = `fx-evt-headline${calm ? ' is-instant' : ''}`;
  const kicker = document.createElement('span');
  kicker.className = 'fx-evt-headline-kicker';
  kicker.textContent = '号外';
  const headline = document.createElement('strong');
  headline.className = 'fx-evt-headline-title';
  headline.textContent = cue.title;
  const sub = document.createElement('span');
  sub.className = 'fx-evt-headline-sub';
  sub.textContent = KIND_JA[cue.eventKind];
  plate.append(kicker, headline, sub);
  if (title) {
    const width = Math.round(Math.min(Math.max(title.width + 56, 220), Math.min(bounds.width - 16, 560)));
    plate.style.width = `${width}px`;
    plate.style.left = `${Math.round(title.left + title.width / 2)}px`;
    plate.style.top = `${Math.round(title.top - 2)}px`;
  } else if (hero) {
    plate.style.width = `${Math.round(Math.min(hero.width - 24, 480))}px`;
    plate.style.left = `${Math.round(hero.left + hero.width / 2)}px`;
    plate.style.top = `${Math.round(hero.bottom - 54)}px`;
  }
  ctx.el.append(plate);

  ctx.after(calm ? 460 : ENTRANCE_MS, () => ctx.close());
  return true;
}

// ---------------------------------------------------------------- F03 result stamp

export type EventStampTone = 'win' | 'loss' | 'neutral';
export type EventStampReason = 'cash' | 'card' | 'industry' | 'city' | 'skip' | 'draw';

export interface EventStampModel {
  /** Stamp text: 大儲け！ / 大損！ / 市場激変！ / 痛み分け … */
  label: string;
  tone: EventStampTone;
  /** The actor's net cash across this event (0 for a money-free event). */
  delta: number;
  /** Big enough for the heavier stamp (more ink, slightly larger label). */
  big: boolean;
  reason: EventStampReason;
}

const BIG_FLOOR = 20;
const BIG_SHARE = 0.05;

/** 「大儲け／大損」 from the actor's purse: 20億 or 5% of it, whichever is larger. */
export function isBigEventDelta(delta: number, cashAfter: number): boolean {
  return Math.abs(delta) >= Math.max(BIG_FLOOR, Math.abs(cashAfter) * BIG_SHARE);
}

/**
 * F03: one stamp from the event's fx list. Pure — the same update must give every client the
 * same stamp (online fairness), so it reads only `Fx` fields and stops at `event_close`.
 *
 * Money wins: the net cash the actor gained or lost is the outcome players compare. With no
 * cash move, the card / market / city / skip markers pick the label; a flavour-only event is
 * 「痛み分け」 (nothing changed hands).
 */
export function eventResultStamp(
  update: readonly Fx[],
  actorId: number,
  actorCash: number,
): EventStampModel | null {
  if (update.length === 0) return null;
  let delta = 0;
  let sawBeat = false;
  let card = false;
  let industry = false;
  let city = false;
  let skip = false;
  for (const item of update) {
    if (item.t === 'event_close') break;
    sawBeat = true;
    switch (item.t) {
      case 'cash':
        if (item.playerId === actorId) delta += item.delta;
        break;
      case 'card_get':
        if (item.playerId === actorId) card = true;
        break;
      case 'industry':
        industry = true;
        break;
      case 'city_mod':
        city = true;
        break;
      case 'skip':
        if (item.playerId === actorId) skip = true;
        break;
      default:
        break;
    }
  }
  if (!sawBeat) return null;
  if (delta !== 0) {
    const big = isBigEventDelta(delta, actorCash);
    const gain = delta > 0;
    return {
      label: gain ? (big ? '大儲け！' : '儲け！') : big ? '大損！' : '損！',
      tone: gain ? 'win' : 'loss',
      delta,
      big,
      reason: 'cash',
    };
  }
  if (card) return { label: 'カード獲得！', tone: 'win', delta: 0, big: false, reason: 'card' };
  if (industry) return { label: '市場激変！', tone: 'neutral', delta: 0, big: false, reason: 'industry' };
  if (city) return { label: '都市激変！', tone: 'neutral', delta: 0, big: false, reason: 'city' };
  if (skip) return { label: '大事件！', tone: 'neutral', delta: 0, big: false, reason: 'skip' };
  return { label: '痛み分け', tone: 'neutral', delta: 0, big: false, reason: 'draw' };
}

/** Ink splatter positions (fractions of the stamp box); 派手 only, drawn as flat dots. */
const INK_SPOTS: ReadonlyArray<readonly [number, number, number]> = [
  [0.06, 0.16, 5],
  [0.9, 0.08, 4],
  [0.04, 0.84, 4],
  [0.86, 0.9, 6],
  [0.5, 0.02, 3],
];

/**
 * F03: the outcome stamp lands on the event art. Placed inside the hero rectangle (never over
 * the subtitles or the choice sheet) and silent by design.
 */
export function playEventResult(cue: ResultCue, ctx: FxCueContext): boolean | void {
  const model = eventResultStamp(cue.update, cue.actorId, cue.actorCash);
  if (!model) return false;
  const panel = document.querySelector<HTMLElement>('.event-panel.is-open');
  const hero =
    visibleRectOf(panel?.querySelector('.event-hero')) ?? visibleRectOf(panel?.querySelector('.event-card'));
  if (!hero) return false;
  const calm = ctx.profile.intensity === 'calm';
  const bounds = safeViewportRect(4);
  const width = Math.round(Math.min(Math.max(hero.width * 0.78, 190), 430));
  const height = Math.round(width * 0.46);
  const x = Math.round(hero.left + hero.width / 2);
  let y = Math.round(hero.top + hero.height * 0.5);
  // The timer bar at the top and the message window at the bottom must stay readable.
  const msg = ctx.anchors.messageRect();
  if (msg && y + height / 2 > msg.top - 8) y = Math.max(bounds.top + height / 2, msg.top - 8 - height / 2);
  y = Math.min(Math.max(y, hero.top + height / 2 + 2), hero.bottom - height / 2 - 2);

  const stamp = document.createElement('div');
  stamp.className = `fx-evt-stamp is-${model.tone}${model.big ? ' is-big' : ''}`;
  stamp.dataset.reason = model.reason;
  stamp.style.left = `${x}px`;
  stamp.style.top = `${y}px`;
  stamp.style.width = `${width}px`;
  const kicker = document.createElement('span');
  kicker.className = 'fx-evt-stamp-kicker';
  kicker.textContent = '結果';
  const label = document.createElement('strong');
  label.className = 'fx-evt-stamp-label';
  label.textContent = model.label;
  stamp.append(kicker, label);
  if (model.delta !== 0) {
    const amount = document.createElement('span');
    amount.className = 'fx-evt-stamp-amount';
    amount.textContent = formatDelta(model.delta);
    stamp.append(amount);
  }
  if (!calm) {
    for (const [left, top, size] of INK_SPOTS) {
      const ink = document.createElement('i');
      ink.className = 'fx-evt-ink';
      ink.style.left = `${Math.round(left * width)}px`;
      ink.style.top = `${Math.round(top * height)}px`;
      ink.style.width = `${size}px`;
      ink.style.height = `${size}px`;
      stamp.append(ink);
    }
  }
  ctx.el.append(stamp);
  if (!calm && model.big) {
    ctx.burst(
      { x, y },
      { count: 8, kind: 'paper', spreadPx: Math.round(width * 0.7), risePx: 26, durationMs: 620, sizePx: 8 },
    );
  }
  ctx.after(1500, () => ctx.close());
  return true;
}

registerFxCue('eventEntrance', playEventEntrance);
registerFxCue('eventResult', playEventResult);
