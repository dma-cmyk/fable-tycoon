// 資産推移チャートと年表の実ブラウザ検証（報告書 174g）。
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/asset-chart-probe.mjs
//
// 1年と3年のCPU戦を終局まで遊び、年度決算と結果画面で
//   - 線のタップで「◯年◯月・全員の総資産・順位」が出る
//   - 印のタップで出来事が出て、年表の同じ行が光る
//   - 年表の行を押すとチャートのその時点を示す
//   - 種類・全員/自分の絞り込みで印と行が同じ数だけ残る
//   - 全画面で開いて閉じられる
//   - PC 1568×765 / スマホ縦 380×675・390×844 / 横 844×390 で横はみ出し 0、押せる部分 44px 以上
// を確かめる。スクリーンショットと report.json は .tmp/e2e/asset-chart/ に置く。

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const PORT = Number(args.get('port') ?? 5194);
const SCENARIO = args.get('scenario') ?? 'all';
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/asset-chart');
const VIEWPORTS = {
  pc: { width: 1568, height: 765, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  m380: { width: 380, height: 675, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  m390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  land: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const errors = [];
const timings = {};

function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(message) {
  errors.push(message);
  console.error('ERROR', message);
}

function watch(page, label) {
  page.on('pageerror', (error) => fail(`${label}: pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/AudioContext|autoplay|play\(\) failed|Failed to load resource/i.test(text)) return;
    fail(`${label}: console error: ${text}`);
  });
}

async function startDevServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => {
    log += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    log += String(chunk);
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited: ${log.slice(-500)}`);
    try {
      if ((await fetch(BASE, { signal: AbortSignal.timeout(800) })).ok) return child;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  child.kill('SIGTERM');
  throw new Error(`vite dev server timeout: ${log.slice(-500)}`);
}

async function makeContext(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    isMobile: viewport.isMobile,
    hasTouch: viewport.hasTouch,
  });
  await context.addInitScript(() => {
    const key = 'fable.ui.settings';
    const current = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...current, fxSpeed: 8, autoAdvance: true, pacing: 'brisk' }));
  });
  return context;
}

async function startGame(page, years) {
  await page.goto(`${BASE}?speed=16`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.waitForSelector('.setup-screen');
  await page.locator('.seg-btn').filter({ hasText: new RegExp(`^${years}年$`) }).click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (window.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await page.evaluate(() => {
    window.__probeBuyCity = null;
    window.__probeBusySince = 0;
  });
}

async function stepPlay(page, holdYear) {
  return page.evaluate((hold) => {
    const g = window.__fableGame;
    if (!g || !g.state) return { kind: 'wait' };
    const s = g.state;
    if (s.phase.t === 'game_over') return { kind: 'done' };
    if (g.fxBusy) {
      window.__probeBusySince ??= performance.now();
      if (performance.now() - window.__probeBusySince > 500) {
        if (g.eventPanel?.isOpen) g.skipEventIntro();
        else g.fxPlayer.skip();
        window.__probeBusySince = performance.now();
        return { kind: 'skip' };
      }
    } else {
      window.__probeBusySince = 0;
    }
    if (g.fxBusy || g.actionPending) return { kind: 'wait' };
    const myId = g.session.seatToPlayer(0);
    if (s.current !== myId) return { kind: 'wait' };
    const p = s.players[s.current];
    const act = (action) => {
      g.sendAction(action);
      return { kind: 'acted', phase: s.phase.t, action: action.t };
    };
    return import('/src/data/index.ts').then((module) => {
      const GAME_DATA = module.GAME_DATA;
      switch (s.phase.t) {
        case 'turn_start':
          return act({ t: 'roll' });
        case 'choose_dest': {
          const destNode = `c:${s.destination}`;
          const exact = s.phase.options.find((option) => option.nodeId === destNode);
          const pick = exact ?? s.phase.options[0];
          return pick ? act({ t: 'move', nodeId: pick.nodeId }) : { kind: 'wait' };
        }
        case 'buy': {
          if (window.__probeBuyCity === s.phase.cityId) return act({ t: 'end_buy' });
          const city = GAME_DATA.cities.find((entry) => entry.id === s.phase.cityId);
          const free = city?.properties.find((property) => s.owner[property.id] === undefined && p.cash >= property.price * 2.2);
          if (free) {
            window.__probeBuyCity = s.phase.cityId;
            return act({ t: 'buy', propertyId: free.id });
          }
          return act({ t: 'end_buy' });
        }
        case 'event':
          return act({ t: 'choose', index: 0 });
        case 'sell': {
          const all = [];
          for (const city of GAME_DATA.cities) {
            for (const property of city.properties) {
              if (s.owner[property.id] === myId) all.push(property.id);
            }
          }
          return all[0] ? act({ t: 'sell', propertyId: all[0] }) : { kind: 'wait' };
        }
        case 'discard':
          return p.cards[0] ? act({ t: 'discard', cardId: p.cards[0] }) : { kind: 'wait' };
        case 'shop':
          return act({ t: 'end_shop' });
        case 'year_end':
          return hold && s.year >= hold ? { kind: 'year_end', year: s.year } : act({ t: 'ack' });
        case 'card_target':
        case 'skill_target':
          return act({ t: 'cancel' });
        default:
          return { kind: 'wait', phase: s.phase.t };
      }
    });
  }, holdYear);
}

async function skipPlayback(page) {
  await page.evaluate(() => {
    const g = window.__fableGame;
    if (g?.endingTalkStage) g.endingTalkStage.skip();
    else if (g?.fxBusy) g.fxPlayer.skip();
  });
}

async function waitForYearEndModal(page, label) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (await page.locator('.yearend-modal .yearend-chart-card canvas').count()) return true;
    await skipPlayback(page);
    await sleep(200);
  }
  fail(`${label}: year-end modal did not appear`);
  return false;
}

