// G12（報告 173g）: ブラウザの戻るでサイトの外へ出ないことを確かめるプローブ。
//
//   node tests/e2e/browser-back-probe.mjs --tag=after [--port=5294]
//
// 確認: 対局中 1 回（確認 → 戻らない → 続行）・2 回（確認 → タイトルへ）・3 回目も確認、
// 地図を開いた 1 回目は地図が閉じる、再読み込み後も同じ、タイトルでの戻る（通常動作）。
// Artifacts: .tmp/e2e/browser-back/<tag>/report.json, *.png

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const PORT = Number(args.get('port') ?? 5294);
const BASE = `http://127.0.0.1:${PORT}`;
const TAG = args.get('tag') ?? 'run';
const OUT = path.join(ROOT, '.tmp/e2e/browser-back', TAG);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { tag: TAG, steps: [], errors: [], console: [] };

async function startDevServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (c) => (output += String(c)));
  child.stderr.on('data', (c) => (output += String(c)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite dev exited: ${output.slice(-400)}`);
    try {
      if ((await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error('vite dev server timeout');
}

const state = (page) =>
  page.evaluate(() => ({
    url: location.href,
    hist: history.length,
    title: Boolean(document.querySelector('.title-menu-btn')),
    setup: Boolean(document.querySelector('.setup-screen')),
    game: Boolean(document.querySelector('.game-screen')),
    map: Boolean(document.querySelector('.map-screen')),
    modal: document.querySelector('.modal-backdrop')?.textContent?.slice(0, 120) ?? null,
    modalTitle: document.querySelector('.modal-title')?.textContent ?? null,
    buttons: [...document.querySelectorAll('.modal-panel button')].map((b) => b.textContent?.trim()).slice(0, 6),
  }));

async function startSolo(page) {
  await page.goto(`${BASE}/?speed=8`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-screen').waitFor({ timeout: 40_000 });
  await page.locator('.btn-gold.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await sleep(800);
}

async function clickModal(page, text) {
  await page.locator('.modal-panel button', { hasText: text }).first().click();
  await sleep(300);
}

async function run() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => report.errors.push(String(e.message).slice(0, 300)));
    page.on('console', (m) => { if (m.type() === 'error') report.console.push(m.text().slice(0, 300)); });

    // 1) 対局中 1 回目の戻る → 確認（戻らないで続行）
    await startSolo(page);
    report.steps.push({ step: 'game-start', state: await state(page) });
    await page.goBack().catch(() => undefined);
    await sleep(500);
    const back1 = await state(page);
    report.steps.push({ step: 'back-1', state: back1 });
    await page.screenshot({ path: path.join(OUT, 'back-1.png') }).catch(() => undefined);
    await clickModal(page, '戻らない');
    report.steps.push({ step: 'back-1-cancel', state: await state(page) });

    // 1b) 2 回目・3 回目も確認が出て、サイトの外へ出ない（戻らないを繰り返す）
    await page.goBack().catch(() => undefined);
    await sleep(500);
    report.steps.push({ step: 'back-2-cancel-before', state: await state(page) });
    await clickModal(page, '戻らない').catch(() => undefined);
    await page.goBack().catch(() => undefined);
    await sleep(500);
    report.steps.push({ step: 'back-3', state: await state(page) });
    await clickModal(page, 'タイトルへ');
    report.steps.push({ step: 'back-3-accept', state: await state(page) });
    await page.waitForSelector('.title-menu-btn', { timeout: 10_000 }).catch(() => undefined);

    // 1c) セットアップ画面の戻るはタイトルへ（新しいルーターは作らない）
    await page.getByRole('button', { name: /ひとりで/ }).click();
    await page.locator('.setup-screen').waitFor({ timeout: 20_000 });
    report.steps.push({ step: 'setup-open', state: await state(page) });
    await page.goBack().catch(() => undefined);
    await sleep(500);
    report.steps.push({ step: 'setup-back', state: await state(page) });

    // 2) もう一度対局を開始して、2 回目の戻るで確認→タイトルへ
    await page.waitForSelector('.title-menu-btn', { timeout: 10_000 }).catch(() => undefined);
    report.steps.push({ step: 'back-2-accept', state: await state(page) });

    // 3) タイトルから開始 → 再読み込み → つづきから → 戻る
    await startSolo(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.title-menu-btn, .game-screen', { timeout: 60_000 });
    report.steps.push({ step: 'reload', state: await state(page) });
    const resume = page.getByRole('button', { name: /つづきから/ }).first();
    if (await resume.isVisible().catch(() => false)) {
      await resume.click();
      await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
      await sleep(800);
    }
    report.steps.push({ step: 'resume', state: await state(page) });
    await page.goBack().catch(() => undefined);
    await sleep(500);
    report.steps.push({ step: 'back-after-reload', state: await state(page) });
    await clickModal(page, '戻らない').catch(() => undefined);

    // 4) 地図を開いて戻る 1 回目は地図が閉じる、2 回目は確認
    await page.locator('.hud-cmd-map').first().click().catch(() => undefined);
    await page.waitForSelector('.map-screen', { timeout: 8000 }).catch(() => undefined);
    await sleep(400);
    report.steps.push({ step: 'map-open', state: await state(page) });
    await page.goBack().catch(() => undefined);
    await sleep(500);
    report.steps.push({ step: 'map-back-1', state: await state(page) });
    await page.goBack().catch(() => undefined);
    await sleep(500);
    report.steps.push({ step: 'map-back-2', state: await state(page) });
    await page.screenshot({ path: path.join(OUT, 'map-back-2.png') }).catch(() => undefined);
    await clickModal(page, '戻らない').catch(() => undefined);

    // 5) タイトルでの戻る（通常のブラウザ動作。クラッシュしないことだけ記録）
    await page.goBack().catch(() => undefined);
    await sleep(300);
    await clickModal(page, 'タイトルへ').catch(() => undefined);
    await page.waitForSelector('.title-menu-btn', { timeout: 10_000 }).catch(() => undefined);
    report.steps.push({ step: 'title', state: await state(page) });
    await page.goBack().catch(() => undefined);
    await sleep(700);
    report.steps.push({ step: 'title-back', state: await state(page) });
    await page.screenshot({ path: path.join(OUT, 'title-back.png') }).catch(() => undefined);
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  const pick = (name) => report.steps.find((s) => s.step === name)?.state ?? null;
  console.log('RESULT', JSON.stringify({
    back1: pick('back-1'),
    back1cancel: pick('back-1-cancel'),
    back2: pick('back-2'),
    back2accept: pick('back-2-accept'),
    reload: pick('reload'),
    backAfterReload: pick('back-after-reload'),
    mapOpen: pick('map-open'),
    mapBack1: pick('map-back-1'),
    mapBack2: pick('map-back-2'),
    titleBack: pick('title-back'),
    errors: report.errors.length,
  }));
  console.log('report', path.join(OUT, 'report.json'));
}

await run();