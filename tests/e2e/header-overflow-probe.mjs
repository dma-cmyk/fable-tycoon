// Header money-overflow probe.
//
// Reproduces 「資産が増えてくるとヘッダーが切れる」 by staging late-game money into the *live*
// game state (cash, net worth, errand reward) and into the longest names, then measuring every
// money element of the game HUD on every target viewport.
//
// A money element fails when its text is truncated (scrollWidth > clientWidth, or clipped by an
// ancestor), when it is pushed out of its container, when it overlaps a neighbour, or when it
// wraps and grows the row.
//
// Usage:
//   node tests/e2e/header-overflow-probe.mjs [--port=5291] [--tag=latest] [--views=...]
//        [--values=...] [--shots=1] [--keep]
//
// Artifacts: .tmp/e2e/report111/<tag>/*.png and report.json

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const PORT = Number(args.get('port') ?? 5291);
const BASE = `http://127.0.0.1:${PORT}`;
const TAG = args.get('tag') ?? 'latest';
const SHOTS = args.get('shots') !== '0';
/** 'auto' uses the compact formatter when the module exports it; 'full' forces the old one. */
const INCOME_FORMAT = args.get('income-format') ?? 'auto';
/** Force the online turn timer visible: it is the worst case for the plate width. */
const FORCE_TIMER = args.get('timer') !== '0';
/** Repaint every money slot with the pre-fix (full precision) strings, for the "before" shots. */
const LEGACY_STRINGS = args.get('legacy-strings') === '1';
/** Also open the player roster overlay (it shares the same formatter). */
const CHECK_OVERLAYS = args.get('overlays') !== '0';
/** Longest-name city from src/data/cities.json (ペトロパブロフスク・カムチャツキー, 17 chars). */
const CITY = args.get('city') ?? '';
const OUT = path.join(ROOT, '.tmp/e2e/report111', TAG);
await mkdir(OUT, { recursive: true });

/** 億円 amounts. The engine's money unit is 億. */
const VALUES = (args.get('values') ?? '0,999,1234,12345,123456,-1234')
  .split(',')
  .map((v) => Number(v));
const VIEWS = (
  args.get('views') ??
  '360x748@2,375x667@2,390x844@2,844x390@2,1280x720@1,1920x1080@1'
)
  .split(',')
  .map((spec) => {
    const [size, dpr] = spec.split('@');
    const [width, height] = size.split('x').map(Number);
    return { name: `${width}x${height}`, width, height, dpr: Number(dpr ?? 1) };
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 60000, interval = 150, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(`timeout waiting for ${label}${last ? ` (${last.message})` : ''}`);
}

async function startDevServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    output += String(chunk);
  });
  await waitFor(
    async () => {
      if (child.exitCode !== null) throw new Error(`vite dev exited: ${output.slice(-400)}`);
      try {
        return (await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok;
      } catch {
        return false;
      }
    },
    { timeout: 90_000, label: 'vite dev server' },
  );
  return child;
}

/** Start a solo game (1 human + 3 CPU) through the real title/setup UI. */
async function startSolo(page) {
  await page.goto(`${BASE}/?speed=8`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120000 });
  await waitFor(
    () => page.evaluate(() => (window.__fableGame?.state?.players.length ?? 0) >= 4),
    { timeout: 20_000, label: 'four players' },
  );
  await sleep(500);
}

/**
 * Stage money/names into the live state and repaint the HUD through the game's own
 * `updateHud()` path. Everything below runs in the page.
 */
