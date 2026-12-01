// Report 172f F4 follow-up: what the boot warmer actually downloads and when.
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock \
//     node tests/e2e/usability-fix-preload-probe.mjs --mode=dev --tag=after
//   ... --mode=dev --tag=save-data --save-data=1
//   ... --mode=dist --tag=fast3g --throttle=fast3g --save-data=1
//   ... --mode=dist --tag=sw --sw=1
//
// `--mode=dev` serves the working tree (dynamic import allowed); `--mode=dist` serves the
// existing `dist/` through `vite preview` (run `npm run build` first). Each run uses a fresh
// browser context (empty HTTP cache) at 390x844 touch.
//
// Records: idle-tier request count and encoded bytes by asset group, max simultaneous event-art
// requests, 404s, time from navigation to the playable board / first roll, and the time for an
// event <img> to become ready (the same URL the event panel uses). With --sw=1 the service
// worker is allowed (navigator.webdriver suppressed) and the art cache is measured.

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
const MODE = args.get('mode') ?? 'dev';
const TAG = (args.get('tag') ?? 'run').replace(/[^A-Za-z0-9_-]/g, '') || 'run';
const PORT = Number(args.get('port') ?? (MODE === 'dist' ? 5193 : 5192));
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/usability-fix-preload', TAG);
const SAVE_DATA = args.get('save-data') === '1';
const THROTTLE = args.get('throttle') === 'fast3g';
const SW = args.get('sw') === '1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer() {
  const viteArgs = MODE === 'dist' ? ['preview'] : [];
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', ...viteArgs, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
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

async function waitFor(page, fn, timeout = 180_000, interval = 150) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await sleep(interval);
  }
  return null;
}

async function startGame(page) {
  await page.locator('.title-menu-btn').first().click({ timeout: 60_000 });
  await page.locator('.setup-screen').waitFor({ timeout: 120_000 });
  await page.locator('.seg-btn', { hasText: /^3年$/ }).click();
  await sleep(300);
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.locator('.map-canvas').waitFor({ timeout: 300_000 });
  const mapReadyMs = await page.evaluate(() => performance.now());
  // 開幕メッセージを送って「サイコロをふる」が押せる状態にする。
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const msg = page.locator('.msgwin');
    if (await msg.isVisible().catch(() => false)) {
      await msg.click({ timeout: 3000 }).catch(() => undefined);
      await sleep(450);
      continue;
    }
    const primary = page.locator('.dice-primary');
    if ((await primary.isVisible().catch(() => false)) && (await primary.isEnabled().catch(() => false))) {
      const firstRollMs = await page.evaluate(() => performance.now());
      return { mapReadyMs, firstRollMs };
    }
    await sleep(300);
  }
  return { mapReadyMs, firstRollMs: null };
}

/**
 * Network meter over CDP: performance.getEntriesByType() is capped at 250 entries, and the dev
 * bundle alone fills that before the idle art starts, so resource timing cannot count it.
 */