async function waitForResult(page, label) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await page.locator('.result-screen').count()) {
      await page.waitForFunction(
        () => {
          const body = document.querySelector('.result-addendum-body');
          return body && !body.textContent.includes('集計しています');
        },
        null,
        { timeout: 30_000 },
      );
      return true;
    }
    await skipPlayback(page);
    await page.keyboard.press('Space').catch(() => {});
    await sleep(300);
  }
  fail(`${label}: result screen did not appear`);
  return false;
}

async function playToHold(page, holdYear, label) {
  const started = Date.now();
  const deadline = started + 260_000;
  while (Date.now() < deadline) {
    const result = await stepPlay(page, holdYear);
    if (result.kind === 'done') break;
    if (result.kind === 'year_end') {
      timings[`${label}:toYear${result.year}`] = Math.round((Date.now() - started) / 1000);
      return result.year;
    }
    await sleep(50);
  }
  const phase = await page.evaluate(() => window.__fableGame?.state?.phase?.t ?? null);
  fail(`${label}: game did not reach the requested year-end (phase=${phase})`);
  return null;
}

async function canvasMarkerInfo(page, scope) {
  return page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return null;
    const canvas = root.querySelector('.asset-chart');
    if (!canvas) return null;
    const box = canvas.getBoundingClientRect();
    const handle = canvas.__fableAssetChart;
    const markers = handle?.positions?.() ?? [];
    return {
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      markers,
    };
  }, scope);
}

async function tap(page, x, y, touch) {
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function inspectChart(page, scope, label, touch, options = {}) {
  const info = await canvasMarkerInfo(page, scope);
  check(`${label}: chart canvas exists`, Boolean(info), scope);
  if (!info) return;
  check(`${label}: markers on the chart`, info.markers.length > 0, `${info.markers.length}`);
  await page.locator(`${scope} .asset-chart`).scrollIntoViewIfNeeded();
  await sleep(150);
  const refreshed = await canvasMarkerInfo(page, scope);
  const marker = refreshed.markers[0];
  if (marker) {
    await tap(page, refreshed.box.x + marker.x, refreshed.box.y + marker.y, touch);
    await sleep(200);
    const readout = await page.evaluate((selector) => {
      const root = document.querySelector(selector);
      return {
        title: root?.querySelector('.asset-readout-title')?.textContent ?? '',
        month: root?.querySelector('.asset-readout-month')?.textContent ?? '',
        kind: root?.querySelector('.asset-kind-chip')?.textContent ?? '',
        activeRows: [...root.querySelectorAll('.asset-timeline-row.is-active')].map((row) => row.textContent ?? ''),
      };
    }, scope);
    check(`${label}: marker tap opens the event`, readout.title.length > 0, readout.title.slice(0, 80));
    check(`${label}: marker tap shows month and kind`, readout.month.length > 0 && readout.kind.length > 0, `${readout.month} / ${readout.kind}`);
    if (!options.compact) {
      check(`${label}: marker tap highlights the timeline row`, readout.activeRows.length === 1, readout.activeRows[0]?.slice(0, 60));
    }
  }

  // 線（グラフの内側）を押すと、その月の全員の総資産と順位が出る。
  const box = refreshed.box;
  const x = box.x + box.width * 0.62;
  const y = box.y + box.height * 0.82;
  await tap(page, x, y, touch);
  await sleep(200);
  const pointReadout = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    return {
      month: root?.querySelector('.asset-readout-month')?.textContent ?? '',
      rows: [...root.querySelectorAll('.asset-readout-row')].map((row) => row.textContent ?? ''),
    };
  }, scope);
  check(`${label}: line tap shows the month`, /年目/.test(pointReadout.month), pointReadout.month);
  check(`${label}: line tap shows every player's total`, pointReadout.rows.length >= 2, `${pointReadout.rows.length} rows`);
}