const stage = ({ cash, longName, cityId }) => {
  const game = window.__fableGame;
  const state = game?.state;
  if (!state) return { ok: false, reason: 'no state' };
  return import('/src/data/index.ts').then(({ GAME_DATA }) => {
    // Longest names: mutate the shared character rows so CPU seats also go long.
    for (const player of state.players) {
      player.name = longName;
      const character = GAME_DATA.characters.find((c) => c.id === player.characterId);
      if (character) character.nameJa = longName;
    }
    // Money: cash only, no properties, so netWorth === cash.
    state.owner = {};
    for (const player of state.players) player.cash = cash;
    // Longest destination name (both the plate and the errand chip read these ids).
    if (cityId) {
      state.destination = cityId;
      if (state.errand) state.errand.cityId = cityId;
    }
    // Errand chip reward (only rendered while an errand exists). Rewards are always positive in
    // the engine, so the negative-cash case reuses its magnitude instead of staging a negative
    // reward (which would render the impossible "+▲1,234億").
    const reward = Math.abs(cash);
    if (state.errand) {
      state.errand.bonus = reward;
    } else if (state.destination) {
      const firstCharacter = GAME_DATA.characters[0]?.id ?? 'momotaro';
      state.errand = {
        cityId: state.destination,
        bonus: reward,
        requester: firstCharacter,
        title: '耐久テストの依頼',
        drawnRound: state.round,
      };
    }
    game.updateHud();
    return { ok: true, players: state.players.length };
  });
};

/**
 * Force the annual-income cell to the worst string the current formatter can emit for the
 * same magnitude (the engine cannot stage a 兆-scale income without thousands of properties).
 * Returns the formatter flavour that was used so the report can say so.
 */
const forceIncome = ({ cash, incomeFormat }) => {
  return import('/src/core/formatMoney.ts').then((fmt) => {
    const compact =
      incomeFormat === 'full'
        ? false
        : incomeFormat === 'compact'
          ? true
          : typeof fmt.formatOkuCompact === 'function';
    const render = compact
      ? (n) => `${n >= 0 ? '+' : ''}${fmt.formatOkuCompactShort(n)}`.replace('+▲', '▲')
      : (n) => `${n >= 0 ? '+' : ''}${fmt.formatOkuShort(n)}`.replace('+▲', '▲');
    const cells = document.querySelectorAll('.money-panel .money-value');
    const el = cells[1];
    if (!el) return { ok: false };
    el.textContent = render(cash);
    return { ok: true, flavour: compact ? 'compact' : 'full', text: el.textContent };
  });
};

const showTimer = () => {
  const timer = document.querySelector('.turn-timer');
  if (!timer) return false;
  timer.removeAttribute('hidden');
  Object.defineProperty(timer, 'hidden', { configurable: true, get: () => false, set: () => {} });
  const value = timer.querySelector('.timer-value');
  if (value) value.textContent = '23';
  return true;
};

/** Repaint the HUD money slots with the pre-compact formatter (report 94 behaviour). */
const paintLegacyStrings = ({ cash }) => {
  return import('/src/core/formatMoney.ts').then((fmt) => {
    const full = fmt.formatOku(cash);
    const signed = `${cash >= 0 ? '+' : ''}${fmt.formatOkuShort(cash)}`.replace('+▲', '▲');
    for (const el of document.querySelectorAll('.rank-row .rank-money')) el.textContent = full;
    const plate = document.querySelector('.player-plate-cash');
    if (plate) plate.textContent = full;
    const cells = document.querySelectorAll('.money-panel .money-value');
    if (cells[0]) cells[0].textContent = full;
    if (cells[1]) cells[1].textContent = signed;
    if (cells[2]) cells[2].textContent = full;
    for (const el of document.querySelectorAll('.game-topbar .errand-bonus')) el.textContent = signed;
    return { full, signed };
  });
};

/** Money cells of the roster overlay that shares the formatter. */
const measureOverlay = () => {
  const round = (n) => Math.round(n * 100) / 100;
  const rows = [];
  for (const el of document.querySelectorAll('.roster-stat strong')) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const line = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.4;
    rows.push({
      text: (el.textContent || '').trim(),
      fontSize: s.fontSize,
      w: round(r.width),
      h: round(r.height),
      scrollW: el.scrollWidth,
      clientW: el.clientWidth,
      truncated: el.scrollWidth > el.clientWidth + 0.5,
      wrapped: r.height > line * 1.6,
    });
  }
  return {
    open: rows.length > 0,
    rows,
    bad: rows.filter((r) => r.truncated || r.wrapped).map((r) => `${r.text} (${r.truncated ? 'truncated' : 'wrapped'})`),
  };
};

