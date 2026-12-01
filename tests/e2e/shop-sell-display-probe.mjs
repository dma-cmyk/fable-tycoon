// Report 173c: shop speech wrapping (G4), forced-sell display name (G5), shop hand section
// visibility on PC (G7). Opens the real dialogs against a synthetic 10-year state, so no game
// has to be played and the layout is identical to the in-game sheets.
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock \
//     node tests/e2e/shop-sell-display-probe.mjs --tag=after
//
// Artifacts: .tmp/e2e/shop-sell/<tag>/{*.png,report.json}. Exit code 1 if a hard check fails.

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
const PORT = Number(args.get('port') ?? 5201);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/shop-sell', TAG);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const failures = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failures.push(`${name}: ${detail}`);
}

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
      if ((await fetch(BASE, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  child.kill('SIGTERM');
  throw new Error('vite did not start');
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

/** Opens the shop dialog with 6 hand cards, 5 unaffordable stock cards and -41 cash. */
async function openShop(page) {
  await page.evaluate(async () => {
    const { ModalHost } = await import('/src/ui/dom.ts');
    const { openShopDialog } = await import('/src/ui/components/shopDialog.ts');
    const state = {
      current: 0,
      year: 10,
      month: 4,
      phase: { t: 'shop', stock: ['express3', 'pegasus', 'carpet', 'rocket', 'tariff'] },
      owner: {},
      config: { years: 10 },
      players: [
        { id: 0, name: 'あなた', isCpu: false, characterId: 'momotaro', cash: -41, cards: ['express2', 'pegasus', 'carpet', 'rocket', 'tariff', 'subsidy'], nodeId: 'c:tokyo' },
        { id: 1, name: 'CPU 2', isCpu: true, characterId: 'red_hood', cash: 100, cards: [], nodeId: 'c:tokyo' },
        { id: 2, name: 'CPU 3', isCpu: true, characterId: 'aladdin', cash: 100, cards: [], nodeId: 'c:tokyo' },
        { id: 3, name: 'CPU 4', isCpu: true, characterId: 'kaguya', cash: -2, cards: [], nodeId: 'c:tokyo' },
      ],
    };
    const host = new ModalHost();
    host.el.style.pointerEvents = 'auto';
    document.body.append(host.el);
    window.__probeHost = host;
    window.__probeShop = openShopDialog({
      modal: host,
      state,
      canAct: true,
      onBuy: () => undefined,
      onSell: () => undefined,
      onEnd: () => undefined,
    });
    window.__probeState = state;
  });
  await page.locator('.shop-dialog').waitFor({ timeout: 15_000 });
  await sleep(700);
}

/** Opens the forced-sell sheet for the CPU in seat 4. */
async function openSell(page) {
  await page.evaluate(async () => {
    window.__probeShop?.close();
    const { openSellDialog } = await import('/src/ui/components/phaseDialogs.ts');
    const state = window.__probeState;
    state.current = 3;
    // One owned property so the CPU takes the "selling to cover the shortfall" branch.
    state.owner = { 'tokyo-1': 3 };
    openSellDialog({ modal: window.__probeHost, state, canAct: false, isSelf: false, onSell: () => undefined });
  });
  await page.locator('.sell-dialog').waitFor({ timeout: 15_000 });
  await sleep(500);
}

async function measureShop(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: +b.left.toFixed(1), right: +b.right.toFixed(1), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), width: +b.width.toFixed(1), height: +b.height.toFixed(1) };
    };
    const scroll = document.querySelector('.shop-scroll');
    const head = document.querySelector('.shop-head');
    const speech = document.querySelector('.shop-speech');
    const cash = document.querySelector('.shop-cash');
    const handHead = [...document.querySelectorAll('.shop-section-head h3')].find((el) => el.textContent.includes('手持ちのカード'));
    const handSection = handHead?.closest('.shop-section');
    const lineRects = [];
    if (speech) {
      const range = document.createRange();
      range.selectNodeContents(speech);
      for (const r of range.getClientRects()) {
        lineRects.push({ top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), height: +r.height.toFixed(1) });
      }
    }
    const speechRect = speech?.getBoundingClientRect();
    const cashRect = cash?.getBoundingClientRect();
    const scrollRect = scroll?.getBoundingClientRect();
    const handRect = handSection?.getBoundingClientRect();
    return {
      innerWidth,
      innerHeight,
      scroll: scroll ? { ...rect(scroll), scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight, scrollTop: scroll.scrollTop } : null,
      head: rect(head),
      speech: rect(speech),
      speechStyle: speech ? { whiteSpace: getComputedStyle(speech).whiteSpace, textOverflow: getComputedStyle(speech).textOverflow, padding: getComputedStyle(speech).padding, lineHeight: getComputedStyle(speech).lineHeight, fontSize: getComputedStyle(speech).fontSize } : null,
      speechText: speech?.textContent ?? null,
      speechLines: lineRects,
      speechTextBelowBox: !!(speechRect && lineRects.some((r) => r.bottom > speechRect.bottom + 0.5)),
      cash: rect(cash),
      overlapsCash: !!(speechRect && cashRect) && speechRect.left < cashRect.right && speechRect.right > cashRect.left && speechRect.top < cashRect.bottom && speechRect.bottom > cashRect.top,
      hand: rect(handSection),
      handHead: rect(handHead),
      handVisible: !!(handRect && scrollRect) && handRect.bottom <= scrollRect.bottom + 1 && handRect.top >= scrollRect.top - 1,
      handHeadVisible: !!(handHead && scrollRect) && handHead.getBoundingClientRect().bottom <= scrollRect.bottom + 1,
      moreHint: (() => {
        const hint = document.querySelector('.shop-more');
        return hint ? { text: hint.textContent.trim(), hidden: hint.hidden, rect: rect(hint) } : null;
      })(),
    };
  });
}

