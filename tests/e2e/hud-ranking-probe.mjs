// Phone HUD probe (report 174e): the four rank tickets must never be covered by
// the errand ticket, the realm ticket, the errand cut-in, or achievement tickets.
//
// Drives the real game in Chromium through the dev-only `__fableGame` seam:
//  - boots a real local game (4 players) and waits until the intro fx are done,
//  - puts the public state into each real condition (errand short/long, realm,
//    CPU turn, own move selection, long year/destination),
//  - plays the real errand cut-in / errand-done / banner handlers,
//  - samples elementFromPoint on a grid over all four `.rank-row` cards and
//    reports every pixel that another element covers.
//
//   node tests/e2e/hud-ranking-probe.mjs --label=before
//   node tests/e2e/hud-ranking-probe.mjs --label=after
//   node tests/e2e/hud-ranking-probe.mjs --label=after --size=380x675
//
// Screenshots + report.json land in .tmp/hud-ranking/<label>/.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5193/';
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'after';
const OUT = path.join(ROOT, '.tmp/hud-ranking', LABEL);
const SIZE_ARG = args.get('size') ?? null;
const ALL_SIZES = [
  { width: 360, height: 640, name: '360x640' },
  { width: 375, height: 667, name: '375x667' },
  { width: 380, height: 675, name: '380x675' },
  { width: 390, height: 844, name: '390x844' },
  { width: 360, height: 780, name: '360x780' },
  { width: 844, height: 390, name: '844x390' },
];
const SIZES = SIZE_ARG ? ALL_SIZES.filter((s) => s.name === SIZE_ARG) : ALL_SIZES;
if (SIZES.length === 0) throw new Error(`unknown --size=${SIZE_ARG}`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* page reloading / not ready */
    }
    await sleep(150);
  }
  throw new Error(`timeout: ${label}`);
}

