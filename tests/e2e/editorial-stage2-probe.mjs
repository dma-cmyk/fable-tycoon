// やり込み要素 第2段階（名鑑・旅券・特別号）の実ブラウザ検証。
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/editorial-stage2-probe.mjs
//
// 1. 第1段階の DB 版1 を同じプロファイルに置き、版2へ加算移行しても記録が残ることを確認。
// 2. 名鑑・旅券の記録表示（PC 1568x765 / スマホ縦 390x844・380x675 / 横 844x390）。
// 3. 特別号3本を画面から開始し、開始値・通常順位とメダルの別表示・再挑戦・退出を確認。
// 4. 通常の設定・オンライン入口に特別号が無いこと、特別号が通常セーブを作らないことを確認。
//
// 開発サーバー（vite dev, port 5195）を自分で起動し、QAフック __fableGame で実セッションを操作する。
// スクリーンショットと report.json は .tmp/e2e/editorial-stage2/ に置く。

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(
  process.argv.find((arg) => arg.startsWith('--port='))?.slice('--port='.length) ?? 5195,
);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/editorial-stage2');
const VIEWPORTS = {
  pc: { width: 1568, height: 765, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  m390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  m380: { width: 380, height: 675, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  land: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const SCENARIO_NAMES = { 'port-ledger': '港湾会計', 'debt-escape': '借金地獄', 'ai-boom': 'AIバブル' };
const SCENARIO_STARTS = { 'port-ledger': 'amsterdam', 'debt-escape': 'osaka', 'ai-boom': 'tokyo' };
const SCENARIO_YEARS = { 'port-ledger': 3, 'debt-escape': 1, 'ai-boom': 3 };
const SCENARIO_CARDS = {
  'port-ledger': ['express2'],
  'debt-escape': ['bailout'],
  'ai-boom': ['express2'],
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const errors = [];
const timings = {};

function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(message) {
  errors.push(message);
  console.error('ERROR', message);
}

function watch(page, label) {
  page.on('pageerror', (error) => fail(`${label}: pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/AudioContext|autoplay|play\(\) failed|Failed to load resource/i.test(text)) return;
    fail(`${label}: console error: ${text}`);
  });
}

async function startDevServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited: ${log.slice(-500)}`);
    try {
      if ((await fetch(BASE, { signal: AbortSignal.timeout(800) })).ok) return child;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  child.kill('SIGTERM');
  throw new Error(`vite dev server timeout: ${log.slice(-500)}`);
}

async function makeContext(browser, viewport = VIEWPORTS.pc) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    isMobile: viewport.isMobile,
    hasTouch: viewport.hasTouch,
    acceptDownloads: true,
  });
  await context.addInitScript(() => {
    const key = 'fable.ui.settings';
    const current = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...current, fxSpeed: 16, autoAdvance: true, pacing: 'brisk' }));
  });
  return context;
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function waitTitle(page) {
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
}

async function openEditorial(page) {
  if (await page.locator('.editorial-screen').count()) return;
  await waitTitle(page);
  await page.getByRole('button', { name: '編集部' }).click();
  await page.waitForSelector('.editorial-screen');
  await page.waitForFunction(
    () => document.querySelectorAll('.editorial-tab').length === 6,
    null,
    { timeout: 15_000 },
  );
}

async function tab(page, name) {
  await page.locator(`.editorial-tab[data-tab="${name}"]`).click();
  await page.waitForTimeout(120);
}

async function seedVersion1(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      const request = indexedDB.deleteDatabase('fable-tycoon.editorial');
      request.onsuccess = resolve;
      request.onerror = resolve;
      request.onblocked = resolve;
    });
    const request = indexedDB.open('fable-tycoon.editorial', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('editions', { keyPath: 'gameId' });
      db.createObjectStore('clippings', { keyPath: 'eventId' });
      db.createObjectStore('cities', { keyPath: 'cityId' });
    };
    await new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(['editions', 'clippings', 'cities'], 'readwrite');
        tx.objectStore('editions').put({
          gameId: 'seed-stage1',
          createdAt: 1,
          rules: 'normal:1',
          years: 3,
          cpuLv1: 0,
          cpuLv2: 2,
          cpuLv3: 0,
          finishedAt: 2,
          final: {
            characterId: 'momotaro',
            rank: 1,
            netWorth: 500,
            cash: 200,
            goals: 2,
            ownedCount: 3,
            monopolyCount: 1,
            tourismCityCount: 1,
            skillUsed: true,
          },
        });
        tx.objectStore('clippings').put({ eventId: 'ai-bubble-again', firstYear: 1, firstMonth: 4 });
        tx.objectStore('cities').put({ cityId: 'tokyo', firstVisit: { year: 1, month: 4 } });
        tx.objectStore('cities').put({ cityId: 'paris', firstVisit: { year: 1, month: 5 } });
        tx.objectStore('cities').put({ cityId: 'cairo', firstVisit: { year: 1, month: 6 } });
        tx.objectStore('cities').put({ cityId: 'hell-gate', firstVisit: { year: 2, month: 1 } });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  });
}

