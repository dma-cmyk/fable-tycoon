// Report 110 probe: purchase speech layering + single/bulk purchase lock.
//
//   node tests/e2e/bulk-buy-probe.mjs --viewport=both --scenario=all --url=http://127.0.0.1:5285/ --label=after
//
// Scenario `interaction` (speed 2 so the purchase sequence lasts long enough to tap inside it):
//   reach a buy phase at a city with 3+ vacant properties, press まとめて買う (or a row 買う),
//   then immediately tap 購入を終える and another row. Samples every frame: which controls are
//   disabled, their labels, owned count, phase, sheet presence. Then waits for the sequence to
//   end, taps 購入を終える and records the turn end.
// Scenario `speech` (speed 1): buy one property, wait for the character line, and record the
//   message window's classes/z-index, the modal's z-index, elementsFromPoint at its centre and
//   a screenshot.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.tmp/e2e/report110');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const BASE = args.get('url') ?? 'http://127.0.0.1:5285/';
const LABEL = args.get('label') ?? 'run';
const WHICH = args.get('viewport') ?? 'both';
const SCENARIO = args.get('scenario') ?? 'all';
const TARGET_VACANT = Number(args.get("vacant") ?? 3);
const SPEED = Number(args.get("speed") ?? 2);
const REACH_MS = Number(args.get("reach") ?? 150_000);
const VIEWPORTS = {
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vis = (page, s) => page.locator(s).first().isVisible().catch(() => false);

async function waitFor(page, fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(120);
  }
  throw new Error(`timeout ${label}`);
}

/** One UI action as the human; returns what it did so the caller can pace. */
function stepHuman() {
  const g = globalThis.__fableGame;
  const s = g?.state;
  if (!g || !s) return { waiting: true };
  if (s.phase.t === 'game_over') return { done: true };
  if (g.fxBusy || g.fxPlayer?.busy) {
    g.fxPlayer?.skip?.();
    return { acted: 'skip' };
  }
  const player = s.players[s.current];
  if (!player || player.isCpu) return { waiting: true };
  const owned = s.owner ?? {};
  const ownedId = Object.keys(owned).find((id) => owned[id] === s.current);
  switch (s.phase.t) {
    case 'turn_start': {
      const btn = document.querySelector('.game-screen .dice-primary');
      if (btn && !btn.disabled) {
        btn.click();
        return { acted: 'roll' };
      }
      g.sendAction({ t: 'roll' });
      return { acted: 'roll-api' };
    }
    case 'choose_dest': {
      const chips = [...document.querySelectorAll('.game-screen .move-options .move-chip')];
      const cityChips = chips.filter((chip) => chip.dataset.kind === 'city');
      // Prefer a city that is already labelled affordable (the move chip carries the price),
      // so the probe reaches a buy sheet it can bulk-buy on.
      const affordable = cityChips.filter((chip) => chip.querySelector('.move-chip-price.is-ok'));
      const pick = affordable[0] ?? cityChips[0] ?? chips[0];
      if (!pick) return { waiting: true };
      pick.click();
      const btn = document.querySelector('.game-screen .dice-primary');
      if (btn && !btn.disabled) {
        btn.click();
        return { acted: 'move-ui' };
      }
      g.sendAction({ t: 'move', nodeId: pick.dataset.nodeId });
      return { acted: 'move-api' };
    }
    case 'buy':
      // The scenario code drives the buy phase; do not end it from here.
      return { waiting: true };
    case 'event':
      g.sendAction({ t: 'choose', index: 0 });
      return { acted: 'event' };
    case 'card_target':
      g.sendAction(s.phase.options?.[0] ? { t: 'card_target', target: s.phase.options[0] } : { t: 'cancel' });
      return { acted: 'card_target' };
    case 'skill_target':
      g.sendAction(s.phase.options?.[0] ? { t: 'skill_target', target: s.phase.options[0] } : { t: 'cancel' });
      return { acted: 'skill_target' };
    case 'discard':
      g.sendAction(player.cards?.[0] ? { t: 'discard', cardId: player.cards[0] } : { t: 'end_buy' });
      return { acted: 'discard' };
    case 'sell':
      g.sendAction(ownedId ? { t: 'sell', propertyId: ownedId } : { t: 'end_buy' });
      return { acted: 'sell' };
    case 'shop':
      g.sendAction({ t: 'end_shop' });
      return { acted: 'shop' };
    case 'year_end':
      g.sendAction({ t: 'ack' });
      return { acted: 'year_end' };
    default:
      return { waiting: true };
  }
}