async function timelineChecks(page, scope, label, touch) {
  const rows = page.locator(`${scope} .asset-timeline-row`);
  const count = await rows.count();
  check(`${label}: timeline has rows`, count > 0, `${count}`);
  if (count === 0) return;
  const markerCount = await page.evaluate((selector) => {
    const canvas = document.querySelector(`${selector} .asset-chart`);
    return canvas?.__fableAssetChart?.positions?.().length ?? 0;
  }, scope);
  check(`${label}: every timeline row has a chart mark`, markerCount === count, `${markerCount} marks / ${count} rows`);

  // 行を押すと、その行の年月が読み出しに出る。
  const row = rows.nth(Math.min(1, count - 1));
  const rowMonth = (await row.locator('.asset-timeline-month').textContent())?.trim() ?? '';
  const rowTitle = (await row.locator('.asset-timeline-body').textContent())?.trim() ?? '';
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await sleep(120);
  if (touch) {
    const rect = await row.boundingBox();
    if (rect) await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
  } else {
    await row.click();
  }
  await sleep(250);
  const selected = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    return {
      month: root?.querySelector('.asset-readout-month')?.textContent ?? '',
      title: root?.querySelector('.asset-readout-title')?.textContent ?? '',
    };
  }, scope);
  check(`${label}: row tap selects the same month`, selected.month === rowMonth, `${selected.month} vs ${rowMonth}`);
  check(`${label}: row tap shows the same event`, selected.title === rowTitle, `${selected.title.slice(0, 50)} vs ${rowTitle.slice(0, 50)}`);

  // 種類の絞り込み: 行と印が同じ数だけ残り、印の種類が揃う。
  const chip = page.locator(`${scope} .asset-chip`).filter({ hasText: /^イベント$/ }).first();
  if (await chip.count()) {
    await chip.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await sleep(120);
    await chip.click();
    await sleep(250);
    const filtered = await page.evaluate((selector) => {
      const root = document.querySelector(selector);
      const canvas = root?.querySelector('.asset-chart');
      return {
        rows: root ? [...root.querySelectorAll('.asset-timeline-row')].length : 0,
        marks: root ? [...root.querySelectorAll('.asset-timeline-mark')].map((el) => el.textContent ?? '') : [],
        positions: canvas?.__fableAssetChart?.positions?.().length ?? 0,
      };
    }, scope);
    check(`${label}: event filter keeps rows and marks in step`, filtered.rows > 0 && filtered.rows === filtered.positions, `${filtered.rows} rows / ${filtered.positions} marks`);
    check(`${label}: event filter only leaves event stamps`, filtered.marks.every((text) => text === '事'), filtered.marks.join(''));
    await page.locator(`${scope} .asset-chip`).filter({ hasText: /^すべて$/ }).first().click();
    await sleep(200);
  }

  // 自分の絞り込みは行が減るだけ（0 件でも壊れない）。
  const mine = page.locator(`${scope} .asset-chip`).filter({ hasText: /^自分$/ }).first();
  if (await mine.count()) {
    await mine.click();
    await sleep(200);
    const mineRows = await page.locator(`${scope} .asset-timeline-row`).count();
    check(`${label}: mine filter does not throw and stays within all rows`, mineRows <= count, `${mineRows} / ${count}`);
    await page.locator(`${scope} .asset-chip`).filter({ hasText: /^全員$/ }).first().click();
    await sleep(150);
  }
}