async function readDb(page) {
  return page.evaluate(async () => {
    const request = indexedDB.open('fable-tycoon.editorial');
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const names = [...db.objectStoreNames];
    const tx = db.transaction(names, 'readonly');
    const out = { version: db.version, names };
    for (const name of names) {
      out[name] = await new Promise((resolve, reject) => {
        const get = tx.objectStore(name).getAll();
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      });
    }
    db.close();
    return JSON.parse(JSON.stringify(out));
  });
}

async function waitGame(page) {
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (window.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await page.evaluate(() => {
    window.__probeBuyCity = null;
    window.__probeBusySince = 0;
  });
}

async function startScenario(page, id) {
  await openEditorial(page);
  await tab(page, 'scenario');
  await page.waitForSelector('.scenario-card');
  const name = SCENARIO_NAMES[id];
  const card = page.locator('.scenario-card').filter({ hasText: name });
  await card.locator('.scenario-open').click();
  await page.waitForSelector('.scenario-dialog');
  const dialog = await page.locator('.scenario-dialog').innerText();
  await page.getByRole('button', { name: '同じ条件で挑戦する' }).click();
  await waitGame(page);
  return dialog;
}

async function captureStart(page) {
  return page.evaluate(() => {
    const game = window.__fableGame;
    const state = game.state;
    return {
      scenario: game.session.scenario ?? null,
      years: state.config.years,
      nodes: state.players.map((player) => player.nodeId),
      cards: state.players.map((player) => player.cards),
      cpuLevels: state.players.map((player) => player.cpuLevel),
      human: state.players.map((player) => !player.isCpu),
      owners: Object.keys(state.owner).length,
      players: state.players.length,
      settings: game.session.lobby()?.settings ?? null,
      captureLocal: game.session.captureLocal?.() ?? null,
    };
  });
}

async function stepScenario(page) {
  return page.evaluate(async () => {
    const game = window.__fableGame;
    if (!game || !game.state) return { kind: 'wait' };
    const state = game.state;
    if (state.phase.t === 'game_over') return { kind: 'done' };
    if (game.fxBusy) {
      window.__probeBusySince ??= performance.now();
      if (performance.now() - window.__probeBusySince > 150) {
        if (game.eventPanel?.isOpen) game.skipEventIntro();
        else game.fxPlayer.skip();
        window.__probeBusySince = performance.now();
        return { kind: 'skip' };
      }
    } else {
      window.__probeBusySince = 0;
    }
    if (game.fxBusy || game.actionPending) return { kind: 'wait' };
    const myId = game.session.seatToPlayer(0);
    if (state.current !== myId) return { kind: 'wait' };
    // 目的地選択は、ステージ1の実ブラウザ手順（目的地の駅を選ぶ）を使う。
    // それ以外の人間席の入力は Lv2 相当の CPU 判断に代理させる。
    if (state.phase.t === 'choose_dest') {
      const destNode = `c:${state.destination}`;
      const option = state.phase.options.find((entry) => entry.nodeId === destNode) ?? state.phase.options[0];
      if (!option) return { kind: 'wait' };
      game.sendAction({ t: 'move', nodeId: option.nodeId });
      return { kind: 'acted', phase: state.phase.t, action: 'move' };
    }
    const data = await import('/src/data/index.ts');
    const engine = await import('/src/core/engine.ts');
    const view = {
      ...state,
      players: state.players.map((player, index) => (index === 0 ? { ...player, cpuLevel: 2 } : player)),
    };
    const action = engine.cpuDecide(data.GAME_DATA, view);
    if (!action) return { kind: 'wait' };
    game.sendAction(action);
    return { kind: 'acted', phase: state.phase.t, action: action.t };
  });
}

async function waitResult(page) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await page.locator('.result-screen').count()) {
      await page.waitForFunction(
        () => {
          const body = document.querySelector('.result-addendum-body');
          return body && !body.textContent.includes('集計しています');
        },
        null,
        { timeout: 30_000 },
      );
      return;
    }
    await page.evaluate(() => {
      const game = window.__fableGame;
      if (game?.endingTalkStage) game.endingTalkStage.skip();
      else if (game?.fxBusy) game.fxPlayer.skip();
    });
    await page.keyboard.press('Space').catch(() => {});
    await sleep(300);
  }
  throw new Error('result screen did not appear');
}

