// Deterministic screenshots for the board / camera effects (slice C):
//   F08 goal fireworks + prize placard, F17 landing pop, F20 movement dust,
//   F21 destination-roulette slow-down + city-name slam, F22 month-flip season burst,
//   F24 turn spotlight.
//
//   node tests/e2e/fx-showcase-c.mjs [--views=phone,pc] [--label=fx-c]
//
// Every cue is pinned with slice A's `__fableFx.freeze(atMs)` seam. The harness first sleeps
// `at` ms (so rAF counters and one-shot timers reach the authored moment) and then freezes,
// which clears the close timers and pauses the CSS animations for the shot. F21 is the one
// panel-level effect (the roulette overlay lives outside the cue root), so it is pinned with
// `document.getAnimations()` at the same times.
//
// Measures overlap against the message window / choice sheet / primary button, then builds a
// contact sheet per viewport with ImageMagick.
//
// DEV_URL must point at a running dev server (default http://127.0.0.1:5181/).

import { execFile } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5181/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'fx-c';
const OUT = path.join(ROOT, '.tmp/fx', LABEL);
const REQUESTED = (args.get('views') ?? 'phone,pc').split(',').map((v) => v.trim());
const runMagick = promisify(execFile);

const VIEWS = {
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};

const INTENSITIES = [
  { label: '派手', dir: 'flashy' },
  { label: '標準', dir: 'standard' },
  { label: '控えめ', dir: 'calm' },
];

const SPECS = {
  f08: {
    id: 'f08-goal',
    frames: [120, 520, 900, 1400],
    peak: 900,
  },
  f17: {
    id: 'f17-landing',
    frames: [50, 140, 260],
    peak: 140,
  },
  f24: {
    id: 'f24-turn-spotlight',
    frames: [120, 480, 960],
    peak: 480,
  },
  f22: {
    id: 'f22-month-burst',
    frames: [80, 220, 460],
    peak: 220,
  },
  f21: {
    id: 'f21-destination-slam',
    frames: [90, 300],
    peak: 90,
  },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, { label = 'condition', timeout = 60_000 } = {}) {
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
  await waitFor(page, () => visible(page, '.setup-screen'), { label: 'setup screen', timeout: 25_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game screen', timeout: 60_000 });
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), { label: 'state' });
  // The map and the HUD settle (tiles, fonts) before the first still.
  await sleep(2600);
  // Stop the live fx queue so nothing (CPU turns, real cues, message lines) moves between
  // stills. `__fableFx` talks to the director directly and keeps working.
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
    timeout: 10_000,
  }).catch(() => undefined);
  return page.evaluate(() => globalThis.__fableFx?.intensity?.() ?? null);
}

/** A real, visible subtitle line: the goal / landing / spotlight must never cover it. */
async function showLine(page) {
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.msgWindow.show({
      speaker: 'narrator',
      name: 'ナレーター',
      text: '演出の確認用の字幕です。目的地へ向かって進みましょう。',
      autoAdvance: false,
    });
  });
  await sleep(140);
}

/**
 * The F08 still pans to the goal city, so the next board effects must bring the acting token
 * back on screen: `playLanding` / `playTurnSpotlight` decline an anchor that is off-camera.
 * A 1 ms jump keeps the frame deterministic; the subtitle line is what the effects must dodge.
 */
async function recenterOnToken(page, info) {
  await page.evaluate(({ nodeId }) => globalThis.__fableGame.map?.focusNode(nodeId, { ms: 1 }), info);
  await showLine(page);
}

async function boardInfo(page) {
  return page.evaluate(() => {
    const game = globalThis.__fableGame;
    const state = game?.state;
    if (!game || !state) return null;
    const actor = state.current;
    const nodeId = state.players[actor]?.nodeId ?? '';
    const node = game.map?.nodeById?.get?.(nodeId);
    // `.dest-name` carries a ruby annotation, so read the chip's title (目的地 長沙（32マス）).
    const title = document.querySelector('.dest-chip')?.getAttribute('title') ?? '';
    const destName = title.split('（')[0].trim() || 'テスト市';
    return {
      actor,
      nodeId,
      kind: node?.kind ?? 'city',
      destination: state.destination,
      destName,
    };
  });
}