/** Frame sampler for the purchase sheet controls (installed once per page). */
function installSampler() {
  const g = globalThis.__fableGame;
  if (!g) return false;
  const rec = (globalThis.__buyRec = { samples: [], active: false, startedAt: 0 });
  const snap = () => {
    const s = g.state;
    if (!s) return null;
    const sheet = document.querySelector('.city-sheet');
    const end = document.querySelector('.city-end-buy');
    const all = document.querySelector('.city-buy-all');
    const buyout = document.querySelector('.buyout-buy');
    const rows = [...document.querySelectorAll('.property-row')]
      .map((row) => row.querySelector('.property-buy'))
      .filter(Boolean)
      .map((btn) => ({ id: btn.dataset.propertyId, disabled: btn.disabled, text: btn.textContent }));
    const current = s.players[s.current];
    return {
      t: performance.now() - rec.startedAt,
      phase: s.phase.t,
      actor: s.current,
      sheet: !!sheet,
      end: end ? { disabled: end.disabled, text: end.textContent } : null,
      all: all ? { disabled: all.disabled, text: all.textContent } : null,
      buyout: buyout ? { disabled: buyout.disabled, text: buyout.textContent } : null,
      rows,
      owned: rows.filter((row) => s.owner?.[row.id] === current?.id).length,
      cash: current?.cash ?? null,
    };
  };
  const loop = () => {
    if (rec.active) {
      try {
        rec.samples.push(snap());
      } catch {
        /* page tearing down */
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return true;
}

/** Waits for a buy phase at a city with enough vacant properties, driving the human. */
async function reachBuySheet(page, needBulk = false, deadlineMs = REACH_MS) {
  const end = Date.now() + deadlineMs;
  let lastLog = 0;
  let lastStep = null;
  while (Date.now() < end) {
    const info = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      const s = g?.state;
      const sheet = document.querySelector('.city-sheet');
      const rows = [...document.querySelectorAll('.property-row')]
        .map((row) => row.querySelector('.property-buy'))
        .filter(Boolean);
      return {
        phase: s?.phase?.t ?? null,
        actor: s?.current ?? null,
        isCpu: s ? !!s.players[s.current]?.isCpu : true,
        sheet: !!sheet,
        buyButtons: rows.length,
        enabledRows: rows.filter((btn) => !btn.disabled).length,
        buyAll: !!document.querySelector('.city-buy-all'),
        chips: document.querySelectorAll('.game-screen .move-options .move-chip').length,
        cash: s?.players[s.current]?.cash ?? null,
        fxBusy: g?.fxBusy ?? null,
        pending: g?.actionPending ?? null,
        dialog: document.querySelector('.modal-panel')?.textContent?.slice(0, 40) ?? null,
      };
    });
    if (Date.now() - lastLog > 10_000) {
      lastLog = Date.now();
      console.log(`    wait phase=${info.phase} actor=${info.actor} cpu=${info.isCpu} sheet=${info.sheet} rows=${info.buyButtons}/${info.enabledRows} chips=${info.chips} cash=${info.cash} fx=${info.fxBusy} pending=${info.pending} last=${lastStep?.acted ?? lastStep?.waiting ? 'wait' : '-'}`);
    }
    const ready =
      info.phase === 'buy' &&
      info.sheet &&
      info.buyButtons >= TARGET_VACANT &&
      info.enabledRows >= 1 &&
      (!needBulk || info.buyAll);
    if (ready) return info;
    if (info.phase === 'buy' && info.sheet) {
      // Too few vacant/affordable properties here: end the buy and keep playing.
      const btn = await page.$('.city-end-buy');
      if (btn && (await btn.isEnabled())) {
        await btn.click().catch(() => undefined);
        await sleep(300);
      }
      continue;
    }
    const step = await page.evaluate(stepHuman).catch(() => ({ waiting: true }));
    lastStep = step;
    if (step.done) throw new Error('game over before a buy sheet appeared');
    await sleep(step.acted ? 60 : 110);
  }
  throw new Error(`no buy sheet with enough vacant properties (${JSON.stringify(lastStep)})`);
}

/** Geometry helper: centre of the first matching element, in CSS pixels. */
async function centreOf(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }, selector);
}

