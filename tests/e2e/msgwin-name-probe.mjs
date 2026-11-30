// The speaker-name acceptance probe for report 167.
//
// 1. At 360x740 and 1568x762 it shows every speaker name the game can put in
//    `.msgwin-name` (60 characters, the NPCs, the narrator, CPU-prefixed labels,
//    card-use labels and player fallbacks) and asserts the name box does not
//    clip: scrollWidth <= clientWidth and scrollHeight <= clientHeight.
// 2. It also records the text column's full-width character capacity at 360 px
//    (target >= 18) and at 1568 px.
// 3. It takes full-viewport and msgwin-only screenshots of the longest names at
//    1906x919, 1568x762, 1280x720, 390x844, 360x740 and 844x390.
//
// The game is started through the real UI; `__fableGame` (dev only) is used to
// show a line and observe the live DOM. No production markup is stubbed.
//
// Run (under the shared browser lock):
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/msgwin-name-probe.mjs
// Options: --port=5296 --out=<dir> --only=measure|shots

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
const PORT = Number(args.get('port') ?? 5296);
const OUT = path.resolve(ROOT, args.get('out') ?? '.tmp/e2e/msgwin-name');
const ONLY = args.get('only') ?? '';
const REUSE = process.argv.includes('--reuse');
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const VIEWPORTS = {
  '1906x919': { width: 1906, height: 919, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  '1568x762': { width: 1568, height: 762, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  '1280x720': { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  '390x844': { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '360x740': { width: 360, height: 740, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '844x390': { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const SHOT_ORDER = ['1906x919', '1568x762', '1280x720', '390x844', '360x740', '844x390'];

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
  await sleep(350);
}

async function speakerNames(page) {
  return page.evaluate(async () => {
    const { GAME_DATA } = await import('/src/data/index.ts');
    const set = new Set();
    for (const character of GAME_DATA.characters) {
      set.add(character.nameJa);
      set.add(`CPU ${character.nameJa}`);
    }
    for (const npc of GAME_DATA.npcs) set.add(npc.nameJa);
    for (const card of GAME_DATA.cards) set.add(card.name);
    set.add('ナレーター');
    set.add('プレイヤー');
    set.add('プレイヤー6');
    set.add('席 6');
    return [...set].sort((a, b) => [...b].length - [...a].length);
  });
}

async function showName(page, name) {
  await page.evaluate((value) => {
    const g = globalThis.__fableGame;
    g.msgWindow.clear();
    void g.msgWindow.show({
      speaker: 'narrator',
      name: value,
      text: '長い話者名が省略されずに表示されることを確かめるための一文です。',
      autoAdvance: false,
      speed: 8,
    });
  }, name);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function measure(page, name, checkTextWidth) {
  return page.evaluate(({ value, checkTextWidth }) => {
    const q = (selector) => document.querySelector(selector);
    const el = q('.msgwin-name');
    const line = q('.msgwin-line');
    const text = q('.msgwin-text');
    const win = q('.msgwin');
    if (!el || !line || !text || !win) return { name: value, missing: true };
    const er = el.getBoundingClientRect();
    const wr = win.getBoundingClientRect();
    const style = getComputedStyle(el);
    const fontSize = parseFloat(getComputedStyle(text).fontSize);
    const chars = Math.round((line.clientWidth / fontSize) * 100) / 100;
    const horizontal = el.scrollWidth <= el.clientWidth + 1;
    const vertical = el.scrollHeight <= el.clientHeight + 1;
    const inside = er.left >= wr.left - 4 && er.right <= wr.right + 4 && er.top >= wr.top - 4 && er.bottom <= wr.bottom + 4;
    return {
      name: value,
      text: el.textContent,
      horizontal,
      vertical,
      inside,
      textMatches: el.textContent === value,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      rect: { x: Math.round(er.x), y: Math.round(er.y), w: Math.round(er.width), h: Math.round(er.height) },
      msgwin: { x: Math.round(wr.x), y: Math.round(wr.y), w: Math.round(wr.width), h: Math.round(wr.height) },
      fontSize,
      lineWidth: line.clientWidth,
      fullWidthChars: chars,
      enoughChars: checkTextWidth ? chars >= 18 : null,
      overflow: style.overflow,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
    };
  }, { value: name, checkTextWidth });
}

async function runMeasure(browser, names, results) {
  for (const viewName of ['360x740', '1568x762']) {
    const viewport = VIEWPORTS[viewName];
    const context = await browser.newContext({ viewport, locale: 'ja-JP' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await boot(page);
    const rows = [];
    const failures = [];
    for (const name of names) {
      await showName(page, name);
      const row = await measure(page, name, viewName === '360x740');
      rows.push(row);
      if (!row || row.missing || !row.horizontal || !row.vertical || !row.inside || !row.textMatches) {
        failures.push(row);
      }
      if (viewName === '360x740' && !row.enoughChars) failures.push(row);
    }
    const textWidth = rows.find((row) => row.fontSize)?.fullWidthChars ?? null;
    results.push({
      kind: 'measure',
      viewport: viewName,
      names: names.length,
      failures: failures.length,
      textWidth,
      errors,
      worst: rows
        .filter((row) => row.rect)
        .sort((a, b) => b.scrollWidth - a.scrollWidth)
        .slice(0, 5),
      failureRows: failures.slice(0, 10),
    });
    await page.evaluate(() => globalThis.__fableGame.msgWindow.clear()).catch(() => {});
    await context.close();
  }
}

async function shoot(browser, names, longest, results) {
  for (const viewName of SHOT_ORDER) {
    const viewport = VIEWPORTS[viewName];
    const context = await browser.newContext({ viewport, locale: 'ja-JP' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await boot(page);

    const cases = [
      { label: 'longest', name: longest },
      { label: 'npc', name: names.npc },
      { label: 'character', name: names.character },
    ].filter((entry) => entry.name);

    for (const entry of cases) {
      await showName(page, entry.name);
      await sleep(250);
      const base = `${OUT}/${viewName}-${entry.label}`;
      await page.screenshot({ path: `${base}.png` });
      await page.locator('.msgwin').first().screenshot({ path: `${base}-msgwin.png` });
      const measured = await measure(page, entry.name, false);
      results.push({ kind: 'shot', viewport: viewName, label: entry.label, name: entry.name, measured, errors });
    }
    await context.close();
  }
}

await mkdir(OUT, { recursive: true });
let server = null;
let browser = null;
const results = [];
try {
  if (!REUSE) server = await startServer();
  browser = await chromium.launch({ args: ['--mute-audio', '--force-color-profile=srgb'] });
  const probePage = await browser.newPage({ viewport: VIEWPORTS['360x740'], locale: 'ja-JP' });
  await boot(probePage);
  const allNames = await speakerNames(probePage);
  const data = await probePage.evaluate(async () => {
    const { GAME_DATA } = await import('/src/data/index.ts');
    return {
      npcs: GAME_DATA.npcs.map((npc) => npc.nameJa),
      characters: GAME_DATA.characters.map((character) => character.nameJa),
    };
  });
  await probePage.close();
  const byLength = (a, b) => [...b].length - [...a].length;
  const longestNpc = [...data.npcs].sort(byLength)[0];
  const longestCharacter = [...data.characters].sort(byLength)[0];
  const longest = [...allNames].sort(byLength)[0];
  results.push({ kind: 'inventory', totalNames: allNames.length, longest, longestNpc, longestCharacter });

  if (ONLY !== 'shots') await runMeasure(browser, allNames, results);
  if (ONLY !== 'measure') await shoot(browser, { npc: longestNpc, character: longestCharacter }, longest, results);
} finally {
  await browser?.close().catch(() => {});
  if (server) server.kill('SIGTERM');
}
const failures = results.flatMap((row) => row.kind === 'measure' ? [row.failures] : []);
await writeFile(`${OUT}/report.json`, JSON.stringify(results, null, 1));
const summary = results.map((row) => row.kind === 'measure'
  ? `${row.viewport}: ${row.names - row.failures}/${row.names} names pass, text=${row.textWidth} chars, errors=${row.errors.length}`
  : row.kind === 'inventory'
    ? `names=${row.totalNames}, longest=${row.longest}`
    : `shot ${row.viewport} ${row.label}`);
console.log(summary.join('\n'));
if (failures.some((count) => count > 0) || results.some((row) => row.kind === 'measure' && row.errors.length > 0)) {
  console.error(JSON.stringify(results.filter((row) => row.kind === 'measure' && row.failures > 0), null, 1));
  process.exitCode = 1;
}