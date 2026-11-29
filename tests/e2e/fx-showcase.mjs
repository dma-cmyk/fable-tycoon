// Deterministic screenshots for the presentation effects (slice A: F01 / F04 / F05 / F16).
//
//   node tests/e2e/fx-showcase.mjs [--views=phone,pc] [--label=fx-a]
//
// Drives a real local game to a purchase phase, then plays each cue through the dev seam
// (`__fableFx.play`) or the real dice overlay. Writes .tmp/fx/<label>/<viewport>_<id>_<ms>.png
// plus a JSON log with overlap (message window / primary button) and DOM-node checks.
//
// DEV_URL must point at a running dev server (default http://127.0.0.1:5180/).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5180/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'fx-a';
/** Which stored preference the run starts from (`flashy` / `standard`). */
const INTENSITY = args.get('intensity') ?? 'flashy';
const INTENSITY_LABEL = { flashy: '派手', standard: '標準', calm: '控えめ' };
const START_LABEL = INTENSITY_LABEL[INTENSITY] ?? '派手';
const OUT = path.join(ROOT, '.tmp/fx', LABEL);
const REQUESTED = (args.get('views') ?? 'phone,pc').split(',').map((v) => v.trim());

const VIEWS = {
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  // OS-level accessibility check: the same cues must come out static.
  reduced: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' },
};

/** Frames per effect, relative to the cue start (ms); the last one is just before it ends. */
const FRAMES = {
  // 0 ms is fully transparent for fade-in effects, so the first still is the first visible beat.
  purchase: [40, 150, 450, 700],
  money: [90, 150, 350, 500],
  loss: [90, 140, 300, 430],
  dice: [40, 120, 300, 450],
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, { label = 'condition', timeout = 60_000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready yet */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const visible = (page, selector) => page.locator(selector).first().isVisible().catch(() => false);

async function startLocalGame(page) {
  await page.goto(`${DEV_URL}?speed=1&debug=fx`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => visible(page, '.title-menu-btn'), { label: 'title screen' });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), { label: 'setup screen', timeout: 25_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  // The setup screen has a desktop start button and a mobile one; only one is visible.
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game screen', timeout: 60_000 });
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), { label: 'state' });
}

/** Plays the human seat until the purchase sheet is open (or gives up after maxSteps). */
async function driveToBuySheet(page, maxSteps = 120) {
  for (let step = 0; step < maxSteps; step++) {
    const sheetRows = await page.evaluate(() => document.querySelectorAll('.city-modal .property-row').length);
    if (sheetRows > 0) return true;
    const result = await page.evaluate(() => {
      const game = globalThis.__fableGame;
      const s = game?.state;
      if (!game || !s) return { waiting: true };
      if (game.fxBusy || game.fxPlayer?.busy) return { waiting: true };
      const player = s.players[s.current];
      if (!player || player.isCpu) return { waiting: true, cpu: true };
      if (s.phase.t === 'buy') return { waiting: true, buy: true };
      let action = null;
      switch (s.phase.t) {
        case 'turn_start': action = { t: 'roll' }; break;
        case 'choose_dest': action = s.phase.options?.[0] ? { t: 'move', nodeId: s.phase.options[0].nodeId } : null; break;
        case 'event': action = { t: 'choose', index: 0 }; break;
        case 'card_target': action = s.phase.options?.[0] ? { t: 'card_target', target: s.phase.options[0] } : { t: 'cancel' }; break;
        case 'skill_target': action = s.phase.options?.[0] ? { t: 'skill_target', target: s.phase.options[0] } : { t: 'cancel' }; break;
        case 'discard': action = player.cards?.[0] ? { t: 'discard', cardId: player.cards[0] } : null; break;
        case 'sell': {
          const owner = s.owner ?? {};
          const owned = Object.keys(owner).find((id) => owner[id] === s.current);
          action = owned ? { t: 'sell', propertyId: owned } : null;
          break;
        }
        case 'shop': action = { t: 'end_shop' }; break;
        case 'year_end': action = { t: 'ack' }; break;
        default: action = null;
      }
      if (!action) return { waiting: true, phase: s.phase.t };
      game.sendAction(action);
      return { acted: true, phase: s.phase.t };
    });
    await sleep(result.acted ? 120 : 160);
  }
  return false;
}

