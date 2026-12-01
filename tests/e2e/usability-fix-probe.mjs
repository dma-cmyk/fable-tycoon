// Report 172f usability probe: preload 404s (F4), info dialog clipping (F3), destination ->
// world map (F7), phone map player list / layer buttons (F8/F9), phone volume sliders (F10).
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock \
//     node tests/e2e/usability-fix-probe.mjs --tag=after
//
// The probe starts its own `vite` dev server (PORT below), drives a real 3-year solo game
// with clicks/taps, and writes screenshots + report.json under
// .tmp/e2e/usability-fix/<tag>/. Exit code 1 if a hard check fails.
//
// Viewports: PC 1568x765 (the audit's), phone portrait 390x844 and phone landscape 844x390.

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const TAG = (args.get('tag') ?? 'run').replace(/[^A-Za-z0-9_-]/g, '') || 'run';
const PORT = Number(args.get('port') ?? 5189);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, '.tmp/e2e/usability-fix', TAG);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const failures = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failures.push(`${name}: ${detail}`);
}

const VIEWPORTS = {
  pc: { viewport: { width: 1568, height: 765 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phoneV: { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phoneH: { ...devices['iPhone 13 landscape'], viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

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

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function openGame(page) {
  await page.locator('.title-menu-btn').first().click({ timeout: 30_000 });
  await page.locator('.setup-screen').waitFor({ timeout: 60_000 });
  await page.locator('.seg-btn', { hasText: /^3年$/ }).click();
  await sleep(300);
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.locator('.map-canvas').waitFor({ timeout: 180_000 });
  await sleep(1200);
  // 開幕のメッセージ窓を送り、下部コマンドバーが出るまで待つ。
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const msg = page.locator('.msgwin');
    if (await msg.isVisible().catch(() => false)) {
      await msg.click({ timeout: 3000 }).catch(() => undefined);
      await sleep(450);
      continue;
    }
    const primary = page.locator('.dice-primary');
    if ((await primary.isVisible().catch(() => false)) && (await primary.isEnabled().catch(() => false))) return true;
    await sleep(400);
  }
  return false;
}

async function openInfo(page) {
  await page.locator('.top-action-menu').click({ timeout: 10_000 });
  await sleep(400);
  await page.locator('.game-menu-item', { hasText: /^情報/ }).click();
  await page.locator('.info-modal .modal-body').waitFor({ timeout: 10_000 });
  await sleep(500);
}

async function closeModal(page) {
  const close = page.locator('.modal-close:visible, .map-screen-close:visible').first();
  if (await close.count()) await close.click({ timeout: 5000 }).catch(() => undefined);
  else await page.keyboard.press('Escape');
  await sleep(450);
}

async function openMap(page) {
  const mapBtn = page.locator('.hud-cmd-map');
  if ((await mapBtn.count()) && (await mapBtn.isVisible().catch(() => false))) {
    await mapBtn.click({ timeout: 8000 });
  } else {
    await page.locator('.hud-other-btn').click({ timeout: 8000 });
    await sleep(400);
    await page.locator('.game-menu-item', { hasText: '世界地図' }).click({ timeout: 8000 });
  }
  await page.locator('.map-screen').waitFor({ timeout: 20_000 });
  await sleep(1500);
}

async function openSettings(page) {
  const gear = page.locator('.top-action-secondary');
  if ((await gear.count()) && (await gear.isVisible().catch(() => false))) {
    await gear.click({ timeout: 8000 });
  } else {
    await page.locator('.top-action-menu').click({ timeout: 8000 });
    await sleep(400);
    await page.locator('.game-menu-item', { hasText: /^設定/ }).click({ timeout: 8000 });
  }
  await page.locator('.settings-dialog').waitFor({ timeout: 10_000 });
  await sleep(500);
}

async function measureInfo(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return { left: +b.left.toFixed(1), right: +b.right.toFixed(1), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), width: +b.width.toFixed(1) };
    };
    const body = document.querySelector('.info-modal .modal-body');
    const dialog = document.querySelector('.info-dialog');
    if (!body || !dialog) return null;
    const cs = getComputedStyle(dialog);
    const bodyCs = getComputedStyle(body);
    const bodyRect = body.getBoundingClientRect();
    const contentLeft = bodyRect.left + parseFloat(bodyCs.paddingLeft);
    const contentRight = bodyRect.right - parseFloat(bodyCs.paddingRight);
    const texts = [...dialog.querySelectorAll('.section-title, .info-dest-steps, .info-industry-mult, .info-destination-name')];
    const outside = texts
      .map((el) => ({ text: el.textContent.trim().slice(0, 24), ...rect(el) }))
      .filter((r) => r.left < contentLeft - 1 || r.right > contentRight + 1);
    return {
      body: rect(body),
      contentLeft: +contentLeft.toFixed(1),
      contentRight: +contentRight.toFixed(1),
      dialog: rect(dialog),
      borderWidth: cs.borderTopWidth,
      boxShadow: cs.boxShadow === 'none' ? 'none' : cs.boxShadow.slice(0, 60),
      backgroundImage: cs.backgroundImage,
      outside,
    };
  });
}

