// Deterministic screenshots for the HUD / ceremony effects (slice D):
//   F06 leader-change band, F11 coronation, F12 year-end drumroll, F15 final-year banner,
//   F18 SE mapping (a text tile, it has no visuals), F23 rank-row trail.
//
//   node tests/e2e/fx-showcase-d.mjs [--views=phone,pc] [--label=fx-d]
//
// Every cue is pinned with slice A's `__fableFx.freeze(atMs)` seam: sleep to the authored moment
// (so one-shot timers reach it), then freeze every CSS animation on that timeline. F12 and F15
// are component-level ceremonies, so the `?debug=fx` seam opens the real component
// (`yearEndDemo` / `finalYearDemo`) and the harness scrubs `document.getAnimations()`.
//
// Measures the AABB intersections the plan's acceptance asks for (subtitle window, event choice
// sheet, primary button), then builds a contact sheet per viewport with ImageMagick.

import { execFile } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5184/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'fx-d';
const OUT = path.join(ROOT, '.tmp/fx', LABEL);
const REQUESTED = (args.get('views') ?? 'phone,pc').split(',').map((v) => v.trim());
const runMagick = promisify(execFile);

const VIEWS = {
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phone390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};

const INTENSITIES = [
  { label: '派手', dir: 'flashy' },
  { label: '標準', dir: 'standard' },
  { label: '控えめ', dir: 'calm' },
];

const SPECS = {
  f06: { id: 'f06-leader-band', frames: [120, 420, 1100], peak: 420 },
  f11: { id: 'f11-coronation', frames: [160, 520, 1000], peak: 520 },
  f12: { id: 'f12-year-end-drumroll', frames: [180, 480, 1200], peak: 480 },
  f15: { id: 'f15-final-year', frames: [160, 420, 1100], peak: 420 },
  f23: { id: 'f23-rank-trail', frames: [60, 200, 380], peak: 200 },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, { label = 'condition', timeout = 90_000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready yet */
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
  await sleep(2600);
  // Stop the live fx queue so nothing (CPU turns, real cues, message lines) moves between stills.
  await page.evaluate(() => {
    try {
      globalThis.__fableGame?.fxPlayer?.destroy?.();
    } catch {
      /* the director is independent */
    }
  });
  await sleep(1200);
}

async function openSettings(page) {
  await page.evaluate(() => globalThis.__fableGame.app.openSettings());
  await waitFor(page, () => visible(page, '.settings-dialog'), { label: 'settings dialog' });
  await page.getByText('演出の派手さ', { exact: true }).scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(100);
}

async function setIntensity(page, label) {
  await openSettings(page);
  await page.locator('.seg-btn').filter({ hasText: new RegExp(`^${label}$`) }).last().click();
  await sleep(120);
  await page.locator('.modal-close').last().click().catch(async () => {
    await page.keyboard.press('Escape');
  });
  await waitFor(page, () => page.evaluate(() => !document.querySelector('.modal-host .modal-panel')), {
    label: 'settings closed',
    timeout: 12_000,
  }).catch(() => undefined);
  return page.evaluate(() => globalThis.__fableFx?.intensity?.() ?? null);
}

/** A real, visible subtitle line: nothing in slice D may cover it. */
async function showLine(page) {
  await page.evaluate(() => {
    globalThis.__fableGame.msgWindow.show({
      speaker: 'narrator',
      name: 'ナレーター',
      text: '演出の確認用の字幕です。世界は今日も格差しました。',
      autoAdvance: false,
    });
  });
  await sleep(160);
}

/** Rects of everything the cue layer actually painted, for the intersection count. */
async function measure(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width < 1 || r.height < 1 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    // What the player actually sees: clip every painted box by its overflow-hidden ancestors
    // (the cue root, the coronation veil, the final-year card). A clipped wing of a rays layer
    // must not count as covering the button underneath.
    const clippedBox = (el) => {
      const own = el.getBoundingClientRect();
      let left = own.left;
      let top = own.top;
      let right = own.right;
      let bottom = own.bottom;
      let node = el.parentElement;
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node);
        if (style.overflow !== 'visible' || style.overflowX !== 'visible' || style.overflowY !== 'visible') {
          const c = node.getBoundingClientRect();
          left = Math.max(left, c.left);
          top = Math.max(top, c.top);
          right = Math.min(right, c.right);
          bottom = Math.min(bottom, c.bottom);
        }
        node = node.parentElement;
      }
      const width = right - left;
      const height = bottom - top;
      return width < 1 || height < 1 ? null : { left, top, right, bottom, width, height };
    };
    const painted = [...document.querySelectorAll('.fx-cue-root .fx-cue *')]
      .filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.02;
      })
      .map(clippedBox)
      .filter(Boolean);
    const msg = box(document.querySelector('.msgwin:not([hidden])'));
    const choiceArea = box(document.querySelector('.event-choice-area'));
    const choice = box(document.querySelector('.event-choice'));
    const primary = box(document.querySelector('.dice-primary')) ?? box(document.querySelector('.bottom-primary-row'));
    const hit = (b) => (b ? painted.filter((p) => p.left < b.right && p.right > b.left && p.top < b.bottom && p.bottom > b.top).length : 0);
    return {
      painted: painted.length,
      msgOverlap: hit(msg),
      choiceOverlap: hit(choiceArea) + hit(choice),
      primaryOverlap: hit(primary),
      msgVisible: !!msg,
      primaryVisible: !!primary,
      nodes: document.querySelectorAll('.fx-cue-root *').length,
      particles: document.querySelectorAll('.fx-particle').length,
      cueCost: globalThis.__fableFx?.lastCostMs?.() ?? null,
      intensity: document.documentElement.dataset.fxIntensity ?? null,
      leaderBand: box(document.querySelector('.fx-leader-band')),
      leaderTitle: document.querySelector('.fx-leader-title')?.textContent ?? null,
      leaderNames: [...document.querySelectorAll('.fx-leader-name')].map((el) => el.textContent),
      coronationName: document.querySelector('.fx-coronation-name')?.textContent ?? null,
      coronationWin: document.querySelector('.fx-coronation-win')?.textContent ?? null,
      coronationBox: box(document.querySelector('.fx-coronation')),
      rowTrail: document.querySelectorAll('.rank-row.is-moved-up, .rank-row.is-moved-down').length,
      trailDir: [...document.querySelectorAll('.rank-row.is-moved-up, .rank-row.is-moved-down')].map((el) =>
        el.classList.contains('is-moved-up') ? 'up' : 'down',
      ),
    };
  });
}