async function playScenarioToResult(page, id) {
  const started = Date.now();
  let guard = 0;
  while (Date.now() - started < 600_000) {
    const result = await stepScenario(page);
    if (result.kind === 'done') break;
    guard += 1;
    await sleep(20);
  }
  const phase = await page.evaluate(() => window.__fableGame?.state?.phase?.t ?? null);
  check(`${id}: reaches game_over`, phase === 'game_over', `phase=${phase}, guard=${guard}`);
  await waitResult(page);
  timings[`scenario-${id}`] = Math.round((Date.now() - started) / 1000);
  const addendum = await page.locator('.result-addendum').innerText();
  const scenarioRow = await page.locator('.result-addendum-scenario').innerText().catch(() => '');
  const podium = await page.locator('.result-podium').count();
  const final = await page.evaluate(() => {
    const state = window.__fableGame.state;
    const player = state.players[0];
    return {
      phase: state.phase,
      cash: player.cash,
      cards: player.cards,
      owners: Object.keys(state.owner).length,
    };
  });
  return { addendum, scenarioRow, podium, final };
}

async function checkNoEmoji(page, label, selector) {
  const text = await page.locator(selector).innerText();
  const match = text.match(/[\u{1F000}-\u{1FAFF}]/u);
  check(`${label}: no emoji in the new screen`, !match, match?.[0] ?? '');
}

async function measureEditorial(page, label) {
  const data = await page.evaluate(() => {
    const overflow = (element) => (element ? element.scrollWidth - element.clientWidth : 0);
    const small = [...document.querySelectorAll('.editorial-screen button:not([disabled]), .editorial-screen select')]
      .filter((element) => element.offsetParent !== null)
      .map((element) => ({
        text: (element.textContent || '').trim().slice(0, 16),
        h: Math.round(element.getBoundingClientRect().height),
      }))
      .filter((entry) => entry.h < 44);
    return {
      doc: overflow(document.documentElement),
      screen: overflow(document.querySelector('.editorial-screen')),
      body: overflow(document.querySelector('.editorial-body')),
      list: overflow(document.querySelector('.editorial-list-pane')),
      detail: overflow(document.querySelector('.editorial-detail-pane')),
      small,
      viewport: [window.innerWidth, window.innerHeight],
    };
  });
  check(
    `${label}: no horizontal overflow`,
    data.doc <= 0 && data.screen <= 0 && data.body <= 0 && data.list <= 0 && data.detail <= 0,
    JSON.stringify(data),
  );
  check(`${label}: every control is at least 44px tall`, data.small.length === 0, JSON.stringify(data.small));
  return data;
}

