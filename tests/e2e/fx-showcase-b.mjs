// Deterministic screenshots for the story / cut-in effects (slice B):
//   F07 event entrance, F03 event result stamp, F02 monopoly ribbon, F09 buyout cut-in,
//   F10 piper fog, F13 card-use cut-in, F14 message-window expression.
//
//   node tests/e2e/fx-showcase-b.mjs [--views=phone,pc] [--label=fx-b]
//
// Each cue is pinned with slice A's `__fableFx.freeze(atMs)` seam (F14, which is not a cue,
// uses `__fableMood.freeze`). Renders 派手 (4 frames), 標準 and 控えめ (the settled frame) at
// 360x748 DPR2 and 1280x720, measures overlap against the message window / choice sheet /
// primary button, and builds a contact sheet per viewport with ImageMagick.
//
// DEV_URL must point at a running dev server (default http://127.0.0.1:5180/).

import { execFile } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5180/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'fx-b';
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
  // Let the map and the HUD settle (tiles, fonts) before the first still.
  await sleep(2200);
}

/** Opens a real event stage from the loaded data (no dice luck needed). */
async function openStage(page) {
  return page.evaluate(() => {
    const game = globalThis.__fableGame;
    const data = globalThis.__fableGameData;
    const state = game?.state;
    if (!game || !data || !state) return null;
    const event =
      data.events.find((evt) => evt.image && (evt.choices ?? []).length >= 2) ??
      data.events.find((evt) => evt.image) ??
      data.events[0];
    game.eventPanel.show(event, state, 'テスト');
    game.eventPanel.setState(state, true, { earlyChoice: true, isMine: true });
    globalThis.__fxEvent = { kind: event.kind, title: event.title };
    return { id: event.id, kind: event.kind, title: event.title, choices: (event.choices ?? []).length };
  });
}

async function hideStage(page) {
  await page.evaluate(() => globalThis.__fableGame?.eventPanel.hide());
  await sleep(200);
}

async function openCitySheet(page) {
  return page.evaluate(() => {
    const game = globalThis.__fableGame;
    const state = game?.state;
    if (!game || !state) return null;
    const node = state.players[state.current]?.nodeId ?? '';
    const cityId = node.startsWith('c:') ? node.slice(2) : state.destination;
    game.onCityTap(cityId);
    return cityId;
  });
}

async function openSettings(page) {
  await page.evaluate(() => globalThis.__fableGame.app.openSettings());
  await waitFor(page, () => visible(page, '.settings-dialog'), { label: 'settings dialog' });
  await page.getByText('演出の派手さ', { exact: true }).scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(100);
}

async function pickIntensity(page, label) {
  await page.locator('.seg-btn').filter({ hasText: new RegExp(`^${label}$`) }).last().click();
  await sleep(120);
}

async function closeModal(page) {
  await page.locator('.modal-close').last().click().catch(async () => {
    await page.keyboard.press('Escape');
  });
  await waitFor(page, () => page.evaluate(() => !document.querySelector('.modal-host .modal-panel')), {
    label: 'modal closed',
    timeout: 10_000,
  }).catch(() => undefined);
}

async function setIntensity(page, label) {
  await openSettings(page);
  await pickIntensity(page, label);
  await closeModal(page);
  const applied = await page.evaluate(() => globalThis.__fableFx?.intensity?.());
  await sleep(80);
  return applied;
}

const boxOf = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
const intersects = (a, b) => !!a && !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

