// Long-task / frame-budget probe for the slice C board effects.
//
//   node tests/e2e/fx-longtask-c.mjs [--seconds=18] [--label=after-fx-c] [--throttle=4]
//
// 360x748 DPR2 under a 4x CPU throttle (SO-53C class), software rasterizer, ambient map motion
// off: measures a quiet baseline, then plays every F08/F17/F20/F22/F24 cue back-to-back and
// reports long tasks (>50 ms) that intersect a cue window, frame p95, the synchronous cue
// construction cost, and leftover DOM nodes.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5181/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'after-fx-c';
const THROTTLE = Number(args.get('throttle') ?? 4);
const EFFECT_SECONDS = Number(args.get('seconds') ?? 18);
const SPACING_MS = Number(args.get('spacing') ?? 1000);
const WARMUP_MS = Number(args.get('warmup') ?? 6000);
const BASELINE_MS = 6000;
const OUT = path.join(ROOT, '.tmp/fx-longtask');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, { label = 'condition', timeout = 60_000 } = {}) {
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
  await waitFor(page, () => visible(page, '.setup-screen'), { label: 'setup screen', timeout: 25_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game screen', timeout: 60_000 });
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
    globalThis.__fxRun = (cue, windowMs = 1200) => {
      const started = performance.now();
      globalThis.__fableFx.play(cue);
      const cost = performance.now() - started;
      probe.costs.push({ kind: cue.kind, ms: cost });
      probe.windows.push({ start: started, end: started + windowMs, kind: cue.kind });
      return cost;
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
  // Stop the live fx queue: a CPU turn's own presentation (banners, camera, dice) would land
  // inside the cue windows and be mis-attributed. `__fableFx` talks to the director directly
  // and keeps working; the state simply stops advancing.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    try {
      game?.fxPlayer?.destroy?.();
    } catch {
      /* a benchmark page may lose the player; the cue director is independent */
    }
  });
  await sleep(1200);
  await installProbe(page);

  const baseStart = await page.evaluate(() => performance.now());
  await sleep(BASELINE_MS);
  const baseEnd = await page.evaluate(() => performance.now());
  const baseline = await page.evaluate(() => globalThis.__fxProbe);
  result.baseline = summarize(baseline, baseStart, baseEnd);

  const info = await page.evaluate(() => {
    const game = globalThis.__fableGame;
    const state = game.state;
    const actor = state.current;
    const nodeId = state.players[actor]?.nodeId ?? '';
    const node = game.map?.nodeById?.get?.(nodeId);
    return {
      actor,
      nodeId,
      kind: node?.kind ?? 'city',
      destination: state.destination,
      // `.dest-name` carries a ruby annotation, so the chip title is the plain name.
      destName:
        document.querySelector('.dest-chip')?.getAttribute('title')?.split('（')[0].trim() ||
        document.querySelector('.dest-name')?.textContent?.trim() ||
        'テスト市',
    };
  });

  const effectStart = await page.evaluate(() => performance.now());
  const effectStartNode = Date.now();
  const kindsPlayed = new Set();
  const order = ['goal', 'landing', 'turnSpotlight', 'monthPulse'];
  let round = 0;
  while (Date.now() - effectStartNode < EFFECT_SECONDS * 1000) {
    const kind = order[round % order.length];
    if (kind === 'goal') {
      await page.evaluate(
        ({ actor, destName, destination }) => {
          globalThis.__fxRun(
            { kind: 'goal', playerId: actor, cityName: destName, bonus: 64, nodeId: `c:${destination}` },
            1550,
          );
        },
        info,
      );
    } else if (kind === 'landing') {
      await page.evaluate(
        ({ actor, nodeId, kind: squareKind }) =>
          globalThis.__fxRun({ kind: 'landing', nodeId, squareKind, playerId: actor, vehicle: 'train' }, 380),
        info,
      );
    } else if (kind === 'turnSpotlight') {
      await page.evaluate(({ actor }) => globalThis.__fxRun({ kind: 'turnSpotlight', playerId: actor, isLocal: true }, 1280), info);
    } else {
      await page.evaluate(() => {
        const game = globalThis.__fableGame;
        game.lastMonthShown = null;
        game.showMonthFlip(1, 7);
        globalThis.__fxRun({ kind: 'monthPulse', month: 7 }, 580);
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

  await sleep(1400);
  const leftover = await page.evaluate(() => ({
    cueNodes: document.querySelectorAll('.fx-cue-root *').length,
    particles: document.querySelectorAll('.fx-particle').length,
    msgwin: !document.querySelector('.msgwin')?.hidden,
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
    windows: cueWindows.map((w) => ({ start: Math.round(w.start), end: Math.round(w.end), kind: w.kind })),
    ...summarize(effects, effectStart, effectEnd),
    rounds: round,
    cueWindows: cueWindows.length,
    longTasksIntersectingCueWindows: cueLong.length,
    longTaskList: cueLong.slice(0, 12).map((entry) => ({ start: Math.round(entry.start), dur: Math.round(entry.dur) })),
    cueWindowFrameP95Ms: Number(pct(cueFrames, 95).toFixed(2)),
    cueWindowFrameMaxMs: Number(Math.max(0, ...cueFrames).toFixed(2)),
    cueWindowFrames: cueFrames.length,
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