async function measureMap(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return { left: +b.left.toFixed(1), right: +b.right.toFixed(1), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), width: +b.width.toFixed(1), height: +b.height.toFixed(1) };
    };
    const host = document.querySelector('.map-screen-players');
    const panel = document.querySelector('.map-screen-panel');
    const rows = [...document.querySelectorAll('.map-screen-player')];
    const layers = [...document.querySelectorAll('.map-screen-layer')];
    const pages = [...document.querySelectorAll('.map-screen-player-page')];
    const panelRect = panel.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    return {
      innerWidth,
      innerHeight,
      display: host ? getComputedStyle(host).display : null,
      flexDirection: host ? getComputedStyle(host).flexDirection : null,
      panel: rect(panel),
      panelScroll: { sh: panel.scrollHeight, ch: panel.clientHeight, scrollTop: panel.scrollTop },
      host: { ...rect(host), scrollWidth: host.scrollWidth, clientWidth: host.clientWidth, scrollLeft: host.scrollLeft },
      rows: rows.map((r) => ({ ...rect(r), text: r.textContent.replace(/\s+/g, ' ').trim().slice(0, 24) })),
      rowFitsPanel: hostRect.bottom <= panelRect.bottom + 1,
      rowPeek: rows.length > 1 ? rows[1].getBoundingClientRect().left < hostRect.right - 1 && rows[1].getBoundingClientRect().right > hostRect.right + 1 : false,
      pagesVisible: pages.filter((p) => p.getBoundingClientRect().width > 1).length,
      pages: pages.map((p) => ({ ...rect(p), label: p.getAttribute('aria-label') })),
      layers: layers.map((l) => ({ ...rect(l), text: l.textContent.trim() })),
      layerMinHeight: layers.length ? Math.min(...layers.map((l) => l.getBoundingClientRect().height)) : null,
      docScrollWidth: document.documentElement.scrollWidth,
    };
  });
}

async function measureSettings(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return { left: +b.left.toFixed(1), top: +b.top.toFixed(1), width: +b.width.toFixed(1), height: +b.height.toFixed(1) };
    };
    const sliders = [...document.querySelectorAll('.settings-dialog .range')];
    // getComputedStyle(input, '::-webkit-slider-thumb') returns the input's own width in
    // Chromium, so read the active rule instead; the screenshot shows the rendered thumb.
    // (CSSStyleRule also has an empty `cssRules` now, so serialise each top-level rule and
    // search its text rather than recursing on every rule.)
    let thumbRule = null;
    for (const sheet of document.styleSheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of rules) {
        const text = rule.cssText || '';
        const match = /[^{}]*slider-thumb[^{}]*\{[^}]*width:\s*28px[^}]*\}/.exec(text);
        if (match) {
          thumbRule = match[0].replace(/\s+/g, ' ').slice(0, 160);
          break;
        }
      }
      if (thumbRule) break;
    }
    return {
      sliders: sliders.map(rect),
      thumbRule: thumbRule ? thumbRule.replace(/\s+/g, ' ').slice(0, 160) : null,
      fill: sliders.length ? sliders[0].style.getPropertyValue('--range-fill') : null,
    };
  });
}

const report = { tag: TAG, checks, failures, viewports: {}, logs: {} };