/** Real pointer tap (touch on phones, mouse elsewhere). */
async function tapAt(page, vp, pt) {
  if (!pt) return false;
  if (vp.hasTouch) await page.touchscreen.tap(pt.x, pt.y);
  else await page.mouse.click(pt.x, pt.y);
  return true;
}

async function runInteraction(page, vp, kind) {
  await reachBuySheet(page, kind === 'bulk');
  const before = await page.evaluate(() => ({
    city: globalThis.__fableGame.state.phase.cityId,
    actor: globalThis.__fableGame.state.current,
    rows: [...document.querySelectorAll('.property-row .property-buy')].map((b) => ({
      id: b.dataset.propertyId,
      disabled: b.disabled,
      text: b.textContent,
    })),
    end: document.querySelector('.city-end-buy')?.textContent ?? null,
    all: document.querySelector('.city-buy-all')?.textContent ?? null,
  }));
  // Start sampling, then press the trigger and immediately tap the two forbidden controls.
  await page.evaluate(() => {
    globalThis.__buyRec.samples = [];
    globalThis.__buyRec.startedAt = performance.now();
    globalThis.__buyRec.active = true;
  });
  if (kind === 'bulk') {
    const allPt = await centreOf(page, '.city-buy-all');
    if (!allPt) throw new Error('no まとめて買う button');
    await tapAt(page, vp, allPt);
  } else {
    const rowPt = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('.property-row .property-buy')].find((b) => !b.disabled);
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: btn.dataset.propertyId };
    });
    if (!rowPt) throw new Error('no enabled row buy button');
    await tapAt(page, vp, rowPt);
  }
  // Immediately try to end the turn and buy another row.
  const endPt = await centreOf(page, '.city-end-buy');
  const otherRowPt = await page.evaluate((triggered) => {
    const btn = [...document.querySelectorAll('.property-row .property-buy')].find(
      (b) => !b.disabled && b.dataset.propertyId !== triggered,
    );
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: btn.dataset.propertyId };
  }, kind === 'single' ? before.rows.find((row) => !row.disabled)?.id : null);
  const taps = [];
  if (endPt) taps.push({ target: 'end', ok: await tapAt(page, vp, endPt) });
  if (otherRowPt) taps.push({ target: `row:${otherRowPt.id}`, ok: await tapAt(page, vp, otherRowPt) });
  const immediate = await page.evaluate(() => {
    const end = document.querySelector('.city-end-buy');
    const all = document.querySelector('.city-buy-all');
    const rows = [...document.querySelectorAll('.property-row .property-buy')];
    return {
      sheet: !!document.querySelector('.city-sheet'),
      end: end ? { disabled: end.disabled, text: end.textContent } : null,
      all: all ? { disabled: all.disabled, text: all.textContent } : null,
      enabledRows: rows.filter((b) => !b.disabled).length,
      rows: rows.map((b) => ({ id: b.dataset.propertyId, disabled: b.disabled, text: b.textContent })),
    };
  });
  // Wait for the sequence to settle: every planned item owned or the sheet closed.
  const plannedIds = before.rows.map((row) => row.id);
  const actorBefore = before.actor;
  const settleEnd = Date.now() + 20_000;
  let settled = null;
  let advances = 0;
  while (Date.now() < settleEnd) {
    const msgPt = await centreOf(page, '.msgwin:not([hidden])');
    if (msgPt && await page.evaluate(() => {
      const win = globalThis.__fableGame?.msgWindow;
      return !!win?.visible && win.currentText.trim().length > 0;
    })) {
      // A real tap on the purchase line: report 153 makes it advanceable.
      if (await tapAt(page, vp, msgPt)) advances += 1;
    }
    settled = await page.evaluate(
      ({ ids, actor }) => {
        const g = globalThis.__fableGame;
        const s = g?.state;
        const end = document.querySelector('.city-end-buy');
        const all = document.querySelector('.city-buy-all');
        const rows = [...document.querySelectorAll('.property-row .property-buy')];
        const current = s?.players[s.current];
        return {
          phase: s?.phase?.t ?? null,
          actor: s?.current ?? null,
          sheet: !!document.querySelector('.city-sheet'),
          end: end ? { disabled: end.disabled, text: end.textContent } : null,
          all: all ? { disabled: all.disabled, text: all.textContent } : null,
          enabledRows: rows.filter((b) => !b.disabled).length,
          owned: rows.filter((b) => s?.owner?.[b.dataset.propertyId] === current?.id).length,
          ownedRows: document.querySelectorAll('.property-row.is-owned').length,
          justBought: document.querySelectorAll('.property-row.just-bought').length,
          monopoly: document.querySelector('.city-monopoly-count')?.textContent ?? null,
          ownedByActor: s && ids.every(Boolean) ? ids.filter((id) => s.owner[id] === actor).length : null,
          planned: ids.length,
          rows: rows.length,
          cash: current?.cash ?? null,
          fxBusy: g?.fxBusy ?? null,
          pending: g?.actionPending ?? null,
        };
      },
      { ids: plannedIds, actor: actorBefore },
    );
    if (settled.sheet && settled.end && !settled.end.disabled) break;
    if (!settled.sheet) break;
    await sleep(120);
  }
  // Press 購入を終える for real and verify the turn ends (after the fix only).
  let ended = null;
  if (settled?.sheet) {
    const endPt2 = await centreOf(page, '.city-end-buy');
    if (endPt2) await tapAt(page, vp, endPt2);
    await sleep(1200);
    ended = await page.evaluate(
      ({ ids, actor }) => {
        const g = globalThis.__fableGame;
        const s = g?.state;
        return {
          phase: s?.phase?.t ?? null,
          sheet: !!document.querySelector('.city-sheet'),
          actor: s?.current ?? null,
          ownedRows: document.querySelectorAll('.property-row.is-owned').length,
          monopoly: document.querySelector('.city-monopoly-count')?.textContent ?? null,
          ownedByActor: s && ids.every(Boolean) ? ids.filter((id) => s.owner[id] === actor).length : null,
        };
      },
      { ids: plannedIds, actor: actorBefore },
    );
  }
  const samples = await page.evaluate(() => {
    globalThis.__buyRec.active = false;
    return globalThis.__buyRec.samples;
  });
  return { kind, before, taps, immediate, settled, ended, samples, advances };
}