/**
 * Ceremonies outside the cue root (F12 modal, F15 banner) get their own rect measurements.
 * Only the slice-D additions are painted by us, so those are what is tested: the crown / 首位交代
 * tag of F12 and the gold wave of F15. The root box is reported for context. `layoutBox` uses the
 * untransformed size for transformed decorations (the wave scales to 2.4x visually, clipped by
 * the card's overflow), so the check never measures a clipped, invisible area.
 */
async function measureCeremony(page, rootSelector, paintedSelectors, protectedSelectors) {
  return page.evaluate(({ rootSelector, paintedSelectors, protectedSelectors }) => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width < 1 || r.height < 1 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const layoutBox = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const width = el.offsetWidth || r.width;
      const height = el.offsetHeight || r.height;
      const left = r.left + r.width / 2 - width / 2;
      const top = r.top + r.height / 2 - height / 2;
      return { left, top, right: left + width, bottom: top + height, width, height };
    };
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const root = document.querySelector(rootSelector);
    const painted = paintedSelectors
      .flatMap((sel) => [...(root?.querySelectorAll(sel) ?? [])])
      .map(layoutBox)
      .filter(Boolean);
    const protectedHits = {};
    const protectedVisible = {};
    for (const sel of protectedSelectors) {
      const targets = [...document.querySelectorAll(sel)].map(box).filter(Boolean);
      protectedHits[sel] = targets.reduce((total, target) => total + painted.filter((part) => overlap(part, target)).length, 0);
      protectedVisible[sel] = targets.length;
    }
    return {
      visible: !!box(root),
      rootBox: box(root),
      painted: painted.length,
      protectedHits,
      protectedVisible,
      bars: document.querySelectorAll('.yearend-bar-row').length,
      fills: [...document.querySelectorAll('.yearend-bar-track > span')].map((el) => el.style.transform),
      values: [...document.querySelectorAll('.yearend-bar-value')].map((el) => el.textContent),
      crown: !!document.querySelector('.fx-yearend-crown'),
      leaderTag: document.querySelector('.fx-yearend-leader-change')?.textContent ?? null,
      wave: !!document.querySelector('.fx-final-wave'),
      overlayClass: root?.className ?? null,
      intensity: document.documentElement.dataset.fxIntensity ?? null,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, { rootSelector, paintedSelectors, protectedSelectors });
}