async function measure(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width < 1 || r.height < 1 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const painted = [...document.querySelectorAll('.fx-cue-root .fx-cue *')].map(box).filter(Boolean);
    const msg = box(document.querySelector('.msgwin:not([hidden])'));
    const choiceArea = box(document.querySelector('.event-choice-area'));
    const choice = box(document.querySelector('.event-choice'));
    const primary = box(document.querySelector('.dice-primary')) ?? box(document.querySelector('.bottom-primary-row'));
    const hit = (b) => painted.filter((p) => b && p.left < b.right && p.right > b.left && p.top < b.bottom && p.bottom > b.top).length;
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
      goalCard: box(document.querySelector('.fx-goal-card')),
      text: document.querySelector('.fx-goal-bonus')?.textContent ?? null,
    };
  });
}

async function freezeDocument(page, at) {
  await page.evaluate((ms) => {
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

/** Sleeps to the authored moment, then pins every cue animation there. */
async function captureCue(page, view, id, dir, at, play, prepare) {
  await page.evaluate(() => globalThis.__fableFx.clear());
  if (prepare) await prepare();
  await play();
  await sleep(at);
  await page.evaluate((ms) => globalThis.__fableFx.freeze(ms), at);
  // The month card and the subtitle live outside the cue root; pin those animations too.
  await freezeDocument(page, at);
  const measured = await measure(page);
  await shoot(page, `${view}_${id}_${dir}_${at}`);
  await page.evaluate(() => globalThis.__fableFx.clear());
  return { at, ...measured };
}

async function runCue(page, view, id, spec, play, prepare) {
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const frames = intensity.dir === 'flashy' ? spec.frames : [spec.peak];
    const rows = [];
    for (const at of frames) {
      rows.push(await captureCue(page, view, id, intensity.dir, at, play, prepare));
    }
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id, ...records };
}

/**
 * F21 is not a cue: the roulette overlay is its own layer, so the frames are pinned by pausing
 * every running animation and scrubbing it. One real roulette run yields both frames. The city
 * is fixed to one with a landmark so the ランドマーク pop is on the sheet every run.
 */
const F21_CITY = 'paris';

async function runRoulette(page, view) {
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    let rows = [];
    for (let attempt = 0; attempt < 2 && rows.length === 0; attempt++) {
      // Start from a clean overlay: a previous attempt's announcement may still be up.
      await page.evaluate(() => {
        const game = globalThis.__fableGame;
        game.msgWindow.clear();
        if (game.rouletteOverlay) {
          game.rouletteOverlay.hidden = true;
          game.rouletteOverlay.classList.remove('is-spinning', 'is-result');
        }
      });
      await page.evaluate(
        ({ cityId }) => {
          const game = globalThis.__fableGame;
          const control = {
            speed: 1,
            skipped: false,
            backlog: 1,
            update: [],
            accel: 1,
            compact: null,
            wait: () => Promise.resolve(),
            bound: (promise) => Promise.resolve(promise),
            waitManual: () => Promise.resolve(),
            setManualWait: () => undefined,
            onSkip: () => () => undefined,
          };
          void game.showDestinationRoulette(cityId, control);
        },
        { cityId: F21_CITY },
      );
      const arrived = await waitFor(page, () => page.evaluate(() => !!document.querySelector('.roulette-overlay.is-result')), {
        label: 'roulette result',
        timeout: 8000,
      }).catch(() => false);
      if (!arrived) continue;
      // The 500 ms reveal hold is a plain timer, so `fx.freeze` cannot hold this frame. A
      // harness-only interval keeps the overlay up while the stills are measured and shot.
      await page.evaluate(() => {
        const overlay = document.querySelector('.roulette-overlay');
        if (overlay) {
          overlay.hidden = false;
          overlay.classList.add('is-result');
          globalThis.__f21Keeper = setInterval(() => {
            overlay.hidden = false;
            overlay.classList.add('is-result');
          }, 16);
        }
        for (const animation of document.getAnimations()) {
          try {
            animation.pause();
            animation.currentTime = 0;
          } catch {
            /* finished animations are fine to skip */
          }
        }
      });
      for (const at of intensity.dir === 'flashy' ? SPECS.f21.frames : [SPECS.f21.peak]) {
        await page.evaluate((ms) => {
          for (const animation of document.getAnimations()) {
            try {
              animation.currentTime = ms;
            } catch {
              /* ignore */
            }
          }
        }, at);
        const state = await page.evaluate(() => {
          const overlay = document.querySelector('.roulette-overlay');
          // The reveal hold / announcement cleanup can hide the overlay between keeper ticks;
          // restore the authored result frame before measuring and shooting.
          if (overlay) {
            overlay.hidden = false;
            overlay.classList.add('is-result');
          }
          const name = document.querySelector('.roulette-overlay .roulette-name');
          const landmark = document.querySelector('.roulette-overlay .roulette-landmark');
          const box = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return r.width < 1 || r.height < 1 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          return {
            visible: !!overlay && !overlay.hidden,
            panelVisible: !!box(document.querySelector('.roulette-panel')),
            isResult: overlay?.classList.contains('is-result') ?? false,
            name: name?.textContent ?? null,
            nameBox: box(name),
            landmarkVisible: !!landmark && !landmark.hidden && !!box(landmark),
            animations: document.getAnimations().length,
            intensity: document.documentElement.dataset.fxIntensity ?? null,
            nodes: document.querySelectorAll('.fx-cue-root *').length,
            msgOverlap: 0,
            choiceOverlap: 0,
            primaryOverlap: 0,
          };
        });
        if (!state.visible) break;
        await shoot(page, `${view}_${SPECS.f21.id}_${intensity.dir}_${at}`);
        rows.push({ at, ...state });
      }
      await page.evaluate(() => {
        clearInterval(globalThis.__f21Keeper);
        const overlay = document.querySelector('.roulette-overlay');
        if (overlay) {
          overlay.hidden = true;
          overlay.classList.remove('is-spinning', 'is-result');
        }
        for (const animation of document.getAnimations()) {
          try {
            animation.play();
          } catch {
            /* ignore */
          }
        }
      });
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear());
      await sleep(400);
    }
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id: SPECS.f21.id, ...records, isCue: false };
}

