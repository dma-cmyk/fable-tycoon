/**
 * F01 purchase stamp and F04/F05 big money beats.
 *
 * Everything here is drawn from the `buy` / `cash` fx the client already received. A cue
 * never waits on the fx queue: it schedules its own short timers and closes itself.
 */

import {
  cityNodeId,
  formatDelta,
  formatOkuShort,
  INDUSTRY_ICON,
  INDUSTRY_JA,
  propertiesById,
} from '../format';
import type { FxCue } from './fxTypes';
import type { FxCueContext } from './fxDirector';
import { boxAround, moveOutOf, propertyRowFor, safeViewportRect, visibleRectOf } from './fxAnchor';
import { fxDurationMs } from './fxIntensity';

type CashCue = Extract<FxCue, { kind: 'money' | 'loss' }>;
type BuyCue = Extract<FxCue, { kind: 'purchase' }>;

/** Gains that already own a beat (goal card, event result, piper show, the purchase sheet). */
const GAIN_SUPPRESSED: Record<string, true> = {
  目的地ボーナス: true,
  イベント: true,
  取り立て: true,
  キング被害: true,
  物件購入: true,
  買収: true,
  敵対的買収: true,
  カード購入: true,
};

/** Losses that get the F05 edge flash. Unlisted reasons keep the old float text only. */
const LOSS_ALLOWED: Record<string, true> = {
  赤マス: true,
  スリ: true,
  関税: true,
  肩代わり: true,
  示談金: true,
  取り立て屋の気まぐれ: true,
  決算: true,
};

/** `max(18億, |before| * 6%)`: small bookkeeping never becomes a full-screen beat. */
export function isBigMoney(delta: number, before: number): boolean {
  if (!Number.isFinite(delta) || delta === 0) return false;
  return Math.abs(delta) >= Math.max(18, Math.abs(before) * 0.06);
}

/** F04/F05 gating, pure so the thresholds stay unit-testable. */
export function cashCue(
  fx: { playerId: number; delta: number; reason: string },
  cashAfter: number,
): FxCue | null {
  const before = cashAfter - fx.delta;
  if (!isBigMoney(fx.delta, before)) return null;
  if (fx.delta > 0) {
    if (GAIN_SUPPRESSED[fx.reason] === true) return null;
    return { kind: 'money', playerId: fx.playerId, delta: fx.delta, before, reason: fx.reason };
  }
  if (LOSS_ALLOWED[fx.reason] !== true) return null;
  return { kind: 'loss', playerId: fx.playerId, delta: fx.delta, before, reason: fx.reason };
}

/** F05 severity: how much of the purse the loss took (0..0.5). */
export function lossSeverity(delta: number, before: number): number {
  return Math.min(0.5, Math.abs(delta) / Math.max(1, Math.abs(before)));
}

/**
 * F01: property card slides in from the right; a vermilion 「購入」 stamp lands on it 0.28 s
 * later. Anchored to the row so the message window (z 96) always stays readable above it.
 */