async function buyContext(page) {
  return page.evaluate(() => {
    const game = globalThis.__fableGame;
    const s = game?.state;
    const rows = [...document.querySelectorAll('.city-modal .property-row')].map((row) => {
      const button = row.querySelector('[data-property-id]');
      const rect = row.getBoundingClientRect();
      return {
        propertyId: button?.getAttribute('data-property-id') ?? null,
        name: row.querySelector('.property-name')?.textContent ?? '',
        disabled: button?.hasAttribute('disabled') ?? true,
        rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height },
      };
    });
    const panel = document.querySelector('.modal-panel.city-modal')?.getBoundingClientRect() ?? null;
    return {
      playerId: s?.current ?? 0,
      rows,
      panel: panel ? { top: panel.top, bottom: panel.bottom, left: panel.left, right: panel.right } : null,
    };
  });
}

async function measureFx(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width < 1 && r.height < 1
        ? null
        : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const intersects = (a, b) =>
      !!a && !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const msg = box(document.querySelector('.msgwin:not([hidden])'));
    const cards = [...document.querySelectorAll('.fx-cue-root .fx-purchase-card')].map(box);
    const stamps = [...document.querySelectorAll('.fx-cue-root .fx-purchase-stamp')].map(box);
    const amounts = [...document.querySelectorAll('.fx-cue-root .fx-money-amount')].map(box);
    const primary = box(document.querySelector('.bottom-primary-row'));
    const dice = box(document.querySelector('.dice-overlay.is-visible .dice-overlay-inner'));
    return {
      msg,
      cards,
      stamps,
      amounts,
      overlapsMsg: [...cards, ...stamps, ...amounts].some((r) => intersects(r, msg)),
      coversPrimary: [...cards, ...stamps, ...amounts].some((r) => intersects(r, primary)),
      nodes: document.querySelectorAll('.fx-cue-root *').length,
      particles: document.querySelectorAll('.fx-particle').length,
      cueCost: globalThis.__fableFx?.lastCostMs?.() ?? null,
      dice,
    };
  });
}

async function shoot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'allow' });
}

/**
 * Plays a cue once per frame and pins it to the exact authored time with the debug freeze
 * seam, so the PNG is the 40/150/450 ms state regardless of screenshot latency.
 */
async function capture(page, view, id, frames, play) {
  const records = [];
  for (const at of frames) {
    await page.evaluate(() => globalThis.__fableFx.clear());
    await play();
    await page.evaluate((ms) => globalThis.__fableFx.freeze(ms), at);
    // CSS is pinned at `at`; let the JS count-up/count-down finish so the still shows the
    // final amount instead of a 100 ms sample.
    await sleep(420);
    // Measure before the screenshot: a slow PNG encode must not outlive the cue's timers.
    records.push({ at, measure: await measureFx(page) });
    await shoot(page, `${view}_${id}_${at}`);
    await page.evaluate(() => globalThis.__fableFx.clear());
    await sleep(60);
  }
  await play();
  await sleep(900);
  records.push({ at: 'after', measure: await measureFx(page) });
  await page.evaluate(() => globalThis.__fableFx.clear());
  return records;
}

async function openSettings(page) {
  await page.evaluate(() => globalThis.__fableGame.app.openSettings());
  await waitFor(page, () => visible(page, '.settings-dialog'), { label: 'settings dialog' });
  await page.getByText('演出の派手さ', { exact: true }).scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(120);
}

async function pickIntensity(page, label) {
  await page.locator('.seg-btn').filter({ hasText: new RegExp(`^${label}$`) }).last().click();
  await sleep(120);
}

