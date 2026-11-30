// Image-latency and main-thread-cost profiler for a built tree.
//
//   node tests/e2e/perf-images.mjs --dir=.tmp/perf/base/dist --label=before --cache=cold --throttle=1
//   node tests/e2e/perf-images.mjs --dir=.tmp/perf/base/dist --label=before --cache=warm --throttle=4
//
// Serves `--dir` on 127.0.0.1, opens it at 1568x762, and records:
//   * title/boot timings and the first-load request/byte counts by asset kind,
//   * the character picker open time (click -> the card grid replaces its placeholder),
//   * forced event-stage opens: per event, wall time from `eventPanel.show()` to the art
//     decoded and painted, plus the resource-timing entry for that image,
//   * frame intervals, long tasks / long animation frames, layout+style-recalc time and
//     long-task attribution in each scenario: idle HUD, dice+move, event stage, city sheet,
//     move-log scroll, char picker,
//   * JS heap after 10 human turns.
//
// `--cache=cold` uses a fresh browser profile and automation defaults, which keep the page from
// registering its service worker (`navigator.webdriver`) — that is the first visit.
// `--cache=warm` uses a persistent profile, one warm visit, then reloads so the worker controls
// the page and both the worker and HTTP caches hold the art.
// `--throttle=4` applies a CDP 4x CPU slowdown for the whole run.
//
// Output: .tmp/perf-images/<label>-<cache>-<throttle>x.json

import { createReadStream, existsSync, statSync } from 'node:fs';
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const DIR = path.resolve(ROOT, args.get('dir') ?? 'dist');
const LABEL = args.get('label') ?? 'run';
const CACHE_MODE = args.get('cache') ?? 'cold';
const THROTTLE = Number(args.get('throttle') ?? 1);
const PORT = Number(args.get('port') ?? 5297 + Math.abs(hashCode(LABEL + CACHE_MODE + THROTTLE)) % 60);
const OUT_DIR = path.join(ROOT, '.tmp/perf-images');
const PROFILE = path.join(ROOT, `.tmp/perf-images/profile-${LABEL}-${CACHE_MODE}-${THROTTLE}x`);
const VIEWPORT = { width: 1568, height: 762, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
const EVENT_ARG = (args.get('events') ?? '8').trim();
const EVENT_COUNT = Number.isFinite(Number(EVENT_ARG)) ? Number(EVENT_ARG) : 8;
const EVENT_SAMPLE = Number.isFinite(Number(EVENT_ARG)) ? [] : EVENT_ARG.split(',').map((v) => v.trim()).filter(Boolean);
const SKIP_PLAY = args.get('noplay') === '1';
const BREAKDOWN = args.get('breakdown') === '1';
/** Diagnostic: drop the map's ambient animation to see what it costs (not shipped). */
const REDUCED = args.get('reduced') === '1';
const NET = args.get('net') ?? 'none';
const NET_PROFILES = {
  none: null,
  // 10 Mbps down / 40 ms RTT: an ordinary PC on home broadband, not a phone on 3G.
  broadband: { downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8, latency: 40 },
  slow4g: { downloadThroughput: (4 * 1024 * 1024) / 8, uploadThroughput: (1 * 1024 * 1024) / 8, latency: 80 },
};
const PROGRESS_LOG = path.join(OUT_DIR, `progress-${LABEL}-${CACHE_MODE}-${THROTTLE}x.log`);

const MIME = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
}));