async function fullscreenChecks(page, scope, label, touch) {
  const open = page.locator(`${scope} .asset-history-open`).first();
  check(`${label}: fullscreen button exists`, (await open.count()) > 0);
  if (!(await open.count())) return;
  await open.scrollIntoViewIfNeeded();
  await open.click();
  await page.waitForSelector('.asset-history-modal .asset-chart', { timeout: 10_000 });
  await sleep(250);
  const state = await page.evaluate(() => {
    const modal = document.querySelector('.asset-history-modal');
    const canvas = modal?.querySelector('.asset-chart');
    const body = modal?.querySelector('.modal-body');
    const doc = document.documentElement;
    const hit = [...modal.querySelectorAll('.asset-timeline-row, .asset-chip, .modal-close')].map((el) => {
      const rect = el.getBoundingClientRect();
      return { w: rect.width, h: rect.height, text: el.textContent ?? '' };
    });
    return {
      markers: canvas?.__fableAssetChart?.positions?.().length ?? 0,
      rows: modal?.querySelectorAll('.asset-timeline-row').length ?? 0,
      bodyOverflow: body ? body.scrollWidth - body.clientWidth : -1,
      docOverflow: doc.scrollWidth - window.innerWidth,
      small: hit.filter((entry) => entry.w > 0 && (entry.w < 43.5 || entry.h < 43.5)),
    };
  });
  check(`${label}: fullscreen has chart marks`, state.markers > 0, `${state.markers}`);
  check(`${label}: fullscreen has the timeline`, state.rows > 0, `${state.rows}`);
  check(`${label}: fullscreen has no horizontal overflow`, state.bodyOverflow <= 1, `body ${state.bodyOverflow}, doc ${state.docOverflow}`);
  check(`${label}: fullscreen controls are at least 44px`, state.small.length === 0, JSON.stringify(state.small.slice(0, 3)));
  await shot(page, `${label}-fullscreen`);
  await page.locator('.asset-history-modal .modal-close').click();
  await page.waitForFunction(() => !document.querySelector('.asset-history-modal'), null, { timeout: 5_000 });
  check(`${label}: fullscreen closes`, true);
}

async function layoutChecks(page, scope, label) {
  const metrics = await page.evaluate((selector) => {
    const root = document.documentElement;
    const targets = [...document.querySelectorAll(`${selector} .asset-timeline-row, ${selector} .asset-chip, ${selector} .asset-history-open`)];
    const small = targets
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return { w: rect.width, h: rect.height, text: (el.textContent ?? '').slice(0, 12) };
      })
      .filter((entry) => entry.w > 0 && (entry.w < 43.5 || entry.h < 43.5));
    return {
      docOverflow: root.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      small,
    };
  }, scope);
  check(`${label}: no horizontal overflow`, metrics.docOverflow <= 1 && metrics.bodyOverflow <= 1, `doc ${metrics.docOverflow}, body ${metrics.bodyOverflow}`);
  check(`${label}: tappable controls are at least 44px`, metrics.small.length === 0, JSON.stringify(metrics.small.slice(0, 3)));
}

async function shot(page, name) {
  const safe = name.replace(/[^A-Za-z0-9_-]+/g, '-');
  await page.screenshot({ path: path.join(OUT, `${safe}.png`) });
}

async function yearEndFlow(page, label, touch) {
  if (!(await waitForYearEndModal(page, label))) return;
  await sleep(300);
  const root = page.locator('.yearend-modal');
  await root.locator('.yearend-chart-card').scrollIntoViewIfNeeded();
  await shot(page, `${label}-yearend`);
  await inspectChart(page, '.yearend-chart-card', `${label}: year-end`, touch, { compact: true });
  await fullscreenChecks(page, '.yearend-chart-card', `${label}: year-end`, touch);
  await page.evaluate(() => window.__fableGame.sendAction({ t: 'ack' }));
  await sleep(300);
}

async function resultFlow(page, label, touch, screenshot = true) {
  if (!(await waitForResult(page, label))) return;
  await page.locator('.result-chart-card').scrollIntoViewIfNeeded();
  await sleep(300);
  if (screenshot) {
    await page.evaluate(() => document.querySelector('.result-chart-card')?.scrollIntoView({ block: 'start' }));
    await sleep(200);
    await shot(page, `${label}-result-chart`);
  }
  await inspectChart(page, '.result-chart-card', `${label}: result`, touch);
  await timelineChecks(page, '.result-chart-card', `${label}: result`, touch);
  await layoutChecks(page, '.result-chart-card', `${label}: result`);
  await fullscreenChecks(page, '.result-chart-card', `${label}: result`, touch);
  const note = await page.evaluate(() => document.querySelector('.result-chart-card .asset-history-note')?.textContent ?? '');
  timings[`${label}:note`] = note.slice(0, 120);
  if (screenshot) {
    await page.evaluate(() => document.querySelector('.result-chart-card .asset-timeline')?.scrollIntoView({ block: 'start' }));
    await sleep(200);
    await shot(page, `${label}-result-timeline`);
  }
}