async function freezeAll(page, at) {
  await page.evaluate((ms) => {
    globalThis.__fableFx?.freeze?.(ms);
    for (const animation of document.getAnimations()) {
      try {
        animation.pause();
        animation.currentTime = ms;
      } catch {
        /* finished / detached animations are fine to skip */
      }
    }
  }, at);
}

async function shoot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'allow' });
}

async function captureCue(page, view, id, dir, at, play, prepare) {
  await page.evaluate(() => globalThis.__fableFx?.clear?.());
  if (prepare) await prepare();
  await play();
  await sleep(at);
  await freezeAll(page, at);
  const measured = await measure(page);
  await shoot(page, `${view}_${id}_${dir}_${at}`);
  await page.evaluate(() => globalThis.__fableFx?.clear?.());
  return { at, ...measured };
}

async function runCue(page, view, id, spec, play, prepare) {
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const frames = intensity.dir === 'flashy' ? spec.frames : [spec.peak];
    const rows = [];
    for (const at of frames) rows.push(await captureCue(page, view, id, intensity.dir, at, play, prepare));
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id, ...records };
}

/** F06: the band wants the top chrome's bottom edge, so the board must hold a real rank strip. */
async function runLeaderBand(page, view) {
  const spec = SPECS.f06;
  const seats = await page.evaluate(() => {
    const state = globalThis.__fableGame.state;
    return state.players.map((player) => player.id);
  });
  const play = () =>
    page.evaluate(({ seats }) => {
      globalThis.__fableFx.play({ kind: 'leaderChange', fromId: seats[1], toId: seats[0], isLocal: true });
    }, { seats });
  return runCue(page, view, spec.id, spec, play, async () => {
    await recenterBoard(page);
    await showLine(page);
  });
}

async function recenterBoard(page) {
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    const actor = game.state?.current ?? 0;
    const nodeId = game.state?.players?.[actor]?.nodeId;
    if (nodeId) game.map?.focusNode(nodeId, { ms: 1 });
  });
  await sleep(120);
}

/** F11: the ranking head is the winner; the local seat is seat 0 in a solo game. */
async function runCoronation(page, view) {
  const spec = SPECS.f11;
  const ids = await page.evaluate(() => globalThis.__fableGame.state.players.map((player) => player.id));
  const play = () =>
    page.evaluate(({ ids }) => {
      globalThis.__fableFx.play({ kind: 'coronation', winnerId: ids[0], isLocalWinner: true });
    }, { ids });
  return runCue(page, view, spec.id, spec, play, async () => {
    await page.evaluate(() => globalThis.__fableGame.msgWindow.clear());
    await sleep(80);
  });
}

/** F12: the real year-end dialog, opened from the seam with a fixed four-seat report. */
async function runYearEnd(page, view) {
  const spec = SPECS.f12;
  const totals = [1280, 640, 330, 96];
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const frames = intensity.dir === 'flashy' ? spec.frames : [spec.peak];
    const rows = [];
    for (const at of frames) {
      await page.evaluate(() => globalThis.__fableFx?.closeYearEndDemo?.());
      // A real subtitle above the modal: F12's additions must never touch it (the modal itself
      // is z90, under the z96 subtitle, so only our painted nodes can occlude it).
      await showLine(page);
      await page.evaluate(({ totals }) => {
        const state = globalThis.__fableGame.state;
        // QA-only: one previous settlement so the 「首位交代」 tag has a last year to compare.
        if (state) state.assetHistory = [[300, 900, 50, 20], [1280, 640, 330, 96]];
        globalThis.__fableFx.yearEndDemo(totals);
      }, { totals });
      await sleep(at);
      await freezeAll(page, at);
      const measured = await measureCeremony(
        page,
        '.modal-panel.yearend-modal',
        ['.fx-yearend-crown', '.fx-yearend-leader-change'],
        ['.msgwin:not([hidden])', '.dice-primary', '.yearend-ack', '.yearend-bar-value', '.yearend-bar-meta'],
      );
      await shoot(page, `${view}_${spec.id}_${intensity.dir}_${at}`);
      rows.push({ at, ...measured });
    }
    await page.evaluate(() => globalThis.__fableFx?.closeYearEndDemo?.());
    await sleep(220);
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id: spec.id, ...records };
}