async function measure(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width < 1 || r.height < 1 ? null : { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const painted = [...document.querySelectorAll('.fx-cue-root .fx-cue > *')].map(box).filter(Boolean);
    const msg = box(document.querySelector('.msgwin:not([hidden])'));
    const choiceArea = box(document.querySelector('.event-choice-area'));
    const choice = box(document.querySelector('.event-choice'));
    const primary = box(document.querySelector('.dice-primary')) ?? box(document.querySelector('.bottom-primary-row'));
    const sheetButtons = [...document.querySelectorAll('.property-row button, .city-sheet-footer button, .city-end-buy, .modal-close')]
      .map(box)
      .filter(Boolean);
    const hit = (b) => painted.filter((p) => b && p.left < b.right && p.right > b.left && p.top < b.bottom && p.bottom > b.top).length;
    return {
      painted: painted.length,
      boxes: painted,
      msgOverlap: hit(msg),
      choiceOverlap: hit(choiceArea) + hit(choice),
      primaryOverlap: hit(primary),
      sheetButtonOverlap: sheetButtons.reduce((sum, b) => sum + hit(b), 0),
      msgRect: msg,
      choiceRect: choiceArea ?? choice,
      hasMonopolyBar: !!document.querySelector('.city-modal .city-monopoly-progress'),
      nodes: document.querySelectorAll('.fx-cue-root *').length,
      particles: document.querySelectorAll('.fx-particle').length,
      cueCost: globalThis.__fableFx?.lastCostMs?.() ?? null,
      intensity: document.documentElement.dataset.fxIntensity ?? null,
    };
  });
}

/** Measures the message window's face and name plate for F14. */
async function measureMood(page) {
  return page.evaluate(() => {
    const win = document.querySelector('.msgwin');
    const img = document.querySelector('.msgwin .msgwin-portrait img');
    const name = document.querySelector('.msgwin .msgwin-name');
    const style = name ? getComputedStyle(name) : null;
    const rect = win?.getBoundingClientRect() ?? null;
    return {
      src: img?.getAttribute('src') ?? null,
      mood: img?.dataset.fxMood ?? null,
      nameTransform: style?.transform ?? null,
      msgVisible: !win?.hidden,
      msgRect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
      nodes: document.querySelectorAll('.fx-cue-root *').length,
      intensity: document.documentElement.dataset.fxIntensity ?? null,
    };
  });
}

async function shoot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'allow' });
}

async function capture(page, view, id, dir, at, play, { mood = false, prepare = null } = {}) {
  await page.evaluate(() => globalThis.__fableFx.clear());
  // A local game keeps playing (CPUs act) between stills, so every frame re-establishes the
  // surface it needs. Each prepare is idempotent; when the scene is already right it is ~0 ms.
  if (prepare) await prepare();
  await play();
  if (mood) await page.evaluate((ms) => globalThis.__fableMood?.freeze(ms), at);
  else await page.evaluate((ms) => globalThis.__fableFx.freeze(ms), at);
  const measured = mood ? await measureMood(page) : await measure(page);
  await shoot(page, `${view}_${id}_${dir}_${at}`);
  await page.evaluate(() => globalThis.__fableFx.clear());
  await sleep(50);
  return { at, ...measured };
}

/** True when the event stage is already on screen. */
const stageOpen = (page) => page.evaluate(() => !!document.querySelector('.event-panel.is-open'));

/** Makes sure the stage is open (a CPU turn may have closed it since the last still). */
async function ensureStage(page) {
  if (await stageOpen(page)) return;
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.app.modal.closeAll();
    game.closeCitySheet?.();
  });
  await openStage(page);
  await sleep(320);
}

/** Makes sure the purchase sheet (with its monopoly bar) is open. */
async function ensureSheet(page) {
  const hasBar = await page.evaluate(() => !!document.querySelector('.city-modal .city-monopoly-progress'));
  if (hasBar) return;
  await page.evaluate(() => globalThis.__fableGame.closeCitySheet?.());
  await openCitySheet(page);
  await sleep(340);
}

/** Board-only surface: no stage, no sheet, no modal. */
async function ensureBoard(page) {
  const busy = await page.evaluate(
    () =>
      !!document.querySelector('.event-panel.is-open') ||
      !!document.querySelector('.modal-panel') ||
      !!document.querySelector('.city-modal'),
  );
  if (!busy) return;
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.eventPanel.hide();
    game.closeCitySheet?.();
    game.app.modal.closeAll();
  });
  await sleep(220);
}