async function playOneYear(browser, viewportName) {
  const viewport = VIEWPORTS[viewportName];
  const context = await makeContext(browser, viewport);
  const page = await context.newPage();
  watch(page, viewportName);
  const label = `1y-${viewportName}`;
  const started = Date.now();
  await startGame(page, 1);
  await playToHold(page, 1, label);
  await yearEndFlow(page, label, viewport.hasTouch);
  await resultFlow(page, label, viewport.hasTouch);
  timings[label] = Math.round((Date.now() - started) / 1000);
  await context.close();
}

async function playThreeYears(browser) {
  const context = await makeContext(browser, VIEWPORTS.pc);
  const page = await context.newPage();
  watch(page, '3y-pc');
  const label = '3y-pc';
  const started = Date.now();
  await startGame(page, 3);
  await playToHold(page, 3, label);
  await yearEndFlow(page, label, false);
  await resultFlow(page, label, false);
  const earlyHistory = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.result-chart-card .asset-timeline-row')];
    return {
      firstMonth: rows[0]?.querySelector('.asset-timeline-month')?.textContent ?? '',
      marks: rows.slice(0, 6).map((row) => row.querySelector('.asset-timeline-mark')?.textContent ?? ''),
      note: document.querySelector('.result-chart-card .asset-history-note')?.textContent ?? '',
    };
  });
  check('3y-pc: timeline starts in year 1', earlyHistory.firstMonth.includes('1年目'), earlyHistory.firstMonth);
  check(
    '3y-pc: early log events survive the 400-line log cap',
    earlyHistory.marks.some((mark) => mark.length > 0 && mark !== '位'),
    earlyHistory.marks.join(''),
  );
  check('3y-pc: no 400-line note on the result', !earlyHistory.note.includes('400'), earlyHistory.note);
  timings['3y-pc:firstMonth'] = earlyHistory.firstMonth;
  timings['3y-pc:firstMarks'] = earlyHistory.marks.join('');
  // 3年の結果画面をスマホ幅でも撮る（レイアウト確認用のリサイズ）。
  for (const [name, size] of [
    ['m390', { width: 390, height: 844 }],
    ['m380', { width: 380, height: 675 }],
    ['land', { width: 844, height: 390 }],
  ]) {
    await page.setViewportSize(size);
    await sleep(300);
    await page.evaluate(() => document.querySelector('.result-chart-card')?.scrollIntoView({ block: 'start' }));
    await sleep(200);
    await shot(page, `${label}-result-${name}`);
    await layoutChecks(page, '.result-chart-card', `${label}: ${name}`);
    const markerCount = await page.evaluate(() => document.querySelector('.result-chart-card .asset-chart')?.__fableAssetChart?.positions?.().length ?? 0);
    check(`${label}: ${name} keeps markers`, markerCount > 0, `${markerCount}`);
  }
  timings[label] = Math.round((Date.now() - started) / 1000);
  await context.close();
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    if (SCENARIO === 'smoke') {
      await playOneYear(browser, 'pc');
    } else if (SCENARIO === 'stack') {
      await playOneYear(browser, 'm380');
    } else if (SCENARIO === '3y') {
      await playThreeYears(browser);
    } else {
      await playOneYear(browser, 'pc');
      await playThreeYears(browser);
      await playOneYear(browser, 'm380');
      await playOneYear(browser, 'm390');
      await playOneYear(browser, 'land');
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  const passed = checks.filter((entry) => entry.ok).length;
  const report = { checks, errors, timings, passed, total: checks.length };
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n${passed}/${checks.length} checks passed, ${errors.length} errors`);
  console.log(`report: ${path.join(OUT, 'report.json')}`);
  if (errors.length > 0 || passed !== checks.length) process.exitCode = 1;
}

main().catch(async (error) => {
  fail(`probe crashed: ${error?.stack ?? error}`);
  const report = { checks, errors, timings, passed: 0, total: checks.length };
  await mkdir(OUT, { recursive: true }).catch(() => undefined);
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2)).catch(() => undefined);
  process.exitCode = 1;
});
