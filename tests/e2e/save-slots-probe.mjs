// Save-slot probe (report 116).
//
// Solo flow on a 360x748 touch viewport and on PC:
//   1. legacy `fable.local` migrates into a manual slot
//   2. start game A, play a few turns, save into slot 2
//   3. start game B; A's autosave still exists (one autosave per game)
//   4. load slot 2 and compare round/month/cash/node with the saved snapshot
//   5. rename and delete work
//   6. export to a JSON file, delete the slots, import the file back (round-trip)
//   7. a corrupt import is refused with a visible message
//   8. no horizontal overflow in the save list at 360 px or on PC
//
// Usage: node tests/e2e/save-slots-probe.mjs [--port=5297] [--views=phone,pc] [--keep] [--build=1]
//   --build=1 serves a QA build (`vite build --mode qa`) through `vite preview`; use it when other
//   work is editing the sources, because dev-server HMR reloads the page under the probe mid-game.
//   The QA mode keeps the `?debug=game` handle; the Pages build strips it.
// Artifacts: .tmp/e2e/report116/<view>/*.png, export-<view>.json, report.json

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const PORT = Number(args.get('port') ?? 5297);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, '.tmp/e2e/report116');
const KEEP = args.get('keep') === '1';
const BUILD = args.get('build') === '1';
const VIEWS = (
  args.get('views') ?? 'phone,pc'
)
  .split(',')
  .map((name) => {
    if (name === 'phone') {
      return { name: 'phone', width: 360, height: 748, dpr: 2, touch: true };
    }
    if (name === 'pc') {
      return { name: 'pc', width: 1280, height: 720, dpr: 1, touch: false };
    }
    const [width, height] = name.split('x').map(Number);
    return { name, width, height, dpr: 1, touch: false };
  });

await mkdir(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 90_000, interval = 120, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(`timeout waiting for ${label}${last ? ` (${last.message})` : ''}`);
}

async function runToEnd(command, commandArgs, label) {
  const child = spawn(command, commandArgs, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    output += String(chunk);
  });
  const code = await new Promise((resolve) => child.on('close', resolve));
  if (code !== 0) throw new Error(`${label} failed (${code}): ${output.slice(-1200)}`);
  return output;
}

async function startServer() {
  const configPath = path.join(ROOT, '.tmp/e2e/save-probe.vite.config.mts');
  if (BUILD) {
    // QA mode keeps `?debug=game` (`__fableGame`); a plain `vite build` strips it.
    await runToEnd(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--mode', 'qa'], 'vite build:qa');
  } else {
    // Parallel agents save sources while this probe runs; dev-server HMR would reload the page
    // mid-game. This config keeps Vite but turns off HMR and the file watcher.
    await writeFile(
      configPath,
      [
        '// Probe-only config: no HMR and no file watcher (see tests/e2e/save-slots-probe.mjs).',
        "import { defineConfig } from 'vite';",
        "import base from '../../vite.config';",
        '// vite.config exports a function (it needs the mode); resolve it for the dev server.',
        'const resolved = (typeof base === \'function\'',
        "  ? base({ mode: 'development', command: 'serve' })",
        '  : base) as { server?: Record<string, unknown> };',
        'export default defineConfig({',
        '  ...resolved,',
        '  server: { ...(resolved.server ?? {}), hmr: false, watch: null },',
        '} as never);',
        '',
      ].join('\n'),
    );
  }
  const child = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      ...(BUILD ? ['preview'] : ['--config', configPath]),
      '--host',
      '127.0.0.1',
      '--port',
      String(PORT),
      '--strictPort',
    ],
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
      if (child.exitCode !== null) throw new Error(`vite server exited: ${output.slice(-400)}`);
      try {
        return (await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok;
      } catch {
        return false;
      }
    },
    { timeout: 240_000, label: BUILD ? 'vite preview' : 'vite dev server' },
  );
  return child;
}