async function runSpeech(page, vp) {
  await reachBuySheet(page);
  const before = await page.evaluate(() => ({
    city: globalThis.__fableGame.state.phase.cityId,
    rows: [...document.querySelectorAll('.property-row .property-buy')].map((b) => ({
      id: b.dataset.propertyId,
      disabled: b.disabled,
    })),
  }));
  const rowPt = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.property-row .property-buy')].find((b) => !b.disabled);
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (!rowPt) throw new Error('no enabled row buy button');
  await tapAt(page, vp, rowPt);
  // Wait for the character line and snapshot the layering.
  let overlay = null;
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    overlay = await page.evaluate(() => {
      const msg = document.querySelector('.msgwin');
      if (!msg || msg.hidden || !msg.textContent?.trim()) return null;
      const r = msg.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const stack = document.elementsFromPoint(cx, cy).slice(0, 5).map((el) => {
        const cls = [...el.classList].slice(0, 3).join('.');
        return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
      });
      return {
        classes: msg.className,
        text: msg.textContent.replace(/\s+/g, ' ').slice(0, 70),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        z: getComputedStyle(msg).zIndex,
        position: getComputedStyle(msg).position,
        pointerEvents: getComputedStyle(msg).pointerEvents,
        modalZ: getComputedStyle(document.querySelector('.modal-host')).zIndex,
        panelZ: getComputedStyle(document.querySelector('.modal-panel')).zIndex,
        stackAtCenter: stack,
      };
    });
    if (overlay) break;
    await sleep(60);
  }
  if (overlay) {
    await page.screenshot({ path: path.join(OUT, `${LABEL}-${vp.hasTouch ? 'phone' : 'pc'}-speech.png`) });
  }
  // Report 153: a real tap on the purchase line must cut its voice and release the sheet lock.
  let advance = null;
  if (overlay) {
    const startedAt = Date.now();
    const logBefore = await page.evaluate(() => globalThis.__fableVoice?.log?.() ?? []);
    const msgPt = await centreOf(page, '.msgwin:not([hidden])');
    const tapped = await tapAt(page, vp, msgPt);
    let enabledMs = null;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const enabled = await page.evaluate(() => {
        const end = document.querySelector('.city-end-buy');
        return !!end && !end.disabled;
      });
      if (enabled) { enabledMs = Date.now() - startedAt; break; }
      await sleep(25);
    }
    const logAfter = await page.evaluate(() => globalThis.__fableVoice?.log?.() ?? []);
    advance = {
      tapped,
      enabledMs,
      cuts: logAfter.slice(logBefore.length).filter((entry) => entry.event === 'cut').length,
      starts: logAfter.slice(logBefore.length).filter((entry) => entry.event === 'start').length,
    };
  }
  return { before, overlay, advance };
}