export function playPurchase(cue: BuyCue, ctx: FxCueContext): boolean | void {
  const viewport = safeViewportRect(0);
  const row = propertyRowFor(cue.propertyId);
  const rowRect = visibleRectOf(row);
  const rowOnScreen =
    rowRect !== null && rowRect.bottom > viewport.top && rowRect.top < viewport.bottom;
  const panelRect = rowOnScreen ? null : visibleRectOf(document.querySelector<HTMLElement>('.modal-panel'));
  const ref = propertiesById.get(cue.propertyId);
  const tokenPoint = rowOnScreen || panelRect ? null : ctx.anchors.nodePoint(cityNodeId(ref?.city.id ?? ''));
  if (!rowOnScreen && !panelRect && !tokenPoint) return false;

  const calm = ctx.profile.intensity === 'calm';
  const duration = fxDurationMs(ctx.profile, 720);
  const bounds = safeViewportRect();
  const cardWidth = Math.min(232, Math.max(176, Math.round(bounds.width * 0.56)));
  const cardHeight = 64;

  const card = document.createElement('div');
  card.className = `fx-purchase-card${calm ? ' is-instant' : ''}`;
  const kicker = document.createElement('span');
  kicker.className = 'fx-purchase-kicker';
  kicker.textContent = ref ? `${INDUSTRY_ICON[ref.property.industry]} ${INDUSTRY_JA[ref.property.industry]}` : '物件';
  const name = document.createElement('strong');
  name.className = 'fx-purchase-name';
  name.textContent = ref?.property.name ?? '物件';
  card.append(kicker, name);
  const priceText =
    (rowOnScreen ? row?.querySelector<HTMLElement>('.property-price')?.textContent?.trim() : '') ||
    (ref ? formatOkuShort(ref.property.price) : '');
  if (priceText) {
    const price = document.createElement('span');
    price.className = 'fx-purchase-price';
    price.textContent = priceText;
    card.append(price);
  }

  let left: number;
  let top: number;
  if (rowRect && rowOnScreen) {
    // Pinned to the bought row itself (right-aligned), so the header, the monopoly bar and
    // the neighbouring rows stay readable while the stamp lands.
    left = Math.min(Math.max(rowRect.right - cardWidth - 10, bounds.left), bounds.right - cardWidth);
    const centered = rowRect.top + (rowRect.height - cardHeight) / 2;
    top = Math.min(Math.max(centered, bounds.top), bounds.bottom - cardHeight);
  } else if (panelRect) {
    left = Math.min(Math.max(panelRect.left + 12, bounds.left), bounds.right - cardWidth);
    top = Math.min(panelRect.top + 76, bounds.bottom - cardHeight);
  } else {
    const center = tokenPoint ?? { x: bounds.left + bounds.width / 2, y: bounds.top + 140 };
    const box = boxAround(center, cardWidth, cardHeight, bounds);
    left = box.left;
    top = Math.max(bounds.top, box.top - 26);
  }
  // The message window sits at the top while the purchase sheet is open; never cover it.
  const placed = moveOutOf(
    { left, top, right: left + cardWidth, bottom: top + cardHeight, width: cardWidth, height: cardHeight },
    ctx.anchors.messageRect(),
    4,
  );
  card.style.left = `${Math.round(placed.left)}px`;
  card.style.top = `${Math.round(placed.top)}px`;
  card.style.width = `${cardWidth}px`;

  const stamp = document.createElement('span');
  stamp.className = `fx-purchase-stamp${calm ? ' is-instant' : ''}`;
  stamp.textContent = '購入';
  // Anchor by the right edge: the 派手 stamp is ~2x wider than the standard one, so a fixed
  // left offset would push 「購入」 off a 360 px screen.
  stamp.style.right = `${Math.round(window.innerWidth - placed.right + 6)}px`;
  stamp.style.top = `${Math.round(placed.bottom - 20)}px`;
  ctx.el.append(card, stamp);

  // The purchase row glows gold once the stamp lands. The glow is an overlay in the effect
  // root (the sheet re-renders its rows itself, so we never keep a class on its DOM). Both
  // the glow and the sparks are created now with a CSS animation delay: no timers, so the
  // debug `freeze()` seam can scrub the exact 280 ms state.
  if (rowOnScreen && rowRect && !calm) {
    ctx.after(280, () => {
      if (ctx.closed()) return;
      const glow = document.createElement('div');
      glow.className = 'fx-row-glow';
      glow.style.left = `${Math.round(rowRect.left)}px`;
      glow.style.top = `${Math.round(rowRect.top)}px`;
      glow.style.width = `${Math.round(rowRect.width)}px`;
      glow.style.height = `${Math.round(rowRect.height)}px`;
      ctx.el.append(glow);
      ctx.after(440, () => glow.remove());
    });
    ctx.burst(
      { x: placed.right - 30, y: placed.bottom + 6 },
      { count: 6, kind: 'paper', spreadPx: 46, risePx: 20, durationMs: 430, sizePx: 6, delayMs: 280 },
    );
  }
  if (!calm) ctx.after(280, () => ctx.sfx('stamp'));
  ctx.after(duration, () => ctx.close());
  return true;
}

/** Gain tiers: small gains stay modest; the biggest get the full headline slam. */
export function moneyTier(delta: number, before: number): 1 | 2 | 3 {
  const threshold = Math.max(18, Math.abs(before) * 0.06);
  const ratio = Math.abs(delta) / Math.max(1, threshold);
  return ratio >= 3.2 ? 3 : ratio >= 1.6 ? 2 : 1;
}

/** 派手 only: at most one mustard paper-edge beat per 1.2 s (keeps flashes sparse). */
let lastGainEdgeAt = -Infinity;

/**
 * F04: a newspaper-headline amount (2x the standard size, scaled by the gain tier) slams in
 * over a mustard paper backing, a full 12/18/24-particle burst of bills, coins and paper
 * chips, a short mustard edge beat, and a visible wallet pulse. Standard keeps the modest
 * version; calm keeps only the static number.
 */
