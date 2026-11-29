// Long-task / frame-budget probe for the presentation effects (slice A).
//
//   node tests/e2e/fx-longtask.mjs [--seconds=18] [--label=after-fx] [--throttle=4]
//
// Runs at 360x748 DPR2 with CPU throttling (SO-53C class), measures a quiet baseline and then
// a stretch where every effect is played back-to-back, and reports:
//   - long tasks (>50 ms) during effects, and how many intersect an effect window
//   - frame p95 / max from requestAnimationFrame deltas
//   - the synchronous construction cost of each cue (target <= 4 ms)
//   - DOM nodes and particles left behind (must be 0)
//
// DEV_URL must point at a running dev server (default http://127.0.0.1:5180/).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5180/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'after-fx';
const THROTTLE = Number(args.get('throttle') ?? 4);
const EFFECT_SECONDS = Number(args.get('seconds') ?? 18);
/** Gap between cues; real play fires one money/purchase beat every few seconds, not 29/s. */
const SPACING_MS = Number(args.get('spacing') ?? 1200);
/** Asset warmup (144 sprites, map tiles) keeps the first ~30 s busy on a 4x-throttled CPU. */
const WARMUP_MS = Number(args.get('warmup') ?? 4000);
/** Which cues to loop: purchase,money,loss,dice (dice runs separately). */
const KINDS = (args.get('kinds') ?? 'purchase,money,loss,dice').split(',').map((k) => k.trim());
/** Isolate the fx DOM layer: the board shake is the map renderer's own pre-existing animation. */
const STUB_SHAKE = process.argv.includes('--stub-shake');
/** Control: run only the map's board shake, no cues, to price the renderer animation. */
const SHAKE_ONLY = process.argv.includes('--shake-only');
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
  // The setup screen has a desktop start button and a mobile one; only one is visible.
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game screen', timeout: 60_000 });
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), { label: 'state' });
  // Let the map settle (tiles, entrance animation) outside the baseline.
  await sleep(1800);
}

