// Card-art screenshots for report 157: hand, use (target) dialog, shop shelf and the F13
// cut-in at 1568x762 and 390x844. Uses `__fableGame` (dev only) to open the real dialogs with a
// seeded hand, so no lucky dice are involved. Run against a dev server:
//
//   flock -w 3600 /tmp/fable-browser.lock node tests/e2e/card-art-shots.mjs
//
// Writes PNGs into 157_カードの絵/ under the report folder.

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5180/';
const OUT = process.env.SHOT_DIR || '/home/dma/ドキュメント/サブエージェント報告書/グローバル寓話大富豪/157_カードの絵';
const HAND = ['express2', 'pegasus', 'tariff', 'subsidy', 'shield', 'insider'];

const VIEWS = {
  pc: { width: 1568, height: 762 },
  hd: { width: 1280, height: 720 },
  phone: { width: 390, height: 844 },
  small: { width: 360, height: 740 },
};

// One card per viewport, chosen so the four re-shoots cover move / money / defense / attack.
const CUTIN_BY_VIEW = {
  pc: { cardId: 'express2', cardKind: 'move', name: '急行列車きっぷ' },
  hd: { cardId: 'subsidy', cardKind: 'money', name: '謎の補助金' },
  phone: { cardId: 'shield', cardKind: 'defense', name: '弁護士軍団' },
  small: { cardId: 'tariff', cardKind: 'attack', name: '関税カード' },
};

const KIND_CARDS = [
  { cardKind: 'move', cardId: 'express3', name: '超特急きっぷ' },
  { cardKind: 'money', cardId: 'golden_egg', name: '金の卵' },
  { cardKind: 'attack', cardId: 'takeover', name: '敵対的買収' },
  { cardKind: 'defense', cardId: 'mirror_objection', name: '魔法の鏡の異議申立て' },
  { cardKind: 'special', cardId: 'underdog', name: '下剋上の豆' },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, { label = 'condition', timeout = 60000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const visible = (page, selector) => page.locator(selector).first().isVisible().catch(() => false);

async function startLocalGame(page) {
  await page.goto(`${DEV_URL}?speed=1&debug=fx`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await waitFor(page, () => visible(page, '.title-menu-btn'), { label: 'title' });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), { label: 'setup', timeout: 60000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game', timeout: 60000 });
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), { label: 'state' });
  await sleep(1500);
}

async function shoot(page, name) {
  await mkdir(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`shot ${name}`);
}

/** A dialog must not spill outside the viewport (360x740 / 390x844 acceptance). */
async function fits(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      left: Math.round(r.left),
      top: Math.round(r.top),
      right: Math.round(r.right),
      bottom: Math.round(r.bottom),
      inside: r.left >= -1 && r.top >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
    };
  }, selector);
}

async function seedHand(page) {
  return page.evaluate((hand) => {
    const game = globalThis.__fableGame;
    const seat = game.privateSeat();
    const player = game.state.players[seat];
    player.cards = [...hand];
    game.state.current = seat;
    game.state.phase = { t: 'turn_start' };
    game.app.modal.closeAll();
    return { seat, cash: player.cash };
  }, HAND);
}

