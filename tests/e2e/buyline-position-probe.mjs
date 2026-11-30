// Report 166 probe: the purchase line sits at the normal bottom position, above the sheet,
// without covering any sheet control; and round-6 advance behaviour still holds.
//
//   node tests/e2e/buyline-position-probe.mjs --url=http://127.0.0.1:5190/ --label=after
//
// For each viewport it reaches a buy phase with a vacant property, buys one (single) and then
// uses まとめて買う, and while a line is on screen records:
//   - the msgwin rect and its class list
//   - the rects of 買う / まとめて買う / 購入を終える / the footer / every property row
//   - any overlap between the msgwin and those controls
//   - whether the sheet's panel height leaves the reserved band
// Screenshots land in .tmp/e2e/report166/<label>-<view>-<frame>.png.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.tmp/e2e/report166');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const BASE = args.get('url') ?? 'http://127.0.0.1:5190/';
const LABEL = args.get('label') ?? 'run';
const VIEWS = {
  pc1568: { width: 1568, height: 762, deviceScaleFactor: 1 },
  pc1280: { width: 1280, height: 720, deviceScaleFactor: 1 },
  pc1906: { width: 1906, height: 919, deviceScaleFactor: 1 },
  phone390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phone360: { width: 360, height: 740, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  land844: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const NAMES = (args.get('viewports') ?? Object.keys(VIEWS).join(',')).split(',').filter(Boolean);
const SPEED = Number(args.get('speed') ?? 1);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, fn, label, timeout = 120_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(120);
  }
  throw new Error(`timeout ${label}`);
}

const vis = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);

function stepHuman() {
  const g = globalThis.__fableGame;
  const s = g?.state;
  if (!g || !s) return { waiting: true };
  if (s.phase.t === 'game_over') return { done: true };
  if (g.fxBusy || g.fxPlayer?.busy) return { waiting: true };
  const actor = s.players[s.current];
  if (!actor || actor.isCpu) return { waiting: true };
  if (s.phase.t === 'event' && g.eventPanel?.isOpen) {
    const button = [...document.querySelectorAll('.event-choice:not(:disabled)')][0];
    if (button) { button.click(); return { acted: 'choice' }; }
    return { waiting: true };
  }
  switch (s.phase.t) {
    case 'turn_start': {
      const btn = document.querySelector('.game-screen .dice-primary');
      if (btn && !btn.disabled) { btn.click(); return { acted: 'roll' }; }
      return { waiting: true };
    }
    case 'choose_dest': {
      // A chip only selects; the primary button ("ここへ移動") commits.
      const primary = document.querySelector('.primary:not(:disabled), .dice-primary:not(:disabled)');
      if (primary && g.state && document.querySelector('.move-chip.is-selected')) {
        primary.click();
        return { acted: 'move' };
      }
      const chips = [...document.querySelectorAll('.move-options .move-chip:not(:disabled)')];
      const city = chips.find((chip) => chip.dataset.kind === 'city');
      if (city) { city.click(); return { acted: 'select' }; }
      if (chips[0]) { chips[0].click(); return { acted: 'select' }; }
      return { waiting: true };
    }
    case 'buy': {
      const rows = [...document.querySelectorAll('.property-row .property-buy:not(:disabled)')];
      if (rows.length >= 3 && document.querySelector('.city-buy-all:not(:disabled)')) return { ready: 'bulk' };
      if (rows.length >= 1) return { ready: 'single' };
      const end = document.querySelector('.city-end-buy:not(:disabled)');
      if (end) { end.click(); return { acted: 'end' }; }
      return { waiting: true };
    }
    default:
      return { waiting: true };
  }
}

async function startGame(page, speed) {
  await page.goto(new URL(`?speed=${speed}`, BASE).toString(), { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => vis(page, '.title-menu-btn'), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => vis(page, '.setup-screen'), 'setup', 20_000);
  const groups = page.locator('.setup-seats .seat-kind-seg');
  const count = await groups.count();
  for (let index = count - 1; index >= 1; index -= 1) {
    const group = groups.nth(index);
    const cpu = group.locator('.seg-btn').filter({ hasText: 'CPU' }).first();
    if ((await cpu.getAttribute('aria-pressed')) !== 'true') continue;
    await group.locator('.seg-btn').filter({ hasText: 'なし' }).first().click();
    await sleep(100);
  }
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => vis(page, '.game-screen'), 'game', 90_000);
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.map?.state), 'map', 180_000);
}