async function installProbe(page) {
  await page.evaluate(() => {
    const probe = { long: [], frames: [], windows: [], costs: [], dice: [] };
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
    // One play per call, timed synchronously and windowed for long-task attribution.
    globalThis.__fxRun = (cue, windowMs = 900) => {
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

function summarizeWindow(raw, from, to) {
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
  // Isolate the fx layer: stop the map's ambient loop (water, clouds, traffic) so the probe
  // measures what the effects add, not the pre-existing renderer cost on a software rasterizer.
  await page.evaluate(() => globalThis.__fableGame?.map?.setReducedMotion(true));
  if (STUB_SHAKE) {
    await page.evaluate(() => {
      const map = globalThis.__fableGame?.map;
      if (map) map.shake = () => undefined;
    });
  }
  // Warmup: Vite's module graph, the map's first paint and font decode must not land in the
  // baseline. Slow CI machines need several seconds before the frame clock settles.
  await sleep(WARMUP_MS);
  await installProbe(page);

  // Baseline: the game idles on the same map, no cues.
  const baseStart = await page.evaluate(() => performance.now());
  await sleep(BASELINE_MS);
  const baseEnd = await page.evaluate(() => performance.now());
  const baseline = await page.evaluate(() => globalThis.__fxProbe);
  result.baseline = summarizeWindow(baseline, baseStart, baseEnd);

  // Effects: repeat every cue for EFFECT_SECONDS, keeping the queue free.
  const playerId = await page.evaluate(() => globalThis.__fableGame?.state?.current ?? 0);
  const effectStart = await page.evaluate(() => performance.now());
  const effectStartNode = Date.now();
  const kinds = KINDS.filter((kind) => kind !== 'dice');
  if (kinds.length === 0) kinds.push('money');
  let round = 0;
  while (Date.now() - effectStartNode < EFFECT_SECONDS * 1000) {
    if (SHAKE_ONLY) {
      await page.evaluate(() => {
        const now = performance.now();
        globalThis.__fxProbe.windows.push({ start: now, end: now + 520, kind: 'mapShake' });
        globalThis.__fableGame.map.shake(0.9);
      });
      await sleep(SPACING_MS);
      round++;
      continue;
    }
    const kind = kinds[round % kinds.length];
    if (kind === 'purchase') {
      await page.evaluate(
        ({ id }) => {
          // A property in the city the token stands on: the fallback anchor (city node) is
          // on screen, so this exercises the full F01 DOM path without opening the sheet.
          const node = globalThis.__fableGame?.state?.players?.[id]?.nodeId ?? '';
          const cityId = node.startsWith('c:') ? node.slice(2) : 'tokyo';
          globalThis.__fxRun({ kind: 'purchase', playerId: id, propertyId: `${cityId}-1`, monopoly: false }, 700);
        },
        { id: playerId },
      );
    } else if (kind === 'money') {
      await page.evaluate(
        (id) => globalThis.__fxRun({ kind: 'money', playerId: id, delta: 64, before: 120, reason: '青マス' }, 600),
        playerId,
      );
    } else {
      await page.evaluate(
        (id) => globalThis.__fxRun({ kind: 'loss', playerId: id, delta: -58, before: 210, reason: '赤マス' }, 600),
        playerId,
      );
    }
    await sleep(SPACING_MS);
    round++;
  }
  // The real dice overlay, twice (its own 2.4 s budget dominates). Tracked separately: the
  // overlay's backdrop-filter and 3D cubes are pre-existing, not part of the F16 cue.
  for (let i = 0; KINDS.includes('dice') && i < 2; i++) {
    await page.evaluate(() => {
      globalThis.__fxProbe.dice.push({ start: performance.now(), end: 0 });
      void globalThis.__fableGame.dice.show([4, 4], 2400).then(() => {
        const entry = globalThis.__fxProbe.dice[globalThis.__fxProbe.dice.length - 1];
        if (entry) entry.end = performance.now();
      });
    });
    await sleep(2600);
  }
  const effectEnd = await page.evaluate(() => performance.now());
  const effects = await page.evaluate(() => globalThis.__fxProbe);

  // Post-effects baseline (A/B/A): if the machine was busy in one phase, the drift shows up
  // here instead of being blamed on the effects.
  const postStart = await page.evaluate(() => performance.now());
  await sleep(BASELINE_MS);
  const postEnd = await page.evaluate(() => performance.now());
  const post = await page.evaluate(() => globalThis.__fxProbe);
  result.postBaseline = summarizeWindow(post, postStart, postEnd);

  await sleep(1200);
  const leftover = await page.evaluate(() => ({
    cueNodes: document.querySelectorAll('.fx-cue-root *').length,
    particles: document.querySelectorAll('.fx-particle').length,
  }));

  const effectWindow = { start: effectStart, end: effectEnd };
  const effectSummary = summarizeWindow(effects, effectWindow.start, effectWindow.end);
  const windows = effects.windows;
  const intersects = (entry, list) => list.some((w) => entry.start + entry.dur > w.start && entry.start < w.end);
  const cueIntersecting = effects.long.filter((entry) => intersects(entry, windows));
  const cueTasks = cueIntersecting.map((entry) => {
    const window = windows.find((w) => entry.start + entry.dur > w.start && entry.start < w.end);
    return {
      kind: window?.kind ?? '?',
      sinceCueMs: window ? Math.round(entry.start - window.start) : null,
      dur: Math.round(entry.dur),
    };
  });
  const diceWindows = effects.dice.filter((entry) => entry.end > entry.start);
  const diceIntersecting = effects.long.filter(
    (entry) => intersects(entry, diceWindows) && !intersects(entry, windows),
  );
  const cueFrames = effects.frames
    .filter((frame) => windows.some((w) => frame.t >= w.start && frame.t < w.end))
    .map((frame) => frame.dt);
  result.effects = {
    ...effectSummary,
    rounds: round,
    longTasksIntersectingCueWindows: cueIntersecting.length,
    longTaskList: cueTasks.slice(0, 12),
    cueWindowFrameP95Ms: Number(pct(cueFrames, 95).toFixed(2)),
    cueWindowFrameMaxMs: Number(Math.max(0, ...cueFrames).toFixed(2)),
    cueWindowFrames: cueFrames.length,
    diceLongTasks: diceIntersecting.length,
    diceLongTaskList: diceIntersecting.slice(0, 6).map((entry) => ({ start: Math.round(entry.start), dur: Math.round(entry.dur) })),
    diceWindows: diceWindows.map((w) => ({ start: Math.round(w.start), end: Math.round(w.end) })),
  };
  result.cueCost = {
    count: effects.costs.length,
    maxMs: Number(Math.max(0, ...effects.costs.map((entry) => entry.ms)).toFixed(2)),
    p95Ms: Number(pct(effects.costs.map((entry) => entry.ms), 95).toFixed(2)),
    byKind: kinds.map((kind) => {
      const list = effects.costs.filter((entry) => entry.kind === kind).map((entry) => entry.ms);
      return { kind, count: list.length, maxMs: Number(Math.max(0, ...list).toFixed(2)) };
    }),
  };
  result.leftover = leftover;
  result.cueCost.note = 'synchronous construction; 4x CPU throttle + software rasterizer';
} finally {
  await context.close();
  await browser.close();
}
result = { ...result, at: new Date().toISOString() };
await writeFile(path.join(OUT, `${LABEL}.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));