async function runView(browser, name) {
  const view = VIEWS[name];
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: name !== 'pc',
    hasTouch: name !== 'pc',
    locale: 'ja-JP',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 200));
  });
  await startLocalGame(page);
  const seeded = await seedHand(page);
  const result = { view: name, fits: {}, cutin: {}, errors };

  // 1) Hand: the real dialog, with the seeded hand.
  await page.evaluate(() => globalThis.__fableGame.openHand());
  await waitFor(page, () => visible(page, '.cards-modal'), { label: 'hand modal' });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.cards-modal img')].every((img) => img.complete && img.naturalWidth > 0),
    { timeout: 15000 },
  );
  await sleep(250);
  result.fits.hand = await fits(page, '.cards-modal .modal-panel');
  await shoot(page, `hand_${view.width}x${view.height}`);
  await page.evaluate(() => globalThis.__fableGame.app.modal.closeAll());
  await sleep(120);

  // 2) Use dialog: the target picker for a card that was just played.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.state.phase = { t: 'card_target', cardId: 'stop', options: ['0', '1'] };
    game.updateTransientDialog(game.state, true);
  });
  await waitFor(page, () => visible(page, '.target-modal'), { label: 'use modal' });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.target-modal img')].every((img) => img.complete && img.naturalWidth > 0),
    { timeout: 15000 },
  );
  await sleep(250);
  result.fits.use = await fits(page, '.target-modal .modal-panel');
  await shoot(page, `use_${view.width}x${view.height}`);
  await page.evaluate(() => globalThis.__fableGame.app.modal.closeAll());
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.state.phase = { t: 'turn_start' };
    game.updateTransientDialog(game.state, false);
  });
  await sleep(120);

  // 3) Shop: the real shelf + sell list.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.eventPanel.hide();
    game.state.current = game.privateSeat();
    game.fxBusy = false;
    game.actionPending = false;
    game.state.phase = { t: 'shop', stock: ['express3', 'carpet', 'rocket', 'takeover', 'golden_egg'] };
    game.updateAutoDialogs();
  });
  await waitFor(page, () => visible(page, '.shop-modal'), { label: 'shop modal' });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.shop-modal img')].every((img) => img.complete && img.naturalWidth > 0),
    { timeout: 15000 },
  );
  await sleep(300);
  result.fits.shop = await fits(page, '.shop-modal .modal-panel');
  await shoot(page, `shop_${view.width}x${view.height}`);
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.app.modal.closeAll();
    game.state.phase = { t: 'turn_start' };
    game.updateTransientDialog(game.state, false);
  });
  await sleep(250);

  // 4) F13 mid-animation: the big card with its illustration + 発動 stamp.
  // Any event stage still closing would paint its paper band across the board behind the card;
  // a card can only be used at turn start, so the clean surface is the real one.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.eventPanel.hide();
    game.app.modal.closeAll();
    globalThis.__fableFx.clear();
  });
  await sleep(420);
  await page.evaluate(() => {
    window.__cardLong = [];
    window.__cardLongObs?.disconnect();
    window.__cardLongObs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__cardLong.push(Math.round(entry.duration));
    });
    window.__cardLongObs.observe({ type: 'longtask' });
  });
  await page.evaluate((card) => {
    const game = globalThis.__fableGame;
    const seat = game.privateSeat();
    const defender = card.cardKind === 'defense' ? (seat + 1) % game.state.players.length : seat;
    globalThis.__fableFx.play({
      kind: 'cardUse',
      cardId: card.cardId,
      cardKind: card.cardKind,
      name: card.name,
      playerId: defender,
    });
    globalThis.__fableFx.freeze(330);
  }, CUTIN_BY_VIEW[name]);
  await sleep(180);
  result.cutin = await page.evaluate(() => {
    const img = document.querySelector('.fx-card-cut-art img');
    const card = document.querySelector('.fx-card-cut');
    const r = card?.getBoundingClientRect();
    return {
      artReady: !!img && img.complete && img.naturalWidth > 0,
      card: r ? { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : null,
      inside: r ? r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 : false,
      longTasks: window.__cardLong ?? [],
    };
  });
  await shoot(page, `cutin_${view.width}x${view.height}`);
  // Every kind renders the same card with its illustration; defense carries the defender id.
  result.kinds = {};
  for (const card of KIND_CARDS) {
    await page.evaluate(() => {
      window.__cardLong = [];
      globalThis.__fableFx.clear();
    });
    await page.evaluate((c) => {
      const game = globalThis.__fableGame;
      const seat = game.privateSeat();
      const defender = c.cardKind === 'defense' ? (seat + 1) % game.state.players.length : seat;
      globalThis.__fableFx.play({ kind: 'cardUse', ...c, playerId: defender });
      globalThis.__fableFx.freeze(330);
    }, card);
    await sleep(160);
    result.kinds[card.cardKind] = await page.evaluate(() => {
      const img = document.querySelector('.fx-card-cut-art img');
      const cardEl = document.querySelector('.fx-card-cut');
      const r = cardEl?.getBoundingClientRect();
      return {
        artReady: !!img && img.complete && img.naturalWidth > 0,
        inside: !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
        flyX: cardEl?.style.getPropertyValue('--fx-fly-x') ?? '',
        flyY: cardEl?.style.getPropertyValue('--fx-fly-y') ?? '',
        longTasks: (window.__cardLong ?? []).slice(),
      };
    });
  }
  await page.evaluate(() => {
    globalThis.__fableFx.clear();
    window.__cardLongObs?.disconnect();
  });

  console.log(JSON.stringify({ ...result, seeded }));
  await context.close();
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  for (const name of Object.keys(VIEWS)) await runView(browser, name);
} finally {
  await browser.close();
}