function hashCode(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return hash;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function logLine(text) {
  console.log(text);
  await appendFile(PROGRESS_LOG, `${new Date().toISOString()} ${text}\n`).catch(() => undefined);
}
const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

function startServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
      let filePath = path.join(DIR, decodeURIComponent(url.pathname));
      if (!filePath.startsWith(DIR)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      if (existsSync(filePath) && statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
      if (!existsSync(filePath)) {
        res.writeHead(404, { 'cache-control': 'no-store' }).end('not found');
        return;
      }
      const stat = statSync(filePath);
      const type = MIME.get(path.extname(filePath)) ?? 'application/octet-stream';
      const modified = req.headers['if-modified-since'];
      if (modified && Date.parse(modified) >= Math.floor(stat.mtimeMs / 1000) * 1000) {
        res.writeHead(304, { 'cache-control': 'public, max-age=300', 'last-modified': stat.mtime.toUTCString() }).end();
        return;
      }
      res.writeHead(200, {
        'content-type': type,
        'content-length': stat.size,
        'last-modified': stat.mtime.toUTCString(),
        // Files are content-addressed by Vite except index.html/sw.js/manifests; a short
        // freshness window is what a static host would give them.
        'cache-control': /index\.html|sw\.js|manifest\.json/.test(filePath) ? 'no-cache' : 'public, max-age=300',
      });
      createReadStream(filePath).pipe(res);
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------- page instrumentation

const INIT_SCRIPT = () => {
  const perf = {
    longtasks: [],
    loaf: [],
    frames: [],
    rafOn: false,
  };
  globalThis.__perf = perf;
  const pushLong = (entries) => {
    for (const entry of entries) {
      perf.longtasks.push({
        start: entry.startTime,
        dur: entry.duration,
        name: entry.name,
        attribution: entry.attribution?.map((a) => ({
          name: a.name,
          entryType: a.entryType,
          container: a.containerType ?? a.containerName ?? '',
        })) ?? [],
      });
    }
  };
  try {
    new PerformanceObserver((list) => pushLong(list.getEntries())).observe({ type: 'longtask', buffered: true });
  } catch {
    /* unsupported */
  }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        perf.loaf.push({
          start: entry.startTime,
          dur: entry.duration,
          blocking: entry.blockingDuration,
          renderStart: entry.renderStart,
          styleLayoutStart: entry.styleAndLayoutStart,
          renderStartRel: entry.renderStart,
          scripts: entry.scripts.map((s) => ({
            url: s.sourceURL,
            fn: s.sourceFunctionName,
            invoker: s.invoker,
            dur: s.duration,
            forced: s.forcedStyleAndLayoutDuration,
          })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {
    /* unsupported */
  }
  let lastFrame = 0;
  let frameGen = 0;
  const tick = (time, gen) => {
    if (!perf.rafOn || gen !== frameGen) return;
    if (lastFrame > 0 && time > lastFrame) perf.frames.push(time - lastFrame);
    lastFrame = time;
    requestAnimationFrame((next) => tick(next, gen));
  };
  globalThis.__startFrames = () => {
    frameGen += 1;
    perf.frames = [];
    lastFrame = 0;
    perf.rafOn = true;
    const gen = frameGen;
    requestAnimationFrame((time) => tick(time, gen));
  };
  try {
    performance.setResourceTimingBufferSize(6000);
  } catch {
    /* ignore */
  }

  // Real-path event-stage timing. `activeEventId` appears in the host state when the event is
  // drawn (before the movement fx), the stage becomes visible when the panel gains `is-open`,
  // and the art is on screen when the hero drops `is-loading`. All three are observable from
  // the document, so the numbers hold for the shipped bundle (no debug seam needed).
  perf.eventStages = [];
  let lastEventId = null;
  let pending = null;
  const scanEvent = () => {
    const game = globalThis.__fableGame;
    const active = game?.state?.activeEventId ?? null;
    const now = performance.now();
    if (active && active !== lastEventId) {
      lastEventId = active;
      pending = { id: active, eventAt: now, stageAt: null, artAt: null, swapped: 0 };
      perf.eventStages.push(pending);
    } else if (!active) {
      lastEventId = null;
    }
    const panel = document.querySelector('.event-panel.is-open');
    if (!pending || !panel) return;
    if (pending.stageAt === null) pending.stageAt = now;
    const hero = panel.querySelector('.event-hero');
    const img = panel.querySelector('.event-image');
    if (!hero || !img) return;
    if (hero.classList.contains('is-loading')) {
      if (pending.artAt !== null) {
        // The stage rebuilt for a second event on the same open panel.
        pending.swapped += 1;
        pending.artAt = null;
        pending.stageAt = now;
      }
      return;
    }
    if (pending.artAt === null) {
      if (img.complete && img.naturalWidth > 0) pending.artAt = now;
      else if (img.hidden) pending.artAt = now; // art-less event: nothing to wait for
    }
  };
  const eventPump = () => {
    scanEvent();
    requestAnimationFrame(eventPump);
  };
  requestAnimationFrame(eventPump);
  globalThis.__stopFrames = () => {
    perf.rafOn = false;
    return perf.frames.slice(1);
  };
  globalThis.__setBudget = () => {};
};

async function collect(page, startTimes, kind) {
  return page.evaluate(({ since, kind }) => {
    const perf = globalThis.__perf;
    const longtasks = perf.longtasks.filter((entry) => entry.start >= since);
    const loaf = perf.loaf.filter((entry) => entry.start >= since);
    const frames = globalThis.__stopFrames();
    const sorted = [...frames].sort((a, b) => a - b);
    const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
    return {
      kind,
      frames: frames.length,
      frameP50: pct(0.5),
      frameP95: pct(0.95),
      frameMax: sorted[sorted.length - 1] ?? 0,
      longtasks: longtasks.length,
      longtaskMs: longtasks.reduce((sum, entry) => sum + entry.dur, 0),
      longtaskList: longtasks.map((entry) => ({
        dur: Math.round(entry.dur),
        name: entry.name,
        attribution: entry.attribution.map((a) => `${a.name}/${a.container}`).join(','),
      })),
      loaf: loaf.length,
      loafBlockingMs: loaf.reduce((sum, entry) => sum + entry.blocking, 0),
      loafList: loaf.slice(-8).map((entry) => ({
        dur: Math.round(entry.dur),
        blocking: Math.round(entry.blocking),
        // `styleAndLayoutStart` is an offset from the frame's start, so the phase length is
        // duration - that offset (not a subtraction of two absolute clocks).
        styleMs: Math.round(Math.max(0, entry.dur - entry.styleLayoutStart)),
        scriptMs: Math.round(entry.scripts.reduce((sum, script) => sum + script.dur, 0)),
        scriptNames: entry.scripts.slice(0, 3).map((s) => `${s.fn || s.invoker || s.url}:${Math.round(s.dur)}`),
      })),
      loafStyleMs: loaf.reduce((sum, entry) => sum + Math.max(0, entry.dur - entry.styleLayoutStart), 0),
      loafScriptMs: loaf.reduce((sum, entry) => sum + entry.scripts.reduce((inner, script) => inner + script.dur, 0), 0),
    };
  }, { since: startTimes, kind });
}

async function perfMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

function deltaMetrics(a, b) {
  const keys = ['LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration', 'LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'Nodes', 'Documents'];
  const out = {};
  for (const key of keys) out[key] = (b[key] ?? 0) - (a[key] ?? 0);
  return out;
}

async function heapUsed(cdp, { collect = false } = {}) {
  try {
    // Without a collection the number is whatever the incremental GC has not freed yet, which
    // swings by tens of MB between two turns. Collect first so before/after compare like with like.
    if (collect) await cdp.send('HeapProfiler.collectGarbage').catch(() => undefined);
    const usage = await cdp.send('Runtime.getHeapUsage');
    return usage.usedSize;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------- scenario helpers

async function visible(page, selector) {
  return page.locator(selector).first().isVisible().catch(() => false);
}

async function waitFor(page, fn, { timeout = 60_000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* keep waiting */
    }
    await sleep(interval);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function startLocalGame(page, url) {
  const target = new URL(url);
  target.searchParams.set('speed', '8');
  await page.goto(target.toString(), { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => visible(page, '.title-menu-btn'), { label: 'title' });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), { timeout: 20_000, label: 'setup' });
}

/** One driver tick through the engine's real action endpoint. */
async function stepHuman(page) {
  return page.evaluate(() => {
    const game = globalThis.__fableGame;
    const s = game?.state;
    if (!game || !s) return { waiting: true };
    if (s.phase.t === 'game_over') return { done: true };
    if (game.fxBusy || game.fxPlayer?.busy) {
      // A headless page has no audio device, so a voice-gated fx can wait forever. A player
      // taps to skip at this point; do the same after ~1 s so the turn can finish.
      globalThis.__perf.waitingPolls = (globalThis.__perf.waitingPolls ?? 0) + 1;
      if (globalThis.__perf.waitingPolls > 8) {
        globalThis.__perf.waitingPolls = 0;
        game.fxPlayer?.skip?.();
        return { acted: true, phase: s.phase.t, skipped: true };
      }
      return { waiting: true, playing: true };
    }
    globalThis.__perf.waitingPolls = 0;
    const player = s.players[s.current];
    if (!player || player.isCpu) return { waiting: true, cpu: true };
    const owner = s.owner ?? {};
    const ownedByMe = Object.keys(owner).find((id) => owner[id] === s.current);
    let action = null;
    switch (s.phase.t) {
      case 'turn_start':
        action = { t: 'roll' };
        break;
      case 'choose_dest':
        action = s.phase.options?.[0] ? { t: 'move', nodeId: s.phase.options[0].nodeId } : null;
        break;
      case 'buy':
        action = { t: 'end_buy' };
        break;
      case 'event':
        action = { t: 'choose', index: 0 };
        break;
      case 'card_target':
        action = s.phase.options?.[0] ? { t: 'card_target', target: s.phase.options[0] } : { t: 'cancel' };
        break;
      case 'skill_target':
        action = s.phase.options?.[0] ? { t: 'skill_target', target: s.phase.options[0] } : { t: 'cancel' };
        break;
      case 'discard':
        action = player.cards?.[0] ? { t: 'discard', cardId: player.cards[0] } : null;
        break;
      case 'sell':
        action = ownedByMe ? { t: 'sell', propertyId: ownedByMe } : null;
        break;
      case 'shop':
        action = { t: 'end_shop' };
        break;
      case 'year_end':
        action = { t: 'ack' };
        break;
      default:
        action = null;
    }
    if (!action) return { waiting: true, stuck: s.phase.t };
    game.sendAction(action);
    return { acted: true, phase: s.phase.t, year: s.year };
  });
}

const SCENARIO_WINDOWS = { idle: 4000, dice: 5000, sheet: 2000, scroll: 2000, picker: 2000 };

// ---------------------------------------------------------------- main

const sessions = [];
const result = {
  label: LABEL,
  dir: DIR,
  cache: CACHE_MODE,
  throttle: THROTTLE,
  viewport: VIEWPORT,
  errors: [],
  scenarios: {},
  events: [],
  picker: null,
  boot: null,
  heap: null,
  play: null,
};

async function mapDraws(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.map-canvas');
    const view = canvas && canvas.__fableMapView;
    return view?.frameTimes ? view.frameTimes.length : -1;
  });
}

async function runScenario(page, cdp, name, windowMs, action) {
  const start = await page.evaluate(() => performance.now());
  await page.evaluate(() => globalThis.__startFrames?.());
  const m0 = await perfMetrics(cdp);
  const draws0 = await mapDraws(page);
  await action();
  await sleep(windowMs);
  const m1 = await perfMetrics(cdp);
  const draws1 = await mapDraws(page);
  const collected = await collect(page, start, name);
  const scenario = { ...collected, ...deltaMetrics(m0, m1), mapDraws: draws0 >= 0 ? draws1 - draws0 : null, windowMs, start };
  result.scenarios[name] = { ...(result.scenarios[name] ?? {}), ...scenario };
  console.log(`[perf] ${name}: frames=${scenario.frames} p50=${round(scenario.frameP50)} p95=${round(scenario.frameP95)} long=${scenario.longtasks} (${Math.round(scenario.longtaskMs)}ms) layout=${round(scenario.LayoutDuration * 1000)}ms style=${round(scenario.RecalcStyleDuration * 1000)}ms script=${round(scenario.ScriptDuration * 1000)}ms`);
  return scenario;
}

async function main() {
  if (!existsSync(path.join(DIR, 'index.html'))) throw new Error(`no built index.html in ${DIR}`);
  await mkdir(OUT_DIR, { recursive: true });
  const server = await startServer();
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`[perf] serving ${DIR} at ${url} cache=${CACHE_MODE} throttle=${THROTTLE}`);

  if (CACHE_MODE === 'warm') await rm(PROFILE, { recursive: true, force: true });
  else await rm(PROFILE, { recursive: true, force: true });
  await mkdir(PROFILE, { recursive: true });

  // A persistent profile is needed for the warm run (the worker must outlive the page); the
  // cold run keeps Playwright's automation defaults so `navigator.webdriver` keeps the worker
  // off, which is exactly what a first visit that installs it would look like for the page.
  const context = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    viewport: VIEWPORT,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    args: ['--mute-audio', ...(CACHE_MODE === 'warm' ? ['--disable-blink-features=AutomationControlled'] : [])],
    ...(CACHE_MODE === 'warm' ? { ignoreDefaultArgs: ['--enable-automation'] } : {}),
  });
  sessions.push(context);
  const page = context.pages()[0] ?? (await context.newPage());
  page.on('pageerror', (error) => result.errors.push(String(error.message).slice(0, 300)));
  page.on('console', (message) => {
    if (message.type() === 'error') result.errors.push(`console: ${message.text().slice(0, 200)}`);
  });

  await page.addInitScript(INIT_SCRIPT);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Runtime.enable').catch(() => undefined);
  if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  const netProfile = NET_PROFILES[NET] ?? null;
  if (netProfile) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...netProfile });
    result.net = NET;
  }

  // ---- warm-up visit (warm mode only): install the worker and fill the art cache.
  const warmUpStarted = Date.now();
  await startLocalGame(page, url);
  if (CACHE_MODE === 'warm') {
    // Start a game so the picker/map/idle tiers run and the worker's art cache fills, then
    // reload: the measured visit is the second one.
    await page.locator('.setup-start, .setup-mobile-start').first().click();
    await waitFor(page, () => visible(page, '.game-screen'), { timeout: 60_000, label: 'warmup game' });
    await sleep(14_000);
    const warm = await page.evaluate(() => ({
      controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      art: performance.getEntriesByType('resource').filter((e) => e.name.includes('/assets/events/')).length,
    }));
    result.warmup = { ...warm, ms: Date.now() - warmUpStarted };
    console.log(`[perf] warmup: controller=${warm.controller} eventRequests=${warm.art}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(page, () => visible(page, '.title-menu-btn'), { label: 'title after reload' });
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    const cacheStat = await page.evaluate(async () => {
      const names = await caches.keys();
      const art = names.find((name) => name.startsWith('fable-art-'));
      if (!art) return { names, entries: 0 };
      const cache = await caches.open(art);
      const keys = await cache.keys();
      return { names, entries: keys.length, events: keys.filter((key) => key.url.includes('/assets/events/')).length };
    });
    result.warmCache = { controlled, ...cacheStat };
    console.log(`[perf] warm cache: controlled=${controlled} entries=${cacheStat.entries} events=${cacheStat.events ?? 0}`);
  }

  // ---- cold visit boot metrics.
  if (CACHE_MODE === 'cold') {
    const boot = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const blank = performance.getEntriesByType('paint');
      return {
        domContentLoaded: nav?.domContentLoadedEventEnd ?? 0,
        loadEnd: nav?.loadEventEnd ?? 0,
        firstPaint: blank.find((e) => e.name === 'first-paint')?.startTime ?? 0,
        firstContentfulPaint: blank.find((e) => e.name === 'first-contentful-paint')?.startTime ?? 0,
      };
    });
    const resources = await page.evaluate(() => {
      const entries = performance.getEntriesByType('resource');
      const byKind = {};
      for (const entry of entries) {
        const kind = /\/assets\/events\//.test(entry.name)
          ? 'events'
          : /\/assets\/chars\//.test(entry.name)
            ? 'chars'
            : /\/assets\/tiles\//.test(entry.name)
              ? 'tiles'
              : /\/assets\/map\//.test(entry.name)
                ? 'map'
                : /\.js(\?|$)/.test(entry.name)
                  ? 'js'
                  : /\.css(\?|$)/.test(entry.name)
                    ? 'css'
                    : /\.woff2?(\?|$)/.test(entry.name)
                      ? 'font'
                      : 'other';
        byKind[kind] ??= { count: 0, transfer: 0 };
        byKind[kind].count += 1;
        byKind[kind].transfer += entry.transferSize;
      }
      return { total: entries.length, byKind };
    });
    result.boot = { ...boot, resources };
    console.log(`[perf] boot dcl=${Math.round(boot.domContentLoaded)} fcp=${Math.round(boot.firstContentfulPaint)} resources=${resources.total}`, JSON.stringify(resources.byKind));
  } else {
    result.boot = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const blank = performance.getEntriesByType('paint');
      return {
        domContentLoaded: nav?.domContentLoadedEventEnd ?? 0,
        loadEnd: nav?.loadEventEnd ?? 0,
        firstPaint: blank.find((e) => e.name === 'first-paint')?.startTime ?? 0,
        firstContentfulPaint: blank.find((e) => e.name === 'first-contentful-paint')?.startTime ?? 0,
      };
    });
  }

  // ---- char picker: time to open, and time until every portrait visible in the grid is painted.
  if (!(await visible(page, '.setup-screen'))) {
    await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
    await waitFor(page, () => visible(page, '.setup-screen'), { timeout: 20_000, label: 'setup' });
  }
  await page.evaluate(() => globalThis.__startFrames?.());
  const pickerSince = await page.evaluate(() => performance.now());
  const pickerM0 = await perfMetrics(cdp);
  const picker = await page.evaluate(async () => {
    const t0 = performance.now();
    const target = document.querySelector('.setup-screen .seat-char') ?? [...document.querySelectorAll('.setup-screen button')]
      .find((button) => /キャラクターを選ぶ/.test(button.getAttribute('aria-label') ?? ''));
    if (!target) return { error: 'no picker button' };
    target.click();
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    let openAt = null;
    let paintedAt = null;
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline) {
      const modal = document.querySelector('.char-picker-modal .char-picker');
      if (modal && openAt === null) openAt = performance.now();
      if (openAt !== null) {
        const host = document.querySelector('.char-results');
        const cards = [...document.querySelectorAll('.char-picker .char-card')];
        if (cards.length > 20 && host) {
          const box = host.getBoundingClientRect();
          const visibleCards = cards.filter((card) => {
            const rect = card.getBoundingClientRect();
            return rect.bottom > box.top + 4 && rect.top < box.bottom - 4;
          });
          const painted = visibleCards.filter((card) => {
            const img = card.querySelector('.char-card-art img');
            return img && img.complete && img.naturalWidth > 0;
          });
          if (visibleCards.length > 0 && painted.length === visibleCards.length) {
            paintedAt = performance.now();
            return {
              openMs: openAt - t0,
              paintedMs: paintedAt - t0,
              cards: cards.length,
              visible: visibleCards.length,
              painted: painted.length,
              allCardsPainted: [...document.querySelectorAll('.char-picker .char-card-art img')]
                .filter((img) => img.complete && img.naturalWidth > 0).length,
            };
          }
        }
      }
      await frame();
    }
    return { openMs: openAt === null ? null : openAt - t0, paintedMs: null, error: 'timeout' };
  }).catch((error) => ({ error: String(error).slice(0, 200) }));
  await sleep(SCENARIO_WINDOWS.picker);
  const pickerM1 = await perfMetrics(cdp);
  const pickerFrames = await collect(page, pickerSince, 'picker');
  const pickerShot = await page.evaluate(() => ({
    cards: document.querySelectorAll('.char-picker .char-card').length,
    imgs: document.querySelectorAll('.char-picker .char-card-art img').length,
    decoded: [...document.querySelectorAll('.char-picker .char-card-art img')].filter((img) => img.complete && img.naturalWidth > 0).length,
  }));
  result.picker = { ...picker, ...pickerShot, ...pickerFrames, ...deltaMetrics(pickerM0, pickerM1), windowMs: SCENARIO_WINDOWS.picker };
  console.log(`[perf] picker: open=${picker.openMs === null ? '-' : Math.round(picker.openMs)}ms painted=${picker.paintedMs === null ? '-' : Math.round(picker.paintedMs)}ms visible=${picker.visible ?? '-'} cards=${pickerShot.cards} layout=${round(result.picker.LayoutDuration * 1000)}ms`);
  await page.keyboard.press('Escape');
  await sleep(300);

  // ---- start the game.
  await page.locator('.setup-start, .setup-mobile-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { timeout: 90_000, label: 'game screen' });
  await page.waitForFunction(() => Boolean(globalThis.__fableGame?.state), null, { timeout: 60_000 });
  await sleep(2500); // first board frame + initial host updates

  // ---- the load storm: the first board frame, the picker/map tail and the idle warm-up all
  // land in this window on a cold visit. It is its own scenario so the steady-state idle below
  // is not measured through it.
  await runScenario(page, cdp, 'load', 6000, async () => {});

  // Let the background warm-up finish before the steady-state measurements: an idle HUD with
  // 150 images still streaming in is the load storm again, not the idle cost.
  const assetCount = () => page.evaluate(() => performance.getEntriesByType('resource').filter((entry) => entry.name.includes('/assets/')).length);
  let lastCount = await assetCount();
  let quietSince = Date.now();
  const quietDeadline = Date.now() + 30_000;
  while (Date.now() < quietDeadline) {
    await sleep(400);
    const count = await assetCount();
    if (count !== lastCount) {
      lastCount = count;
      quietSince = Date.now();
    } else if (Date.now() - quietSince > 1600) {
      break;
    }
  }
  result.quietAfterMs = Date.now() - quietSince;
  result.assetRequests = lastCount;
  await logLine(`[perf] quiet after ${lastCount} asset requests`);

  let diceClicked = false;
  let scrollFound = false;
  let sheetOpened = false;

  if (REDUCED) await page.evaluate(() => globalThis.__fableGame?.map?.setReducedMotion?.(true));

  // ---- idle HUD.
  await runScenario(page, cdp, 'idle', SCENARIO_WINDOWS.idle, async () => {});

  // ---- map draw breakdown: which sub-draws own the per-frame cost.
  if (BREAKDOWN) {
    const parts = await page.evaluate(async () => {
      const view = document.querySelector('.map-canvas')?.__fableMapView;
      if (!view) return null;
      const totals = new Map();
      const counts = new Map();
      const wrap = (obj, name, label) => {
        const fn = obj?.[name];
        if (typeof fn !== 'function') return;
        totals.set(label, 0);
        counts.set(label, 0);
        obj[name] = function patched(...args) {
          const t0 = performance.now();
          try {
            return fn.apply(this, args);
          } finally {
            totals.set(label, totals.get(label) + (performance.now() - t0));
            counts.set(label, counts.get(label) + 1);
          }
        };
      };
      const proto = Object.getPrototypeOf(view);
      for (const name of [
        'drawCities', 'drawSquareShortLabels', 'drawMoveUi', 'drawTokens', 'drawSelectedPathOverlay',
        'drawOptionMarkers', 'drawCelebrations', 'drawProjectiles', 'drawWarpOverlay', 'drawFloatTexts',
        'drawBubbles', 'drawBadge', 'drawMiniMap', 'drawCompass', 'drawMapArtLabels', 'drawSeasonParticles',
        'drawCityPedestals', 'drawWorldWarpTiles', 'computeLayouts', 'drawMoveSpotlight', 'drawWarpPreview',
        'drawRealmAmbient',
      ]) wrap(proto, name, name);
      wrap(view.ocean, 'draw', 'ocean');
      wrap(view.landLayer, 'draw', 'landLayer');
      wrap(view.landLayer, 'drawSeasonFade', 'landSeasonFade');
      wrap(view.ambient, 'draw', 'ambient');
      wrap(view.seaDecor, 'draw', 'seaDecor');
      const start = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const windowMs = performance.now() - start;
      const rows = [...totals.entries()]
        .map(([label, ms]) => ({ label, ms, count: counts.get(label) }))
        .filter((row) => row.count > 0)
        .sort((a, b) => b.ms - a.ms);
      return { windowMs, rows };
    });
    result.breakdown = parts;
    if (parts) {
      await logLine(`[perf] map draw breakdown over ${Math.round(parts.windowMs)}ms:`);
      for (const row of parts.rows) await logLine(`   ${row.label}: ${row.ms.toFixed(1)}ms over ${row.count} calls (${(row.ms / row.count).toFixed(2)}ms/call)`);
    }
  }

  // ---- event stage held open: its full-screen scrim sits over the board, so whatever the
  // canvas does behind it is what the compositor has to pay for.
  await runScenario(page, cdp, 'eventOpen', 4000, async () => {
    await page.evaluate(() => {
      const game = globalThis.__fableGame;
      const event = (globalThis.__fableGameData?.events ?? []).find((candidate) => candidate.image);
      if (event) game.eventPanel.show(event, game.state, 'あなた');
    });
  });
  await page.evaluate(() => globalThis.__fableGame?.eventPanel?.hide?.());

  // ---- dice + movement: press the real roll button, then let the move play.
  await runScenario(page, cdp, 'dice', SCENARIO_WINDOWS.dice, async () => {
    const rolled = await page.evaluate(() => {
      const phase = globalThis.__fableGame?.state?.phase?.t;
      if (phase !== 'turn_start') return false;
      const buttons = [...document.querySelectorAll('.game-screen button')];
      const roll = buttons.find((button) => /サイコロ|ふる|振る|ロール/.test(button.textContent ?? '') && !button.disabled);
      if (!roll) return false;
      roll.click();
      return true;
    });
    diceClicked = rolled;
  });

  // ---- move panel: the destination chooser is the only long scrolling surface in play.
  await runScenario(page, cdp, 'scroll', SCENARIO_WINDOWS.scroll, async () => {
    scrollFound = await page.evaluate(async () => {
      const scroller = document.querySelector('.move-options');
      if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 4) return false;
      const end = performance.now() + 1500;
      while (performance.now() < end) {
        scroller.scrollTop = (scroller.scrollTop + 60) % Math.max(1, scroller.scrollHeight);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return true;
    });
  });

  // ---- city sheet (purchase sheet).
  await runScenario(page, cdp, 'sheet', SCENARIO_WINDOWS.sheet, async () => {
    sheetOpened = await page.evaluate(() => {
      const game = globalThis.__fableGame;
      const state = game?.state;
      if (!state) return false;
      const owned = Object.keys(state.owner ?? {});
      const cityId = owned[0] ?? game.map?.cityEntries?.[0]?.city?.id ?? state.players[state.current]?.nodeId;
      if (!cityId) return false;
      game.openReadOnlyCitySheet?.(cityId);
      return Boolean(game.citySheet);
    });
  });
  await page.evaluate(() => globalThis.__fableGame?.citySheet?.close?.());
  result.scenarios.dice.clicked = diceClicked;
  result.scenarios.scroll.scrollerFound = scrollFound;
  result.scenarios.sheet.opened = sheetOpened;

  // ---- 10 human turns: heap growth, frame pacing and long tasks during real play.
  if (!SKIP_PLAY) {
    const playStart = await page.evaluate(() => performance.now());
    await page.evaluate(() => globalThis.__startFrames?.());
    const heapStart = await heapUsed(cdp, { collect: true });
    const playM0 = await perfMetrics(cdp);
    let rolls = 0;
    let last = null;
    const deadline = Date.now() + 150_000;
    while (Date.now() < deadline && rolls < 10) {
      const tick = await stepHuman(page).catch((error) => ({ waiting: true, error: String(error).slice(0, 160) }));
      last = tick;
      if (tick.done) break;
      if (tick.acted && tick.phase === 'turn_start') {
        rolls += 1;
        const heapNow = await heapUsed(cdp);
        const nodesNow = await perfMetrics(cdp);
        await logLine(`[perf] roll ${rolls} (year ${tick.year ?? '?'}) heap=${(heapNow / 1e6).toFixed(1)}MB nodes=${nodesNow.Nodes}`);
      }
      if (tick.error) await logLine(`[perf] play tick error: ${JSON.stringify(tick).slice(0, 200)}`);
      await sleep(tick.acted ? 200 : 120);
    }
    await sleep(1200);
    // Stop the frame recorder before the forced GC, so the collection does not land inside the
    // measured window as a fake long task.
    const playFrames = await collect(page, playStart, 'play');
    const playM1 = await perfMetrics(cdp);
    const heapEnd = await heapUsed(cdp, { collect: true });
    const stats = await page.evaluate(() => {
      const game = globalThis.__fableGame;
      const s = game?.state;
      return {
        year: s?.year,
        month: s?.month,
        turn: s?.turn,
        phase: s?.phase?.t,
        speaker: s?.message?.speaker ?? null,
        fxBusy: Boolean(game?.fxBusy),
      };
    });
    result.play = { rolls, heapStart, heapEnd, heapGrowth: heapEnd - heapStart, last, stats, windowMs: performance.now() - playStart, ...deltaMetrics(playM0, playM1), ...playFrames };
    await logLine(`[perf] play end: rolls=${rolls} state=${JSON.stringify(stats).slice(0, 160)} last=${JSON.stringify(last).slice(0, 160)}`);
    console.log(`[perf] play: rolls=${rolls} heap=${(heapStart / 1e6).toFixed(1)}->${(heapEnd / 1e6).toFixed(1)}MB p95=${round(playFrames.frameP95)} long=${playFrames.longtasks}`);
  }

  // ---- real-path event stages observed while the game ran (idle, dice, play).
  result.eventStages = await page.evaluate(() =>
    (globalThis.__perf?.eventStages ?? [])
      .filter((entry) => entry.stageAt !== null && entry.artAt !== null)
      .map((entry) => ({
        id: entry.id,
        eventToStage: Math.round(entry.stageAt - entry.eventAt),
        stageToArt: Math.round(entry.artAt - entry.stageAt),
        eventToArt: Math.round(entry.artAt - entry.eventAt),
      })),
  );

  // ---- event art through the production path. The host names the event when the dice stop;
  // the stage only opens after the movement cutscene. Simulate that lead with the real fields
  // (`fxBusy`, `applyState`, `updateAutoDialogs`) so both builds run identical code, and measure
  // event start -> stage -> art painted.
  {
    const events = await page.evaluate(({ ids, count }) => {
      const all = globalThis.__fableGameData?.events ?? [];
      const withArt = all.filter((event) => event.image);
      if (ids.length) return withArt.filter((event) => ids.includes(event.id)).map((event) => event.id);
      const picks = [];
      for (let i = 0; i < count; i += 1) picks.push(withArt[Math.floor((i * withArt.length) / count)]?.id);
      return picks.filter(Boolean);
    }, { ids: EVENT_SAMPLE, count: EVENT_COUNT });
    for (const id of events) {
      const measurement = await page.evaluate(async ({ eventId, leadMs }) => {
        const game = globalThis.__fableGame;
        const panel = game?.eventPanel;
        const original = game?.state;
        const event = (globalThis.__fableGameData?.events ?? []).find((candidate) => candidate.id === eventId);
        if (!game || !panel || !original || !event?.image) return { id: eventId, error: 'missing seam' };
        const clone = structuredClone(original);
        clone.activeEventId = eventId;
        // The host draws an event inside the event phase. Without it `updateAutoDialogs` would
        // take a phase-specific branch (buy/shop/...) and return before the stage opens.
        clone.phase = { t: 'event' };
        const seq = 1_000_000 + Math.floor(Math.random() * 1000);
        const t0 = performance.now();
        // A movement cutscene is playing: the state names the event, the stage must wait.
        game.fxBusy = true;
        game.applyState(clone, null, seq);
        await new Promise((resolve) => setTimeout(resolve, leadMs));
        game.fxBusy = false;
        const stageAt = performance.now();
        game.updateAutoDialogs();
        const panelOpened = panel.isOpen;
        const img = panel.el.querySelector('img.event-image');
        let artAt = null;
        const deadline = performance.now() + 30_000;
        while (performance.now() < deadline) {
          const hero = panel.el.querySelector('.event-hero');
          if (img && panel.isOpen && hero && !hero.classList.contains('is-loading')) {
            if ((img.complete && img.naturalWidth > 0) || img.hidden) {
              artAt = performance.now();
              break;
            }
          }
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        const url = img?.currentSrc || img?.src || '';
        const stem = url.split('/').pop()?.split('?')[0] ?? '';
        const entries = performance
          .getEntriesByType('resource')
          .filter((entry) => entry.name.split('/').pop()?.split('?')[0] === stem);
        const last = entries[entries.length - 1];
        const out = {
          id: eventId,
          panelOpened,
          artless: Boolean(img?.hidden),
          eventToStage: Math.round(stageAt - t0),
          stageToArt: artAt === null ? null : Math.round(artAt - stageAt),
          eventToArt: artAt === null ? null : Math.round(artAt - t0),
          transfer: last?.transferSize ?? -1,
          resourceMs: last ? Math.round(last.responseEnd - last.startTime) : -1,
          fromCache: last ? last.transferSize === 0 : null,
        };
        panel.hide();
        game.applyState(original, null, seq + 1);
        return out;
      }, { eventId: id, leadMs: 1200 }).catch((error) => ({ id, error: String(error).slice(0, 200) }));
      result.events.push(measurement);
      await sleep(400);
    }
    console.log('[perf] events:', result.events.map((e) => `${e.id}:stage=${e.stageToArt ?? '-'}ms/start=${e.eventToArt ?? '-'}ms${e.fromCache ? '(cache)' : ''}${e.error ? `(${e.error})` : ''}`).join(' '));
  }

  const finalHeap = await heapUsed(cdp, { collect: true });
  result.finalHeap = finalHeap;

  // Close cleanly so the persistent profile is flushed (warm run's caches live on disk).
  await context.close();
  await new Promise((resolve) => server.close(resolve));

  await mkdir(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, `${LABEL}-${CACHE_MODE}-${THROTTLE}x.json`);
  await writeFile(outPath, JSON.stringify(result, null, 2));
  console.log(`[perf] wrote ${outPath}`);
}

main().catch(async (error) => {
  console.error('[perf] failed:', error);
  for (const session of sessions) await session.close().catch(() => undefined);
  process.exit(1);
});