export function playMoneyCue(cue: CashCue, ctx: FxCueContext): boolean | void {
  if (cue.kind !== 'money') return false;
  const point = ctx.anchors.playerPoint(cue.playerId);
  if (!point) return false;
  const flashy = ctx.profile.intensity === 'flashy';
  const calm = ctx.profile.intensity === 'calm';
  const tier = flashy ? moneyTier(cue.delta, cue.before) : 1;
  const bounds = safeViewportRect();
  const x = Math.min(Math.max(point.x, bounds.left + 46), bounds.right - 46);
  const y = Math.min(Math.max(point.y - (flashy ? 46 : 26), bounds.top + (flashy ? 56 : 24)), bounds.bottom - 24);

  const amount = document.createElement('span');
  amount.className = `fx-money-amount is-gain tier-${tier}`;
  amount.style.left = `${Math.round(x)}px`;
  amount.style.top = `${Math.round(y)}px`;
  amount.textContent = formatDelta(cue.delta);
  // Reserve the final width so the count-up does not resize the paper placard every frame.
  amount.style.minWidth = `${formatDelta(cue.delta).length}ch`;
  ctx.el.append(amount);

  if (!calm) {
    if (flashy) spawnMoneyBurst(ctx, point, [12, 18, 24][tier - 1]);
    else {
      // Standard: the same two-material burst as before, inside the 12-particle standard cap.
      ctx.burst(point, { count: 8, kind: 'coin', spreadPx: 62, risePx: 34, durationMs: 520, sizePx: 16 });
      ctx.burst(point, { count: 4, kind: 'bill', spreadPx: 48, risePx: 26, durationMs: 480, sizePx: 13 });
    }
    animateAmount(amount, cue.delta, ctx);
    pulseMoneyPanel(ctx, flashy);
    if (flashy) flashGainEdge(ctx);
  }
  ctx.after(fxDurationMs(ctx.profile, 520), () => ctx.close());
  return true;
}

/**
 * Bills, coins and paper chips, capped to one cue budget. Large bursts arrive in two waves
 * 70 ms apart: the first-frame paint stays under the 4x-CPU long-task budget while the total
 * particle count (12 / 18 / 24) is unchanged.
 */
function spawnMoneyBurst(ctx: FxCueContext, point: { x: number; y: number }, budget: number): void {
  let left = budget;
  const take = (share: number): number => {
    const count = Math.min(left, share);
    left -= count;
    return count;
  };
  const papers = take(Math.round(budget * 0.42));
  const coins = take(Math.round(budget * 0.34));
  const bills = take(left);
  // The first wave is deliberately small: it shares the frame with the placard paint. The
  // rest follows 70 ms later, when only particles are painted.
  const waves = budget >= 18 ? 2 : 1;
  const firstBudget = Math.ceil(budget * 0.34);
  const at = (count: number, wave: number): number => {
    if (waves === 1) return count;
    const first = Math.round((count * firstBudget) / budget);
    return wave === 0 ? first : count - first;
  };
  for (let wave = 0; wave < waves; wave++) {
    const delayMs = wave * 70;
    const p = at(papers, wave);
    const c = at(coins, wave);
    const b = at(bills, wave);
    if (p > 0) {
      ctx.burst(point, {
        count: p,
        kind: 'paper',
        colors: ['#d9a62e', '#d2412f', '#c4623f', '#3f9a9a', '#7d9a55', '#c98a8a'],
        spreadPx: 168,
        risePx: 64,
        durationMs: 680,
        sizePx: 12,
        delayMs,
      });
    }
    if (c > 0) {
      ctx.burst(point, { count: c, kind: 'coin', spreadPx: 152, risePx: 58, durationMs: 700, sizePx: 24, delayMs });
    }
    if (b > 0) {
      ctx.burst(point, { count: b, kind: 'bill', spreadPx: 128, risePx: 48, durationMs: 640, sizePx: 21, delayMs });
    }
  }
}

function pulseMoneyPanel(ctx: FxCueContext, strong: boolean): void {
  const panel = document.querySelector<HTMLElement>('.money-panel');
  if (!panel) return;
  panel.classList.add('fx-money-pulse');
  if (strong) panel.classList.add('is-strong');
  const clear = (): void => panel.classList.remove('fx-money-pulse', 'is-strong');
  ctx.onClose(clear);
  ctx.after(strong ? 430 : 400, clear);
}

/**
 * A short mustard paper-edge beat (not a glow); 派手 only, sparse. Four thin bars instead of
 * one full-screen gradient layer: on a software rasterizer a full-screen opacity animation is
 * the difference between a 16 ms and a 50 ms frame, and the bars read exactly the same.
 */