async function runCue(page, view, id, spec) {
  const records = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const frames = intensity.dir === 'flashy' ? spec.frames : [spec.peak];
    const rows = [];
    for (const at of frames) {
      rows.push(await capture(page, view, id, intensity.dir, at, spec.play, { prepare: spec.prepare ?? null }));
    }
    records[intensity.label] = { applied, frames: rows };
  }
  await setIntensity(page, '派手');
  return { id, ...records };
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

  const stage = await openStage(page);
  result.stage = stage;
  await sleep(450);
  const actor = await page.evaluate(() => globalThis.__fableGame?.state?.current ?? 0);
  result.actor = actor;

  // ---- F07 / F03 on the open stage -------------------------------------------------
  result.cues.eventEntrance = await runCue(page, viewName, 'f07-event-entrance', {
    frames: [40, 130, 260, 430],
    peak: 200,
    prepare: () => ensureStage(page),
    play: () =>
      page.evaluate(() => {
        const game = globalThis.__fableGame;
        const evt = globalThis.__fxEvent ?? { kind: 'news', title: 'テスト' };
        globalThis.__fableFx.play({ kind: 'eventEntrance', eventKind: evt.kind, title: evt.title });
      }),
  });
  result.cues.eventResult = await runCue(page, viewName, 'f03-event-result', {
    frames: [50, 160, 450, 900],
    peak: 400,
    prepare: () => ensureStage(page),
    play: () =>
      page.evaluate(() => {
        const game = globalThis.__fableGame;
        const id = game.state.current;
        globalThis.__fableFx.play({
          kind: 'eventResult',
          actorId: id,
          update: [
            { t: 'cash', playerId: id, delta: 64, reason: 'イベント' },
            { t: 'event_close' },
          ],
          actorCash: game.state.players[id]?.cash ?? 0,
        });
      }),
  });
  result.stageAfter = await leftovers(page);
  await hideStage(page);

  // ---- F09 / F10 / F13 / F14 on the board -----------------------------------------
  result.cues.buyout = await runCue(page, viewName, 'f09-buyout', {
    frames: [50, 170, 380, 720],
    peak: 330,
    prepare: () => ensureBoard(page),
    play: () =>
      page.evaluate(() => {
        const id = globalThis.__fableGame.state.current;
        globalThis.__fableFx.play({
          kind: 'buyout',
          buyerId: id,
          sellerId: (id + 1) % 4,
          propertyName: '真鍮の羅針盤工房',
          amount: 120,
          brokeMonopoly: true,
        });
      }),
  });
  result.cues.piperFog = await runCue(page, viewName, 'f10-piper-fog', {
    frames: [50, 180, 380, 700],
    peak: 300,
    prepare: () => ensureBoard(page),
    play: () =>
      page.evaluate(() => {
        const id = globalThis.__fableGame.state.current;
        globalThis.__fableFx.play({ kind: 'piperFog', level: 3, holderId: id });
      }),
  });
  result.cues.cardUse = await runCue(page, viewName, 'f13-card-use', {
    frames: [60, 170, 330, 560],
    peak: 330,
    prepare: () => ensureBoard(page),
    play: () =>
      page.evaluate(() =>
        globalThis.__fableFx.play({ kind: 'cardUse', cardId: 'pegasus', cardKind: 'move', name: '飛行機チケット' }),
      ),
  });

  // F14: a real message window line, then the mood seam (one line per intensity, so a
  // settings round trip never fights the manual-wait window).
  result.moodCharacterId = await page.evaluate(
    (id) => globalThis.__fableGame.state.players[id]?.characterId ?? 'aka_oni',
    actor,
  );
  result.cues.mood = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    // Each still gets its own line: the engine may have advanced past the previous one.
    const showLine = () =>
      page.evaluate((characterId) => {
        const game = globalThis.__fableGame;
        game.msgWindow.clear();
        game.msgWindow.show({
          speaker: 'self',
          name: 'あなた',
          text: 'これは表情の確認用の台詞です。',
          sprite: `/assets/chars/${characterId}.webp`,
          autoAdvance: false,
        });
      }, result.moodCharacterId);
    await showLine();
    await waitFor(page, () => visible(page, '.msgwin'), { label: 'msgwin' });
    const frames = intensity.dir === 'flashy' ? [30, 130, 240, 330] : [130];
    const rows = [];
    for (const at of frames) {
      rows.push(
        await capture(
          page,
          viewName,
          'f14-msgwin-mood',
          intensity.dir,
          at,
          () => page.evaluate((id) => globalThis.__fableMood.use('joy', id), result.moodCharacterId),
          { mood: true, prepare: showLine },
        ),
      );
    }
    result.cues.mood[intensity.label] = { applied, frames: rows };
    await page.evaluate(() => globalThis.__fableGame.msgWindow.clear());
  }
  await setIntensity(page, '派手');
  result.boardAfter = await leftovers(page);

  // ---- F02 on the open purchase sheet ---------------------------------------------
  // The settings dialog and the city sheet share the modal host, so the intensity is chosen
  // first and the sheet is re-opened for each pass.
  result.cues.monopoly = {};
  for (const intensity of INTENSITIES) {
    const applied = await setIntensity(page, intensity.label);
    const cityId = await openCitySheet(page);
    result.cityId = cityId;
    const sheet = await waitFor(page, () => visible(page, '.city-modal'), {
      label: 'city sheet',
      timeout: 20_000,
    }).catch(() => false);
    result.sheetOpen = sheet;
    if (!sheet) break;
    await sleep(320);
    const cityName = await page.evaluate(
      () => document.querySelector('.city-modal .city-hero-name')?.textContent?.trim() ?? 'テスト市',
    );
    result.cueCityName = cityName;
    const frames = intensity.dir === 'flashy' ? [40, 180, 330, 560] : [330];
    const rows = [];
    for (const at of frames) {
      const cityNameNow = await page.evaluate(
        () => document.querySelector('.city-modal .city-hero-name')?.textContent?.trim() ?? null,
      );
      rows.push(
        await capture(
          page,
          viewName,
          'f02-monopoly',
          intensity.dir,
          at,
          () =>
            page.evaluate(
              ({ id, city }) => {
                const game = globalThis.__fableGame;
                globalThis.__fableFx.play({
                  kind: 'monopoly',
                  playerId: id,
                  cityName: city,
                  characterId: game.state.players[id]?.characterId ?? '',
                  propertyCount: 3,
                });
              },
              { id: actor, city: cityNameNow ?? cityName },
            ),
          { prepare: () => ensureSheet(page) },
        ),
      );
    }
    result.cues.monopoly[intensity.label] = { applied, frames: rows };
    result.sheetAfter = await leftovers(page);
    await page.evaluate(() => globalThis.__fableGame.closeCitySheet?.());
    await sleep(250);
  }

  // F02 without a sheet (a CPU's monopoly): the ribbon hangs over the owner's token.
  await setIntensity(page, '派手');
  await ensureBoard(page);
  result.cues.monopolyBoard = await runCue(page, viewName, 'f02-monopoly-board', {
    frames: [40, 180, 330, 520],
    peak: 330,
    prepare: () => ensureBoard(page),
    play: () =>
      page.evaluate(() => {
        const id = globalThis.__fableGame.state.current;
        globalThis.__fableFx.play({
          kind: 'monopoly',
          playerId: id,
          cityName: 'アトランティス',
          characterId: globalThis.__fableGame.state.players[id]?.characterId ?? '',
          propertyCount: 4,
        });
      }),
  });
  await setIntensity(page, '派手');

  await context.close();
  return result;
}