/** F15: the real full-screen banner with its three rules. */
async function runFinalYear(page, view) {
  const spec = SPECS.f15;
  const options = {
    title: '最終年',
    year: 1,
    rules: ['目的地ボーナス ×2', '青マスは首位以外 +50%', '最終年のイベントが発生'],
    narration: 'ここからルールが変わる。最後の一年、世界を買い占めるのは誰だ。',
  };
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const frames = intensity.dir === 'flashy' ? spec.frames : [spec.peak];
    const rows = [];
    for (const at of frames) {
      // The banner carries its own narration (the real game speaks it inside the card), so the
      // message window is not in this moment; clear the line F12 left up.
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear());
      await page.evaluate(() => globalThis.__fableFx?.closeFinalYearDemo?.());
      await page.evaluate((options) => globalThis.__fableFx.finalYearDemo(options), options);
      await sleep(at);
      await freezeAll(page, at);
      const measured = await measureCeremony(
        page,
        '.final-year-overlay',
        ['.fx-final-wave', '.final-year-year', '.final-year-rule'],
        ['.msgwin:not([hidden])', '.dice-primary'],
      );
      await shoot(page, `${view}_${spec.id}_${intensity.dir}_${at}`);
      rows.push({ at, ...measured });
    }
    await page.evaluate(() => globalThis.__fableFx?.closeFinalYearDemo?.());
    await sleep(240);
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id: spec.id, ...records };
}

/**
 * F23 rides on `renderRanking`'s FLIP: shuffle the two trailing seats' assets so both rows move,
 * then let the real renderer paint the rows and mark the trail. The class is cleared after 0.42 s
 * by the screen, so the frames bracket that window.
 */
