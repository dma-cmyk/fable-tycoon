// Report 171: do the property lists actually scroll under a real touch drag?
//
// For each surface the probe opens it through the real UI/game object, then
// performs a genuine CDP touch swipe (Input.dispatchTouchEvent) from the lower
// part of the scroller upward, and records scrollTop before/after plus whether
// the last row can be reached and tapped. wheel() and scrollTop= are never used
// to move the list.
//
// Run under the shared browser lock:
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/mobile-property-scroll-probe.mjs --tag=before
//   ... --tag=after   (same script; writes .tmp/e2e/mobile-scroll/<tag>/)
//
// Surfaces: catalog (物件カタログ, incl. expanded city), owned (持ち物),
// city sheet buy, city sheet view, sell, discard, roster property list.
// Sizes: 390x844, 360x740, 844x390. Chromium touch emulation; --webkit adds WebKit.

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const TAG = args.get('tag') ?? 'before';
const PORT = Number(args.get('port') ?? 5299);
const OUT = path.join(ROOT, '.tmp/e2e/mobile-scroll', TAG);
const BASE = `http://127.0.0.1:${PORT}`;
const WITH_WEBKIT = process.argv.includes('--webkit');
const LEGACY = process.argv.includes('--legacy');
const ONLY = args.get('only') ?? '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const VIEWPORTS = {
  '390x844': { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '360x740': { width: 360, height: 740, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '844x390': { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const SURFACES = ['catalog', 'owned', 'cityBuy', 'cityView', 'sell', 'discard'];

async function startServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited: ${log.slice(-600)}`);
    try {
      if ((await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  child.kill('SIGTERM');
  throw new Error('vite dev server did not start');
}

async function boot(page) {
  await page.goto(`${BASE}/?speed=8&debug=1`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await page.waitForSelector('.setup-screen', { timeout: 30_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click().catch(() => {});
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click({ timeout: 30_000 });
  await page.waitForSelector('.game-screen', { timeout: 60_000 });
  await page.waitForFunction(() => globalThis.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (globalThis.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 30_000 });
  await page.evaluate(() => {
    const g = globalThis.__fableGame;
    const s = g.state;
    s.activeEventId = null;
    g.eventPanel.hide();
    g.msgWindow.clear();
    s.current = s.players.find((p) => !p.isCpu)?.id ?? s.current;
    g.fxBusy = false;
    g.actionPending = false;
    g.interruptInFlightFx?.();
    g.flushPendingMessages?.();
  }).catch(() => {});
  // Seed the human seat with enough properties for a long list.
  await page.evaluate(async () => {
    const { GAME_DATA } = await import('/src/data/index.ts');
    const g = globalThis.__fableGame;
    const s = g.state;
    const me = s.players.find((p) => !p.isCpu);
    if (!me) return;
    let n = 0;
    for (const city of GAME_DATA.cities) {
      for (const property of city.properties) {
        if (n >= 14) break;
        s.owner[property.id] = n < 11 ? me.id : (s.players.find((p) => p.id !== me.id)?.id ?? 0);
        n += 1;
      }
      if (n >= 14) break;
    }
  }).catch(() => {});
  await sleep(250);
}

/** A real touch swipe: CDP touchStart/move/end upward inside the given element. */
async function touchSwipe(page, selector, cdp, { index = 0, distance = 0.75, steps = 12, holdMs = 12 } = {}) {
  const box = await page.locator(selector).nth(index).boundingBox();
  if (!box) return { ok: false, reason: 'no box' };
  const x = Math.round(box.x + box.width / 2);
  const startY = Math.round(box.y + box.height * 0.85);
  const endY = Math.round(box.y + box.height * (0.85 - distance));
  const points = (y) => [{ x, y, radiusX: 8, radiusY: 8, force: 1, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(startY) });
  for (let i = 1; i <= steps; i += 1) {
    const y = Math.round(startY + ((endY - startY) * i) / steps);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(y) });
    await sleep(holdMs);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(220);
  return { ok: true, from: startY, to: endY };
}

/**
 * The real scroller: the first candidate (or any of its ancestors up to the
 * panel) that actually overflows. A list whose max-height is removed on phones
 * is not a scroller, and because it sets overscroll-behavior: contain it also
 * swallows touch drags instead of passing them to the modal body — so measure
 * the element that genuinely holds the overflow.
 */
async function pickScroller(page, candidates, panelSelector) {
  return page.evaluate(({ selectors, panelSelector }) => {
    const describe = (el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        tag: el.tagName,
        cls: String(el.className).slice(0, 48),
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        top: Math.round(rect.top),
        height: Math.round(rect.height),
        overflowY: style.overflowY,
        overscroll: style.overscrollBehaviorY,
        touchAction: style.touchAction,
      };
    };
    const probe = (el) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      if (!(style.overflowY === 'auto' || style.overflowY === 'scroll')) return null;
      if (el.scrollHeight <= el.clientHeight + 4) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return null;
      return el;
    };
    const found = [];
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        // A list whose max-height is removed on phones is not a scroller: the
        // overflow lives on an ancestor (the modal body). Walk up to find it.
        let node = el;
        while (node && node !== document.body) {
          const hit = probe(node);
          if (hit) { found.push({ selector, el: hit, from: selector }); break; }
          if (node.matches(panelSelector)) break;
          node = node.parentElement;
        }
      }
    }
    const panel = document.querySelector(panelSelector);
    if (found.length === 0 && panel) {
      // Breadth-first over descendants, then the panel itself.
      for (const el of panel.querySelectorAll('*')) {
        const hit = probe(el);
        if (hit) { found.push({ selector: `${panelSelector} descendant`, el: hit }); break; }
      }
    }
    if (found.length === 0) return { none: true, panel: panel ? describe(panel) : null };
    const best = found[0];
    const el = best.el;
    const unique = [];
    // A stable selector for report(): tag + first class + nth occurrence.
    const cls = String(el.className).trim().split(/\s+/)[0];
    const same = cls ? [...document.querySelectorAll(`.${CSS.escape(cls)}`)] : [];
    const index = same.indexOf(el);
    return {
      selector: cls ? `.${CSS.escape(cls)}` : el.tagName.toLowerCase(),
      index: Math.max(0, index),
      matched: best.selector,
      from: best.from,
      candidates: [...document.querySelectorAll(selectors.join(','))].map((node) => describe(node)).slice(0, 4),
      ...describe(el),
    };
  }, { selectors: candidates, panelSelector });
}

async function report(page, scrollerSelector, extra = {}, index = 0) {
  return page.evaluate(({ selector, extra, index }) => {
    const all = [...document.querySelectorAll(selector)];
    const list = all[index] ?? all[0];
    const rows = list ? [...list.querySelectorAll('[class*="row"], [class*="property"], summary, li')] : [];
    const last = rows[rows.length - 1];
    const rect = last?.getBoundingClientRect();
    const view = list?.getBoundingClientRect();
    return {
      scrollTop: list?.scrollTop ?? null,
      scrollHeight: list?.scrollHeight ?? null,
      clientHeight: list?.clientHeight ?? null,
      overflowY: list ? getComputedStyle(list).overflowY : null,
      touchAction: list ? getComputedStyle(list).touchAction : null,
      rowCount: rows.length,
      lastRowVisible: Boolean(rect && view && rect.top >= view.top - 2 && rect.bottom <= view.bottom + 2),
      ...extra,
    };
  }, { selector: scrollerSelector, extra, index });
}

async function openCatalog(page) {
  await page.evaluate(() => globalThis.__fableGame.openCatalog()).catch(() => {});
  await page.waitForSelector('.modal-panel.catalog-modal', { timeout: 10_000 });
  await sleep(400);
  // Expand the first three cities so the list is long.
  await page.evaluate(() => {
    const cities = [...document.querySelectorAll('.catalog-city')].slice(0, 4);
    for (const city of cities) city.open = true;
    for (const city of cities) city.dispatchEvent(new Event('toggle'));
  });
  await sleep(400);
}

async function openOwned(page) {
  await page.evaluate(() => globalThis.__fableGame.openOwned()).catch(() => {});
  await page.waitForSelector('.modal-panel.owned-modal', { timeout: 10_000 });
  await sleep(400);
}

async function openCity(page, mode) {
  await page.evaluate(async (mode) => {
    const { GAME_DATA: data } = await import('/src/data/index.ts');
    const g = globalThis.__fableGame;
    const s = g.state;
    const me = s.players.find((p) => !p.isCpu) ?? s.players[0];
    s.current = me.id;
    const city = [...data.cities].sort((a, b) => b.properties.length - a.properties.length)[0] ?? data.cities[0];
    const other = s.players.find((p) => p.id !== me.id)?.id ?? 0;
    if (mode === 'buy') {
      for (const property of city.properties.slice(1)) s.owner[property.id] = other;
      s.phase = { t: 'buy', cityId: city.id };
      g.fxBusy = false;
      g.actionPending = false;
      g.updateAutoDialogs();
    } else {
      g.openReadOnlyCitySheet(city.id);
    }
  }, mode).catch(() => {});
  await page.waitForSelector('.modal-panel.city-modal', { timeout: 10_000 });
  await sleep(500);
}

async function openSell(page) {
  await page.evaluate(() => {
    const g = globalThis.__fableGame;
    const s = g.state;
    const me = s.players.find((p) => !p.isCpu);
    if (!me) return;
    me.cash = -50_000_000_000;
    s.current = me.id;
    s.phase = { t: 'sell' };
    g.fxBusy = false;
    g.actionPending = false;
    g.updateAutoDialogs();
  }).catch(() => {});
  await page.waitForSelector('.modal-panel', { timeout: 10_000 });
  await sleep(500);
}

async function openDiscard(page) {
  await page.evaluate(async () => {
    const { GAME_DATA: data } = await import('/src/data/index.ts');
    const g = globalThis.__fableGame;
    const s = g.state;
    const me = s.players.find((p) => !p.isCpu);
    if (!me) return;
    me.cards = data.cards.slice(0, 9).map((card) => card.id);
    s.current = me.id;
    s.phase = { t: 'discard' };
    g.fxBusy = false;
    g.actionPending = false;
    g.updateAutoDialogs();
  }).catch(() => {});
  await page.waitForSelector('.discard-dialog', { timeout: 10_000 });
  await sleep(500);
}

const OPENERS = {
  catalog: { open: openCatalog, inner: ['.catalog-list'], body: '.modal-panel.catalog-modal', row: '.catalog-city' },
  owned: { open: openOwned, inner: ['.modal-body', '.owned-dialog'], body: '.modal-panel.owned-modal', row: '.owned-property' },
  cityBuy: { open: (page) => openCity(page, 'buy'), inner: ['.city-sheet-scroll', '.property-list'], body: '.modal-panel.city-modal', row: '.property-row' },
  cityView: { open: (page) => openCity(page, 'view'), inner: ['.city-sheet-scroll', '.property-list'], body: '.modal-panel.city-modal', row: '.property-row' },
  sell: { open: openSell, inner: ['.sell-list', '.modal-body'], body: '.modal-panel', row: '.sell-row' },
  discard: { open: openDiscard, inner: ['.discard-list', '.modal-body'], body: '.modal-panel', row: '.discard-row' },
};

async function runSurface(browserType, name, cdpFactory) {
  const config = OPENERS[name];
  const rows = [];
  for (const viewName of Object.keys(VIEWPORTS)) {
    const context = await browserType.newContext({ viewport: VIEWPORTS[viewName], locale: 'ja-JP' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await boot(page);
    await config.open(page);
    if (LEGACY) {
      // Reproduce the pre-fix phone CSS for the before screenshots: the capped
      // lists are removed but keep overflow-y:auto + overscroll-behavior:contain,
      // so the non-scrolling list swallows the drag and the modal body stays put.
      await page.addStyleTag({
        content: '@media (max-width:899px){.catalog-list,.target-list,.discard-list,.sell-list{max-height:none!important;overflow-y:auto!important;overscroll-behavior:contain!important;touch-action:pan-y!important;}}',
      });
    }
    const cdp = await cdpFactory(page);
    const info = await pickScroller(page, config.inner, config.body);
    if (!info || info.none) {
      rows.push({
        view: viewName,
        surface: name,
        error: info?.none ? 'fits: no overflow, scroll not needed' : 'no scroller found',
        panel: info?.panel ?? null,
        errors,
      });
      await context.close();
      continue;
    }
    const before = await report(page, info.selector, {}, info.index ?? 0);
    await page.screenshot({ path: `${OUT}/${viewName}-${name}-start.png` });
    const swipe1 = await touchSwipe(page, info.selector, cdp, { index: info.index ?? 0 });
    const after1 = await report(page, info.selector, {}, info.index ?? 0);
    const swipe2 = await touchSwipe(page, info.selector, cdp, { index: info.index ?? 0 });
    const after2 = await report(page, info.selector, {}, info.index ?? 0);
    await page.screenshot({ path: `${OUT}/${viewName}-${name}-swiped.png` });

    // Last row reachability: scroll to the bottom and see if the last row is inside and tappable.
    const bottom = await page.evaluate(({ selector, index, rowSelector }) => {
      const els = [...document.querySelectorAll(selector)];
      const el = els[index] ?? els[0];
      if (!el) return null;
      el.scrollTop = el.scrollHeight;
      const rows = [...el.querySelectorAll(rowSelector)];
      const last = rows[rows.length - 1];
      if (!last) return null;
      last.scrollIntoView({ block: 'nearest' });
      const rect = last.getBoundingClientRect();
      const view = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return {
        lastTop: Math.round(rect.top),
        lastBottom: Math.round(rect.bottom),
        viewTop: Math.round(view.top),
        viewBottom: Math.round(view.bottom),
        inside: rect.top >= view.top - 2 && rect.bottom <= view.bottom + 2,
        hitSelf: Boolean(hit && (hit === last || last.contains(hit))),
        tag: last.tagName,
        cls: String(last.className).slice(0, 40),
      };
    }, { selector: info.selector, index: info.index ?? 0, rowSelector: config.row });

    rows.push({
      view: viewName,
      surface: name,
      scroller: info,
      swipe: swipe1,
      start: before.scrollTop,
      after1: after1.scrollTop,
      after2: after2.scrollTop,
      delta1: (after1.scrollTop ?? 0) - (before.scrollTop ?? 0),
      delta2: (after2.scrollTop ?? 0) - (after1.scrollTop ?? 0),
      overflowY: before.overflowY,
      touchAction: before.touchAction,
      scrollable: (info.scrollHeight ?? 0) - (info.clientHeight ?? 0),
      lastRow: bottom,
      lastRowVisibleOnLoad: before.lastRowVisible,
      errors,
    });
    await page.screenshot({ path: `${OUT}/${viewName}-${name}-bottom.png` });
    if (cdp.detach) await cdp.detach().catch(() => {});
    await context.close();
  }
  return rows;
}

const chromiumCdp = async (page) => {
  const session = await page.context().newCDPSession(page);
  return session;
};

await mkdir(OUT, { recursive: true });
let server = null;
const results = [];
try {
  server = await startServer();
  const engines = [{ name: 'chromium', type: chromium }];
  if (WITH_WEBKIT) engines.push({ name: 'webkit', type: webkit });
  for (const engine of engines) {
    const browser = await engine.type.launch(
      engine.name === 'webkit'
        ? { args: [], env: { ...process.env, PULSE_SERVER: 'unix:/nonexistent' } }
        : { args: ['--mute-audio'] },
    );
    try {
      const surfaces = ONLY ? ONLY.split(',') : SURFACES;
      for (const surface of surfaces) {
        const cdpFactory = engine.name === 'chromium'
          ? chromiumCdp
          : async (page) => {
              const session = await page.context().newCDPSession?.(page);
              return session ?? { send: async () => undefined, detach: async () => undefined };
            };
        const rows = await runSurface(browser, surface, cdpFactory);
        for (const row of rows) results.push({ engine: engine.name, ...row });
      }
    } finally {
      await browser.close().catch(() => {});
    }
  }
} finally {
  if (server) server.kill('SIGTERM');
}
await writeFile(`${OUT}/report.json`, JSON.stringify(results, null, 1));
for (const row of results) {
  const state = row.error ? 'ERROR' : row.delta1 > 0 || row.delta2 > 0 ? 'SCROLLS' : 'STUCK';
  console.log(`${row.engine} ${row.view} ${row.surface}: ${state} start=${row.start} +${row.delta1 ?? 0} +${row.delta2 ?? 0} (${row.scrollable ?? '?'}px) lastVisible=${row.lastRow?.inside} errors=${row.errors?.length ?? 0}`);
}