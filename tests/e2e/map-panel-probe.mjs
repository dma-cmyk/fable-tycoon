// G8: the world-map side panel must stay inside the viewport and scroll on short phones.
// Measures the panel, the map canvas height, and whether the player list's page buttons and
// 「見る ›」 can be reached/clicked at 360×640 / 375×667 / 380×675 / 390×844 / 844×390.
//
//   node tests/e2e/map-panel-probe.mjs --label=after
//
// Screenshots + report-panel-<label>.json land in .tmp/realm-hud/<label>/.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5180/';
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'after';
const OUT = path.join(ROOT, '.tmp/realm-hud', LABEL);

const VIEWS = [
  { name: '360x640', width: 360, height: 640 },
  { name: '375x667', width: 375, height: 667 },
  { name: '380x675', width: 380, height: 675 },
  { name: '390x844', width: 390, height: 844 },
  { name: '844x390', width: 844, height: 390 },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* page reloading */
    }
    await sleep(200);
  }
  throw new Error(`timeout: ${label}`);
}

async function boot(page) {
  await page.goto(new URL('?speed=8', DEV_URL).toString(), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(() => page.locator('.title-menu-btn').first().isVisible().catch(() => false), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(() => page.locator('.setup-screen').first().isVisible().catch(() => false), 'setup', 30_000);
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(() => page.locator('.game-screen').first().isVisible().catch(() => false), 'game');
  await waitFor(() => page.evaluate(() => !!globalThis.__fableGame?.state), 'state', 90_000);
  await sleep(600);
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const report = { label: LABEL, views: [], pageErrors: [] };
for (const view of VIEWS) {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.width > 500 ? 1 : 2,
    isMobile: view.width <= 500,
    hasTouch: view.width <= 500,
    locale: 'ja-JP',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => report.pageErrors.push(`${view.name}: ${err.message}`));
  await boot(page);
  await page.evaluate(() => globalThis.__fableGame.openMapScreen('world'));
  await waitFor(() => page.locator('.map-screen').first().isVisible().catch(() => false), `${view.name} map`);
  await waitFor(() => page.locator('.map-screen-player').first().isVisible().catch(() => false), `${view.name} players`);
  await sleep(700);

  const before = await page.evaluate(() => {
    const rect = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) };
    };
    const panel = document.querySelector('.map-screen-panel');
    const players = document.querySelector('.map-screen-players');
    const go = document.querySelector('.map-screen-player .map-screen-player-go');
    return {
      viewport: { w: innerWidth, h: innerHeight },
      panel: rect('.map-screen-panel'),
      panelScroll: panel ? { clientHeight: panel.clientHeight, scrollHeight: panel.scrollHeight, top: panel.scrollTop } : null,
      panelOverflowY: panel ? getComputedStyle(panel).overflowY : null,
      map: rect('.map-screen-map'),
      players: players ? { clientWidth: players.clientWidth, scrollWidth: players.scrollWidth, scrollLeft: players.scrollLeft } : null,
      go: go ? (() => { const r = go.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() : null,
      rows: document.querySelectorAll('.map-screen-player').length,
    };
  });

  // Scroll the panel to its bottom, then make sure 「見る ›」 is inside the viewport and hit-testable.
  const afterScroll = await page.evaluate(() => {
    const panel = document.querySelector('.map-screen-panel');
    if (panel) panel.scrollTop = panel.scrollHeight;
    const go = document.querySelector('.map-screen-player .map-screen-player-go');
    const row = document.querySelector('.map-screen-player');
    if (!go || !row) return null;
    const r = go.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      go: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      inViewport: r.top >= 0 && r.bottom <= innerHeight,
      hitGo: !!hit && (hit === go || go.contains(hit) || hit.closest?.('.map-screen-player') === row),
      panel: panel ? { clientHeight: panel.clientHeight, scrollHeight: panel.scrollHeight, top: panel.scrollTop } : null,
    };
  });
  await sleep(250);

  // Page buttons exist only in the horizontal phone layout. Landscape uses a vertical list;
  // there every row's 「見る ›」 must be reachable by scrolling the panel.
  const pageVisible = await page.evaluate(() =>
    [...document.querySelectorAll('.map-screen-player-page')].some((button) => getComputedStyle(button).display !== 'none'),
  );
  const pageScroll = await page.evaluate(async () => {
    const buttons = [...document.querySelectorAll('.map-screen-player-page')];
    const next = buttons[buttons.length - 1];
    const players = document.querySelector('.map-screen-players');
    const before = players?.scrollLeft ?? 0;
    next?.click();
    await new Promise((resolve) => setTimeout(resolve, 450));
    return { before, after: players?.scrollLeft ?? 0, clicked: !!next };
  });
  const rowsHit = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.map-screen-player')];
    if (rows.length === 0) return false;
    for (const row of rows) {
      row.scrollIntoView({ block: 'center' });
      const go = row.querySelector('.map-screen-player-go');
      if (!go) return false;
      const r = go.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (!hit || (hit !== go && !go.contains(hit) && hit.closest('.map-screen-player') !== row)) return false;
    }
    return true;
  });

  const file = path.join(OUT, `panel-${view.name}.png`);
  await page.screenshot({ path: file });
  console.log('[map-panel]', path.relative(ROOT, file));

  const panelBottom = before.panel?.bottom ?? 0;
  const mapHeight = before.map?.h ?? 0;
  const overflowOk = before.panelOverflowY === 'auto' || before.panelOverflowY === 'scroll';
  const scrollable = (before.panelScroll?.scrollHeight ?? 0) > (before.panelScroll?.clientHeight ?? 0) + 1;
  const fits = panelBottom <= view.height + 1;
  const goOk = afterScroll?.inViewport === true && afterScroll?.hitGo === true;
  const pageOk = pageVisible ? pageScroll.after > pageScroll.before + 1 : rowsHit;
  const viewOk = fits && overflowOk && (scrollable || panelBottom <= view.height) && mapHeight >= 180 && goOk && pageOk;
  report.views.push({
    name: view.name,
    ok: viewOk,
    fits,
    overflowY: before.panelOverflowY,
    scrollable,
    panelBottom,
    viewportH: view.height,
    mapHeight,
    go: afterScroll,
    pageVisible,
    pageScroll,
    rowsHit,
    panel: before.panel,
    panelScroll: before.panelScroll,
    players: before.players,
    rows: before.rows,
    screenshot: file,
  });
  if (!viewOk) console.error('[map-panel] FAIL', view.name, JSON.stringify(report.views.at(-1)));
  await context.close();
}
await writeFile(path.join(OUT, `report-panel-${LABEL}.json`), JSON.stringify(report, null, 1));
await browser.close();
const failed = report.views.filter((entry) => !entry.ok);
if (report.pageErrors.length > 0) throw new Error(`page errors: ${report.pageErrors.join(' | ')}`);
if (failed.length > 0) throw new Error(`map panel failed: ${failed.map((entry) => entry.name).join(', ')}`);
console.log('OK map-panel', LABEL);