/** One human action, driven through the real UI where it is stable and the session otherwise. */
function stepHuman() {
  const g = globalThis.__fableGame;
  const s = g?.state;
  if (!g || !s) return { waiting: true };
  if (s.phase.t === 'game_over') return { done: true };
  if (g.fxBusy || g.fxPlayer?.busy) {
    return { acted: 'fx' };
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
      const pick = cityChips[0] ?? chips[0];
      if (!pick) return { waiting: true };
      pick.click();
      const btn = document.querySelector('.game-screen .dice-primary');
      if (btn && !btn.disabled) {
        btn.click();
        return { acted: 'move' };
      }
      g.sendAction({ t: 'move', nodeId: pick.dataset.nodeId });
      return { acted: 'move-api' };
    }
    case 'buy':
      g.sendAction({ t: 'end_buy' });
      return { acted: 'buy' };
    case 'shop':
      g.sendAction({ t: 'end_shop' });
      return { acted: 'shop' };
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
    case 'year_end':
      g.sendAction({ t: 'ack' });
      return { acted: 'year_end' };
    default:
      return { waiting: true };
  }
}

const readStorage = () => {
  const index = JSON.parse(localStorage.getItem('fable.save.v2.index') ?? '{"v":1,"saves":[]}');
  return {
    index,
    keys: Object.keys(localStorage).filter((key) => key.startsWith('fable.save.v2.')),
    legacy: localStorage.getItem('fable.local') !== null,
  };
};

const readRoomState = (saveId) => {
  const raw = localStorage.getItem(`fable.save.v2.${saveId}`);
  if (!raw) return null;
  const payload = JSON.parse(raw);
  const room = JSON.parse(payload.room);
  const state = room.state;
  return {
    room: payload.room,
    summary: payload.summary,
    round: state?.round ?? null,
    year: state?.year ?? null,
    month: state?.month ?? null,
    current: state?.current ?? null,
    cash: state?.players?.map((player) => player.cash) ?? [],
    nodes: state?.players?.map((player) => player.nodeId) ?? [],
  };
};

async function startSolo(page, years = 20) {
  await page.goto(`${BASE}/?speed=8&debug=game`, { waitUntil: 'domcontentloaded' });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await page.locator('.setup-screen').waitFor({ timeout: 40_000 });
  const yearButton = page
    .locator('.seg[aria-label="ゲーム年数"] button')
    .filter({ hasText: `${years}年` })
    .first();
  if (await yearButton.count()) await yearButton.click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await waitFor(() => page.evaluate(() => window.__fableGame?.state?.players?.length >= 4), {
    timeout: 25_000,
    label: 'four players',
  });
  await sleep(400);
}

async function playTurns(page, count, timeoutMs = 90_000) {
  const startRound = await page.evaluate(() => window.__fableGame?.state?.round ?? 0);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const status = await page.evaluate(stepHuman);
    if (status.done) return { done: true };
    const round = await page.evaluate(() => window.__fableGame?.state?.round ?? 0);
    if (round >= startRound + count) return { round };
    await sleep(status.acted === 'fx' ? 80 : status.acted ? 110 : 220);
  }
  throw new Error(`could not play ${count} turns`);
}

async function openGameMenu(page) {
  await page.evaluate(() => window.__fableGame?.app?.modal?.closeAll?.());
  await sleep(120);
  try {
    await page.locator('.top-action-menu').click({ timeout: 4000 });
  } catch {
    // A full-screen event stage can cover the HUD; the menu action is the same code path.
    await page.evaluate(() => window.__fableGame?.openMenu?.());
  }
  await page.locator('.game-menu-item').first().waitFor({ timeout: 10_000 });
}

async function goTitle(page) {
  await openGameMenu(page);
  await page.locator('.game-menu-item').filter({ hasText: 'タイトルへ' }).first().click();
  await page.locator('.modal-body .btn-red').filter({ hasText: 'タイトルへ' }).first().click();
  await page.locator('.title-screen').waitFor({ timeout: 20_000 });
  await sleep(350);
}