async function openNoSaveDialog(page) {
  await page.getByRole('button', { name: 'メニュー' }).click();
  await page.waitForSelector('.game-menu');
  await page.getByRole('button', { name: /^タイトルへ/ }).click();
  await page.waitForSelector('.confirm-dialog');
  return page.locator('.confirm-dialog').innerText();
}

async function scenarioPlay(browser) {
  const context = await makeContext(browser);
  const page = await context.newPage();
  watch(page, 'play');
  await page.goto(`${BASE}?speed=16`, { waitUntil: 'domcontentloaded' });
  await waitTitle(page);

  // 第1段階の DB 版1 → 版2。アプリはタイトルでは DB を開かないので、ここで仕込んでから再読込する。
  await seedVersion1(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitTitle(page);
  await openEditorial(page);
  const migrated = await readDb(page);
  check('v1 DB: opens as version 2', migrated.version === 2, `version=${migrated.version}`);
  check(
    'v1 DB: the five stores exist and old records are kept',
    ['editions', 'clippings', 'cities', 'journeyBadges', 'scenarioResults'].every((name) => migrated.names.includes(name)) &&
      migrated.editions.length === 1 &&
      migrated.editions[0]?.gameId === 'seed-stage1' &&
      migrated.cities.length === 4,
    JSON.stringify({ names: migrated.names, editions: migrated.editions.length, cities: migrated.cities.length }),
  );

  // 通常の設定・オンライン入口には特別号を出さない。
  await page.getByRole('button', { name: '‹ タイトル' }).click();
  await waitTitle(page);
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.waitForSelector('.setup-screen');
  const setupText = await page.locator('.setup-screen').innerText();
  check('normal solo setup has no special issue entry', !setupText.includes('特別号'), setupText.slice(0, 120));
  await page.locator('.setup-back').click();
  await waitTitle(page);
  await page.getByRole('button', { name: /オンライン/ }).click();
  await page.waitForSelector('.online-screen');
  const onlineText = await page.locator('.online-screen').innerText();
  check('online entry has no special issue entry', !onlineText.includes('特別号'), onlineText.slice(0, 120));
  await page.getByRole('button', { name: 'もどる' }).click();
  await waitTitle(page);

  // 名鑑: 版1の決算（桃太郎・優勝・技成功・Lv2x2）が Lv3 として残る。
  await openEditorial(page);
  await tab(page, 'mastery');
  await page.waitForSelector('.editorial-mastery-row');
  const masteryRows = await page.locator('.editorial-mastery-row').count();
  const expectedIds = await page.evaluate(async () => {
    const module = await import('/src/data/index.ts');
    return module.GAME_DATA.characters.map((character) => character.id);
  });
  const displayedIds = await page
    .locator('.editorial-mastery-row')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-id')));
  const momotaroRow = page.locator('.editorial-mastery-row').filter({ hasText: '桃太郎' });
  check('mastery: every roster character is listed', masteryRows === expectedIds.length, `${masteryRows} rows`);
  check(
    'mastery: displayed ids match the roster',
    displayedIds.length === expectedIds.length && expectedIds.every((id) => displayedIds.includes(id)),
    `${displayedIds.length} / ${expectedIds.length}`,
  );
  check('mastery: migrated edition gives Momotaro Lv3', (await momotaroRow.innerText()).includes('Lv3'), await momotaroRow.innerText());
  await momotaroRow.click();
  const voice = page.locator('.editorial-mastery-voice');
  check(
    'mastery: Lv3 unlocks the existing victory voice button',
    (await voice.count()) === 1 && (await voice.isEnabled()),
    await voice.innerText().catch(() => ''),
  );
  // 名簿の末尾（最後に追加した役）を正本から取り、その行を実際に開く。
  const lastNewId = expectedIds[expectedIds.length - 1];
  const lastNewName = await page.evaluate(async (id) => {
    const module = await import('/src/data/index.ts');
    return module.GAME_DATA.characters.find((character) => character.id === id)?.nameJa ?? '';
  }, lastNewId);
  const lastNewRow = page.locator(`.editorial-mastery-row[data-id="${lastNewId}"]`);
  check('mastery: the last new character is listed', (await lastNewRow.count()) === 1, lastNewId);
  await lastNewRow.click();
  await page.waitForSelector('.editorial-mastery-detail .editorial-detail-title');
  const lastNewTitle = await page.locator('.editorial-mastery-detail .editorial-detail-title').innerText();
  check('mastery: the last new character opens', lastNewTitle.includes(lastNewName), `${lastNewId}: ${lastNewTitle}`);
  await shot(page, 'pc-mastery');
  await shot(page, 'pc-mastery-detail');

  // 旅券: 東京=東アジア、パリ=ヨーロッパ、カイロ=アフリカ、地獄=異世界。
  await tab(page, 'passport');
  await page.waitForSelector('.passport-stamp');
  const passportText = await page.locator('.passport-pane').innerText();
  check(
    'passport: migrated city records give 3 ground regions and 1 realm stamp',
    passportText.includes('4 / 14 印'),
    passportText.split('\n').slice(0, 4).join(' / '),
  );
  const eastAsia = page.locator('.passport-stamp').filter({ hasText: '東アジア' });
  check('passport: east Asia stamp is earned', (await eastAsia.getAttribute('class'))?.includes('is-earned') === true);
  await eastAsia.click();
  await page.waitForTimeout(150);
  check(
    'passport: an earned stamp links to the visited city list',
    (await page.locator('.editorial-tab[data-tab="cities"]').getAttribute('aria-selected')) === 'true',
  );
  await tab(page, 'passport');
  await shot(page, 'pc-passport');

  // バックアップ版1の取り込み（第1段階のファイルを版2のDBへ）。
  const backupV1 = path.join(OUT, 'backup-v1.json');
  await writeFile(
    backupV1,
    JSON.stringify({
      format: 'fable-tycoon.editorial',
      version: 1,
      exportedAt: '2026-12-01T00:00:00.000Z',
      clippings: [{ eventId: 'piper_deal', firstYear: 2, firstMonth: 5 }],
      cities: [{ cityId: 'sydney', firstVisit: { year: 2, month: 6 } }],
      editions: [],
    }),
  );
  await page.getByRole('button', { name: /記録のバックアップ/ }).click();
  await page.waitForSelector('.editorial-backup');
  await page.setInputFiles('.editorial-backup-file', backupV1);
  await page.waitForFunction(() => {
    const text = document.querySelector('.editorial-backup-status')?.textContent ?? '';
    return text.includes('追加：') && text.includes('記事 1件');
  }, null, { timeout: 20_000 });
  const backupPreview = await page.locator('.editorial-backup-status').innerText();
  check('backup: a version 1 file is previewed before import', backupPreview.includes('記事 1件'), backupPreview);
  await page.getByRole('button', { name: /この内容で取り込む/ }).click();
  await page.waitForFunction(() => {
    const text = document.querySelector('.editorial-backup-status')?.textContent ?? '';
    return text.includes('取り込みました');
  }, null, { timeout: 20_000 });
  const afterBackup = await readDb(page);
  check(
    'backup: the version 1 records are imported into the version 2 stores',
    afterBackup.clippings.some((row) => row.eventId === 'piper_deal') &&
      afterBackup.cities.some((row) => row.cityId === 'sydney') &&
      afterBackup.editions.length === 1,
    JSON.stringify({ clippings: afterBackup.clippings.length, cities: afterBackup.cities.length }),
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await shot(page, 'pc-backup-v1-imported');

  // 特別号の面と、開始前の説明。
  await tab(page, 'scenario');
  await page.waitForSelector('.scenario-card');
  check('scenario: three cards are available', (await page.locator('.scenario-card').count()) === 3);
  const scenarioText = await page.locator('.scenario-pane').innerText();
  check(
    'scenario: the pane warns about no save and normal-record exclusion',
    scenarioText.includes('途中保存がありません') && scenarioText.includes('通常の戦績'),
  );
  await shot(page, 'pc-scenario');

  const out = {};
  for (const id of ['port-ledger', 'debt-escape', 'ai-boom']) {
    if (await page.locator('.result-screen').count()) {
      // 直前の結果からタイトルへ戻り、編集部を開き直す。
      await page.getByRole('button', { name: 'タイトルへ' }).click();
      await waitTitle(page);
    }
    const dialog = await startScenario(page, id);
    check(
      `${id}: pre-start dialog shows duration, no-save and the four grades`,
      dialog.includes(`${SCENARIO_YEARS[id]}年`) &&
        dialog.includes('途中保存がありません') &&
        dialog.includes('プラチナ') &&
        dialog.includes('銅'),
      dialog.replace(/\n/g, ' / ').slice(0, 220),
    );
    if (id === 'port-ledger') await shot(page, 'pc-scenario-dialog');
    const start = await captureStart(page);
    check(
      `${id}: starts from the definition with no owned property`,
      start.scenario?.id === id &&
        start.years === SCENARIO_YEARS[id] &&
        start.nodes.every((node) => node === `c:${SCENARIO_STARTS[id]}`) &&
        start.players === 3 &&
        start.human[0] === true &&
        start.human.slice(1).every((value) => value === false) &&
        start.cpuLevels.slice(1).every((level) => level === 2) &&
        JSON.stringify(start.cards[0]) === JSON.stringify(SCENARIO_CARDS[id]) &&
        start.owners === 0 &&
        start.captureLocal === null,
      JSON.stringify(start),
    );
    check(
      `${id}: lobby settings stay the normal three fields`,
      JSON.stringify(start.settings) === JSON.stringify({ years: SCENARIO_YEARS[id], turnSeconds: 0, visibility: 'private' }),
      JSON.stringify(start.settings),
    );
    if (id === 'port-ledger') await shot(page, 'pc-scenario-start');

    const result = await playScenarioToResult(page, id);
    check(
      `${id}: result separates the normal podium from the special-issue medal`,
      result.podium === 1 &&
        result.scenarioRow.length > 0 &&
        result.scenarioRow.includes('通常の順位と特別号の等級は別もの') &&
        result.final.phase?.t === 'game_over',
      JSON.stringify({ podium: result.podium, row: result.scenarioRow.slice(0, 180) }),
    );
    const medalText = result.scenarioRow.match(/(未達|銅メダル|銀メダル|金メダル|プラチナメダル)/)?.[0] ?? '';
    check(
      `${id}: result shows the special-issue medal`,
      medalText.length > 0,
      medalText || result.scenarioRow.slice(0, 120),
    );
    await shot(page, `pc-result-${id}`);
    const db = await readDb(page);
    const record = db.scenarioResults.find((row) => row.scenarioId === id);
    check(
      `${id}: stores only the best grade and evidence`,
      medalText === '未達'
        ? record === undefined
        : Boolean(record) && record.revision === 1 && record.medal !== 'none' && Object.keys(record.evidence).length > 0,
      JSON.stringify(record),
    );
    const normalSaveKeys = await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key === 'fable.local' || key.startsWith('fable.save')),
    );
    check(
      `${id}: does not create a normal edition or a save`,
      db.editions.length === 1 && normalSaveKeys.length === 0,
      JSON.stringify({ editions: db.editions.length, saves: normalSaveKeys }),
    );
    out[id] = { start, medalText, addendum: result.addendum };
  }

  const silverOrBetter = Object.values(out).some((entry) =>
    ['銀メダル', '金メダル', 'プラチナメダル'].includes(entry.medalText),
  );
  check(
    'at least one special issue reaches silver or better on screen',
    silverOrBetter,
    Object.entries(out).map(([id, entry]) => `${id}:${entry.medalText}`).join(' / '),
  );

  // 同じ特別号を再挑戦 → 途中保存なしの退出確認。
  await page.getByRole('button', { name: '同じ特別号を再挑戦' }).click();
  await waitGame(page);
  const retry = await captureStart(page);
  check(
    'retry: re-starts the same special issue from the same starting values',
    retry.scenario?.id === 'ai-boom' &&
      retry.years === 3 &&
      retry.nodes.every((node) => node === 'c:tokyo') &&
      retry.owners === 0,
    JSON.stringify(retry),
  );
  const leaveText = await openNoSaveDialog(page);
  check(
    'retry: leaving warns that the special issue cannot be resumed',
    leaveText.includes('途中保存がありません') && leaveText.includes('最初から'),
    leaveText,
  );
  await page.getByRole('button', { name: '挑戦をやめる' }).click();
  await waitTitle(page);
  check(
    'retry: no normal resume entry appears after leaving',
    (await page.getByRole('button', { name: /つづきから/ }).count()) === 0,
  );

  // 記録の永続化と、特別号が通常の決算を増やしていないこと。
  await openEditorial(page);
  const finalDb = await readDb(page);
  check(
    'final DB: special-issue bests exist and only the one seeded normal edition remains',
    finalDb.scenarioResults.length >= 1 && finalDb.editions.length === 1,
    JSON.stringify({ scenarios: finalDb.scenarioResults.length, editions: finalDb.editions.length }),
  );

  // 表示条件: PC / スマホ縦 / 横。名鑑と旅券を実際に開いて測る。
  for (const [label, viewport] of Object.entries(VIEWPORTS)) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(250);
    if (await page.locator('.editorial-detail-open .editorial-detail-back').count()) {
      await page.locator('.editorial-detail-open .editorial-detail-back').click();
    }
    await tab(page, 'mastery');
    await page.waitForSelector('.editorial-mastery-row');
    await checkNoEmoji(page, `${label} mastery`, '.editorial-screen');
    await measureEditorial(page, `${label} mastery`);
    const row = page.locator('.editorial-mastery-row').filter({ hasText: '桃太郎' });
    await row.click();
    await page.waitForTimeout(120);
    const detailVisible = await page.locator('.editorial-mastery-detail').isVisible();
    check(`${label}: mastery detail opens`, detailVisible);
    await shot(page, `${label}-mastery`);
    await shot(page, `${label}-mastery-detail`);
    if (label !== 'pc') {
      await page.locator('.editorial-detail-back').click();
      await page.waitForTimeout(100);
    }
    await tab(page, 'passport');
    await page.waitForSelector('.passport-stamp');
    await checkNoEmoji(page, `${label} passport`, '.passport-pane');
    const stampHeights = await page.locator('.passport-stamp').evaluateAll((elements) =>
      elements.map((element) => Math.round(element.getBoundingClientRect().height)),
    );
    check(
      `${label}: every passport stamp is at least 44px tall`,
      stampHeights.every((height) => height >= 44),
      JSON.stringify(stampHeights.slice(0, 6)),
    );
    await measureEditorial(page, `${label} passport`);
    await shot(page, `${label}-passport`);
    await tab(page, 'scenario');
    await page.waitForSelector('.scenario-card');
    await checkNoEmoji(page, `${label} scenario`, '.scenario-pane');
    await measureEditorial(page, `${label} scenario`);
    await shot(page, `${label}-scenario`);
  }

  await page.setViewportSize({ width: VIEWPORTS.pc.width, height: VIEWPORTS.pc.height });
  await tab(page, 'scenario');
  await page.waitForSelector('.scenario-card');
  await checkNoEmoji(page, 'pc scenario', '.scenario-pane');
  check(
    'scenario: all three cards show a stored medal after the runs',
    (await page.locator('.scenario-medal.is-bronze, .scenario-medal.is-silver, .scenario-medal.is-gold, .scenario-medal.is-platinum').count()) === 3,
  );
  await shot(page, 'pc-scenario-after');

  check('no page errors during the play scenario', errors.length === 0, errors.join(' | '));
  await context.close();
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  try {
    await scenarioPlay(browser);
  } finally {
    server.kill('SIGTERM');
  }
} catch (error) {
  fail(`probe: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await browser.close();
}

const failed = checks.filter((entry) => !entry.ok);
const report = { checks, errors, timings, failed: failed.length };
await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed, ${failed.length} failed, ${errors.length} errors`);
if (failed.length > 0 || errors.length > 0) process.exitCode = 1;