const measure = () => {
  const win = document.querySelector('.msgwin:not([hidden])');
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom), rt: Math.round(r.right) };
  };
  const controls = [];
  for (const el of document.querySelectorAll('.property-row .property-buy')) {
    controls.push({ kind: 'buy', id: el.dataset.propertyId, ...rect(el) });
  }
  for (const [kind, sel] of [['buyAll', '.city-buy-all'], ['end', '.city-end-buy'], ['footer', '.city-sheet-footer'], ['shopLeave', '.shop-leave'], ['shopFooter', '.shop-footer']]) {
    const el = document.querySelector(sel);
    if (el) controls.push({ kind, ...rect(el) });
  }
  const rows = [...document.querySelectorAll('.property-row')].map((el) => ({ kind: 'row', ...rect(el) }));
  const panel = document.querySelector('.modal-panel');
  const winRect = rect(win);
  const overlaps = [];
  if (winRect) {
    for (const c of [...controls, ...rows]) {
      if (!c || c.w === 0) continue;
      const hit = !(c.rt <= winRect.x || c.x >= winRect.rt || c.b <= winRect.y || c.y >= winRect.b);
      if (hit) overlaps.push(c.kind === 'buy' ? `buy:${c.id}` : c.kind);
    }
  }
  return {
    text: win ? (win.textContent ?? '').replace(/\s+/g, ' ').slice(0, 60) : null,
    classes: win?.className ?? null,
    win: winRect,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    panel: rect(panel),
    sheetInsetBottom: panel ? Math.round(window.innerHeight - panel.b) : null,
    controls,
    overlaps,
    zWin: win ? getComputedStyle(win).zIndex : null,
    zPanel: panel ? getComputedStyle(panel).zIndex : null,
  };
};

/** Waits for a purchase line and returns its geometry plus the sheet controls. */
async function captureLine(page, framePath) {
  let state = null;
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    const next = await page.evaluate(measure);
    if (next.text) { state = next; break; }
    await sleep(80);
  }
  if (state) await page.screenshot({ path: framePath });
  return state;
}