/** Measure every money/chip element that can be pushed by money. */
const measure = () => {
  const round = (n) => Math.round(n * 100) / 100;
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height), right: round(r.right), bottom: round(r.bottom) };
  };
  const nearestClip = (el) => {
    let node = el.parentElement;
    while (node && node !== document.body) {
      const s = getComputedStyle(node);
      if (s.overflow !== 'visible' || s.overflowX !== 'visible' || s.overflowY !== 'visible') return node;
      node = node.parentElement;
    }
    return null;
  };
  const MONEY = [
    '.player-plate-cash',
    '.rank-money',
    '.money-panel .money-value',
    '.errand-bonus',
  ];
  const CHIPS = [
    '.player-plate-name',
    '.player-plate-dest-name',
    '.player-plate-dest-steps',
    '.game-year-chip',
    '.game-turn-chip',
    '.errand-chip',
    '.errand-name',
    '.errand-steps',
    '.dest-chip',
    '.dest-distance',
    '.rank-badge',
    '.rank-avatar',
    '.portrait-rank',
    '.money-label',
    '.money-name',
  ];
  const LANDMARKS = '.game-topbar, .money-panel, .ranking-panel, .portrait-area';
  const CONTAINER = {
    '.player-plate-cash': '.player-plate',
    '.rank-money': '.rank-row',
    '.money-panel .money-value': '.money-cell',
    '.errand-bonus': '.errand-chip',
  };
  const SPILL_TARGETS = '.turn-timer, .top-actions .icon-btn, .game-chips > .chip, .ranking-caption';

  const collect = (selectors, kind) => {
    const out = [];
    const seen = new Set();
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!visible(el)) {
          out.push({ sel, kind, visible: false });
          continue;
        }
        const s = getComputedStyle(el);
        const line = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.4;
        // Exact one-line height: re-measure the same element with white-space: nowrap. This
        // survives ruby annotations, chip padding and min-height, which the line-height
        // heuristic misreads. Synchronous, so the page cannot repaint in between.
        const prevWhiteSpace = el.style.whiteSpace;
        el.style.whiteSpace = 'nowrap';
        const oneLineH = el.getBoundingClientRect().height;
        if (prevWhiteSpace) el.style.whiteSpace = prevWhiteSpace;
        else el.style.removeProperty('white-space');
        const clip = nearestClip(el);
        const clipBox = clip
          ? (() => {
              const cs = getComputedStyle(clip);
              const r = clip.getBoundingClientRect();
              return {
                right: r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth),
                bottom: r.bottom - parseFloat(cs.paddingBottom) - parseFloat(cs.borderBottomWidth),
                left: r.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth),
                cls: String(clip.className).split(' ')[0] || clip.tagName,
              };
            })()
          : null;
        const b = box(el);
        const inTopbar = !!el.closest('.game-topbar');
        const containerSel = CONTAINER[sel];
        const container = containerSel ? el.closest(containerSel) : null;
        const containerBox = container ? container.getBoundingClientRect() : null;
        out.push({
          sel,
          kind,
          visible: true,
          inTopbar,
          container: container ? String(container.className).split(' ')[0] : null,
          escaped: containerBox
            ? round(Math.max(0, b.right - containerBox.right, containerBox.left - b.x))
            : 0,
          text: (el.textContent || '').trim(),
          fontSize: s.fontSize,
          box: b,
          clientW: el.clientWidth,
          scrollW: el.scrollWidth,
          truncated: el.scrollWidth > el.clientWidth + 0.5,
          overflowStyle: `${s.overflow}/${s.textOverflow}`,
          wrap: s.whiteSpace,
          lines: Math.round(b.h / line),
          oneLineH: round(oneLineH),
          wrapped: b.h > oneLineH + 1,
          clippedBy: clipBox && (b.right > clipBox.right + 0.5 || b.left < clipBox.left - 0.5 || b.bottom > clipBox.bottom + 0.5)
            ? clipBox.cls
            : null,
        });
      }
    }
    return out;
  };

  const money = collect(MONEY, 'money');
  const chips = collect(CHIPS, 'chip');

  // Overlaps: every visible money element against its own siblings and against other money.
  const overlaps = [];
  const visibleMoney = money.filter((m) => m.visible);
  for (const m of visibleMoney) {
    const el = [...document.querySelectorAll(m.sel)].find((c) => (c.textContent || '').trim() === m.text && visible(c));
    if (!el) continue;
    const parent = el.parentElement;
    if (parent) {
      for (const sib of parent.children) {
        if (sib === el || !visible(sib) || sib.contains(el) || el.contains(sib)) continue;
        const cs = getComputedStyle(sib);
        if (cs.position === 'absolute' && cs.pointerEvents === 'none') continue;
        const a = el.getBoundingClientRect();
        const b = sib.getBoundingClientRect();
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 0.5 && oy > 0.5) {
          overlaps.push({ who: m.sel, text: m.text, with: String(sib.className).split(' ')[0] || sib.tagName, ox: round(ox), oy: round(oy) });
        }
      }
    }
  }
  for (const m of visibleMoney) {
    if (m.escaped > 0.5) continue; // already reported as escaped
    const el = [...document.querySelectorAll(m.sel)].find((c) => (c.textContent || '').trim() === m.text && visible(c));
    if (!el) continue;
    for (const target of document.querySelectorAll(SPILL_TARGETS)) {
      if (!visible(target) || target.contains(el) || el.contains(target)) continue;
      const a = el.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 0.5 && oy > 0.5) {
        overlaps.push({ who: m.sel, text: m.text, with: String(target.className).split(' ')[0] || target.tagName, ox: round(ox), oy: round(oy), kind: 'spill' });
      }
    }
  }
  for (let i = 0; i < visibleMoney.length; i += 1) {
    for (let j = i + 1; j < visibleMoney.length; j += 1) {
      const a = visibleMoney[i].box;
      const b = visibleMoney[j].box;
      const ox = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      if (ox > 0.5 && oy > 0.5) overlaps.push({ who: visibleMoney[i].sel, with: visibleMoney[j].sel, ox: round(ox), oy: round(oy) });
    }
  }

  // Header zones must stay inside the viewport and must not overlap each other.
  const zones = [...document.querySelectorAll(LANDMARKS)]
    .filter((el) => visible(el) && el.getBoundingClientRect().top < window.innerHeight * 0.6)
    .map((el) => ({ cls: String(el.className).split(' ')[0] || el.tagName, ...box(el) }));
  const zoneOverlaps = [];
  for (let i = 0; i < zones.length; i += 1) {
    for (let j = i + 1; j < zones.length; j += 1) {
      const a = zones[i];
      const b = zones[j];
      // The ranking panel / portrait sit inside the topbar: containment is not an overlap.
      const [outer, inner] = a.right - a.x >= b.right - b.x ? [a, b] : [b, a];
      const nested = inner.x >= outer.x - 0.5 && inner.right <= outer.right + 0.5 && inner.y >= outer.y - 0.5 && inner.bottom <= outer.bottom + 0.5;
      if (nested) continue;
      const ox = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      if (ox > 0.5 && oy > 0.5) zoneOverlaps.push(`${a.cls}x${b.cls}`);
    }
  }

  const LABEL_SELECTORS = [
    { sel: '.game-year-chip', allow: 0 },
    { sel: '.status-chip', allow: 0 },
    { sel: '.dest-chip .dest-name', allow: 7 },
    { sel: '.dest-distance', allow: 0 },
    { sel: '.errand-chip .errand-name', allow: 4 },
    { sel: '.errand-bonus', allow: 0 },
    { sel: '.game-turn-chip', allow: 0 },
  ];
  const labels = [];
  for (const spec of LABEL_SELECTORS) {
    for (const el of document.querySelectorAll(spec.sel)) {
      if (!visible(el)) continue;
      const s = getComputedStyle(el);
      const fontSize = parseFloat(s.fontSize) || 12;
      const text = (el.textContent || '').trim();
      labels.push({
        sel: spec.sel,
        allow: spec.allow,
        text: text.slice(0, 24),
        textLen: [...text].length,
        clientW: el.clientWidth,
        scrollW: el.scrollWidth,
        fontSize,
        visibleChars: round(el.clientWidth / (fontSize * 0.95)),
        inTopbar: !!el.closest('.game-topbar'),
      });
    }
  }

  return {
    vw: window.innerWidth,
    vh: window.innerHeight,
    docScrollW: document.documentElement.scrollWidth,
    money,
    chips,
    labels,
    overlaps,
    zones,
    zoneOverlaps,
    outOfViewport: zones.filter((z) => z.right > window.innerWidth + 0.5),
  };
};