function flashGainEdge(ctx: FxCueContext): void {
  const now = performance.now();
  if (now - lastGainEdgeAt < 1200) return;
  lastGainEdgeAt = now;
  const bars: HTMLElement[] = [];
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const bar = document.createElement('span');
    bar.className = `fx-money-edge-bar is-${side}`;
    bars.push(bar);
  }
  ctx.el.append(...bars);
  // A 130 ms hard flash reads as a paper edge; no opacity animation, so no full-width layer
  // per frame on a software rasterizer.
  ctx.after(130, () => {
    for (const bar of bars) bar.remove();
  });
}

/** Counts 0 → delta in 0.35 s at ~23 fps; textContent only, no layout reads. */
function animateAmount(el: HTMLElement, delta: number, ctx: FxCueContext): void {
  const start = performance.now();
  let raf = 0;
  let lastPaint = 0;
  let lastText = '';
  const step = (now: number): void => {
    if (ctx.closed()) return;
    const t = Math.min(1, (now - start) / 350);
    if (t >= 1 || now - lastPaint >= 55) {
      lastPaint = now;
      const text = formatDelta(Math.round(delta * (1 - Math.pow(1 - t, 3))));
      if (text !== lastText) {
        el.textContent = text;
        lastText = text;
      }
    }
    if (t < 1) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  ctx.onClose(() => cancelAnimationFrame(raf));
}

/**
 * F05: a vermilion ink-splash 「大損！」 stamp next to the player, a red tick-down, bills
 * flying out, a red edge flash (140 ms, rate-limited) and a harder shake. Standard keeps the
 * modest number; calm keeps the static number only.
 */
export function playLossCue(cue: CashCue, ctx: FxCueContext): boolean | void {
  if (cue.kind !== 'loss') return false;
  const point = ctx.anchors.playerPoint(cue.playerId);
  if (!point) return false;
  const flashy = ctx.profile.intensity === 'flashy';
  const calm = ctx.profile.intensity === 'calm';
  const bounds = safeViewportRect();
  const x = Math.min(Math.max(point.x, bounds.left + 44), bounds.right - 44);
  const y = Math.min(Math.max(point.y - (flashy ? 42 : 24), bounds.top + 24), bounds.bottom - 24);
  const severity = lossSeverity(cue.delta, cue.before);

  // Strong request; the board's envelope decays linearly over 520 ms, so the visible hit is
  // the first ~250 ms.
  ctx.shake((flashy ? 0.55 : 0.35) + severity);

  const amount = document.createElement('span');
  amount.className = 'fx-money-amount is-loss';
  amount.style.left = `${Math.round(x)}px`;
  amount.style.top = `${Math.round(y)}px`;
  amount.textContent = formatDelta(cue.delta);
  amount.style.minWidth = `${formatDelta(cue.delta).length}ch`;
  ctx.el.append(amount);
  if (flashy) animateAmount(amount, cue.delta, ctx);

  if (flashy) placeLossStamp(ctx, x, y, bounds);
  if (!calm) {
    if (ctx.takeFlash()) {
      // Four thin bars, not a full-screen gradient layer: same read, a fraction of the paint.
      const bars: HTMLElement[] = [];
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const bar = document.createElement('span');
        bar.className = `fx-loss-edge-bar is-${side}`;
        bars.push(bar);
      }
      ctx.el.append(...bars);
      ctx.after(260, () => {
        for (const bar of bars) bar.remove();
      });
    }
    ctx.burst(point, {
      count: flashy ? 6 : 4,
      kind: 'bill',
      spreadPx: flashy ? 74 : 56,
      risePx: 10,
      durationMs: 380,
      sizePx: flashy ? 16 : 13,
    });
  }
  ctx.after(fxDurationMs(ctx.profile, 460), () => ctx.close());
  return true;
}

/** 「大損！」 rubber stamp with an ink splatter, beside the token and clear of the msgwin. */
function placeLossStamp(ctx: FxCueContext, x: number, y: number, bounds: ReturnType<typeof safeViewportRect>): void {
  const stampW = 168;
  const stampH = 64;
  const box = boxAround({ x: x + 118, y: y - 48 }, stampW, stampH, bounds);
  const placed = moveOutOf(box, ctx.anchors.messageRect(), 4);
  const stamp = document.createElement('div');
  stamp.className = 'fx-loss-stamp';
  stamp.style.left = `${Math.round(placed.left)}px`;
  stamp.style.top = `${Math.round(placed.top)}px`;
  stamp.textContent = '大損！';
  ctx.el.append(stamp);
}
