// やり込み要素 第1段階（編集部）の実ブラウザ検証。
//
//   node tests/e2e/editorial-stage1-probe.mjs --scenario=play
//   node tests/e2e/editorial-stage1-probe.mjs --scenario=backup
//   node tests/e2e/editorial-stage1-probe.mjs --scenario=fail
//
// 必ずブラウザロックの中で逐次実行する:
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/editorial-stage1-probe.mjs --scenario=play
//
// `play`   : 1年のCPU戦を取材「速達号」ありで2局。結果の追記、記録の永続化、編集部の3面、
//            PC/スマホ縦3サイズ/横のレイアウト（横はみ出し0・操作部44px）、一覧で画像を取らないこと。
// `backup` : 1局遊んでJSONを書き出し、別プロファイル（別ブラウザコンテキスト）で取り込む。
// `fail`   : IndexedDB の open を失敗させても、対局が最後まで進み、記録の失敗が結果にだけ出る。
//
// 開発サーバー（vite dev）を自分で起動し、QAフック __fableGame で実セッションを操作する。
// スクリーンショットと report.json は .tmp/e2e/editorial-stage1/ に置く。

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const SCENARIO = args.get('scenario') ?? 'play';
const PORT = Number(args.get('port') ?? 5192);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/editorial-stage1');
const VIEWPORTS = {
  pc: { width: 1568, height: 765, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  m390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  m360: { width: 360, height: 780, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  m380: { width: 380, height: 675, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  land: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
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

async function makeContext(browser, viewport = VIEWPORTS.pc, brokenIndexedDb = false, quota = false) {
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
    localStorage.setItem(key, JSON.stringify({ ...current, fxSpeed: 8, autoAdvance: true, pacing: 'brisk' }));
  });
  if (brokenIndexedDb) {
    await context.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', {
        configurable: true,
        value: {
          open() {
            throw new Error('probe: indexedDB is blocked');
          },
        },
      });
    });
  }
  if (quota) {
    await context.addInitScript(() => {
      const realOpen = indexedDB.open.bind(indexedDB);
      Object.defineProperty(window, 'indexedDB', {
        configurable: true,
        value: {
          open(...args) {
            const request = realOpen(...args);
            request.addEventListener('success', () => {
              const db = request.result;
              const realTransaction = db.transaction.bind(db);
              db.transaction = (stores, mode) => {
                const tx = realTransaction(stores, mode);
                if (mode === 'readwrite') {
                  setTimeout(() => {
                    try {
                      tx.abort();
                    } catch {
                      /* already aborted */
                    }
                  }, 0);
                }
                return tx;
              };
            });
            return request;
          },
        },
      });
    });
  }
  return context;
}

async function visibleRowCount(page) {
  return page.evaluate(() => {
    const pane = document.querySelector('.editorial-list-pane');
    if (!pane) return 0;
    const box = pane.getBoundingClientRect();
    return [...pane.querySelectorAll('.editorial-row')].filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5;
    }).length;
  });
}