/** One contact sheet per viewport: rows = cues, columns = 派手 x4, 標準, 控えめ. */
async function contactSheet(view) {
  const files = await readdir(OUT);
  const order = [
    ['f07-event-entrance', 'F07 開幕ワイプ＋見出し'],
    ['f03-event-result', 'F03 結果スタンプ'],
    ['f02-monopoly', 'F02 独占リボン'],
    ['f02-monopoly-board', 'F02 独占リボン（盤面）'],
    ['f09-buyout', 'F09 買収カットイン'],
    ['f10-piper-fog', 'F10 取り立て屋の霧'],
    ['f13-card-use', 'F13 カード使用'],
    ['f14-msgwin-mood', 'F14 窓の表情'],
  ];
  const prefixes = {
    'f07-event-entrance': [40, 130, 260, 430],
    'f03-event-result': [50, 160, 450, 900],
    'f02-monopoly': [40, 180, 330, 560],
    'f02-monopoly-board': [40, 180, 330, 520],
    'f09-buyout': [50, 170, 380, 720],
    'f10-piper-fog': [50, 180, 380, 700],
    'f13-card-use': [60, 170, 330, 560],
    'f14-msgwin-mood': [30, 130, 240, 330],
  };
  const peaks = {
    'f07-event-entrance': 200,
    'f03-event-result': 400,
    'f02-monopoly': 330,
    'f02-monopoly-board': 330,
    'f09-buyout': 330,
    'f10-piper-fog': 300,
    'f13-card-use': 330,
    'f14-msgwin-mood': 130,
  };
  const tiles = [];
  const labels = [];
  for (const [id, label] of order) {
    for (const at of prefixes[id]) {
      const name = `${view}_${id}_flashy_${at}.png`;
      if (files.includes(name)) {
        tiles.push(path.join(OUT, name));
        labels.push(`${label} 派手 ${at}ms`);
      }
    }
    for (const [dir, ja] of [
      ['standard', '標準'],
      ['calm', '控えめ'],
    ]) {
      const name = `${view}_${id}_${dir}_${peaks[id]}.png`;
      if (files.includes(name)) {
        tiles.push(path.join(OUT, name));
        labels.push(`${label} ${ja} ${peaks[id]}ms`);
      }
    }
  }
  if (tiles.length === 0) return null;
  const out = path.join(OUT, `contact-sheet-${view}.png`);
  await runMagick('magick', [
    'montage',
    ...tiles,
    '-tile',
    '6x',
    '-geometry',
    view === 'phone' ? '184x382+4+4' : '306x172+5+5',
    '-background',
    '#f3e9d2',
    '-label',
    '%f',
    out,
  ]).catch(async (error) => {
    // No default font: fall back to a plain grid (the JSON keeps the labels).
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
    ]).catch(() => {
      throw error;
    });
  });
  return { out, tiles: tiles.length, labels };
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const runs = [];
try {
  for (const view of REQUESTED) {
    runs.push(await runView(browser, view));
    await writeFile(path.join(OUT, 'showcase-b.partial.json'), JSON.stringify({ label: LABEL, runs }, null, 2));
  }
} finally {
  await browser.close();
}
const sheets = {};
for (const view of REQUESTED) sheets[view] = await contactSheet(view).catch((error) => ({ error: String(error) }));
await writeFile(
  path.join(OUT, 'showcase-b.json'),
  JSON.stringify({ label: LABEL, at: new Date().toISOString(), runs, sheets }, null, 2),
);

