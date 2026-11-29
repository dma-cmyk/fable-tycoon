// Long-task / frame-budget probe for the slice D HUD + ceremony effects.
//
//   node tests/e2e/fx-longtask-d.mjs [--seconds=18] [--label=after-fx-d] [--throttle=4]
//
// 360x748 DPR2 under a 4x CPU throttle (SO-53C class), software rasterizer, ambient map motion
// off: a quiet baseline, then F06 / F11 / F12 / F15 / F23 back to back, reporting long tasks
// (>50 ms) that intersect an effect window, frame p95, the synchronous construction cost, and
// leftover DOM nodes.
//
// NOTE: indicative only. The orchestrator re-measures on a quiet host; a busy host inflates the
// baseline as much as the effects.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5184/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'after-fx-d';
const THROTTLE = Number(args.get('throttle') ?? 4);
const EFFECT_SECONDS = Number(args.get('seconds') ?? 18);
const SPACING_MS = Number(args.get('spacing') ?? 900);
const WARMUP_MS = Number(args.get('warmup') ?? 6000);
const BASELINE_MS = 6000;
const OUT = path.join(ROOT, '.tmp/fx-longtask');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, { label = 'condition', timeout = 90_000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const visible = (page, selector) => page.locator(selector).first().isVisible().catch(() => false);

async function startLocalGame(page) {
  await page.goto(`${DEV_URL}?speed=1&debug=fx`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => visible(page, '.title-menu-btn'), { label: 'title screen' });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), { label: 'setup screen', timeout: 30_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game screen', timeout: 90_000 });
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), { label: 'state' });
  await sleep(1800);
}

async function installProbe(page) {
  await page.evaluate(() => {
    const probe = { long: [], frames: [], windows: [], costs: [] };
    globalThis.__fxProbe = probe;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) probe.long.push({ start: entry.startTime, dur: entry.duration });
      }).observe({ entryTypes: ['longtask'] });
    } catch {
      /* longtask unsupported: frame deltas still tell the story */
    }
    let last = performance.now();
    const tick = (now) => {
      probe.frames.push({ t: now, dt: now - last });
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    globalThis.__fxRun = (kind, windowMs, fn) => {
      const started = performance.now();
      try {
        fn?.();
      } finally {
        probe.costs.push({ kind, ms: performance.now() - started });
        probe.windows.push({ start: started, end: started + windowMs, kind });
      }
    };
  });
}