async function startGame(page, theme) {
  await page.goto(`${BASE}?speed=16`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.waitForSelector('.setup-screen');
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).click();
  if (theme) await page.selectOption('.setup-theme-select', theme);
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (window.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await page.evaluate(() => {
    window.__probeBuyCity = null;
    window.__probeBusySince = 0;
  });
}

async function stepPlay(page) {
  return page.evaluate(async () => {
    const g = window.__fableGame;
    if (!g || !g.state) return { kind: 'wait' };
    const s = g.state;
    if (s.phase.t === 'game_over') return { kind: 'done' };
    if (g.fxBusy) {
      window.__probeBusySince ??= performance.now();
      if (performance.now() - window.__probeBusySince > 500) {
        if (g.eventPanel?.isOpen) g.skipEventIntro();
        else g.fxPlayer.skip();
        window.__probeBusySince = performance.now();
        return { kind: 'skip' };
      }
    } else {
      window.__probeBusySince = 0;
    }
    if (g.fxBusy || g.actionPending) return { kind: 'wait' };
    const myId = g.session.seatToPlayer(0);
    if (s.current !== myId) return { kind: 'wait' };
    const p = s.players[s.current];
    const act = (action) => {
      g.sendAction(action);
      return { kind: 'acted', phase: s.phase.t, action: action.t };
    };
    const data = await import('/src/data/index.ts');
    const GAME_DATA = data.GAME_DATA;
    switch (s.phase.t) {
      case 'turn_start':
        return act({ t: 'roll' });
      case 'choose_dest': {
        const destNode = `c:${s.destination}`;
        const exact = s.phase.options.find((option) => option.nodeId === destNode);
        const pick = exact ?? s.phase.options[0];
        return pick ? act({ t: 'move', nodeId: pick.nodeId }) : { kind: 'wait' };
      }
      case 'buy': {
        if (window.__probeBuyCity === s.phase.cityId) return act({ t: 'end_buy' });
        const city = GAME_DATA.cities.find((entry) => entry.id === s.phase.cityId);
        const free = city?.properties.find((property) => s.owner[property.id] === undefined && p.cash >= property.price * 2.2);
        if (free) {
          window.__probeBuyCity = s.phase.cityId;
          return act({ t: 'buy', propertyId: free.id });
        }
        return act({ t: 'end_buy' });
      }
      case 'event':
        return act({ t: 'choose', index: 0 });
      case 'sell': {
        const all = [];
        for (const city of GAME_DATA.cities) for (const property of city.properties) if (s.owner[property.id] === myId) all.push(property.id);
        return all[0] ? act({ t: 'sell', propertyId: all[0] }) : { kind: 'wait' };
      }
      case 'discard':
        return p.cards[0] ? act({ t: 'discard', cardId: p.cards[0] }) : { kind: 'wait' };
      case 'shop':
        return act({ t: 'end_shop' });
      case 'year_end':
        return act({ t: 'ack' });
      case 'card_target':
      case 'skill_target':
        return act({ t: 'cancel' });
      default:
        return { kind: 'wait', phase: s.phase.t };
    }
  });
}

async function waitForResult(page) {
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
      const g = window.__fableGame;
      if (g?.endingTalkStage) g.endingTalkStage.skip();
      else if (g?.fxBusy) g.fxPlayer.skip();
    });
    await page.keyboard.press('Space').catch(() => {});
    await sleep(400);
  }
  throw new Error('result screen did not appear');
}

async function playGameLoop(page, label) {
  const started = Date.now();
  let guard = 0;
  while (Date.now() - started < 210_000) {
    const result = await stepPlay(page);
    if (result.kind === 'done') break;
    guard += 1;
    await sleep(60);
  }
  const phase = await page.evaluate(() => window.__fableGame?.state?.phase?.t ?? null);
  check(`${label}: game reaches game_over`, phase === 'game_over', `phase=${phase}, guard=${guard}`);
  await waitForResult(page);
  timings[label] = Math.round((Date.now() - started) / 1000);
  const order = await page.evaluate(() => {
    const addendum = document.querySelector('.result-addendum');
    const chart = document.querySelector('.result-chart');
    const winner = document.querySelector('.result-winner');
    const follows = (first, second) =>
      Boolean(first && second && (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING));
    return {
      addendum: Boolean(addendum),
      winnerBefore: follows(winner, addendum),
      chartBefore: follows(chart, addendum),
    };
  });
  check(
    `${label}: addendum stays below the winner and the chart`,
    order.addendum && order.winnerBefore && order.chartBefore,
    JSON.stringify(order),
  );
  await page.locator('.result-addendum').scrollIntoViewIfNeeded();
  const text = await page.locator('.result-addendum').innerText();
  await page.screenshot({ path: path.join(OUT, `${label}-result.png`) });
  return text;
}

async function playOneGame(page, label, theme = 'sokutatsu') {
  await startGame(page, theme);
  return playGameLoop(page, label);
}

async function readRecords(page) {
  return page.evaluate(async () => {
    const result = await new Promise((resolve, reject) => {
      const request = indexedDB.open('fable-tycoon.editorial', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(['editions', 'clippings', 'cities'], 'readonly');
        const out = {};
        for (const name of ['editions', 'clippings', 'cities']) {
          const get = tx.objectStore(name).getAll();
          get.onsuccess = () => {
            out[name] = get.result;
            if (Object.keys(out).length === 3) resolve(out);
          };
        }
      };
    });
    return JSON.parse(JSON.stringify(result));
  });
}