async function runRankTrail(page, view) {
  const spec = SPECS.f23;
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const frames = intensity.dir === 'flashy' ? spec.frames : [spec.peak];
    const rows = [];
    for (const at of frames) {
      // `markRankTrail` is the exact helper `renderRanking` calls for a row it moved; driving it
      // directly keeps the stills deterministic without inventing a fake settlement.
      await page.evaluate(() => {
        const game = globalThis.__fableGame;
        const host = game.rankingHost;
        const list = [...host.querySelectorAll('.rank-row')];
        if (list.length < 2) return;
        game.markRankTrail(list[list.length - 2], 'up');
        game.markRankTrail(list[list.length - 1], 'down');
      });
      await sleep(at);
      await freezeAll(page, at);
      const measured = await page.evaluate(() => {
        const box = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return r.width < 1 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const msg = box(document.querySelector('.msgwin:not([hidden])'));
        const primary = box(document.querySelector('.dice-primary')) ?? box(document.querySelector('.bottom-primary-row'));
        const rows = [...document.querySelectorAll('.rank-row.is-moved-up, .rank-row.is-moved-down')];
        const rowBoxes = rows.map((el) => ({ dir: el.classList.contains('is-moved-up') ? 'up' : 'down', ...box(el) }));
        const overlaps = (target) =>
          target ? rowBoxes.filter((r) => r.left < target.right && r.right > target.left && r.top < target.bottom && r.bottom > target.top).length : 0;
        return {
          rowTrail: rows.length,
          trailDir: rowBoxes.map((r) => r.dir),
          msgOverlap: overlaps(msg),
          choiceOverlap: 0,
          primaryOverlap: overlaps(primary),
          nodes: document.querySelectorAll('.fx-cue-root *').length,
          particles: document.querySelectorAll('.fx-particle').length,
          intensity: document.documentElement.dataset.fxIntensity ?? null,
        };
      });
      await shoot(page, `${view}_${spec.id}_${intensity.dir}_${at}`);
      rows.push({ at, ...measured });
    }
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id: spec.id, ...records };
}/** F18 has no visuals: the tile carries the mapping the screen actually calls. */
async function runSeMapping(page, view) {
  const mapping = await page.evaluate(() => globalThis.__fableFx.se());
  await page.evaluate(() => {
    document.querySelector('.fx-se-sheet')?.remove();
    const host = document.createElement('div');
    host.className = 'fx-se-sheet';
    host.setAttribute(
      'style',
      [
        'position:fixed',
        'left:8px',
        'top:96px',
        'z-index:300',
        'width:min(420px, calc(100vw - 16px))',
        'padding:10px 12px',
        'background:#f7efdd',
        'border:2px solid #2b2118',
        'border-radius:3px',
        'box-shadow:0 0 0 3px #f7efdd, 0 0 0 4.5px #3a2a1c',
        'color:#241a12',
        'font-family:system-ui, sans-serif',
        'font-size:12px',
        'line-height:1.45',
      ].join(';'),
    );
    const data = globalThis.__fableFx.se();
    const row = (label, value) =>
      `<div style="display:flex;justify-content:space-between;gap:10px;border-bottom:1px dotted rgba(43,33,24,.35);padding:1px 0"><span>${label}</span><strong style="font-variant-numeric:tabular-nums">${value}</strong></div>`;
    host.innerHTML = [
      '<div style="font-family:serif;font-weight:800;font-size:15px;letter-spacing:.08em;margin-bottom:4px">F18 既存SEの割当</div>',
      ...data.warp.map(([via, name]) => row(`warp / ${via}`, name)),
      row('店を開く', data.shop),
      row('エモート throw', data.throw),
      row('エモート その他', '追加なし'),
      row('電車の汽笛（派手のみ・3ターンに1回）', data.horn ? 'train_horn' : '—'),
      row('game_over', 'win / lose / goal_fanfare（F11）'),
    ].join('');
    document.body.append(host);
  });
  await sleep(220);
  await shoot(page, `${view}_f18-se-mapping_flashy_`);
  await page.evaluate(() => document.querySelector('.fx-se-sheet')?.remove());
  return {
    id: 'f18-se-mapping',
    派手: { frames: [{ at: 0, painted: 1, msgOverlap: 0, choiceOverlap: 0, primaryOverlap: 0, nodes: 0, particles: 0 }] },
    mapping,
  };
}

async function leftovers(page) {
  return page.evaluate(() => ({
    cueNodes: document.querySelectorAll('.fx-cue-root *').length,
    particles: document.querySelectorAll('.fx-particle').length,
    leaderBands: document.querySelectorAll('.fx-leader-band').length,
    coronations: document.querySelectorAll('.fx-coronation').length,
    trails: document.querySelectorAll('.rank-row.is-moved-up, .rank-row.is-moved-down').length,
    yearEndOpen: !!document.querySelector('.yearend-modal'),
    finalYearOpen: !!document.querySelector('.final-year-overlay'),
    seSheet: document.querySelectorAll('.fx-se-sheet').length,
  }));
}

async function runView(browser, viewName) {
  const view = VIEWS[viewName];
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.deviceScaleFactor,
    isMobile: view.isMobile,
    hasTouch: view.hasTouch,
    locale: 'ja-JP',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 240)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 240));
  });
  await startLocalGame(page);
  const result = { view: viewName, cues: {}, errors };

  result.cues.f06 = await runLeaderBand(page, viewName);
  result.cues.f11 = await runCoronation(page, viewName);
  result.cues.f12 = await runYearEnd(page, viewName);
  result.cues.f15 = await runFinalYear(page, viewName);
  result.cues.f23 = await runRankTrail(page, viewName);
  result.cues.f18 = await runSeMapping(page, viewName);

  await sleep(700);
  result.after = await leftovers(page);
  await context.close();
  return result;
}

