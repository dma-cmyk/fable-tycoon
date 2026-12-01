// WebKit/iOS-like check for report 171.
// Playwright's WebKit has no CDP, so a trusted touch drag cannot be injected
// the way Chromium's Input.dispatchTouchEvent does. This probe verifies in
// WebKit that the catalog is no longer a nested scroll container, that the
// modal body is the scroller, that wheel input moves it, and that a real
// touchscreen tap still toggles a city summary. The genuine touch-drag
// acceptance runs in Chromium (tests/e2e/mobile-property-scroll-probe.mjs).
import { webkit } from 'playwright';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5298';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser = null;
try {
  browser = await webkit.launch({ env: { ...process.env, PULSE_SERVER: 'unix:/nonexistent' } });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ja-JP',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${BASE}/?speed=8&debug=1`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await page.waitForSelector('.setup-screen', { timeout: 30_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click().catch(() => {});
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click({ timeout: 30_000 });
  await page.waitForSelector('.game-screen', { timeout: 60_000 });
  await page.waitForFunction(() => globalThis.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.evaluate(() => {
    const g = globalThis.__fableGame;
    g.state.activeEventId = null;
    g.eventPanel.hide();
    g.msgWindow.clear();
    g.openCatalog();
  });
  await page.waitForSelector('.modal-panel.catalog-modal', { timeout: 10_000 });
  await sleep(500);
  await page.evaluate(() => {
    const cities = [...document.querySelectorAll('.catalog-city')].slice(0, 4);
    for (const city of cities) {
      city.open = true;
      city.dispatchEvent(new Event('toggle'));
    }
  });
  await sleep(500);
  const before = await page.evaluate(() => {
    const body = document.querySelector('.modal-body');
    const list = document.querySelector('.catalog-list');
    const bs = getComputedStyle(body);
    const ls = getComputedStyle(list);
    return {
      body: { overflowY: bs.overflowY, scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, webkitScrolling: bs.webkitOverflowScrolling },
      list: { overflowY: ls.overflowY, overscroll: ls.overscrollBehaviorY, touchAction: ls.touchAction, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight },
    };
  });
  const box = await page.locator('.modal-body').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6);
  await page.mouse.wheel(0, 480);
  await sleep(400);
  const afterWheel = await page.evaluate(() => document.querySelector('.modal-body').scrollTop);
  // A real touchscreen tap on the first city summary should still toggle it.
  const summary = page.locator('.catalog-city summary').first();
  const sb = await summary.boundingBox();
  await page.touchscreen.tap(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await sleep(250);
  const toggled = await page.evaluate(() => {
    const first = document.querySelector('.catalog-city');
    return { open: first?.open ?? null, rows: first?.querySelectorAll('.catalog-row').length ?? 0 };
  });
  await page.screenshot({ path: '.tmp/e2e/mobile-scroll/after/webkit-390-catalog.png' });
  console.log(JSON.stringify({ before, afterWheel, wheelMoved: afterWheel > before.body.scrollTop, toggled, errors }));
} finally {
  await browser?.close().catch(() => {});
}