async function openEditorial(page) {
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  const button = page.getByRole('button', { name: '編集部' });
  check('title: 編集部 button exists', (await button.count()) >= 1);
  await button.click();
  await page.waitForSelector('.editorial-screen');
  await page.waitForFunction(
    () => (document.querySelector('.editorial-progress-head')?.textContent ?? '').includes('/'),
    null,
    { timeout: 15_000 },
  );
  const tabIcons = await page.locator('.editorial-tab .ink-icon svg').count();
  check('editorial: the three tabs use ink icons', tabIcons === 3, `${tabIcons} ink icons`);
  const backupIcons = await page.locator('.editorial-backup-btn .ink-icon svg').count();
  check('editorial: the backup control uses an ink icon', backupIcons === 1, `${backupIcons} ink icons`);
}

async function measureLayout(page, label) {
  const data = await page.evaluate(() => {
    const overflow = (el) => (el ? el.scrollWidth - el.clientWidth : 0);
    const small = [...document.querySelectorAll('.editorial-screen button:not([hidden]), .editorial-screen select:not([hidden])')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({
        text: (el.textContent || '').trim().slice(0, 16),
        h: Math.round(el.getBoundingClientRect().height),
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
  check(`${label}: no horizontal overflow`, data.doc <= 0 && data.screen <= 0 && data.body <= 0 && data.list <= 0 && data.detail <= 0, JSON.stringify(data));
  check(`${label}: every button/select is at least 44px tall`, data.small.length === 0, JSON.stringify(data.small));
  return data;
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function scenarioPlay(browser) {
  const context = await makeContext(browser);
  const page = await context.newPage();
  watch(page, 'play');

  const addendum1 = await playOneGame(page, 'game1');
  check('game1 result: 今号の追記', addendum1.includes('今号の追記'));
  check('game1 result: theme shown', addendum1.includes('取材「速達号」') && addendum1.includes('世界の速達記者'));
  check('game1 result: self best shown', addendum1.includes('自己ベスト'));
  check('game1 result: next goal shown', addendum1.includes('次の目標'));

  const records1 = await readRecords(page);
  check('game1 records: one finished edition', records1.editions.length === 1 && !!records1.editions[0].final, JSON.stringify(records1.editions.map((e) => e.final)));
  check('game1 records: theme id is editorial-only', records1.editions[0]?.themeId === 'sokutatsu');
  check(
    'game1 result: theme badge matches the stored themeMet',
    addendum1.includes('達成') === records1.editions[0]?.final?.themeMet,
    `text=${addendum1.includes('達成')}, stored=${records1.editions[0]?.final?.themeMet}`,
  );
  check('game1 records: articles saved', records1.clippings.length > 0, `${records1.clippings.length} articles`);
  check('game1 records: city visits saved', records1.cities.length > 0, `${records1.cities.length} cities`);
  check('game1 records: new items appear only after save', records1.clippings.length > 0 && addendum1.includes('新着'));
  const expectedNew = records1.clippings.length + records1.cities.length;
  const chipInfo = await page.evaluate(() => ({
    chips: document.querySelectorAll('.result-addendum-chip').length,
    more: document.querySelector('.result-addendum-more')?.textContent ?? null,
    label: [...document.querySelectorAll('.result-addendum-label')].find((node) => node.textContent.includes('新着'))?.textContent ?? '',
  }));
  check(
    'game1 result: new items are capped at 5 with a count and an editorial link',
    chipInfo.label === `新着 ${expectedNew} 件` &&
      chipInfo.chips === Math.min(5, expectedNew) &&
      (expectedNew <= 5 || (chipInfo.more ?? '').includes(String(expectedNew - 5))),
    JSON.stringify({ expectedNew, ...chipInfo }),
  );
  const chipIcons = await page.locator('.result-addendum-chip .ink-icon svg').count();
  check(
    'game1 result: new-item chips use ink icons instead of emoji',
    chipIcons === Math.min(5, expectedNew),
    `${chipIcons} ink icons / ${Math.min(5, expectedNew)} chips`,
  );

  await page.getByRole('button', { name: /もう一度/ }).click();
  await page.waitForFunction(() => !document.querySelector('.result-screen'), null, { timeout: 10_000 });
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => window.__fableGame?.state?.phase?.t !== 'game_over', null, { timeout: 20_000 });
  await page.evaluate(() => {
    window.__probeBuyCity = null;
    window.__probeBusySince = 0;
  });
  const addendum2 = await playGameLoop(page, 'game2');
  const records2 = await readRecords(page);
  console.log('records2 raw', JSON.stringify(records2.editions, null, 1));
  const finals = records2.editions.slice().sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
  check('game2 records: two finished editions', finals.length === 2 && finals.every((edition) => edition.final), `${finals.length} editions, finals=${finals.filter((edition) => edition.final).length}`);
  const first = finals[0]?.final;
  const second = finals[1]?.final;
  if (first && second) {
    const netUpdated = second.netWorth > first.netWorth;
    const goalsUpdated = second.goals > first.goals;
    const bestLines = await page.locator('.result-addendum-best').allInnerTexts();
    check(
      'game2 result: net worth update matches the unrounded comparison',
      (bestLines[0] ?? '').includes('更新！') === netUpdated,
      `${first.netWorth} -> ${second.netWorth}, line=${bestLines[0]}`,
    );
    check(
      'game2 result: goals update matches the unrounded comparison',
      (bestLines[1] ?? '').includes('更新！') === goalsUpdated,
      `${first.goals} -> ${second.goals}, line=${bestLines[1]}`,
    );
    check(
      'game2 result: destination arrivals are shown as a count, not money',
      (bestLines[1] ?? '').includes('回') && !(bestLines[1] ?? '').includes('億円'),
      bestLines[1] ?? '',
    );
  }

  // スマホ縦でも結果の既存順位・グラフ・追記が横にはみ出さない。
  await page.setViewportSize({ width: VIEWPORTS.m390.width, height: VIEWPORTS.m390.height });
  await page.waitForTimeout(300);
  const resultLayout = await page.evaluate(() => {
    const screen = document.querySelector('.result-screen');
    const addendum = document.querySelector('.result-addendum');
    const small = [...document.querySelectorAll('.result-actions button')]
      .map((button) => ({ text: button.textContent.trim(), h: Math.round(button.getBoundingClientRect().height) }))
      .filter((entry) => entry.h < 44);
    return {
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      screen: screen ? screen.scrollWidth - screen.clientWidth : 0,
      addendum: addendum ? addendum.scrollWidth - addendum.clientWidth : 0,
      small,
    };
  });
  check(
    'm390 result: existing podium/chart/addendum do not overflow',
    resultLayout.doc <= 0 && resultLayout.screen <= 0 && resultLayout.addendum <= 0,
    JSON.stringify(resultLayout),
  );
  check('m390 result: action buttons are at least 44px', resultLayout.small.length === 0, JSON.stringify(resultLayout.small));
  await shot(page, 'm390-result');
  await page.setViewportSize({ width: VIEWPORTS.pc.width, height: VIEWPORTS.pc.height });
  await page.waitForTimeout(200);

  // 終局後の進行セーブから再開しても、同じ確定局を二重に保存しない。
  const beforeReload = await readRecords(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  await page.getByRole('button', { name: /つづきから/ }).click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await waitForResult(page);
  const afterReload = await readRecords(page);
  check(
    'resume at game over does not add a second final',
    afterReload.editions.length === beforeReload.editions.length &&
      afterReload.editions.filter((edition) => edition.final).length === 2,
    `${beforeReload.editions.length} -> ${afterReload.editions.length}`,
  );
  check(
    'resume at game over does not duplicate articles or cities',
    afterReload.clippings.length === beforeReload.clippings.length &&
      afterReload.cities.length === beforeReload.cities.length,
    `articles ${beforeReload.clippings.length} -> ${afterReload.clippings.length}, cities ${beforeReload.cities.length} -> ${afterReload.cities.length}`,
  );
  await page.getByRole('button', { name: /タイトルへ/ }).click();
  await page.waitForSelector('.title-menu-btn');

  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await openEditorial(page);
  const news = await page.locator('.editorial-progress-head').first().innerText();
  check('reload: newspaper progress equals saved clippings', news.includes(`${records2.clippings.length} / 202`), news.replace(/\n/g, ' '));
  await measureLayout(page, 'pc news');
  await shot(page, 'pc-news');

  await page.waitForTimeout(500);
  const listImages = await page.locator('.editorial-list-pane img').count();
  check('news list renders no article images', listImages === 0, `${listImages} images in the list`);
  const articleId = await page.evaluate(async (ids) => {
    const data = await import('/src/data/index.ts');
    return data.GAME_DATA.events.find((event) => ids.includes(event.id) && event.fact && event.sources?.length)?.id ?? null;
  }, records2.clippings.map((clipping) => clipping.eventId));
  check('news list: a collected fact article exists', !!articleId, String(articleId));
  await page.locator(`.editorial-news-row[data-id="${articleId}"]`).click();
  await page.waitForTimeout(400);
  const detailImages = await page.locator('.editorial-detail-pane img').count();
  check('opening an article detail renders its image (and only then)', detailImages === 1, `${detailImages} images in the detail`);
  const detailText = await page.locator('.editorial-detail-pane').innerText();
  check('article detail: separates fact and satire', detailText.includes('創作の注記') && detailText.includes('事実') && detailText.includes('出典'), detailText.slice(0, 120));
  await shot(page, 'pc-article-detail');

  await page.getByRole('tab', { name: /都市/ }).click();
  await page.waitForTimeout(300);
  const cityProgress = await page.locator('.editorial-progress-head').first().innerText();
  const visitedCount = records2.cities.filter((city) => city.firstVisit).length;
  check('cities: progress equals saved first visits', cityProgress.includes(`${visitedCount} / 396`), cityProgress.replace(/\n/g, ' '));
  await measureLayout(page, 'pc cities');
  await shot(page, 'pc-cities');
  await page.getByRole('button', { name: '地図で見る' }).click();
  await page.waitForTimeout(300);
  const mapDots = await page.locator('.editorial-map-dot').count();
  check('pc cities: the mini map shows one dot per city', mapDots === 396, `${mapDots} dots`);
  await measureLayout(page, 'pc city map');
  await shot(page, 'pc-city-map');
  await page.getByRole('button', { name: '一覧で見る' }).click();
  await page.getByRole('button', { name: /タイトル/ }).click();
  await page.waitForSelector('.title-menu-btn');

  // PC: a city row fills the detail column and has no mobile back button.
  await openEditorial(page);
  await page.getByRole('tab', { name: /都市/ }).click();
  await page.waitForTimeout(300);
  await page.locator('.editorial-city-row').first().click();
  await page.waitForTimeout(300);
  check('pc: city detail is beside the list', (await page.locator('.editorial-detail-pane').innerText()).length > 10);
  check('pc: no mobile back button in the detail', (await page.locator('.editorial-detail-back').isVisible()) === false);
  await page.getByRole('tab', { name: /決算/ }).click();
  await page.waitForTimeout(300);
  const financeText = await page.locator('.editorial-finance').innerText();
  const recentRows = await page.locator('.editorial-recent-row').count();
  const finishedCount = records2.editions.filter((edition) => edition.final).length;
  check('finance: recent games include both runs', recentRows === finishedCount, `${recentRows} rows / ${finishedCount} finished`);
  check('finance: titles are shown', financeText.includes('世界の速達記者') && financeText.includes('資本主義の豚'));
  const anyThemeMet = records2.editions.some((edition) => edition.final?.themeMet === true);
  check('finance: an achieved theme title shows 獲得', !anyThemeMet || financeText.includes('獲得'), `themeMet=${anyThemeMet}`);
  await measureLayout(page, 'pc finance');
  await shot(page, 'pc-finance');

  // Mobile portrait sizes. The same context keeps the records.
  for (const name of ['m390', 'm360', 'm380']) {
    await page.setViewportSize({ width: VIEWPORTS[name].width, height: VIEWPORTS[name].height });
    await page.waitForTimeout(250);
    if (name === 'm390') {
      await page.getByRole('tab', { name: /都市/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole('button', { name: '地図で見る' }).click();
      await page.waitForTimeout(300);
      check('m390: the mini map is a separate view without horizontal scroll', (await page.locator('.editorial-map').count()) === 1);
      await measureLayout(page, 'm390 city map');
      await shot(page, 'm390-city-map');
      await page.getByRole('button', { name: '一覧で見る' }).click();
      await page.waitForTimeout(250);
      await page.locator('.editorial-filter select').nth(1).selectOption('europe');
      await page.waitForTimeout(250);
      await page.evaluate(() => {
        const list = document.querySelector('.editorial-list-pane');
        if (list) list.scrollTop = 300;
      });
      const before = await page.locator('.editorial-filter select').nth(1).inputValue();
      const beforeTop = await page.evaluate(() => document.querySelector('.editorial-list-pane')?.scrollTop ?? -1);
      await page.locator('.editorial-city-row').nth(2).click();
      await page.waitForTimeout(250);
      check('m390: detail replaces the list', await page.locator('.editorial-detail-pane').isVisible());
      await measureLayout(page, 'm390 city detail');
      await shot(page, 'm390-city-detail');
      await page.locator('.editorial-detail-back').click();
      await page.waitForTimeout(250);
      const after = await page.locator('.editorial-filter select').nth(1).inputValue();
      const afterTop = await page.evaluate(() => document.querySelector('.editorial-list-pane')?.scrollTop ?? -1);
      check('m390: back restores the region filter', before === after && after === 'europe', `${before} -> ${after}`);
      check('m390: back restores the list scroll', Math.abs(afterTop - beforeTop) <= 4, `${beforeTop} -> ${afterTop}`);
    }
    await page.getByRole('tab', { name: /新聞/ }).click();
    await page.waitForTimeout(250);
    await measureLayout(page, `${name} news`);
    await shot(page, `${name}-news`);
    if (name !== 'm390') {
      await page.getByRole('tab', { name: /都市/ }).click();
      await page.waitForTimeout(250);
      await measureLayout(page, `${name} cities`);
      await shot(page, `${name}-cities`);
      await page.getByRole('tab', { name: /決算/ }).click();
      await page.waitForTimeout(250);
      await measureLayout(page, `${name} finance`);
      await shot(page, `${name}-finance`);
    }
  }

  // Landscape phone: the compact masthead/filters must leave at least 3 rows.
  await page.setViewportSize({ width: VIEWPORTS.land.width, height: VIEWPORTS.land.height });
  await page.waitForTimeout(250);
  await page.getByRole('tab', { name: /新聞/ }).click();
  await page.waitForTimeout(250);
  const landNewsRows = await visibleRowCount(page);
  const landNewsBox = await page.evaluate(() => {
    const pane = document.querySelector('.editorial-list-pane')?.getBoundingClientRect();
    const first = document.querySelector('.editorial-news-row')?.getBoundingClientRect();
    return { pane: pane ? [Math.round(pane.top), Math.round(pane.bottom)] : null, first: first ? [Math.round(first.top), Math.round(first.bottom)] : null };
  });
  check('land news: at least 3 list rows are fully visible', landNewsRows >= 3, `rows=${landNewsRows} ${JSON.stringify(landNewsBox)}`);
  await measureLayout(page, 'land news');
  await shot(page, 'land-news');
  await page.getByRole('tab', { name: /都市/ }).click();
  await page.waitForTimeout(250);
  const landCityRows = await visibleRowCount(page);
  const landCityBox = await page.evaluate(() => {
    const pane = document.querySelector('.editorial-list-pane')?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.editorial-city-row')].slice(0, 3).map((row) => {
      const rect = row.getBoundingClientRect();
      return [Math.round(rect.top), Math.round(rect.bottom)];
    });
    return { pane: pane ? [Math.round(pane.top), Math.round(pane.bottom)] : null, rows };
  });
  check('land cities: at least 3 list rows are fully visible', landCityRows >= 3, `rows=${landCityRows} ${JSON.stringify(landCityBox)}`);
  await measureLayout(page, 'land cities');
  await shot(page, 'land-cities');
  await page.getByRole('tab', { name: /決算/ }).click();
  await page.waitForTimeout(250);
  const financeTop = await page.evaluate(() => {
    const first = document.querySelector('.editorial-finance .editorial-section');
    return first ? Math.round(first.getBoundingClientRect().top) : -1;
  });
  check('land finance: the first section starts inside the viewport', financeTop >= 0 && financeTop < VIEWPORTS.land.height, `top=${financeTop}`);
  await measureLayout(page, 'land finance');
  await shot(page, 'land-finance');

  // 360px: the title entry and the setup theme row.
  await page.setViewportSize({ width: VIEWPORTS.m360.width, height: VIEWPORTS.m360.height });
  await page.getByRole('button', { name: /タイトル/ }).click();
  await page.waitForSelector('.title-menu-btn');
  const titleData = await page.evaluate(() => {
    const button = document.querySelector('.title-btn-editorial');
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      buttonVisible: button ? button.offsetParent !== null : false,
      buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
      text: button?.textContent ?? '',
    };
  });
  check('m360 title: 編集部 is visible and at least 44px', titleData.buttonVisible && titleData.buttonHeight >= 44, JSON.stringify(titleData));
  check('m360 title: no horizontal overflow', titleData.overflow <= 0, `${titleData.overflow}px`);
  await shot(page, 'm360-title');
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.waitForSelector('.setup-screen');
  const setupData = await page.evaluate(() => {
    const select = document.querySelector('.setup-theme-select');
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      height: select ? Math.round(select.getBoundingClientRect().height) : 0,
      value: select?.value ?? null,
      options: select ? [...select.options].length : 0,
    };
  });
  check('m360 setup: 今号の取材 is a 44px select with 指定なし default', setupData.height >= 44 && setupData.value === '' && setupData.options === 5, JSON.stringify(setupData));
  check('m360 setup: no horizontal overflow', setupData.overflow <= 0, `${setupData.overflow}px`);
  await shot(page, 'm360-setup');

  check('no page errors during the play scenario', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function scenarioBackup(browser) {
  const sourceContext = await makeContext(browser);
  const source = await sourceContext.newPage();
  watch(source, 'backup-source');
  await playOneGame(source, 'backup-game');
  const before = await readRecords(source);
  await source.getByRole('button', { name: /タイトルへ/ }).click();
  await openEditorial(source);
  await source.getByRole('button', { name: /記録のバックアップ/ }).click();
  await source.waitForSelector('.editorial-backup');
  const [download] = await Promise.all([
    source.waitForEvent('download', { timeout: 20_000 }),
    source.getByRole('button', { name: /書き出す/ }).click(),
  ]);
  const file = path.join(OUT, 'editorial-backup.json');
  await download.saveAs(file);
  check('backup: file downloads', (await download.failure()) === null, file);
  await shot(source, 'backup-exported');
  await sourceContext.close();

  const targetContext = await makeContext(browser);
  const target = await targetContext.newPage();
  watch(target, 'backup-target');
  await target.goto(BASE, { waitUntil: 'domcontentloaded' });
  await openEditorial(target);
  const emptyProgress = await target.locator('.editorial-progress-head').first().innerText();
  check('backup: target profile starts empty', emptyProgress.includes('0 / 202'), emptyProgress.replace(/\n/g, ' '));
  await target.getByRole('button', { name: /記録のバックアップ/ }).click();
  await target.waitForSelector('.editorial-backup');
  await target.setInputFiles('.editorial-backup-file', file);
  await target.waitForFunction(() => {
    const text = document.querySelector('.editorial-backup-status')?.textContent ?? '';
    return text.includes('追加：');
  }, null, { timeout: 20_000 });
  const preview = await target.locator('.editorial-backup-status').innerText();
  check('backup: import preview shows counts before committing', preview.includes(`記事 ${before.clippings.length}件`), preview);
  await shot(target, 'backup-preview');
  await target.getByRole('button', { name: /この内容で取り込む/ }).click();
  await target.waitForFunction(() => {
    const text = document.querySelector('.editorial-backup-status')?.textContent ?? '';
    return text.includes('取り込みました');
  }, null, { timeout: 20_000 });
  const after = await readRecords(target);
  check('backup: articles match after import', after.clippings.length === before.clippings.length, `${before.clippings.length} -> ${after.clippings.length}`);
  check('backup: cities match after import', after.cities.length === before.cities.length, `${before.cities.length} -> ${after.cities.length}`);
  check('backup: editions match after import', after.editions.length === before.editions.length, `${before.editions.length} -> ${after.editions.length}`);
  await target.keyboard.press('Escape');
  await target.waitForTimeout(400);
  const progress = await target.locator('.editorial-progress-head').first().innerText();
  check('backup: list reflects the imported records', progress.includes(`${before.clippings.length} / 202`), progress.replace(/\n/g, ' '));
  await shot(target, 'backup-imported');
  check('no page errors during the backup scenario', errors.length === 0, errors.join(' | '));
  await targetContext.close();
}

async function scenarioQuota(browser) {
  const context = await makeContext(browser, VIEWPORTS.pc, false, true);
  const page = await context.newPage();
  watch(page, 'quota');
  const addendum = await playOneGame(page, 'quota-game');
  check(
    'quota: result shows a fixed Japanese storage message',
    /保存領域がいっぱいです|記録を保存できませんでした/.test(addendum),
    addendum.replace(/\n/g, ' | ').slice(0, 300),
  );
  check(
    'quota: no raw English DOMException text reaches the result',
    !/transaction was aborted|AbortError|QuotaExceeded|The transaction/i.test(addendum),
    addendum.replace(/\n/g, ' | ').slice(0, 300),
  );
  await shot(page, 'quota-result');
  check('no page errors with quota-aborted writes', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function scenarioFail(browser) {
  const context = await makeContext(browser, VIEWPORTS.pc, true);
  const page = await context.newPage();
  watch(page, 'fail');
  const addendum = await playOneGame(page, 'fail-game');
  const phase = await page.evaluate(() => window.__fableGame?.state?.phase?.t ?? null);
  check('IDB blocked: game still reaches game_over', phase === 'game_over', `phase=${phase}`);
  check('IDB blocked: result board still appears', (await page.locator('.result-screen').count()) === 1);
  check(
    'IDB blocked: result addendum reports the unsaved record instead of inventing one',
    addendum.includes('記録') && (addendum.includes('保存') || addendum.includes('利用できません')),
    addendum.replace(/\n/g, ' | '),
  );
  await page.getByRole('button', { name: /タイトルへ/ }).click();
  await page.waitForSelector('.title-menu-btn');
  await page.getByRole('button', { name: '編集部' }).click();
  await page.waitForSelector('.editorial-screen');
  await page.waitForTimeout(500);
  const text = await page.locator('.editorial-screen').innerText();
  check('IDB blocked: 編集部 explains the unavailable record layer', text.includes('記録を開けませんでした'), text.slice(0, 160).replace(/\n/g, ' | '));
  await shot(page, 'fail-editorial');
  check('no page errors with IDB blocked', errors.length === 0, errors.join(' | '));
  await context.close();
}

const server = await startDevServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  await mkdir(OUT, { recursive: true });
  if (SCENARIO === 'play') await scenarioPlay(browser);
  else if (SCENARIO === 'backup') await scenarioBackup(browser);
  else if (SCENARIO === 'quota') await scenarioQuota(browser);
  else if (SCENARIO === 'fail') await scenarioFail(browser);
  else throw new Error(`unknown scenario: ${SCENARIO}`);
} catch (error) {
  fail(`scenario ${SCENARIO}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

const failed = checks.filter((entry) => !entry.ok);
const report = { scenario: SCENARIO, checks, errors, timings, failed: failed.length };
await writeFile(path.join(OUT, `report-${SCENARIO}.json`), JSON.stringify(report, null, 2));
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed; ${failed.length} failed; ${errors.length} errors; timings=${JSON.stringify(timings)}`);
if (failed.length || errors.length) process.exitCode = 1;