async function openSaveManager(page) {
  await page.locator('.title-small-btn').filter({ hasText: 'セーブデータ' }).first().click();
  await page.locator('.modal-panel .save-manager').waitFor({ timeout: 15_000 });
  await sleep(250);
}

async function closeTopModal(page) {
  const close = page.locator('.modal-panel .modal-close').last();
  if (await close.count()) await close.click();
  await sleep(200);
}

async function saveToSlot(page, slotIndex, label, onPicker, options = {}) {
  await openGameMenu(page);
  await page.locator('.game-menu-item').filter({ hasText: 'セーブ' }).first().click();
  await page.locator('.save-picker').waitFor({ timeout: 10_000 });
  if (onPicker) await onPicker();
  const card = page.locator('.save-list .save-card, .save-list .save-empty').nth(slotIndex - 1);
  const occupied = await card.evaluate((el) => el.classList.contains('save-card'));
  if (occupied) {
    await card.locator('.save-action').first().click();
  } else {
    await card.click();
  }
  await page.locator('.save-confirm .save-label-input').waitFor({ timeout: 10_000 });
  let overwriteWarning = false;
  if (options.expectOverwrite) {
    const warning = page.locator('.save-confirm .save-warning-box');
    await warning.waitFor({ timeout: 10_000 });
    overwriteWarning = (await warning.textContent())?.includes('上書き') === true;
    if (options.onOverwritePrompt) await options.onOverwritePrompt();
  }
  await page.locator('.save-confirm .save-label-input').fill(label);
  await page
    .locator('.save-confirm .confirm-actions button')
    .filter({ hasText: /セーブ/ })
    .last()
    .click();
  await page.locator('.toast').filter({ hasText: 'セーブしました' }).first().waitFor({ timeout: 15_000 });
  await closeTopModal(page);
  return { overwriteWarning };
}

async function loadSaveFromManager(page, predicate, beforeClick) {
  const cards = page.locator('.save-manager .save-card');
  const count = await cards.count();
  for (let index = 0; index < count; index += 1) {
    const card = cards.nth(index);
    const text = (await card.textContent()) ?? '';
    if (!predicate(text)) continue;
    if (beforeClick) await beforeClick();
    await card.locator('.save-action').filter({ hasText: '読み込む' }).first().click();
    return true;
  }
  throw new Error('save card not found in manager');
}

/**
 * Capture the first state the resumed GameScreen adopts. CPU turns resume within ~50 ms at
 * speed=8, so comparing later would race the first CPU action.
 */
async function armAdoptionCapture(page) {
  await page.evaluate(() => {
    const previous = globalThis.__fableGame ?? null;
    globalThis.__previousFableGame = previous;
    globalThis.__adoptedState = null;
    const started = Date.now();
    const timer = setInterval(() => {
      const game = globalThis.__fableGame;
      if (game && game !== previous && game.state && !globalThis.__adoptedState) {
        const state = game.state;
        globalThis.__adoptedState = {
          round: state.round,
          year: state.year,
          month: state.month,
          cash: state.players.map((player) => player.cash),
        };
      }
      if (globalThis.__adoptedState || Date.now() - started > 30_000) clearInterval(timer);
    }, 5);
  });
}