async function startGame(page, speed, cpus) {
  await page.goto(new URL(`?speed=${speed}`, BASE).toString(), { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => vis(page, '.title-menu-btn'), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => vis(page, '.setup-screen'), 'setup', 20_000);
  const groups = page.locator('.setup-seats .seat-kind-seg');
  const count = await groups.count();
  for (let index = count - 1; index >= cpus; index -= 1) {
    const group = groups.nth(index);
    const cpuBtn = group.locator('.seg-btn').filter({ hasText: 'CPU' }).first();
    if ((await cpuBtn.getAttribute('aria-pressed')) !== 'true') continue;
    await group.locator('.seg-btn').filter({ hasText: 'なし' }).first().click();
    await sleep(120);
  }
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => vis(page, '.game-screen'), 'game', 60_000);
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.map?.state), 'map', 60_000);
  await waitFor(page, () => page.evaluate(installSampler), 'sampler', 20_000);
}

async function runViewport(browser, name) {
  const vp = VIEWPORTS[name];
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.log(`  [pageerror] ${error.message}`));
  const out = { viewport: name, vp, interaction: [], speech: null };
  if (SCENARIO === 'all' || SCENARIO === 'interaction') {
    for (const kind of ['bulk', 'single']) {
      // The buy phase is random; a fresh game is cheaper than waiting on an unlucky seed.
      let captured = false;
      for (let attempt = 1; attempt <= 3 && !captured; attempt += 1) {
        try {
          await startGame(page, SPEED, 1);
          out.interaction.push(await runInteraction(page, vp, kind));
          console.log(`[${name}] ${kind} scenario captured (attempt ${attempt})`);
          captured = true;
        } catch (error) {
          console.log(`[${name}] ${kind} attempt ${attempt} FAILED: ${error.message}`);
          if (attempt === 3) {
            out.interaction.push({ kind, error: String(error) });
            await writeFile(path.join(OUT, `${LABEL}-partial.json`), JSON.stringify(out, null, 2));
          }
        }
      }
    }
  }
  if (SCENARIO === 'all' || SCENARIO === 'speech') {
    try {
      await startGame(page, 1, 1);
      out.speech = await runSpeech(page, vp);
      console.log(`[${name}] speech scenario ${out.speech.overlay ? 'captured' : 'MISSED'}`);
    } catch (error) {
      console.log(`[${name}] speech scenario FAILED: ${error.message}`);
      out.speech = { error: String(error) };
    }
  }
  await context.close();
  return out;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  const report = { label: LABEL, url: BASE, at: new Date().toISOString(), runs: [] };
  try {
    for (const name of WHICH === 'both' ? ['pc', 'phone'] : [WHICH]) {
      report.runs.push(await runViewport(browser, name));
      // Save after every viewport so a later failure never loses earlier evidence.
      await writeFile(path.join(OUT, `${LABEL}-partial.json`), JSON.stringify(report, null, 2));
    }
  } finally {
    await browser.close();
  }
  const file = path.join(OUT, `${LABEL}.json`);
  await writeFile(file, JSON.stringify(report, null, 2));
  console.log(`saved ${file}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});