const failuresOf = (m) => {
  const bad = [];
  for (const item of m.money) {
    if (!item.visible) continue;
    if (item.truncated) bad.push(`${item.sel} truncated (${item.text} ${item.scrollW}>${item.clientW})`);
    if (item.clippedBy) bad.push(`${item.sel} clipped by ${item.clippedBy} (${item.text})`);
    if (item.wrapped) bad.push(`${item.sel} wrapped (${item.text} ${item.lines} lines)`);
    if (item.escaped > 0.5) bad.push(`${item.sel} escaped ${item.container} by ${item.escaped}px (${item.text})`);
    if (item.box.right > m.vw + 0.5 || item.box.left < -0.5) bad.push(`${item.sel} outside viewport (${item.text} x=${item.box.x}..${item.box.right})`);
  }
  for (const item of m.chips) {
    if (!item.visible || !item.inTopbar) continue;
    if (item.wrapped) bad.push(`${item.sel} chip wrapped (${item.text} ${item.lines} lines)`);
  }
  // Send-back 2: every visible chip label must fit at the phone widths. City
  // names may ellipsise past their budget (destination >7, errand >4) but must
  // keep 6 / 4 chars. The 1280 max header has its own accepted compression.
  for (const item of m.labels || []) {
    if (m.vw >= 900) break;
    if (!item.inTopbar) continue;
    if (item.scrollW <= item.clientW + 0.5) continue;
    const keep = item.allow > 0 && item.textLen > item.allow && item.visibleChars >= (item.allow === 7 ? 6 : item.allow) - 0.5;
    if (!keep) bad.push(`${item.sel} label clipped (${item.text} ${item.scrollW}>${item.clientW}, ${item.visibleChars} chars)`);
  }
  const seenOverlap = new Set();
  for (const o of m.overlaps) {
    const key = `${o.who}|${o.with}|${o.text}|${o.ox}`;
    if (seenOverlap.has(key)) continue;
    seenOverlap.add(key);
    bad.push(`overlap ${o.who} x ${o.with} (${o.ox}px)`);
  }
  for (const z of m.outOfViewport) bad.push(`zone out of viewport ${z.cls} right=${z.right}`);
  return bad;
};