function pct(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function summarize(raw, from, to) {
  const long = raw.long.filter((entry) => entry.start >= from && entry.start < to);
  const frames = raw.frames.filter((entry) => entry.t >= from && entry.t < to).map((entry) => entry.dt);
  return {
    longTasks: long.length,
    longMaxMs: Math.round(long.reduce((max, entry) => Math.max(max, entry.dur), 0)),
    frameP95Ms: Number(pct(frames, 95).toFixed(2)),
    frameMaxMs: Number(Math.max(0, ...frames).toFixed(2)),
    frames: frames.length,
    windowMs: Math.round(to - from),
  };
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const context = await browser.newContext({
  viewport: { width: 360, height: 748 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'ja-JP',
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 240)));
let result = { label: LABEL, throttle: THROTTLE, errors };
try {
  await startLocalGame(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  await page.evaluate(() => globalThis.__fableGame?.map?.setReducedMotion(true));
  await sleep(WARMUP_MS);
  // Stop the live fx queue: a CPU turn's own presentation would land inside the windows.
  await page.evaluate(() => {
    try {
      globalThis.__fableGame?.fxPlayer?.destroy?.();
    } catch {
      /* the director is independent */
    }
  });
  await sleep(1200);
  await installProbe(page);

  const baseStart = await page.evaluate(() => performance.now());
  await sleep(BASELINE_MS);
  const baseEnd = await page.evaluate(() => performance.now());
  const baseline = await page.evaluate(() => globalThis.__fxProbe);
  result.baseline = summarize(baseline, baseStart, baseEnd);

  const seats = await page.evaluate(() => globalThis.__fableGame.state.players.map((player) => player.id));
  const info = await page.evaluate(() => {
    const state = globalThis.__fableGame.state;
    return { winner: state.players[state.current]?.id ?? 0, actor: state.current };
  });

  const effectStart = await page.evaluate(() => performance.now());
  const effectStartNode = Date.now();
  const kindsPlayed = new Set();
  const order = ['leaderChange', 'coronation', 'yearEnd', 'finalYear', 'trail'];
  let round = 0;
  while (Date.now() - effectStartNode < EFFECT_SECONDS * 1000) {
    const kind = order[round % order.length];
    if (kind === 'leaderChange') {
      await page.evaluate(
        ({ seats }) => {
          globalThis.__fxRun('leaderChange', 1850, () => {
            globalThis.__fableFx.play({ kind: 'leaderChange', fromId: seats[1] ?? seats[0], toId: seats[0], isLocal: true });
          });
        },
        { seats },
      );
    } else if (kind === 'coronation') {
      await page.evaluate(({ winner }) => {
        globalThis.__fxRun('coronation', 1150, () => {
          globalThis.__fableFx.play({ kind: 'coronation', winnerId: winner, isLocalWinner: true });
        });
      }, info);
    } else if (kind === 'yearEnd') {
      await page.evaluate(() => {
        globalThis.__fxRun('yearEnd', 1300, () => {
          globalThis.__fableFx.yearEndDemo([1280, 640, 330, 96]);
        });
      });
      await sleep(1250);
      await page.evaluate(() => globalThis.__fableFx.closeYearEndDemo());
    } else if (kind === 'finalYear') {
      await page.evaluate(() => {
        globalThis.__fxRun('finalYear', 1200, () => {
          globalThis.__fableFx.finalYearDemo({
            title: '最終年',
            year: 1,
            rules: ['目的地ボーナス ×2', '青マスは首位以外 +50%', '最終年のイベントが発生'],
            narration: 'ここからルールが変わる。最後の一年、世界を買い占めるのは誰だ。',
          });
        });
      });
      await sleep(1200);
      await page.evaluate(() => globalThis.__fableFx.closeFinalYearDemo());
    } else {
      await page.evaluate(() => {
        globalThis.__fxRun('trail', 500, () => {
          const game = globalThis.__fableGame;
          const list = [...game.rankingHost.querySelectorAll('.rank-row')];
          if (list.length >= 2) {
            game.markRankTrail(list[list.length - 2], 'up');
            game.markRankTrail(list[list.length - 1], 'down');
          }
        });
      });
    }
    kindsPlayed.add(kind);
    await sleep(SPACING_MS);
    round++;
  }
  const effectEnd = await page.evaluate(() => performance.now());
  const effects = await page.evaluate(() => globalThis.__fxProbe);

  const postStart = await page.evaluate(() => performance.now());
  await sleep(BASELINE_MS);
  const postEnd = await page.evaluate(() => performance.now());
  const post = await page.evaluate(() => globalThis.__fxProbe);
  result.postBaseline = summarize(post, postStart, postEnd);

  await sleep(1600);
  const leftover = await page.evaluate(() => ({
    cueNodes: document.querySelectorAll('.fx-cue-root *').length,
    particles: document.querySelectorAll('.fx-particle').length,
    yearEndOpen: !!document.querySelector('.yearend-modal'),
    finalYearOpen: !!document.querySelector('.final-year-overlay'),
    trails: document.querySelectorAll('.rank-row.is-moved-up, .rank-row.is-moved-down').length,
  }));

  const cueWindows = effects.windows;
  const intersects = (entry, list) => list.some((w) => entry.start + entry.dur > w.start && entry.start < w.end);
  const cueLong = effects.long.filter((entry) => intersects(entry, cueWindows));
  const cueFrames = effects.frames
    .filter((frame) => cueWindows.some((w) => frame.t >= w.start && frame.t < w.end))
    .map((frame) => frame.dt);
  const byKind = [...kindsPlayed].map((kind) => {
    const list = effects.costs.filter((entry) => entry.kind === kind).map((entry) => entry.ms);
    return { kind, count: list.length, maxMs: Number(Math.max(0, ...list).toFixed(2)) };
  });
  result.effects = {
    windows: cueWindows.length,
    rounds: round,
    ...summarize(effects, effectStart, effectEnd),
    longTasksIntersectingWindows: cueLong.length,
    longTaskList: cueLong.slice(0, 12).map((entry) => ({ start: Math.round(entry.start), dur: Math.round(entry.dur) })),
    windowFrameP95Ms: Number(pct(cueFrames, 95).toFixed(2)),
    windowFrameMaxMs: Number(Math.max(0, ...cueFrames).toFixed(2)),
    windowFrames: cueFrames.length,
  };
  result.cueCost = {
    count: effects.costs.length,
    maxMs: Number(Math.max(0, ...effects.costs.map((entry) => entry.ms)).toFixed(2)),
    p95Ms: Number(pct(effects.costs.map((entry) => entry.ms), 95).toFixed(2)),
    byKind,
    note: 'synchronous construction; 4x CPU throttle + software rasterizer',
  };
  result.leftover = leftover;
} finally {
  await context.close();
  await browser.close();
}
result = { ...result, at: new Date().toISOString() };
await writeFile(path.join(OUT, `${LABEL}.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));