await mkdir(OUT, { recursive: true });
const server = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--disable-dev-shm-usage'] });
try {
  // ------------------------------------------------------------------ PC
  {
    const ctx = await browser.newContext({ ...VIEWPORTS.pc, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    const page = await ctx.newPage();
    const log = { http: [], console: [] };
    page.on('response', (res) => { if (res.status() >= 400) log.http.push({ status: res.status(), url: res.url() }); });
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') log.console.push(msg.text().slice(0, 300));
    });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    // idle 段（0.3 + 0.9 s の再試行を含む）が終わるまで待つ。
    await sleep(14_000);
    const preload = await page.evaluate(async () => {
      const mod = await import('/src/ui/assetPreload.ts');
      const realm = mod.preloadedImage('assets/realms/heaven.webp');
      return { realmSrc: realm?.src ?? null };
    });
    await shot(page, 'title-pc');
    const notFound = log.http.map((h) => `${h.status} ${h.url.replace(/.*tycoon\//, '').replace(BASE, '')}`);
    const realm404 = notFound.filter((u) => /realms\/|events\/|npcs\//.test(u));
    check('F4 boot preload: 404 が 0', realm404.length === 0, `${realm404.length} 件: ${realm404.slice(0, 6).join(' / ')}`);
    check('F4 boot preload: 異世界背景が表示 URL で decode 済み', !!preload.realmSrc && /\/assets\/realms\/heaven\.webp\?v=/.test(preload.realmSrc), String(preload.realmSrc));
    report.viewports.pc = { notFound, preload };

    await openGame(page);
    await openInfo(page);
    const info = await measureInfo(page);
    await shot(page, 'info-pc');
    check('F3 PC 情報: 内側の額縁が無い', !!info && info.borderWidth === '0px' && info.boxShadow === 'none', JSON.stringify({ border: info?.borderWidth, shadow: info?.boxShadow }));
    check('F3 PC 情報: 見出し・右端の文字が本文内', !!info && info.outside.length === 0, JSON.stringify(info?.outside?.slice(0, 4)));
    await closeModal(page);

    // F7: 目的地 → 地図で見る
    const stateBefore = await page.evaluate(() => {
      const s = window.__fableGame?.state;
      return s ? { current: s.current, turn: s.turn, phase: s.phase?.t, dest: s.destination } : null;
    });
    const destButton = page.locator('.hud-cmd-dest');
    if ((await destButton.count()) && (await destButton.isVisible().catch(() => false))) {
      await destButton.click({ timeout: 8000 });
    } else {
      await page.keyboard.press('4');
    }
    await page.locator('.city-locate-map').waitFor({ timeout: 10_000 });
    const destName = await page.evaluate(() => document.querySelector('.city-hero-name')?.textContent?.trim() ?? null);
    const locateText = await page.evaluate(() => document.querySelector('.city-locate-map')?.textContent?.trim() ?? null);
    await sleep(300);
    await shot(page, 'dest-sheet-pc');
    await page.locator('.city-locate-map').click({ timeout: 8000 });
    await page.locator('.map-screen').waitFor({ timeout: 15_000 });
    await sleep(1800);
    const focusTitle = await page.evaluate(() => document.querySelector('.map-screen-marker.is-focus')?.getAttribute('title') ?? null);
    const stateAfter = await page.evaluate(() => {
      const s = window.__fableGame?.state;
      return s ? { current: s.current, turn: s.turn, phase: s.phase?.t, dest: s.destination } : null;
    });
    await shot(page, 'dest-map-pc');
    check('F7 目的地シートに「地図で見る」', /地図で見る/.test(locateText ?? ''), String(locateText));
    check('F7 地図がひらき目的地に寄る', focusTitle === destName, `focus=${focusTitle} dest=${destName}`);
    check('F7 進行状態を変えない', JSON.stringify(stateBefore) === JSON.stringify(stateAfter), `${JSON.stringify(stateBefore)} -> ${JSON.stringify(stateAfter)}`);
    await page.locator('.map-screen-close').click({ timeout: 8000 });
    await sleep(600);
    check('F7 地図を閉じて対局画面に戻る', await page.locator('.map-canvas').isVisible().catch(() => false), 'map-canvas visible');
    report.viewports.pc.info = info;
    report.viewports.pc.dest = { destName, focusTitle, stateBefore, stateAfter };
    report.logs.pc = log;
    await ctx.close();
  }

  // ------------------------------------------------------------------ phone portrait
  {
    const ctx = await browser.newContext({ ...VIEWPORTS.phoneV, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    const page = await ctx.newPage();
    const log = { http: [], console: [] };
    page.on('response', (res) => { if (res.status() >= 400) log.http.push({ status: res.status(), url: res.url() }); });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await openGame(page);

    await openMap(page);
    const map = await measureMap(page);
    await shot(page, 'map-phoneV');
    check('F8 スマホ縦 地図: プレイヤー行がパネル内に収まる', map.rowFitsPanel, JSON.stringify({ rows: map.rows.length, panel: map.panel, host: map.host, scroll: map.panelScroll }));
    check('F8 スマホ縦 地図: ‹ › が見え、2 枚目が途中で見える', map.pagesVisible === 2 && map.rowPeek, JSON.stringify({ pages: map.pagesVisible, peek: map.rowPeek, host: map.host }));
    check('F9 スマホ縦 地図: レイヤーボタン 44px 以上', (map.layerMinHeight ?? 0) >= 44, String(map.layerMinHeight));
    check('F8 スマホ縦 地図: 横スクロールしない', map.docScrollWidth <= map.innerWidth + 1, `${map.docScrollWidth}/${map.innerWidth}`);
    await page.locator('.map-screen-player-page[aria-label="次のプレイヤー"]').click({ timeout: 8000 });
    await sleep(900);
    let paged = await page.evaluate(() => {
      const host = document.querySelector('.map-screen-players');
      return { left: host.scrollLeft, max: host.scrollWidth - host.clientWidth };
    });
    for (let i = 0; i < 4 && paged.left < paged.max - 2; i += 1) {
      await page.locator('.map-screen-player-page[aria-label="次のプレイヤー"]').click({ timeout: 8000 });
      await sleep(900);
      paged = await page.evaluate(() => {
        const host = document.querySelector('.map-screen-players');
        return { left: host.scrollLeft, max: host.scrollWidth - host.clientWidth };
      });
    }
    await shot(page, 'map-phoneV-paged');
    check('F8 スマホ縦 地図: › で最後のプレイヤーまで送れる', paged.left > 0 && paged.left >= paged.max - 2, JSON.stringify(paged));
    await closeModal(page);

    await openSettings(page);
    const settings = await measureSettings(page);
    await shot(page, 'settings-phoneV');
    check('F10 スマホ縦 設定: スライダー 44px 以上', settings.sliders.every((s) => s.height >= 44), JSON.stringify(settings.sliders.map((s) => s.height)));
    check('F10 スマホ縦 設定: つまみ 28px の規則が有効', !!settings.thumbRule, String(settings.thumbRule));
    check('F10 スマホ縦 設定: 塗り割合が入る', /%$/.test(settings.fill ?? ''), String(settings.fill));
    await closeModal(page);

    await openInfo(page);
    const info = await measureInfo(page);
    await shot(page, 'info-phoneV');
    check('F3 スマホ縦 情報: 内側の額縁が無い', !!info && info.borderWidth === '0px' && info.boxShadow === 'none', JSON.stringify({ border: info?.borderWidth, shadow: info?.boxShadow }));
    check('F3 スマホ縦 情報: 文字が本文内', !!info && info.outside.length === 0, JSON.stringify(info?.outside?.slice(0, 4)));
    report.viewports.phoneV = { map, settings, info };
    report.logs.phoneV = log;
    await ctx.close();
  }

  // ------------------------------------------------------------------ phone landscape
  {
    const ctx = await browser.newContext({ ...VIEWPORTS.phoneH, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    const page = await ctx.newPage();
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await openGame(page);
    await openMap(page);
    const map = await measureMap(page);
    await shot(page, 'map-phoneH');
    check('F8 スマホ横 地図: プレイヤー 4 枚が縦一覧で並ぶ', map.flexDirection === 'column' && map.rows.length >= 2 && map.pagesVisible === 0, JSON.stringify({ rows: map.rows.length, dir: map.flexDirection, pages: map.pagesVisible }));
    check('F8 スマホ横 地図: 横にはみ出さない', map.docScrollWidth <= map.innerWidth + 1, `${map.docScrollWidth}/${map.innerWidth}`);
    await closeModal(page);
    await openInfo(page);
    const info = await measureInfo(page);
    await shot(page, 'info-phoneH');
    check('F3 スマホ横 情報: 内側の額縁が無い', !!info && info.borderWidth === '0px' && info.boxShadow === 'none', JSON.stringify({ border: info?.borderWidth, shadow: info?.boxShadow }));
    report.viewports.phoneH = { map, info };
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ tag: TAG, checks, failures }, null, 1));
if (failures.length > 0) process.exitCode = 1;