const server = await startDevServer();
const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=user-gesture-required'] });
const report = { tag: TAG, values: VALUES, incomeFormat: INCOME_FORMAT, legacyStrings: LEGACY_STRINGS, forcedTimer: FORCE_TIMER, city: CITY || null, views: [] };
let totalBad = 0;

try {
  for (const view of VIEWS) {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      deviceScaleFactor: view.dpr,
      isMobile: view.width < 900,
      hasTouch: view.width < 900,
    });
    // Other agents edit src/** while this probe runs; Vite's HMR client would then reload the
    // page mid-measurement ("execution context destroyed"). Drop only the vite-hmr socket.
    await context.addInitScript(() => {
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = function (url, protocols) {
        const list = Array.isArray(protocols) ? protocols : [protocols];
        if (String(url).includes('vite-hmr') || list.includes('vite-hmr')) {
          return { readyState: 3, close() {}, send() {}, addEventListener() {}, removeEventListener() {} };
        }
        return new NativeWebSocket(url, protocols);
      };
      window.WebSocket.prototype = NativeWebSocket.prototype;
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    let booted = false;
    const boot = async () => {
      try {
        await startSolo(page);
      } catch (firstError) {
        console.log(`[${view.name}] boot failed (${String(firstError).slice(0, 120)}); page errors: ${JSON.stringify(errors.slice(0, 3))}`);
        await page.goto(`${BASE}/?speed=8`, { waitUntil: 'domcontentloaded' }).catch(() => {});
        await startSolo(page);
      }
      booted = true;
      if (FORCE_TIMER) await page.evaluate(showTimer);
    };
    await boot();
    if (FORCE_TIMER) await page.evaluate(showTimer);
    const formatModule = await page.evaluate(() => import('/src/core/formatMoney.ts').then((m) => ({
      compact: typeof m.formatOkuCompact === 'function',
      longestName: '',
    })));

    const viewEntry = { view: view.name, dpr: view.dpr, compactFormatter: formatModule.compact, errors, cases: [] };
    const runCase = async (cash) => {
      const staged = await page.evaluate(stage, { cash, longName: 'ルンペルシュティルツキン', cityId: CITY || null });
      await sleep(820); // counter animation is 620ms
      const income = await page.evaluate(forceIncome, { cash, incomeFormat: INCOME_FORMAT });
      if (LEGACY_STRINGS) await page.evaluate(paintLegacyStrings, { cash });
      if (FORCE_TIMER) await page.evaluate(showTimer);
      await sleep(80);
      const measured = await page.evaluate(measure);
      return { staged, income, measured };
    };
    for (const cash of VALUES) {
      let staged;
      let income;
      let measured;
      try {
        ({ staged, income, measured } = await runCase(cash));
      } catch (error) {
        console.log(`[${view.name}] case ${cash} lost the page (${String(error).slice(0, 100)}); rebooting`);
        await page.goto(`${BASE}/?speed=8`, { waitUntil: 'domcontentloaded' }).catch(() => {});
        await startSolo(page);
        if (FORCE_TIMER) await page.evaluate(showTimer);
        ({ staged, income, measured } = await runCase(cash));
      }
      const bad = failuresOf(measured);
      totalBad += bad.length;
      viewEntry.cases.push({
        cash,
        incomeText: income.text ?? null,
        incomeFlavour: income.flavour ?? null,
        bad,
        money: measured.money,
        chips: measured.chips,
        overlaps: measured.overlaps,
        zoneOverlaps: measured.zoneOverlaps,
        outOfViewport: measured.outOfViewport.map((z) => z.cls),
        docScrollW: measured.docScrollW,
        vw: measured.vw,
      });
      const label = cash === 123456 ? '12兆' : cash === 12345 ? '1.2兆' : String(cash);
      console.log(
        `[${view.name}] cash=${label}(${cash}) bad=${bad.length}${bad.length ? ` :: ${bad.slice(0, 3).join(' | ')}` : ''}`,
      );
      if (SHOTS && (cash === 123456 || cash === -1234)) {
        const file = path.join(OUT, `${view.name}-cash${cash}.png`);
        await page.screenshot({ path: file });
      }
      void staged;
    }
    if (CHECK_OVERLAYS) {
      try {
        await page.evaluate(stage, { cash: 123456, longName: 'ルンペルシュティルツキン' });
        await sleep(820);
        await page.locator('.player-plate').click();
        await waitFor(() => page.locator('.roster-row').count().then((n) => n > 0), { timeout: 8000, label: 'roster overlay' });
        const overlay = await page.evaluate(measureOverlay);
        viewEntry.overlay = overlay;
        console.log(`[${view.name}] roster overlay: ${overlay.rows.length} money cells, bad=${overlay.bad.length}${overlay.bad.length ? ` :: ${overlay.bad.slice(0, 3).join(' | ')}` : ''}`);
        if (SHOTS) await page.screenshot({ path: path.join(OUT, `${view.name}-roster.png`) });
        await page.keyboard.press('Escape');
        await sleep(250);
      } catch (error) {
        viewEntry.overlay = { open: false, error: String(error).slice(0, 160), rows: [], bad: [] };
        console.log(`[${view.name}] roster overlay: not reachable (${String(error).slice(0, 80)})`);
      }
    }
    report.views.push(viewEntry);
    await context.close();
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(`\n${totalBad === 0 ? 'PASS' : 'FAIL'}: ${totalBad} money/header problems across ${report.views.length} viewports`);
console.log(`report: ${path.relative(ROOT, path.join(OUT, 'report.json'))}`);
process.exit(totalBad === 0 ? 0 : 1);