const results = [];
function check(name, condition, detail = null) {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) console.log(`  ✗ ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  else console.log(`  ✓ ${name}`);
}

async function measureOverflow(page) {
  return page.evaluate(() => {
    const measure = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      return {
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        overflows: el.scrollWidth > el.clientWidth + 1,
      };
    };
    const actions = [
      ...document.querySelectorAll('.save-manager .save-action, .save-manager .save-footer .btn'),
    ].map((el) => {
      const rect = el.getBoundingClientRect();
      return { text: (el.textContent ?? '').trim(), width: Math.round(rect.width), height: Math.round(rect.height) };
    });
    return {
      doc: measure('body'),
      modalBody: measure('.modal-panel .modal-body'),
      list: measure('.save-list'),
      actions,
      minActionHeight: actions.length > 0 ? Math.min(...actions.map((action) => action.height)) : 0,
    };
  });
}

async function shot(page, view, name) {
  const dir = path.join(OUT, view.name);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  await page.screenshot({ path: file });
  return path.relative(ROOT, file);
}

async function runView(browser, view) {
  console.log(`\n=== ${view.name} (${view.width}x${view.height} @${view.dpr}) ===`);
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.dpr,
    isMobile: view.touch,
    hasTouch: view.touch,
    acceptDownloads: true,
    locale: 'ja-JP',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const shots = [];

  await page.goto(`${BASE}/?debug=game`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!document.querySelector('.title-screen'), null, { timeout: 60_000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.title-screen').waitFor({ timeout: 60_000 });
  shots.push(await shot(page, view, '00-title'));

  // ---------------------------------------------------------------- game A
  await startSolo(page);
  await playTurns(page, 3);
  const gameA = await page.evaluate(() => {
    const state = window.__fableGame.state;
    return { round: state.round, year: state.year, month: state.month, cash: state.players[0].cash };
  });
  await saveToSlot(page, 2, `${view.name} スロット2`, async () => {
    shots.push(await shot(page, view, '01-save-picker'));
  });
  const afterSave = await page.evaluate(readStorage);
  const manual2 = afterSave.index.saves.find((save) => save.id === 'manual:2');
  check(`${view.name}: slot 2 written`, !!manual2, manual2?.label);

  // Overwrite confirmation: writing to an occupied slot must warn before replacing it.
  const finalLabel = `${view.name} 上書き`;
  const overwrite = await saveToSlot(page, 2, finalLabel, null, {
    expectOverwrite: true,
    onOverwritePrompt: async () => {
      shots.push(await shot(page, view, '01b-overwrite-confirm'));
    },
  });
  check(`${view.name}: occupied slot shows an overwrite confirm`, overwrite.overwriteWarning);
  const afterOverwrite = await page.evaluate(readStorage);
  check(
    `${view.name}: overwrite replaces the slot label`,
    afterOverwrite.index.saves.find((save) => save.id === 'manual:2')?.label === finalLabel,
    afterOverwrite.index.saves.find((save) => save.id === 'manual:2')?.label,
  );
  const savedState = await page.evaluate(readRoomState, 'manual:2');
  check(
    `${view.name}: saved snapshot has game state`,
    !!savedState && savedState.round >= gameA.round,
    savedState && { round: savedState.round, cash: savedState.cash[0] },
  );

  // ---------------------------------------------------------------- game B
  await goTitle(page);
  await startSolo(page);
  await playTurns(page, 2);
  const afterB = await page.evaluate(readStorage);
  const autos = afterB.index.saves.filter((save) => save.kind === 'auto');
  check(`${view.name}: two autosaves (A and B)`, autos.length === 2, autos.map((save) => save.gameId));
  check(
    `${view.name}: game A autosave survived game B`,
    afterB.index.saves.some((save) => save.kind === 'auto' && save.gameId === savedState?.summary.gameId),
  );

  // ---------------------------------------------------------------- load slot 2
  await goTitle(page);
  await openSaveManager(page);
  shots.push(await shot(page, view, '02-save-manager'));
  const overflow = await measureOverflow(page);
  check(
    `${view.name}: save list has no horizontal overflow`,
    !overflow.list?.overflows && !overflow.modalBody?.overflows,
    overflow,
  );
  check(
    `${view.name}: save actions are touch sized (>=40px)`,
    overflow.minActionHeight >= 40,
    { minActionHeight: overflow.minActionHeight, actions: overflow.actions },
  );
  await loadSaveFromManager(page, (text) => text.includes('スロット 2'), () => armAdoptionCapture(page));
  await page.waitForFunction(
    () => !!globalThis.__fableGame && globalThis.__fableGame !== globalThis.__previousFableGame,
    null,
    { timeout: 20_000 },
  );
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await waitFor(() => page.evaluate(() => !!globalThis.__adoptedState), {
    timeout: 20_000,
    label: 'resumed state adopted',
  });
  const loaded = await page.evaluate(() => globalThis.__adoptedState);
  check(
    `${view.name}: loaded turn matches slot 2`,
    loaded.round === savedState.round && loaded.month === savedState.month,
    { loaded, saved: { round: savedState.round, month: savedState.month } },
  );
  check(
    `${view.name}: loaded money matches slot 2`,
    JSON.stringify(loaded.cash) === JSON.stringify(savedState.cash),
    { loaded: loaded.cash, saved: savedState.cash },
  );
  shots.push(await shot(page, view, '03-loaded-game'));

  // ---------------------------------------------------------------- export
  await goTitle(page);
  await openSaveManager(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.save-footer .btn').filter({ hasText: 'ファイルに書き出す' }).first().click(),
  ]);
  const exportPath = path.join(OUT, `export-${view.name}.json`);
  await download.saveAs(exportPath);
  const exported = JSON.parse(await readFile(exportPath, 'utf8'));
  check(`${view.name}: export contains every save`, exported.saves.length === afterB.index.saves.length, exported.saves.length);

  // ---------------------------------------------------------------- rename
  const manualCard = page.locator('.save-manager .save-card').filter({ hasText: 'スロット 2' }).first();
  await manualCard.locator('.save-action').filter({ hasText: '名前' }).first().click();
  await page.locator('.save-confirm .save-label-input').fill('名前を変えた');
  await page.locator('.save-confirm .confirm-actions button').filter({ hasText: '保存' }).first().click();
  await sleep(300);
  const afterRename = await page.evaluate(readStorage);
  check(
    `${view.name}: rename updates the slot`,
    afterRename.index.saves.find((save) => save.id === 'manual:2')?.label === '名前を変えた',
  );
  shots.push(await shot(page, view, '04-renamed'));

  // ---------------------------------------------------------------- delete + import
  const renamedCard = page.locator('.save-manager .save-card').filter({ hasText: 'スロット 2' }).first();
  await renamedCard.locator('.save-action').filter({ hasText: '削除' }).first().click();
  await page.locator('.confirm-actions .btn-red').filter({ hasText: '削除する' }).first().click();
  await sleep(350);
  const afterDelete = await page.evaluate(readStorage);
  check(
    `${view.name}: delete removes the slot`,
    !afterDelete.index.saves.some((save) => save.id === 'manual:2'),
  );

  const fileInput = page.locator('.save-file-input');
  await fileInput.setInputFiles(exportPath);
  await waitFor(
    () =>
      page.evaluate(() => {
        const index = JSON.parse(localStorage.getItem('fable.save.v2.index') ?? '{"saves":[]}');
        return index.saves.some((save) => save.id === 'manual:2');
      }),
    { timeout: 15_000, label: 'imported slot 2' },
  );
  const afterImport = await page.evaluate(readStorage);
  const importedRooms = await page.evaluate(() => {
    const index = JSON.parse(localStorage.getItem('fable.save.v2.index') ?? '{"saves":[]}');
    return index.saves
      .filter((save) => save.kind === 'manual')
      .map((save) => JSON.parse(localStorage.getItem(`fable.save.v2.${save.id}`)).room)
      .sort();
  });
  const exportedRooms = exported.saves.map((save) => save.room).sort();
  check(
    `${view.name}: import round-trips the room payload`,
    JSON.stringify(importedRooms) === JSON.stringify(exportedRooms),
    { imported: importedRooms.length, exported: exportedRooms.length, importedSize: importedRooms[0]?.length },
  );
  // The export predates the rename, so the saved manual label is the one typed in the picker.
  const importedLabelled = afterImport.index.saves.find((save) => save.label === `${view.name} 上書き`);
  check(
    `${view.name}: imported save keeps the label`,
    !!importedLabelled,
    afterImport.index.saves.filter((save) => save.kind === 'manual').map((save) => `${save.id}:${save.label}`),
  );
  shots.push(await shot(page, view, '05-imported'));

  // ---------------------------------------------------------------- bad import
  const badPath = path.join(OUT, `bad-${view.name}.json`);
  await writeFile(badPath, '{"app":"fable-tycoon","v":2,"kind":"saves","saves":[{"summary":{},"room":"{}"}]}');
  await fileInput.setInputFiles(badPath);
  await waitFor(
    () =>
      page.evaluate(() => {
        const feedback = document.querySelector('.save-feedback');
        return !!feedback && feedback.textContent.length > 0;
      }),
    { timeout: 10_000, label: 'bad import feedback' },
  );
  const badText = await page.locator('.save-feedback').first().textContent();
  check(`${view.name}: corrupt import is refused with a message`, !!badText && badText.length > 0, badText);

  // ---------------------------------------------------------------- legacy migration
  await page.evaluate(() => {
    const index = JSON.parse(localStorage.getItem('fable.save.v2.index'));
    const manual = index.saves.find((save) => save.kind === 'manual');
    const payload = JSON.parse(localStorage.getItem(`fable.save.v2.${manual.id}`));
    localStorage.setItem(
      'fable.local',
      JSON.stringify({ v: 1, boardVersion: payload.summary.boardVersion, room: payload.room }),
    );
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('fable.save.v2.')) localStorage.removeItem(key);
    }
  });
  await page.goto(`${BASE}/?debug=game`, { waitUntil: 'domcontentloaded' });
  await page.locator('.title-screen').waitFor({ timeout: 60_000 });
  await sleep(500);
  const migrated = await page.evaluate(readStorage);
  check(
    `${view.name}: legacy fable.local migrates into a slot`,
    migrated.index.saves.some((save) => save.kind === 'manual' && save.label === '引きつぎ'),
    migrated.index.saves.map((save) => `${save.id}:${save.label}`),
  );
  check(`${view.name}: legacy key is consumed`, migrated.legacy === false);
  await openSaveManager(page);
  shots.push(await shot(page, view, '06-legacy-migrated'));
  await closeTopModal(page);
  shots.push(await shot(page, view, '07-title-with-saves'));

  check(`${view.name}: no page errors`, errors.length === 0, errors.slice(0, 3));
  await context.close();
  return { view: view.name, shots, checks: results.filter((entry) => entry.name.startsWith(`${view.name}:`)) };
}

// ---------------------------------------------------------------- main

const chromeBusy = await new Promise((resolve) => {
  const probe = spawn('pgrep', ['-f', 'chrome-headless|chrome.*--headless|firefox|webkit'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let out = '';
  probe.stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  probe.on('close', (code) => resolve(code === 0 ? out.trim() : ''));
});
if (chromeBusy) {
  console.error(`browser already running, aborting: ${chromeBusy}`);
  process.exit(2);
}

const server = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const perView = [];
try {
  for (const view of VIEWS) {
    perView.push(await runView(browser, view));
  }
} finally {
  await browser.close();
  if (KEEP) {
    console.log(`vite server left running on ${BASE} (--keep=1)`);
  } else {
    server.kill();
  }
}

const payload = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  views: perView,
  checks: results,
  passed: results.filter((entry) => entry.ok).length,
  failed: results.filter((entry) => !entry.ok).length,
};
await writeFile(path.join(OUT, 'report.json'), JSON.stringify(payload, null, 2));
console.log(`\n${payload.passed} passed, ${payload.failed} failed`);
console.log(`report: ${path.relative(ROOT, path.join(OUT, 'report.json'))}`);
if (payload.failed > 0) process.exit(1);