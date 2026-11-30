// Report 160 evidence: realm contrast audit + realm draw cost.
//
//   node tests/e2e/realm-contrast-160.mjs
//
// For each realm it takes two frames at the same camera: one with the board hidden
// (backdrop only) and the normal frame. Route samples are taken at the midpoints of the
// realm edges, with two more points across the road. Comparing the two frames gives the
// true line-vs-backdrop contrast instead of a guess from antialiased pixels.
//
// It also times `map.draw` for the world and each realm (p50/p95 of 200 draws).

import { chromium } from 'playwright';

const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5182/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lum = ([r, g, b]) => {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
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

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const context = await browser.newContext({ viewport: { width: 1568, height: 762 }, locale: 'ja-JP', reducedMotion: 'reduce' });
const page = await context.newPage();
async function boot() {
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
await boot();

const results = {};
const cost = {};
for (const realm of ['world', 'heaven', 'hell', 'space']) {
  // Vite reloads the page when another worker saves a file; re-boot instead of dying.
  if (!(await page.evaluate(() => !!globalThis.__fableGame?.map?.state).catch(() => false))) {
    await boot();
  }
  if (realm !== 'world') {
    await waitFor(page, () => page.evaluate((r) => !!globalThis.__fableGame?.map?.assets?.realms?.get(r), realm), `${realm} art`, 30_000).catch(() => {});
    for (let i = 0; i < 3; i += 1) {
      await page.evaluate((r) => globalThis.__fableGame.map.setView(r), realm);
      await sleep(500);
      if (await page.evaluate((r) => globalThis.__fableGame.map.view === r, realm).catch(() => false)) break;
    }
  }
  await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    map.setAutoViewFollow(false);
    map.follow(null);
    map.setOverviewEnabled(false);
    const cam = map.camera;
    cam.zoom = cam.clampZoom(1.05);
    cam.x = 1200;
    cam.y = 800;
    if (map.view === 'world') { cam.zoom = cam.clampZoom(1.5); cam.x = 4117; cam.y = 1212; }
    for (let i = 0; i < 4; i += 1) map.draw(performance.now());
  });
  await sleep(500);

  await waitFor(page, () => page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    return map.view === 'world' || (map.realmEdges.get(map.view) ?? []).length > 0;
  }), `${realm} edges`, 20_000).catch(() => {});
  const samples = await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    const cam = map.camera;
    const edges = map.view === 'world' ? [] : map.realmEdges.get(map.view) ?? [];
    const raw = [];
    for (const e of edges) {
      const mx = e.ax + e.dx / 2;
      const my = e.ay + e.dy / 2;
      const sx = cam.screenX(mx);
      const sy = cam.screenY(my);
      if (sx < 60 || sx > cam.vw - 60 || sy < 60 || sy > cam.vh - 160) continue;
      const len = Math.hypot(e.dx, e.dy) || 1;
      raw.push({ x: sx, y: sy, nx: -e.dy / len, ny: e.dx / len, rs: map.viewScale() });
    }
    return raw.slice(0, 40);
  });

  const pixel = async (points) => page.evaluate((pts) => {
    const map = globalThis.__fableGame.map;
    const ctx = map.ctx;
    const dpr = map.dpr;
    const out = [];
    for (const p of pts) {
      const d = ctx.getImageData(Math.round(p.x * dpr), Math.round(p.y * dpr), 1, 1).data;
      out.push([d[0], d[1], d[2]]);
    }
    return out;
  }, points);

  // Backdrop-only frame: stub the board pass, draw, read, restore.
  await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    map.__origBoard = map.drawRealmBoard;
    map.drawRealmBoard = () => {};
    map.draw(performance.now());
  });
  // The road is 13 rim / 9 casing / 4 core wide: the core sits at the centre, the casing
  // band 2-4.5 px out, the ink rim 5-6.5 px out. Sample each where it actually is.
  // Widths scale with viewScale: core 4rs (band ±2rs), casing 9rs (band 2-4.5rs),
  // rim 13rs (band 4.5-6.5rs). Sample each band where it actually is.
  const pts = samples.flatMap((s) => [
    { x: s.x, y: s.y },
    { x: s.x + s.nx * 3.2 * s.rs, y: s.y + s.ny * 3.2 * s.rs },
    { x: s.x - s.nx * 3.2 * s.rs, y: s.y - s.ny * 3.2 * s.rs },
    { x: s.x + s.nx * 5.4 * s.rs, y: s.y + s.ny * 5.4 * s.rs },
  ]);
  const backdrop = await pixel(pts);
  await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    map.drawRealmBoard = map.__origBoard;
    map.draw(performance.now());
  });
  const full = await pixel(pts);

  const rows = [];
  for (let i = 0; i < samples.length; i += 1) {
    const o = i * 4;
    const core = full[o];
    const bedA = full[o + 1];
    const bedB = full[o + 2];
    const rim = full[o + 3];
    const bed = bedA[0] + bedA[1] + bedA[2] <= bedB[0] + bedB[1] + bedB[2] ? bedA : bedB;
    const coreBg = contrast(core, backdrop[o]);
    const bedBg = contrast(bed, backdrop[o + 1]);
    const rimBg = contrast(rim, backdrop[o + 3]);
    rows.push({
      // A road is visible if any of its bands separates from the art; report the strongest.
      band: Math.max(coreBg, bedBg, rimBg),
      coreOnBed: contrast(core, bed),
      bed: bedBg,
      core: coreBg,
      rim: rimBg,
    });
  }
  const stat = (key) => {
    const list = rows.map((r) => r[key]).sort((a, b) => a - b);
    if (!list.length) return null;
    return { n: list.length, min: Math.round(list[0] * 100) / 100, p10: Math.round(list[Math.floor(list.length * 0.1)] * 100) / 100, median: Math.round(list[Math.floor(list.length / 2)] * 100) / 100 };
  };
  results[realm] = {
    lineVsBackdrop: stat('band'),
    coreVsCasing: stat('coreOnBed'),
    casingVsBackdrop: stat('bed'),
    rimVsBackdrop: stat('rim'),
    coreVsBackdrop: stat('core'),
  };

  // Draw cost at this camera.
  const times = await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    const list = [];
    for (let i = 0; i < 220; i += 1) {
      const t0 = performance.now();
      map.draw(performance.now());
      list.push(performance.now() - t0);
    }
    list.sort((a, b) => a - b);
    return {
      p50: Math.round(list[Math.floor(list.length * 0.5)] * 100) / 100,
      p95: Math.round(list[Math.floor(list.length * 0.95)] * 100) / 100,
    };
  });
  cost[realm] = times;
}
console.log(JSON.stringify({ contrast: results, drawMs: cost }, null, 1));
await browser.close();