async function boot(page) {
  await page.goto(new URL('?speed=8', DEV_URL).toString(), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(() => page.locator('.title-menu-btn').first().isVisible().catch(() => false), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(() => page.locator('.setup-screen').first().isVisible().catch(() => false), 'setup', 30_000);
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click({ force: true });
  await waitFor(() => page.locator('.game-screen').first().isVisible().catch(() => false), 'game');
  await waitFor(() => page.evaluate(() => !!globalThis.__fableGame?.state && !!globalThis.__fableGame?.map), 'seam', 90_000);
  // Let the opening fx (destination roulette / errand cut-in) finish; otherwise a late
  // cut-in or an event stage would make the first measurements unstable.
  await waitFor(() => page.evaluate(() => !globalThis.__fableGame.fxPlayer?.busy), 'intro fx', 90_000);
  await sleep(500);
}

/** Freeze session adoption and clear every transient layer once. */
async function freeze(page) {
  await page.evaluate(() => {
    const g = globalThis.__fableGame;
    g.onMessage = () => {};
    g.applyState = () => {};
    if (g.fxPlayer) g.fxPlayer.enqueue = () => {};
    g.fxBusy = false;
    g.actionPending = false;
    g.app.modal.closeAll();
    g.eventPanel.hide();
    g.hideGameBanner();
    g.turnBanner.hidden = true;
    g.handoff.hidden = true;
    g.handoffBackdrop.hidden = true;
    g.yearEnd?.close();
    g.shop?.close();
    g.citySheet?.close();
    g.msgWindow.clear();
    g.app.toasts.el.replaceChildren();
    g.errandCutin?.close();
    g.errandCutin = null;
    g.pendingErrandCutin = null;
    for (const el of document.querySelectorAll('.errand-cutin')) el.remove();
    window.__hudBaseYears = g.state.config.years;
    window.__hudHellGate =
      (g.map.realmNodes.get('hell') ?? []).find((node) => String(node.cityId || '').endsWith('-gate'))?.id ?? null;
    // Real-history probe helpers: mutate the public state, then render the real HUD.
    window.__hudReset = (opts = {}) => {
      const state = g.state;
      g.errandCutin?.close();
      g.errandCutin = null;
      g.pendingErrandCutin = null;
      for (const el of document.querySelectorAll('.errand-cutin')) el.remove();
      g.app.toasts.el.replaceChildren();
      g.msgWindow.clear();
      g.hideGameBanner();
      g.eventPanel.hide();
      g.turnBanner.hidden = true;
      state.current = opts.current ?? 0;
      state.phase = { t: 'turn_start' };
      state.year = opts.year ?? 1;
      state.month = opts.month ?? 4;
      state.config.years = opts.years ?? window.__hudBaseYears;
      state.finalYear = null;
      state.destination = opts.destination ?? 'yuzhno-sakhalinsk';
      state.errand = null;
      state.players.forEach((player) => {
        player.nodeId = 'c:sydney';
      });
      if (opts.realmGate) state.players[state.current].nodeId = opts.realmGate;
      g.viewRealm = opts.realmGate ? 'hell' : 'world';
      g.manualView = false;
      g.fxBusy = false;
      g.actionPending = false;
      g.renderHud();
    };
    window.__hudSetErrand = (cityId, bonus) => {
      const g2 = globalThis.__fableGame;
      g2.state.errand = { cityId, bonus, requester: 'alice', title: 'アリスの頼み：白ウサギを追って', drawnRound: g2.state.round };
      g2.renderHud();
    };
    window.__hudPlay = (fx) => {
      const g2 = globalThis.__fableGame;
      const control = {
        speed: 0.05,
        accel: 1,
        skipped: false,
        compact: null,
        backlog: 0,
        update: [],
        // Keep the beat (and its ticket) on screen until the probe closes it.
        wait: () => new Promise(() => {}),
        bound: () => new Promise(() => {}),
        waitManual: () => new Promise(() => {}),
        setManualWait: () => {},
        onSkip: () => () => {},
      };
      Promise.resolve(g2.handleFx(fx, g2.state, control)).catch(() => {});
    };
  });
  await sleep(300);
}

const STATES = [
  { name: 'none', setup: (p) => p.evalReset({}) },
  {
    name: 'errand-short',
    setup: (p) =>
      p.evalReset({}).then(() => p.evalErrand(p.cities.shortCity.id, 20)),
  },
  {
    name: 'errand-long',
    setup: (p) => p.evalReset({}).then(() => p.evalErrand(p.cities.longCity.id, 12345)),
  },
  {
    name: 'realm',
    setup: (p) =>
      p.evalReset({ realmGate: p.hellGate }).then(() => p.evalErrand(p.cities.shortCity.id, 20)),
  },
  {
    name: 'realm-long',
    setup: (p) =>
      p.evalReset({ realmGate: p.hellGate }).then(() => p.evalErrand(p.cities.longCity.id, 12345)),
  },
  {
    name: 'other-turn',
    setup: (p) => p.evalReset({ current: 1 }).then(() => p.evalErrand(p.cities.longCity.id, 12345)),
  },
  {
    name: 'choose-dest',
    setup: (p) =>
      p.evalReset({}).then(() => p.evalChooseDest()).then(() => p.evalErrand(p.cities.longCity.id, 12345)),
  },
  {
    name: 'long-text',
    setup: (p) =>
      p.evalReset({ year: 10, month: 12, years: 12, destination: p.cities.longCity.id }).then(() =>
        p.evalErrand(p.cities.longCity.id, 12345),
      ),
  },
  {
    name: 'offer',
    setup: (p) =>
      p.evalReset({}).then(() =>
        p.evalPlay({
          t: 'errand',
          cityId: p.cities.longCity.id,
          bonus: 12345,
          requester: p.requester,
          title: 'アリスの頼み：白ウサギを追って',
        }),
      ),
  },
  {
    name: 'offer-errand',
    setup: (p) =>
      p.evalReset({}).then(() => p.evalErrand(p.cities.shortCity.id, 20)).then(() =>
        p.evalPlay({
          t: 'errand',
          cityId: p.cities.longCity.id,
          bonus: 12345,
          requester: p.requester,
          title: 'アリスの頼み：白ウサギを追って',
        }),
      ),
  },
  {
    name: 'achievement',
    setup: (p) =>
      p.evalReset({}).then(() => p.evalErrand(p.cities.shortCity.id, 20)).then(() =>
        p.evalPlay({ t: 'errand_done', playerId: 0, cityId: p.cities.longCity.id, bonus: 12345 }),
      ),
  },
  {
    name: 'banner',
    setup: (p) =>
      p.evalReset({}).then(() =>
        p.evalPlay({ t: 'errand', cityId: p.cities.longCity.id, bonus: 12345, requester: null, title: 'アリスの頼み' }),
      ),
  },
];

async function collect(page) {
  return page.evaluate(() => {
    const rectOf = (el) => {
      if (!el) return null;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden') return null;
      const b = el.getBoundingClientRect();
      if (b.width < 1 || b.height < 1) return null;
      return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom, right: b.right };
    };
    const label = (el) => {
      if (!el) return 'null';
      const own = el.className && typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
      const chain = [];
      let node = el;
      for (let i = 0; i < 4 && node; i += 1) {
        const c = node.className && typeof node.className === 'string' ? node.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        chain.push(`${node.tagName.toLowerCase()}${c ? '.' + c : ''}`);
        node = node.parentElement;
      }
      return chain.join(' < ');
    };
    const rows = [...document.querySelectorAll('.rank-row')];
    const rowData = rows.map((row, index) => {
      const r = row.getBoundingClientRect();
      const points = [];
      for (let x = Math.ceil(r.left + 1); x < r.right - 1; x += 3) {
        for (let y = Math.ceil(r.top + 1); y < r.bottom - 1; y += 3) points.push([x, y]);
      }
      let covered = 0;
      const seen = new Map();
      for (const [x, y] of points) {
        const el = document.elementFromPoint(x, y);
        if (el && (el === row || row.contains(el))) continue;
        covered += 1;
        const name = label(el);
        seen.set(name, (seen.get(name) ?? 0) + 1);
      }
      const probes = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + 1, r.top + 1],
        [r.right - 1, r.top + 1],
        [r.left + 1, r.bottom - 1],
        [r.right - 1, r.bottom - 1],
        [r.left + r.width / 2, r.top + 1],
        [r.left + r.width / 2, r.bottom - 1],
        [r.left + 1, r.top + r.height / 2],
        [r.right - 1, r.top + r.height / 2],
      ];
      const hits = probes.map(([x, y]) => {
        const el = document.elementFromPoint(x, y);
        return { inside: !!(el && (el === row || row.contains(el))), el: label(el) };
      });
      return {
        index,
        rect: { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom },
        samples: points.length,
        covered,
        coveragePct: points.length ? (covered / points.length) * 100 : 100,
        blockers: [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([el, n]) => ({ el, n })),
        cornerHits: hits,
        centerOk: hits[0].inside,
      };
    });
    // Only opaque tickets count as visual cover: the cut-in root is a full-screen
    // pointer-transparent layer, and the chip/toast hosts are empty flex containers.
    const overlays = {};
    const addOverlay = (name, el) => {
      const r = rectOf(el);
      if (r) overlays[name] = r;
    };
    addOverlay('.game-topbar', document.querySelector('.game-topbar'));
    addOverlay('.errand-cutin-card', document.querySelector('.errand-cutin-card'));
    addOverlay('.game-banner', document.querySelector('.game-banner'));
    addOverlay('.msgwin', document.querySelector('.msgwin'));
    addOverlay('.event-panel', document.querySelector('.event-panel'));
    addOverlay('.money-panel', document.querySelector('.money-panel'));
    addOverlay('.game-bottom-bar', document.querySelector('.game-bottom-bar'));
    document.querySelectorAll('.game-chips .chip').forEach((el) => {
      if (el.hidden || getComputedStyle(el).display === 'none') return;
      addOverlay(`chip:${el.className.replace('chip ', '').trim().split(/\s+/)[0]}`, el);
    });
    document.querySelectorAll('.toast').forEach((el) => addOverlay('.toast', el));
    const header = rectOf(document.querySelector('.game-topbar'));
    const ranking = rectOf(document.querySelector('.ranking-panel'));
    const chips = {};
    for (const [name, sel] of [
      ['year', '.game-year-chip'],
      ['dest', '.dest-chip'],
      ['status', '.status-chip'],
      ['errand', '.errand-chip'],
      ['realm', '.realm-chip'],
      ['finalYear', '.chip-final-year'],
    ]) {
      const el = document.querySelector(sel);
      if (el && !el.hidden) chips[name] = rectOf(el);
    }
    return {
      viewport: { w: innerWidth, h: innerHeight },
      header,
      ranking,
      chips,
      rowCount: rows.length,
      rows: rowData,
      overlays,
    };
  });
}