const report = { tag: TAG, checks, failures, viewports: {} };
await mkdir(OUT, { recursive: true });
const server = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--disable-dev-shm-usage'] });
try {
  // ------------------------------------------------------------------ PC
  {
    const ctx = await browser.newContext({ viewport: { width: 1568, height: 765 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    await openShop(page);
    let shop1568 = await measureShop(page);
    await shot(page, 'g7-pc-1568');
    check('G7 PC 1568: 手札欄が下にあると分かる', !!shop1568.moreHint && !shop1568.moreHint.hidden, JSON.stringify({ hint: shop1568.moreHint, scroll: shop1568.scroll, handHeadVisible: shop1568.handHeadVisible }));
    await page.setViewportSize({ width: 1280, height: 720 });
    await sleep(600);
    const shop1280 = await measureShop(page);
    await shot(page, 'g7-pc-1280');
    check('G7 PC 1280: 手札欄が下にあると分かる', !!shop1280.moreHint && !shop1280.moreHint.hidden, JSON.stringify({ hint: shop1280.moreHint, scroll: shop1280.scroll }));

    await openSell(page);
    const sell = await page.evaluate(() => ({
      title: document.querySelector('.modal-title')?.textContent?.trim() ?? null,
      subtitle: document.querySelector('.modal-subtitle')?.textContent?.trim() ?? null,
      body: document.querySelector('.sell-dialog')?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160) ?? null,
    }));
    await shot(page, 'g5-pc-sell');
    check('G5 売却タイトルがキャラ名', /かぐや姫/.test(sell.title ?? '') && !/CPU 4/.test(sell.title ?? ''), JSON.stringify(sell));
    check('G5 売却サブタイトルもキャラ名', /かぐや姫/.test(sell.subtitle ?? '') && !/CPU 4/.test(sell.subtitle ?? ''), JSON.stringify(sell.subtitle));
    check('G5 売却本文もキャラ名', /かぐや姫/.test(sell.body ?? '') && !/CPU 4/.test(sell.body ?? ''), JSON.stringify(sell.body));
    report.viewports.pc = { shop1568, shop1280, sell };
    await ctx.close();
  }

  // ------------------------------------------------------------------ phone portrait 390x844 + 360x780
  {
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    await openShop(page);
    const shop390 = await measureShop(page);
    await shot(page, 'g4-phone390');
    check('G4 390: 台詞が枠内に収まる', !shop390.speechTextBelowBox && shop390.speechLines.length >= 2, JSON.stringify({ below: shop390.speechTextBelowBox, lines: shop390.speechLines.length, speech: shop390.speech, text: shop390.speechText }));
    check('G4 390: 台詞が所持金と重ならない', !shop390.overlapsCash, JSON.stringify({ speech: shop390.speech, cash: shop390.cash }));
    check('G4 390: 台詞が省略されない', shop390.speechStyle?.whiteSpace !== 'nowrap' && shop390.speechText?.includes('ためて来たまえ'), JSON.stringify(shop390.speechStyle));
    await page.setViewportSize({ width: 360, height: 780 });
    await sleep(600);
    const shop360 = await measureShop(page);
    await shot(page, 'g4-phone360');
    check('G4 360: 台詞が枠内に収まる', !shop360.speechTextBelowBox && shop360.speechLines.length >= 2, JSON.stringify({ below: shop360.speechTextBelowBox, lines: shop360.speechLines.length, speech: shop360.speech }));
    report.viewports.phone390 = shop390;
    report.viewports.phone360 = shop360;
    await ctx.close();
  }

  // ------------------------------------------------------------------ phone landscape 844x390
  {
    const ctx = await browser.newContext({ ...devices['iPhone 13 landscape'], viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    await openShop(page);
    const shopH = await measureShop(page);
    await shot(page, 'g4-phoneH');
    check('G4 スマホ横: 台詞が枠内に収まる', !shopH.speechTextBelowBox, JSON.stringify({ below: shopH.speechTextBelowBox, lines: shopH.speechLines.length, speech: shopH.speech, style: shopH.speechStyle }));
    check('G4 スマホ横: 台詞が省略されない', shopH.speechStyle?.whiteSpace !== 'nowrap' && shopH.speechText?.includes('ためて来たまえ'), JSON.stringify(shopH.speechStyle));
    report.viewports.phoneH = shopH;
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ tag: TAG, checks, failures }, null, 1));
if (failures.length > 0) process.exitCode = 1;
