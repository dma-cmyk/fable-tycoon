// Realm map shots for report 160. Heaven / hell / space at 1568x762 and 390x844, plus an
// overview frame and a frame with the move-selection highlights active.
//
//   node tests/e2e/realm-map-shots-160.mjs --label=before
//
// The realm is switched through the map's own QA hook (`setView`), the camera is centred by
// hand, and the HUD chrome is hidden so the map itself is what the montage shows.

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.tmp/e2e/report160');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5182/';
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'run';
const ONLY = args.get('view');
const ONLY_REALM = args.get('realm');

const VIEWS = {
  pc: { width: 1568, height: 762, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const REALMS = ['heaven', 'hell', 'space'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function visible(page, sel) {
  return page.locator(sel).first().isVisible().catch(() => false);
}
async function waitFor(page, fn, label, timeout = 120_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* not ready */
    }
    await sleep(200);
  }
  throw new Error(`timeout: ${label}`);
}

async function boot(page) {
  await page.goto(new URL('?speed=8', DEV_URL).toString(), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(page, () => visible(page, '.title-menu-btn'), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), 'setup', 30_000);
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), 'game', 90_000);
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.map?.state), 'map', 90_000);
  await sleep(800);
}

async function hideChrome(page) {
  await page.evaluate(() => {
    const id = 'realm-shots-hud';
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = [
      '.game-topbar', '.game-bottom-bar', '.ranking-panel', '.player-plate', '.msgwin',
      '.event-panel', '.modal-host', '.toast-host', '.dice-overlay', '.turn-banner',
      '.month-flip', '.map-home-dock', '.map-edge-hint', '.skip-hint', '.move-options',
      '.portrait-area', '.money-panel', '.game-banner', '.piper-show', '.skill-cutin',
      '.errand-cutin', '.chat-panel', '.pc-comm-fab', '.map-vignette', '.modal-backdrop',
    ].map((sel) => `${sel}{display:none !important}`).join('\n');
    document.head.append(style);
  });
}

/** Centre the realm camera and force a full, settled frame. */
async function park(page) {
  await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    map.setAutoViewFollow(false);
    map.follow(null);
    map.setOverviewEnabled(false);
    const cam = map.camera;
    cam.startTween(cam.x, cam.y, cam.zoom, 0);
    cam.zoom = cam.clampZoom(1.05);
    const realm = map.view;
    const size = { heaven: [2400, 1600], hell: [2400, 1600], space: [2400, 1600] }[realm] ?? [2400, 1600];
    cam.x = size[0] / 2;
    cam.y = size[1] / 2;
    for (let i = 0; i < 6; i += 1) map.draw(performance.now());
    map.requestRender();
  });
  await sleep(700);
}

/** Open a few move options around the realm's busiest node. */
async function showMoves(page) {
  return page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    const realm = map.view;
    const nodes = map.realmNodes.get(realm) ?? [];
    const edges = map.realmEdges.get(realm) ?? [];
    const opts = [];
    for (const e of edges.slice(0, 3)) {
      const target = nodes.find((n) => Math.abs(n.x - (e.ax + e.dx)) < 2 && Math.abs(n.y - (e.ay + e.dy)) < 2);
      const from = nodes.find((n) => Math.abs(n.x - e.ax) < 2 && Math.abs(n.y - e.ay) < 2);
      if (target && from) opts.push({ nodeId: target.id, path: [from.id, target.id] });
    }
    if (opts.length === 0) {
      for (const n of nodes.slice(1, 4)) opts.push({ nodeId: n.id, path: [nodes[0].id, n.id] });
    }
    map.setMoveOptions(opts, () => undefined);
    for (let i = 0; i < 3; i += 1) map.draw(performance.now());
    map.requestRender();
    return opts.length;
  });
}

async function shot(page, file) {
  await page.screenshot({ path: file });
  console.log('[realm]', path.basename(file));
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    for (const [viewName, vp] of Object.entries(VIEWS)) {
      if (ONLY && ONLY !== viewName) continue;
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: vp.deviceScaleFactor,
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        locale: 'ja-JP',
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      await boot(page);
      await hideChrome(page);
      for (const realm of REALMS.filter((r) => !ONLY_REALM || r === ONLY_REALM)) {
        // Vite reloads the page when another worker saves a file; re-boot instead of dying.
        const alive = await page.evaluate(() => !!globalThis.__fableGame?.map?.state).catch(() => false);
        if (!alive) {
          await boot(page);
          await hideChrome(page);
        }
        // Realm art is deferred: wait for this realm's backdrop *before* switching, then
        // switch and verify the map actually changed view.
        await waitFor(
          page,
          () => page.evaluate((r) => !!globalThis.__fableGame?.map?.assets?.realms?.get(r), realm),
          `${realm} art`,
          30_000,
        ).catch(() => console.log('[realm] backdrop not ready:', realm));
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await page.evaluate((r) => globalThis.__fableGame.map.setView(r), realm);
          await sleep(700);
          const ok = await page.evaluate((r) => globalThis.__fableGame?.map?.view === r, realm).catch(() => false);
          if (ok) break;
          console.log('[realm] switch retry', realm, attempt + 1);
          const alive = await page.evaluate(() => !!globalThis.__fableGame?.map?.state).catch(() => false);
          if (!alive) {
            await boot(page);
            await hideChrome(page);
          }
        }
        await sleep(500);
        await park(page);
        await shot(page, path.join(OUT, `${LABEL}-${viewName}-${realm}.png`));

        await page.evaluate(() => {
          const map = globalThis.__fableGame.map;
          map.setOverviewEnabled(true);
          for (let i = 0; i < 4; i += 1) map.draw(performance.now());
        });
        await sleep(600);
        await shot(page, path.join(OUT, `${LABEL}-${viewName}-${realm}-overview.png`));
        await page.evaluate(() => {
          const map = globalThis.__fableGame.map;
          map.setOverviewEnabled(false);
          map.draw(performance.now());
        });
        await sleep(400);

        const n = await showMoves(page);
        await sleep(500);
        await shot(page, path.join(OUT, `${LABEL}-${viewName}-${realm}-moves.png`));
        console.log('[realm]', realm, 'moves', n);
        await page.evaluate(() => globalThis.__fableGame.map.setMoveOptions(null, null));
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

await main();