function createMeter(cdp) {
  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (event) => {
    requests.set(event.requestId, { url: event.request.url, start: event.timestamp });
  });
  cdp.on('Network.responseReceived', (event) => {
    const entry = requests.get(event.requestId);
    if (entry) entry.status = event.response.status;
  });
  cdp.on('Network.loadingFinished', (event) => {
    const entry = requests.get(event.requestId);
    if (entry) { entry.end = event.timestamp; entry.bytes = event.encodedDataLength; }
  });
  cdp.on('Network.loadingFailed', (event) => {
    const entry = requests.get(event.requestId);
    if (entry) { entry.end = event.timestamp; entry.failed = true; }
  });

  // The pre-fix build requested event/realm/npc paths without the `assets/` segment; group
  // those too so a before/after run reports the same families.
  const groupOf = (url) => {
    const pathname = new URL(url).pathname;
    if (/(^|\/)assets\/events\//.test(pathname) || /^\/events\//.test(pathname)) return 'events';
    if (/\/assets\/chars\/[^/]+_(joy|sad)\.webp$/.test(pathname)) return 'idleChars';
    if (/(^|\/)assets\/realms\//.test(pathname) || /^\/realms\//.test(pathname)) return 'realms';
    if (/(^|\/)assets\/landmarks\//.test(pathname)) return 'landmarks';
    if (/(^|\/)assets\/stamps\//.test(pathname)) return 'stamps';
    if (/(^|\/)assets\/vehicles\//.test(pathname)) return 'vehicles';
    if (/(^|\/)assets\/npcs\//.test(pathname) || /^\/npcs\//.test(pathname)) return 'npcs';
    if (/\/assets\/tiles\/cities\//.test(pathname)) return 'cityTiles';
    return 'other';
  };

  return {
    snapshot() {
      const seen = new Set();
      const groups = {};
      const events = [];
      for (const entry of requests.values()) {
        const pathname = new URL(entry.url).pathname;
        const asset = entry.url.includes('/assets/') || /^\/(events|realms|npcs)\//.test(pathname);
        if (!asset || seen.has(entry.url)) continue;
        seen.add(entry.url);
        const key = groupOf(entry.url);
        groups[key] ??= { count: 0, bytes: 0 };
        groups[key].count += 1;
        groups[key].bytes += entry.bytes || 0;
        if (key === 'events' && entry.end !== undefined) events.push([entry.start, entry.end]);
      }
      events.sort((a, b) => a[0] - b[0]);
      let active = 0;
      let maxConcurrent = 0;
      const points = events.flatMap(([start, end]) => [[start, 1], [end, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (const [, delta] of points) {
        active += delta;
        maxConcurrent = Math.max(maxConcurrent, active);
      }
      return {
        unique: seen.size,
        groups,
        eventCount: groups.events?.count ?? 0,
        eventMaxConcurrent: maxConcurrent,
      };
    },
    lookup(url) {
      for (const entry of requests.values()) {
        if (entry.url === url) return { status: entry.status, bytes: entry.bytes ?? null, failed: !!entry.failed };
      }
      return null;
    },
  };
}

async function waitIdleSettled(meter, maxMs = 90_000) {
  const start = Date.now();
  let lastEvents = -1;
  let lastIdle = -1;
  let eventStable = 0;
  let idleStable = 0;
  while (Date.now() - start < maxMs) {
    const snap = meter.snapshot();
    const g = snap.groups;
    const idleCount = (g.idleChars?.count ?? 0) + (g.realms?.count ?? 0) + (g.npcs?.count ?? 0)
      + (g.landmarks?.count ?? 0) + (g.stamps?.count ?? 0) + (g.vehicles?.count ?? 0) + (g.cityTiles?.count ?? 0);
    if (snap.eventCount !== lastEvents) { lastEvents = snap.eventCount; eventStable = Date.now(); }
    if (idleCount !== lastIdle) { lastIdle = idleCount; idleStable = Date.now(); }
    // 通常回線: イベント絵が流れ始め、3 秒増えなくなったら完了。
    if (snap.eventCount > 0 && Date.now() - eventStable > 3000) return snap;
    // 節約/3G: イベント絵は 0 のまま。他の idle 素材が 4 秒増えなくなったら完了。
    if (snap.eventCount === 0 && idleCount > 0 && Date.now() - idleStable > 4000) return snap;
    await sleep(500);
  }
  return meter.snapshot();
}

/** Loads one event picture exactly the way the stage does and times `load`. */
async function eventArtReady(page, file) {
  return page.evaluate(async (name) => {
    const script = document.querySelector('script[type="module"][src]');
    const version = /-([A-Za-z0-9_-]{8})\.m?js(?:\?|$)/.exec(script?.src ?? '')?.[1] ?? 'dev';
    const url = new URL(`assets/events/${name}`, document.baseURI);
    url.searchParams.set('v', version);
    const started = performance.now();
    const img = new Image();
    img.decoding = 'async';
    const loaded = new Promise((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
    });
    img.src = url.href;
    document.body.append(img);
    const ok = await loaded;
    const ms = performance.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 200));
    const entry = performance.getEntriesByName(url.href).at(-1);
    img.remove();
    return { ok, ms: Math.round(ms), transferSize: entry?.transferSize ?? null, encodedBodySize: entry?.encodedBodySize ?? null, url: url.href };
  }, file);
}

async function swCaches(page) {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const art = names.find((name) => name.startsWith('fable-art-'));
    if (!art) return { names, art: null };
    const cache = await caches.open(art);
    const requests = await cache.keys();
    let bytes = 0;
    let events = 0;
    for (const request of requests) {
      const response = await cache.match(request);
      if (!response) continue;
      bytes += (await response.clone().blob()).size;
      if (/\/assets\/events\//.test(new URL(request.url).pathname)) events += 1;
    }
    return { names, art, entries: requests.length, events, bytes };
  });
}

await mkdir(OUT, { recursive: true });
const server = await startServer();
let source = null;
if (MODE === 'dev') {
  const text = await (await fetch(`${BASE}src/ui/assetPreload.ts`)).text();
  source = { buggyStrip: /replace\(\/\^assets/.test(text), gating: /constrainedNetwork/.test(text) };
}
const browser = await chromium.launch({
  headless: true,
  args: ['--mute-audio', '--disable-dev-shm-usage', ...(SW ? ['--disable-blink-features=AutomationControlled'] : [])],
});
const report = { tag: TAG, mode: MODE, saveData: SAVE_DATA, throttle: THROTTLE, sw: SW, source };
try {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP' });
  if (SAVE_DATA) {
    await ctx.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'connection', {
        configurable: true,
        get: () => ({ saveData: true, effectiveType: '3g' }),
      });
    });
  }
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const meter = createMeter(cdp);
  const http = [];
  page.on('response', (res) => { if (res.status() >= 400) http.push(`${res.status()} ${res.url().replace(BASE, '')}`); });
  if (THROTTLE) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
  }
  const navStart = Date.now();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  const timing = await startGame(page);
  const settled = await waitIdleSettled(meter);
  const eventArt = await eventArtReady(page, 'ai.webp');
  const eventArtNet = meter.lookup(eventArt.url);
  let sw = null;
  if (SW) {
    await sleep(3000); // let the worker's cache.put() calls finish
    sw = await swCaches(page);
    sw.webdriver = await page.evaluate(() => navigator.webdriver);
    sw.controller = await page.evaluate(() => !!navigator.serviceWorker?.controller);
  }
  report.result = {
    wallMs: Date.now() - navStart,
    mapReadyMs: Math.round(timing.mapReadyMs ?? -1),
    firstRollMs: timing.firstRollMs === null ? null : Math.round(timing.firstRollMs),
    idle: settled,
    eventArt: { ...eventArt, net: eventArtNet },
    sw,
    http4xx: [...new Set(http)],
  };
  await page.screenshot({ path: path.join(OUT, 'final.png') });
  await ctx.close();
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