/**
 * F19 proof: a pan must move the camera's centre and leave its zoom byte-identical. The pan is
 * the same code `GameScreen.panToNode` calls for CPU purchases / buyout / piper.
 */
async function runCamera(page, view) {
  const rows = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const before = await page.evaluate(() => globalThis.__fableGame.map.captureCameraState());
    await page.evaluate(() => {
      // Private in TypeScript, present on the prototype at runtime (same call as a CPU buy).
      globalThis.__fableGame.panToNode('c:paris', 350, 200, 1);
    });
    // The tween is 350 ms; sample after it lands, before `scheduleReturnToActor` starts.
    await sleep(430);
    const after = await page.evaluate(() => globalThis.__fableGame.map.captureCameraState());
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    rows[intensity.label] = {
      applied,
      zoomBefore: Number(before.zoom.toFixed(5)),
      zoomAfter: Number(after.zoom.toFixed(5)),
      zoomDelta: Number((after.zoom - before.zoom).toFixed(6)),
      movedPx: Number(Math.hypot(dx, dy).toFixed(1)),
      moved: Math.hypot(dx, dy) > 0.5,
    };
    if (intensity.dir === 'flashy') {
      await shoot(page, `${view}_f19-pan_flashy`);
    }
  }
  await page.evaluate(() => globalThis.__fableGame.recenterOnActor?.({ ms: 120 }));
  await sleep(260);
  await setIntensity(page, '派手');
  return rows;
}