/** Largest vertical overlap (px) between any overlay rectangle and any rank row. */
function overlapSummary(data) {
  const out = [];
  for (const [name, rect] of Object.entries(data.overlays)) {
    let maxY = 0;
    let maxArea = 0;
    for (const row of data.rows) {
      const r = row.rect;
      const w = Math.max(0, Math.min(rect.right, r.x + r.w) - Math.max(rect.x, r.x));
      const h = Math.max(0, Math.min(rect.bottom, r.bottom) - Math.max(rect.y, r.y));
      if (w > 0 && h > 0) {
        maxY = Math.max(maxY, h);
        maxArea = Math.max(maxArea, w * h);
      }
    }
    if (maxY >= 0.5) out.push({ el: name, overlapPx: Math.round(maxY), areaPx: Math.round(maxArea) });
  }
  return out;
}

async function runSize(browser, size, report) {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (err) => console.log('[hud-ranking] pageerror', size.name, err.message));
  await boot(page);
  await freeze(page);
  const cities = await page.evaluate(async () => {
    const data = await import('/src/data/index.ts');
    const list = data.GAME_DATA.cities
      .filter((city) => city.realm === undefined)
      .map((city) => ({ id: city.id, name: city.nameJa, len: [...city.nameJa].length }))
      .sort((a, b) => a.len - b.len);
    return { shortCity: list[0], longCity: list[list.length - 1], all: list };
  });
  const requester = await page.evaluate(() => globalThis.__fableGame.state.players[1]?.characterId ?? 'alice');
  const hellGate = await page.evaluate(() => window.__hudHellGate);
  const p = {
    cities,
    requester,
    hellGate,
    evalReset: (opts) => page.evaluate((o) => window.__hudReset(o), opts),
    evalErrand: (cityId, bonus) => page.evaluate(([c, b]) => window.__hudSetErrand(c, b), [cityId, bonus]),
    evalChooseDest: () =>
      page.evaluate(() => {
        const g = globalThis.__fableGame;
        const nodeId = g.state.players[0].nodeId;
        const edges = g.map.graphEdges.filter((edge) => edge.a === nodeId || edge.b === nodeId);
        g.state.phase = {
          t: 'choose_dest',
          roll: 6,
          dice: 1,
          options: edges.slice(0, 8).map((edge) => {
            const to = edge.a === nodeId ? edge.b : edge.a;
            return { nodeId: to, path: [nodeId, to] };
          }),
        };
        g.fxBusy = false;
        g.actionPending = false;
        g.renderHud();
      }),
    evalPlay: (fx) => page.evaluate((f) => window.__hudPlay(f), fx),
  };
  report.sizes[size.name] = { viewport: size, states: {} };
  for (const state of STATES) {
    await state.setup(p);
    // 420ms rank FLIP + 240ms cut-in entrance; measure the settled HUD, not mid-slide.
    await sleep(state.name === 'offer' || state.name === 'achievement' || state.name === 'banner' ? 800 : 700);
    const data = await collect(page);
    data.overlaps = overlapSummary(data);
    data.pass =
      data.rowCount === 4 &&
      data.rows.every((row) => row.covered === 0 && row.centerOk && row.cornerHits.every((hit) => hit.inside)) &&
      data.overlaps.length === 0;
    report.sizes[size.name].states[state.name] = data;
    const shotName = `${size.name}-${state.name}.png`;
    const shotPath = path.join(OUT, shotName);
    // Keep every state at 380x675, plus the five headline cases on all sizes.
    const alwaysShot = ['errand-long', 'realm-long', 'offer', 'offer-errand', 'achievement'].includes(state.name);
    if (size.name === '380x675' || alwaysShot) await page.screenshot({ path: shotPath });
    const coveredRows = data.rows.filter((row) => row.covered > 0);
    console.log(
      '[hud-ranking]',
      size.name.padEnd(8),
      state.name.padEnd(12),
      data.pass ? 'PASS' : 'FAIL',
      `rows=${data.rowCount}`,
      coveredRows.length ? `covered=${coveredRows.map((r) => `${r.covered}/${r.samples}`).join(',')}` : '',
      data.overlaps.length ? `overlap=${data.overlaps.map((o) => `${o.el}:${o.overlapPx}px`).join(',')}` : '',
    );
    // Clear the transient layer before the next state.
    await page.evaluate(() => {
      const g = globalThis.__fableGame;
      g.errandCutin?.close();
      g.errandCutin = null;
      g.pendingErrandCutin = null;
      for (const el of document.querySelectorAll('.errand-cutin')) el.remove();
      g.app.toasts.el.replaceChildren();
      g.msgWindow.clear();
      g.hideGameBanner();
    });
    await sleep(250);
  }
  await context.close();
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const report = { label: LABEL, url: DEV_URL, ranAt: new Date().toISOString(), sizes: {} };
try {
  for (const size of SIZES) await runSize(browser, size, report);
} finally {
  await browser.close();
}
await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
const failures = Object.entries(report.sizes).flatMap(([size, data]) =>
  Object.entries(data.states)
    .filter(([, state]) => !state.pass)
    .map(([name]) => `${size}/${name}`),
);
console.log(`[hud-ranking] wrote ${path.relative(ROOT, path.join(OUT, 'report.json'))}`);
console.log(`[hud-ranking] ${failures.length === 0 ? 'ALL STATES CLEAR' : `FAIL: ${failures.join(', ')}`}`);
process.exitCode = failures.length === 0 ? 0 : 1;