const summary = runs.map((run) => {
  const overlap = (group) =>
    Object.fromEntries(
      Object.entries(group ?? {})
        .filter(([, data]) => Array.isArray(data?.frames))
        .map(([intensity, data]) => [
          intensity,
          {
            msg: data.frames.reduce((max, f) => Math.max(max, f.msgOverlap ?? 0), 0),
            choices: data.frames.reduce((max, f) => Math.max(max, f.choiceOverlap ?? 0), 0),
            primary: data.frames.reduce((max, f) => Math.max(max, f.primaryOverlap ?? 0), 0),
            sheetButtons: data.frames.reduce((max, f) => Math.max(max, f.sheetButtonOverlap ?? 0), 0),
            maxNodes: Math.max(...data.frames.map((f) => f.nodes ?? 0)),
            maxParticles: Math.max(...data.frames.map((f) => f.particles ?? 0)),
          },
        ]),
    );
  const cues = {};
  for (const [id, data] of Object.entries(run.cues)) {
    if (id === 'mood') {
      cues[id] = Object.fromEntries(
        Object.entries(data).map(([intensity, entry]) => [
          intensity,
          {
            src: entry.frames[0]?.src ?? null,
            mood: entry.frames[0]?.mood ?? null,
            transform: entry.frames.map((f) => f.nameTransform),
          },
        ]),
      );
      continue;
    }
    cues[id] = overlap(data);
  }
  return {
    view: run.view,
    stage: run.stage,
    sheetOpen: run.sheetOpen,
    cues,
    leftovers: { stage: run.stageAfter, board: run.boardAfter, sheet: run.sheetAfter },
    errors: run.errors.slice(0, 6),
  };
});
console.log(JSON.stringify({ sheets, summary }, null, 2));