async function leftovers(page) {
  return page.evaluate(() => ({
    cueNodes: document.querySelectorAll('.fx-cue-root *').length,
    particles: document.querySelectorAll('.fx-particle').length,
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

  const info = await boardInfo(page);
  result.info = info;
  await showLine(page);

  // ---- F08 goal placard ------------------------------------------------------------
  result.cues.f08 = await runCue(
    page,
    viewName,
    SPECS.f08.id,
    SPECS.f08,
    () =>
      page.evaluate(({ actor, destName, destination }) => {
        // Mirror the real F19 pan (0.35 s / no zoom): the canvas firework is drawn at the goal
        // city, so the still has to be looking at it. A 1 ms tween keeps the frame deterministic.
        globalThis.__fableGame.map?.focusNode(`c:${destination}`, { ms: 1 });
        globalThis.__fableFx.play({
          kind: 'goal',
          playerId: actor,
          cityName: destName,
          bonus: 64,
          nodeId: `c:${destination}`,
        });
      }, info),
    () => showLine(page),
  );

  // ---- F17 landing + F20 dust ------------------------------------------------------
  result.cues.f17 = await runCue(
    page,
    viewName,
    SPECS.f17.id,
    SPECS.f17,
    () =>
      page.evaluate(({ actor, nodeId, kind }) => {
        globalThis.__fableFx.play({
          kind: 'landing',
          nodeId,
          squareKind: kind,
          playerId: actor,
          vehicle: 'train',
        });
      }, info),
    () => recenterOnToken(page, info),
  );

  // ---- F24 turn spotlight ----------------------------------------------------------
  result.cues.f24 = await runCue(
    page,
    viewName,
    SPECS.f24.id,
    SPECS.f24,
    () =>
      page.evaluate(({ actor }) => {
        globalThis.__fableFx.play({ kind: 'turnSpotlight', playerId: actor, isLocal: true });
      }, info),
    () => recenterOnToken(page, info),
  );

  // ---- F22 month flip season burst --------------------------------------------------
  result.cues.f22 = await runCue(
    page,
    viewName,
    SPECS.f22.id,
    SPECS.f22,
    () =>
      page.evaluate(() => {
        // A real flip: month 7 (夏). The card stays for 1.05 s, longer than every frame.
        // `showMonthFlip` de-dupes by month, so each still replays the real flip.
        globalThis.__fableGame.lastMonthShown = null;
        globalThis.__fableGame.showMonthFlip(1, 7);
        globalThis.__fableFx.play({ kind: 'monthPulse', month: 7 });
      }, undefined),
    async () => {
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear());
      await sleep(60);
    },
  );

  // ---- F21 destination roulette ----------------------------------------------------
  result.cues.f21 = await runRoulette(page, viewName);

  // ---- F19 camera pan (no zoom) ----------------------------------------------------
  result.camera = await runCamera(page, viewName);

  result.after = await leftovers(page);
  await context.close();
  return result;
}

/** One contact sheet per viewport: rows = effects, columns = 派手 xN, 標準, 控えめ. */
async function contactSheet(view) {
  const files = await readdir(OUT);
  const order = [
    ['f08-goal', 'F08 一番乗り', SPECS.f08.frames, SPECS.f08.peak],
    ['f17-landing', 'F17 着地＋F20 土煙', SPECS.f17.frames, SPECS.f17.peak],
    ['f24-turn-spotlight', 'F24 手番スポット', SPECS.f24.frames, SPECS.f24.peak],
    ['f22-month-burst', 'F22 月めくり＋季節', SPECS.f22.frames, SPECS.f22.peak],
    ['f21-destination-slam', 'F21 目的地スラム', SPECS.f21.frames, SPECS.f21.peak],
  ];
  const tiles = [];
  for (const [id, , frames, peak] of order) {
    for (const at of frames) {
      const name = `${view}_${id}_flashy_${at}.png`;
      if (files.includes(name)) tiles.push(path.join(OUT, name));
    }
    for (const dir of ['standard', 'calm']) {
      const name = `${view}_${id}_${dir}_${peak}.png`;
      if (files.includes(name)) tiles.push(path.join(OUT, name));
    }
  }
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
    await writeFile(path.join(OUT, 'showcase-c.partial.json'), JSON.stringify({ label: LABEL, runs }, null, 2));
  }
} finally {
  await browser.close();
}
const sheets = {};
for (const view of REQUESTED) sheets[view] = await contactSheet(view).catch((error) => ({ error: String(error) }));
await writeFile(
  path.join(OUT, 'showcase-c.json'),
  JSON.stringify({ label: LABEL, at: new Date().toISOString(), runs, sheets }, null, 2),
);

const summary = runs.map((run) => {
  const cues = {};
  for (const [key, data] of Object.entries(run.cues)) {
    cues[key] = Object.fromEntries(
      Object.entries(data)
        .filter(([, value]) => Array.isArray(value?.frames))
        .map(([intensity, value]) => [
          intensity,
          {
            applied: value.applied,
            msg: value.frames.reduce((max, f) => Math.max(max, f.msgOverlap ?? 0), 0),
            choices: value.frames.reduce((max, f) => Math.max(max, f.choiceOverlap ?? 0), 0),
            primary: value.frames.reduce((max, f) => Math.max(max, f.primaryOverlap ?? 0), 0),
            maxNodes: Math.max(...value.frames.map((f) => f.nodes ?? 0)),
            maxParticles: Math.max(...value.frames.map((f) => f.particles ?? 0)),
            maxCostMs: Math.max(...value.frames.map((f) => f.cueCost ?? 0)),
            finalText: value.frames[value.frames.length - 1]?.text ?? null,
          },
        ]),
    );
  }
  return {
    view: run.view,
    info: run.info,
    cues,
    leftovers: run.after,
    errors: run.errors.slice(0, 6),
  };
});
console.log(JSON.stringify({ sheets, summary }, null, 2));