/** One contact sheet per viewport: rows = effects, columns = 派手 xN, 標準, 控えめ. */
async function contactSheet(view) {
  const files = await readdir(OUT);
  const order = [
    ['f06-leader-band', SPECS.f06.frames, SPECS.f06.peak],
    ['f11-coronation', SPECS.f11.frames, SPECS.f11.peak],
    ['f12-year-end-drumroll', SPECS.f12.frames, SPECS.f12.peak],
    ['f15-final-year', SPECS.f15.frames, SPECS.f15.peak],
    ['f23-rank-trail', SPECS.f23.frames, SPECS.f23.peak],
  ];
  const tiles = [];
  for (const [id, frames, peak] of order) {
    for (const at of frames) {
      const name = `${view}_${id}_flashy_${at}.png`;
      if (files.includes(name)) tiles.push(path.join(OUT, name));
    }
    for (const dir of ['standard', 'calm']) {
      const name = `${view}_${id}_${dir}_${peak}.png`;
      if (files.includes(name)) tiles.push(path.join(OUT, name));
    }
  }
  const seName = `${view}_f18-se-mapping_flashy_.png`;
  if (files.includes(seName)) tiles.push(path.join(OUT, seName));
  if (tiles.length === 0) return null;
  const out = path.join(OUT, `contact-sheet-${view}.png`);
  await runMagick('magick', [
    'montage',
    '-label',
    '%t',
    '-pointsize',
    view === 'phone' ? '9' : '11',
    '-fill',
    '#241a12',
    ...tiles,
    '-tile',
    '6x',
    '-geometry',
    view === 'phone' ? '184x382+4+4' : '306x172+5+5',
    '-background',
    '#f3e9d2',
    out,
  ]).catch(async () => {
    await runMagick('magick', [
      'montage',
      ...tiles,
      '-tile',
      '6x',
      '-geometry',
      view === 'phone' ? '184x382+4+4' : '306x172+5+5',
      '-background',
      '#f3e9d2',
      out,
    ]);
  });
  return { out, tiles: tiles.length };
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const runs = [];
try {
  for (const view of REQUESTED) {
    runs.push(await runView(browser, view));
    await writeFile(path.join(OUT, 'showcase-d.partial.json'), JSON.stringify({ label: LABEL, runs }, null, 2));
  }
} finally {
  await browser.close();
}
const sheets = {};
for (const view of REQUESTED) sheets[view] = await contactSheet(view).catch((error) => ({ error: String(error) }));
await writeFile(
  path.join(OUT, 'showcase-d.json'),
  JSON.stringify({ label: LABEL, at: new Date().toISOString(), runs, sheets }, null, 2),
);

// Console summary: the acceptance numbers, not a wall of JSON.
for (const run of runs) {
  const frames = [];
  for (const [cueId, cue] of Object.entries(run.cues)) {
    for (const [intensity, entry] of Object.entries(cue)) {
      if (!entry || !Array.isArray(entry.frames)) continue;
      for (const frame of entry.frames) {
        const protectedHits = frame.protectedHits ?? {};
        frames.push({
          cueId,
          intensity,
          at: frame.at,
          msg: frame.msgOverlap ?? (protectedHits['.msgwin:not([hidden])'] ?? 0),
          choice: frame.choiceOverlap ?? 0,
          primary: frame.primaryOverlap ?? (protectedHits['.dice-primary'] ?? 0),
          nodes: frame.nodes ?? frame.painted ?? 0,
          particles: frame.particles ?? 0,
        });
      }
    }
  }
  const sum = (key) => frames.reduce((total, frame) => total + (frame[key] ?? 0), 0);
  const byCue = {};
  for (const frame of frames) {
    const entry = (byCue[frame.cueId] = byCue[frame.cueId] ?? { frames: 0, msg: 0, choice: 0, primary: 0, maxNodes: 0, maxParticles: 0 });
    entry.frames += 1;
    entry.msg += frame.msg;
    entry.choice += frame.choice;
    entry.primary += frame.primary;
    entry.maxNodes = Math.max(entry.maxNodes, frame.nodes);
    entry.maxParticles = Math.max(entry.maxParticles, frame.particles);
  }
  console.log(
    `${run.view}: frames=${frames.length} msgOverlap=${sum('msg')} choiceOverlap=${sum('choice')} primaryOverlap=${sum('primary')} errors=${run.errors.length}`,
  );
  console.log(`  ${JSON.stringify(byCue)}`);
  console.log(`  leftovers=${JSON.stringify(run.after)}`);
}
console.log(JSON.stringify({ sheets }, null, 2));