async function closeModal(page) {
  await page.locator('.modal-close').last().click().catch(async () => {
    await page.keyboard.press('Escape');
  });
  await waitFor(page, () => page.evaluate(() => !document.querySelector('.modal-host .modal-panel')), {
    label: 'modal closed',
    timeout: 10_000,
  }).catch(() => undefined);
}

async function runView(browser, viewName) {
  const view = VIEWS[viewName];
  if (!view) throw new Error(`unknown view ${viewName}`);
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.deviceScaleFactor,
    isMobile: view.isMobile,
    hasTouch: view.hasTouch,
    locale: 'ja-JP',
    ...(view.reducedMotion ? { reducedMotion: view.reducedMotion } : {}),
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 240)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 240));
  });
  await startLocalGame(page);
  // Money / loss / dice are captured on the human's idle turn-start: no event stage, no
  // purchase sheet, no fx queue — the token anchor is stable and nothing advances the game.
  const idle = await waitFor(
    page,
    () =>
      page.evaluate(() => {
        const game = globalThis.__fableGame;
        const state = game?.state;
        return (
          !!state &&
          state.phase.t === 'turn_start' &&
          !state.players[state.current]?.isCpu &&
          !game.fxBusy &&
          !document.querySelector('.event-panel.is-open')
        );
      }),
    { label: 'idle human turn', timeout: 45_000 },
  ).catch(() => false);
  const result = { view: viewName, idle, intensity: INTENSITY, frames: {}, errors };
  if (INTENSITY !== 'flashy') {
    await openSettings(page);
    await pickIntensity(page, START_LABEL);
    await closeModal(page);
  }
  result.effectiveIntensity = await page.evaluate(() => globalThis.__fableFx.intensity());
  // Let the turn-start camera recenter finish: the first cue must not be dropped because
  // the token is still off screen while the camera flies to it.
  await sleep(900);

  const playerId = await page.evaluate(() => globalThis.__fableGame?.state?.current ?? 0);
  result.frames.money = await capture(page, viewName, 'f04-money', FRAMES.money, () =>
    page.evaluate((id) => {
      globalThis.__fableFx.play({ kind: 'money', playerId: id, delta: 64, before: 120, reason: '青マス' });
    }, playerId),
  );
  result.frames.loss = await capture(page, viewName, 'f05-loss', FRAMES.loss, () =>
    page.evaluate((id) => {
      globalThis.__fableFx.play({ kind: 'loss', playerId: id, delta: -58, before: 210, reason: '赤マス' });
    }, playerId),
  );

  // Settings UI (intensity segment) at this viewport.
  await openSettings(page);
  await shoot(page, `${viewName}_settings-intensity`);
  result.settings = await page.evaluate(() => {
    const seg = [...document.querySelectorAll('.seg-btn')].filter((btn) => ['派手', '標準', '控えめ'].includes(btn.textContent ?? ''));
    const dialog = document.querySelector('.settings-dialog');
    const rect = dialog?.getBoundingClientRect() ?? null;
    return {
      labels: seg.map((btn) => btn.textContent),
      pressed: seg.filter((btn) => btn.getAttribute('aria-pressed') === 'true').map((btn) => btn.textContent),
      scrollWidth: dialog?.scrollWidth ?? 0,
      clientWidth: dialog?.clientWidth ?? 0,
      bottom: rect?.bottom ?? 0,
      viewport: window.innerHeight,
    };
  });

  // 控えめ: same cue, no motion, still readable text. This also exercises the setting save path.
  await pickIntensity(page, '控えめ');
  await closeModal(page);
  const calm = await page.evaluate((id) => {
    globalThis.__fableFx.play({ kind: 'money', playerId: id, delta: 64, before: 120, reason: '青マス' });
    globalThis.__fableFx.freeze(60);
    return {
      intensity: globalThis.__fableFx.intensity(),
      particles: document.querySelectorAll('.fx-particle').length,
      text: document.querySelector('.fx-cue-root .fx-money-amount')?.textContent ?? '',
    };
  }, playerId);
  await sleep(120);
  await shoot(page, `${viewName}_f04-money_calm`);
  result.calm = {
    ...calm,
    after120msParticles: await page.evaluate(() => document.querySelectorAll('.fx-particle').length),
  };
  await page.evaluate(() => globalThis.__fableFx.clear());

  // Restore the run's starting preference so it does not leak into later steps.
  await openSettings(page);
  await pickIntensity(page, START_LABEL);
  await closeModal(page);

  // F16 through the real overlay: `onLand` in game.ts starts the burst at the landing frame.
  // The show budget is long only so the stills can be taken while the panel is still up.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    const original = game.dice.onLand;
    // Freeze on the landing frame itself, so the burst cannot pass between polls.
    game.dice.onLand = (values) => {
      original?.(values);
      globalThis.__fableFx.freeze(40);
    };
    void game.dice.show([4, 4], 9000);
  });
  await waitFor(page, () => page.evaluate(() => document.querySelector('.dice-overlay.is-settled') !== null), {
    label: 'dice settled',
    timeout: 15_000,
  });
  const diceRecords = [];
  for (const at of FRAMES.dice) {
    await page.evaluate((ms) => globalThis.__fableFx.freeze(ms), at);
    diceRecords.push({ at, measure: await measureFx(page) });
    await shoot(page, `${viewName}_f16-dice_${at}`);
  }
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    // Restore a non-freezing landing hook: the QA freeze must not leak into the real game.
    game.dice.onLand = (values) => {
      globalThis.__fableFx.play({ kind: 'diceLanded', values });
    };
    globalThis.__fableFx.clear();
  });
  result.frames.dice = diceRecords;

  // F01 needs the real purchase sheet; drive the game there only now.
  const opened = await driveToBuySheet(page);
  result.opened = opened;
  if (opened) {
    const ctx = await buyContext(page);
    result.buyContext = ctx;
    const row = ctx.rows.find((entry) => entry.propertyId && !entry.disabled) ?? ctx.rows.find((entry) => entry.propertyId);
    if (row?.propertyId) {
      result.frames.purchase = await capture(page, viewName, 'f01-purchase', FRAMES.purchase, () =>
        page.evaluate(
          ({ propertyId, playerId: id }) => {
            globalThis.__fableFx.play({ kind: 'purchase', playerId: id, propertyId, monopoly: false });
          },
          { propertyId: row.propertyId, playerId: ctx.playerId },
        ),
      );
    }
    await page.evaluate(() => {
      const game = globalThis.__fableGame;
      const s = game?.state;
      if (s?.phase.t === 'buy') game.sendAction({ t: 'end_buy' });
    });
    await waitFor(page, () => page.evaluate(() => !document.querySelector('.city-modal')), {
      label: 'sheet closed',
      timeout: 30_000,
    }).catch(() => undefined);
  }

  result.domAfter = await page.evaluate(() => ({
    cueNodes: document.querySelectorAll('.fx-cue-root *').length,
    particles: document.querySelectorAll('.fx-particle').length,
  }));
  await context.close();
  return result;
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const runs = [];
try {
  for (const view of REQUESTED) runs.push(await runView(browser, view));
} finally {
  await browser.close();
}
await writeFile(path.join(OUT, 'showcase.json'), JSON.stringify({ label: LABEL, at: new Date().toISOString(), runs }, null, 2));
const summary = runs.map((run) => ({
  view: run.view,
  opened: run.opened,
  frames: Object.fromEntries(
    Object.entries(run.frames).map(([id, records]) => [
      id,
      {
        overlapsMsg: records.some((r) => r.measure.overlapsMsg),
        coversPrimary: records.some((r) => r.measure.coversPrimary),
        maxNodes: Math.max(...records.map((r) => r.measure.nodes)),
        maxParticles: Math.max(...records.map((r) => r.measure.particles)),
        cueCostMs: Math.max(...records.map((r) => r.measure.cueCost ?? 0)),
      },
    ]),
  ),
  settings: run.settings,
  calm: run.calm,
  domAfter: run.domAfter,
  errors: run.errors.slice(0, 4),
}));
console.log(JSON.stringify({ out: OUT, runs: summary }, null, 2));