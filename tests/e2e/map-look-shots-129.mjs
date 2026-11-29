// Map-look screenshots for report 121 (restyle).
//
//   node tests/e2e/map-look-shots.mjs --label=before
//
// Three viewports × two fixed cameras (a dense continent and open ocean), plus one midgame
// frame per viewport with the HUD in place. Fixed cameras matter: the restyle is a palette
// and line-work change, so before/after must be the same place at the same zoom.

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.tmp/e2e/report129');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5277/';

const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'run';
const ONLY = args.get('view');
const VIEWS = {
  pc1280: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  pc1920: { width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  so53c: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
// Europe/Asia (dense coast + labels) and the mid Pacific (open ocean).
const CAMERAS = {
   'east-asia': { x: 6750, y: 1430, zoom: 1.5 },
  europe: { x: 4050, y: 1150, zoom: 1.5 },
  pacific: { x: 1900, y: 2500, zoom: 1.5 },
  // Close-up: the zoom players actually use on a phone, to judge square stamps and labels.
  close: { x: 4117, y: 1212, zoom: 2.4 },
  // Arid close-up: the Sahara/Arabia band, where the hand-tint has to stay warm but muted.
  'close-arid': { x: 4255, y: 1808, zoom: 2.4 },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function visible(page, selector) {
  return page.locator(selector).first().isVisible().catch(() => false);
}
async function waitFor(page, fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function boot(page) {
  // The host is shared with other agents; a loaded box makes 30 s too tight for the first paint.
  await page.goto(new URL('?speed=8', DEV_URL).toString(), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(page, () => visible(page, '.title-menu-btn'), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), 'setup', 20_000);
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), 'game', 60_000);
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.map?.state), 'map', 60_000);
  // Terrain and sea art are deferred; a shot taken before they decode shows the old
  // polygon fallbacks (bare triangles) instead of the engraving.
  await waitFor(
    page,
    () => page.evaluate(() => {
      const assets = globalThis.__fableGame?.map?.assets;
      return (assets?.stamps?.size ?? 0) >= 20 && (assets?.sea?.size ?? 0) >= 8;
    }),
    'map art',
    30_000,
  );
  await sleep(1500);
}

/**
 * Hide the HUD chrome so a look shot shows the map, not panels. The midgame shots take this
 * off again — they exist to judge the restyle in context.
 */
/**
 * The game keeps running at 8x while the harness boots, so an event or a card dialog can pop
 * up over the map and dim it. Click through them before capturing.
 */
async function dismissOverlays(page) {
  for (let i = 0; i < 8; i += 1) {
    const open = await page.evaluate(() => ({
      event: !!document.querySelector('.event-panel.is-open, .event-panel'),
      modal: !!document.querySelector('.modal-host .modal:not(.closing)'),
    }));
    if (!open.event && !open.modal) break;
    await page.evaluate(() => {
      const game = globalThis.__fableGame;
      const state = game?.state;
      if (state?.phase?.t === 'event' && state.phase.choices?.length) {
        game.sendAction({ t: 'choose', index: 0 });
        return;
      }
      const skip = document.querySelector('.event-skip-btn, .event-choices .btn, .modal-host .btn-gold');
      if (skip instanceof HTMLElement) skip.click();
    });
    await sleep(250);
  }
  await page.evaluate(() => {
    document.querySelector('.game-screen')?.classList.remove('event-open');
  });
  await sleep(150);
}

async function setHudHidden(page, hidden) {
  await page.evaluate((hide) => {
    const id = 'look-shots-hud';
    const existing = document.getElementById(id);
    if (!hide) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const style = document.createElement('style');
    style.id = id;
    // Only chrome that floats over the canvas; the map's own drawing is untouched.
    style.textContent = [
      '.game-topbar', '.game-bottom-bar', '.ranking-panel', '.player-plate', '.msgwin',
      '.event-panel', '.modal-host', '.toast-host', '.dice-overlay', '.turn-banner',
      '.month-flip', '.map-home-dock', '.map-edge-hint', '.skip-hint', '.move-options',
      '.portrait-area', '.money-panel', '.game-banner', '.piper-show', '.skill-cutin',
      '.errand-cutin', '.chat-panel', '.pc-comm-fab', '.map-vignette', '.modal-backdrop',
    ].map((sel) => `${sel}{display:none !important}`).join('\n');
    document.head.append(style);
  }, hidden);
}

async function park(page, cam, attempt = 0) {
  try {
    await parkOnce(page, cam);
  } catch (error) {
    // Vite reloads the page when another agent edits a shared file; the game is gone.
    if (attempt >= 2) throw error;
    await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.map?.state), 'map (retry)', 60_000);
    await sleep(600);
    await park(page, cam, attempt + 1);
  }
}

async function parkOnce(page, cam) {
  await page.evaluate((camera) => {
    const map = globalThis.__fableGame.map;
    map.setAutoViewFollow(false);
    map.follow(null);
    map.setMonth(4);
    map.season = 'spring';
    const cam = map.camera;
    cam.startTween(cam.x, cam.y, cam.zoom, 0);
    cam.zoom = cam.clampZoom(camera.zoom);
    cam.x = camera.x;
    cam.y = camera.y;
    map.landLayer.setFrameBudget(0);
    for (let i = 0; i < 200; i += 1) {
      map.draw(performance.now());
      if (map.landLayer.getFrameStats().pending === 0) break;
    }
    map.landLayer.setFrameBudget(8);
    map.draw(performance.now());
    map.requestRender();
  }, cam);
  await sleep(900);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    for (const [name, vp] of Object.entries(VIEWS)) {
      if (ONLY && ONLY !== name) continue;
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: vp.deviceScaleFactor,
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      await boot(page);
      for (const [region, cam] of Object.entries(CAMERAS)) {
        await dismissOverlays(page);
        await setHudHidden(page, true);
        await park(page, cam);
        const file = path.join(OUT, `${LABEL}-${name}-${region}.png`);
        await page.screenshot({ path: file });
        console.log(`[look] ${name} ${region} -> ${path.basename(file)}`);
      }
      // One midgame frame with the HUD, so the restyle can be judged in context.
      await setHudHidden(page, false);
      await dismissOverlays(page);
      await page.evaluate(() => {
        const map = globalThis.__fableGame.map;
        const cam = map.camera;
        cam.startTween(cam.x, cam.y, cam.zoom, 0);
        cam.zoom = cam.clampZoom(1.5);
        cam.x = 4117;
        cam.y = 1212;
        map.landLayer.setFrameBudget(0);
        for (let i = 0; i < 200; i += 1) {
          map.draw(performance.now());
          if (map.landLayer.getFrameStats().pending === 0) break;
        }
        map.landLayer.setFrameBudget(8);
        map.requestRender();
      });
      await sleep(1200);
      await page.screenshot({ path: path.join(OUT, `${LABEL}-${name}-midgame.png`) });
      console.log(`[look] ${name} midgame`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

await main();