async function runViewport(browser, name) {
  const vp = VIEWS[name];
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.deviceScaleFactor, isMobile: vp.isMobile ?? false, hasTouch: vp.hasTouch ?? false, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const out = { view: name, vp, single: null, bulk: null, advance: null, errors };
  try {
    await startGame(page, SPEED);
    // Reach a buy phase with 3+ vacant rows (bulk is the stricter case).
    let reached = null;
    const reachEnd = Date.now() + 150_000;
    while (Date.now() < reachEnd) {
      const step = await page.evaluate(stepHuman);
      if (step.ready) { reached = step.ready; break; }
      if (step.done) break;
      await sleep(150);
    }
    if (!reached) throw new Error('no buy phase reached');
    await waitFor(page, () => vis(page, '.city-sheet'), 'sheet', 20_000);
    const before = await page.evaluate(measure);
    // Single buy first (this sheet may not offer まとめて買う when cash covers only one lot).
    // Single buy on a still-free row, with the sheet in its settled state.
    const rowPt = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.property-row .property-buy')].find((b) => !b.disabled);
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (rowPt) {
      if (vp.hasTouch) await page.touchscreen.tap(rowPt.x, rowPt.y);
      else await page.mouse.click(rowPt.x, rowPt.y);
      out.single = await captureLine(page, path.join(OUT, `${LABEL}-${name}-single.png`));
    }
    // Advance the single line: the lock must release fast. Measure inside the page too, so the
    // CDP touch dispatch time is not counted as app latency.
    if (out.single) {
      await page.evaluate(() => {
        const win = document.querySelector('.msgwin:not([hidden])');
        globalThis.__adv = { down: null, enabled: null };
        win?.addEventListener('pointerdown', () => { globalThis.__adv.down = performance.now(); }, { capture: true });
        const check = () => {
          const end = document.querySelector('.city-end-buy');
          if (end && !end.disabled && globalThis.__adv.down && !globalThis.__adv.enabled) {
            globalThis.__adv.enabled = performance.now();
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
      const winPt = await page.evaluate(() => {
        const el = document.querySelector('.msgwin:not([hidden])');
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      const started = Date.now();
      if (vp.hasTouch) await page.touchscreen.tap(winPt.x, winPt.y);
      else await page.mouse.click(winPt.x, winPt.y);
      let enabledMs = null;
      while (Date.now() - started < 2500) {
        const enabled = await page.evaluate(() => {
          const end = document.querySelector('.city-end-buy');
          return !!end && !end.disabled;
        });
        if (enabled) { enabledMs = Date.now() - started; break; }
        await sleep(20);
      }
      const inPage = await page.evaluate(() => globalThis.__adv ?? null);
      out.advance = { enabledMs, inPageMs: inPage?.down && inPage?.enabled ? Math.round(inPage.enabled - inPage.down) : null };
    }
    // Then keep playing until a buy phase whose plan covers 2+ lots (まとめて買う exists).
    const bulkDeadline = Date.now() + 420_000;
    while (Date.now() < bulkDeadline) {
      const ready = await page.evaluate(stepHuman);
      const hasBulk = await page.evaluate(() => {
        const btn = document.querySelector('.city-buy-all:not(:disabled)');
        return !!btn && !!document.querySelector('.city-sheet');
      });
      if (hasBulk) {
        const bulkPt = await page.evaluate(() => {
          const btn = document.querySelector('.city-buy-all:not(:disabled)');
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        if (vp.hasTouch) await page.touchscreen.tap(bulkPt.x, bulkPt.y);
        else await page.mouse.click(bulkPt.x, bulkPt.y);
        out.bulk = await captureLine(page, path.join(OUT, `${LABEL}-${name}-bulk.png`));
        for (let i = 0; i < 8; i += 1) {
          const winPt = await page.evaluate(() => {
            const el = document.querySelector('.msgwin:not([hidden])');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          if (!winPt) break;
          if (vp.hasTouch) await page.touchscreen.tap(winPt.x, winPt.y);
          else await page.mouse.click(winPt.x, winPt.y);
          await sleep(200);
        }
        break;
      }
      if (ready.done) break;
      await sleep(150);
    }
    out.beforeBulk = await page.evaluate(measure);
  const settleEnd = Date.now() + 20_000;
    let settled = null;
    while (Date.now() < settleEnd) {
      settled = await page.evaluate(() => {
        const g = globalThis.__fableGame;
        const s = g?.state;
        const end = document.querySelector('.city-end-buy');
        return {
          phase: s?.phase?.t ?? null,
          sheet: !!document.querySelector('.city-sheet'),
          enabled: !!end && !end.disabled,
          ownedRows: document.querySelectorAll('.property-row.is-owned').length,
          fxBusy: g?.fxBusy ?? null,
        };
      });
      if (settled.enabled || !settled.sheet) break;
      await sleep(150);
    }
    out.settled = settled;
    out.before = before;
  } catch (error) {
    out.error = error.message;
  } finally {
    await context.close();
  }
  return out;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  const report = { label: LABEL, url: BASE, at: new Date().toISOString(), runs: [] };
  try {
    for (const name of NAMES) {
      const run = await runViewport(browser, name);
      report.runs.push(run);
      console.log(`[${name}] single=${run.single ? 'ok' : 'MISS'} bulk=${run.bulk ? 'ok' : 'MISS'} overlaps=${run.single?.overlaps?.length ?? '-'}/${run.bulk?.overlaps?.length ?? '-'} advance=${run.advance?.enabledMs ?? '-'}ms settled=${run.settled ? JSON.stringify({ ownedRows: run.settled.ownedRows, enabled: run.settled.enabled }) : '-'}${run.error ? ` ERROR ${run.error}` : ''}`);
      await writeFile(path.join(OUT, `${LABEL}-report.json`), JSON.stringify(report, null, 2));
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(OUT, `${LABEL}-report.json`), JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
