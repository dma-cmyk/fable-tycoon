// おまかせ売却（計画書 175b §2）の実ブラウザ検証。
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock \
//     node tests/e2e/omakase-sell-probe.mjs
//
// 1. 実際にローカル対戦を始め、権威状態を「自分の売却フェーズ」に差し替えて
//    売却ダイアログを出す（架空の赤字ではなく、RoomController の実状態）。
// 2. 「キジにおまかせ」→ 内容確認 →「この内容で売る」で、既存の sell アクションが
//    1 件ずつ受理され、現金と所有が変わることを確かめる。
// 3. 「手で選ぶ」で何も送られないこと、残りを止められること、全件でも足りない表示。
// 4. 相談役のいないキャラクターではボタンが出ず、45人分の案内が出ること。
// 5. PC / 380×675 / 390×844 / 844×390 で横はみ出し 0・押せる部分 44px 以上。
// 6. 相談役の声が実際に再生ログへ載ること。
//
// 出力: .tmp/e2e/omakase-sell/{*.png,report.json}

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const PORT = Number(args.get('port') ?? 5196);
const ONLY = args.get('only') ?? 'all';
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/omakase-sell');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ADVICE = JSON.parse(await readFile(path.join(ROOT, 'src/data/sellAdvice.json'), 'utf8'));
const CHARACTERS = JSON.parse(await readFile(path.join(ROOT, 'src/data/characters.json'), 'utf8'));

const checks = [];
const errors = [];
const report = { checks, errors, screenshots: [], states: {}, voice: {}, layout: {} };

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

async function startServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited: ${log.slice(-600)}`);
    try {
      if ((await fetch(BASE, { signal: AbortSignal.timeout(800) })).ok) return child;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  child.kill('SIGTERM');
  throw new Error(`vite did not start: ${log.slice(-600)}`);
}

async function waitFor(page, fn, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(fn)) return true;
    await sleep(80);
  }
  throw new Error(`timeout: ${label}`);
}

async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  report.screenshots.push(file);
}

async function startGame(page, speed = 16) {
  await page.goto(`${BASE}?speed=${speed}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.title-menu-btn').first().waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-screen').waitFor({ timeout: 30_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => window.__fableGame?.mapReady === true, 'map', 120_000);
  await waitFor(page, () => (window.__fableGame?.state?.players?.length ?? 0) >= 2, 'players', 20_000);
  await sleep(250);
}

const TOKYO = ['tokyo-1', 'tokyo-2', 'tokyo-3', 'tokyo-4', 'tokyo-5', 'tokyo-6'];
const OSAKA = 'osaka-1';

/**
 * 権威状態を「自分の売却フェーズ」に差し替える。実際の RoomController.commit を通すので、
 * 以降の sell は本物の engine / 権限 / seq 検査を通る。
 */
async function injectSell(page, { cash, owner, characterId = 'momotaro' }) {
  return page.evaluate(
    ({ cash, owner, characterId }) => {
      const g = window.__fableGame;
      const session = g.session;
      const room = session.controller;
      const myId = session.seatToPlayer(0);
      // 開始直後の演出・月次イベントの待ちを捨てて、差し替えた状態をすぐ採用させる。
      g.fxPlayer?.reset?.();
      g.eventPanel?.hide?.();
      room.clearTask?.('cpu');
      room.clearTask?.('turn');
      room.clearTask?.('ack');
      const state = structuredClone(room.state);
      state.current = myId;
      state.phase = { t: 'sell' };
      state.activeEventId = null;
      state.pendingTurnStart = false;
      state.players[myId].cash = cash;
      state.players[myId].skipTurns = 0;
      state.players[myId].characterId = characterId;
      state.players[myId].cards = [];
      state.owner = {};
      for (const [propertyId, seat] of Object.entries(owner)) {
        state.owner[propertyId] = seat === 'me' ? myId : seat;
      }
      room.commit({ state, fx: [] }, myId);
      return { myId, seq: room.seq };
    },
    { cash, owner, characterId },
  );
}

async function openOmakase(page) {
  const start = page.locator('.sell-omakase-start');
  await start.waitFor({ timeout: 15_000 });
  await start.click();
  await page.locator('.sell-omakase').waitFor({ timeout: 10_000 });
  await sleep(300);
}

async function dialogTexts(page) {
  return page.evaluate(() => ({
    reason: document.querySelector('.sell-omakase-reason')?.textContent?.trim() ?? '',
    line: document.querySelector('.sell-omakase-line')?.textContent?.trim() ?? '',
    rows: [...document.querySelectorAll('.sell-omakase-row')].map((row) => row.textContent?.trim() ?? ''),
    total: document.querySelector('.sell-omakase-total strong')?.textContent?.trim() ?? '',
    clear: document.querySelector('.sell-omakase-clear')?.textContent?.trim() ?? '',
    warn: document.querySelector('.sell-omakase-warn')?.textContent?.trim() ?? '',
    monopoly: document.querySelector('.sell-omakase-monopoly')?.textContent?.trim() ?? '',
    startVisible: !!document.querySelector('.sell-omakase-start'),
    confirmText: document.querySelector('.sell-omakase-confirm')?.textContent?.trim() ?? '',
    backText: document.querySelector('.sell-omakase-back')?.textContent?.trim() ?? '',
  }));
}

async function stateInfo(page, propertyIds = []) {
  return page.evaluate((ids) => {
    const g = window.__fableGame;
    const s = g.state;
    const myId = g.session.seatToPlayer(0);
    return {
      current: s.current,
      phase: s.phase.t,
      cash: s.players[myId]?.cash ?? null,
      owner: Object.fromEntries(ids.map((id) => [id, s.owner[id] ?? null])),
      ownedCount: Object.values(s.owner).filter((owner) => owner === myId).length,
      seq: g.appliedSeq,
    };
  }, propertyIds);
}

async function waitVoiceStart(page, text, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const hit = await page.evaluate((expected) => {
      const log = globalThis.__fableVoice?.log?.() ?? [];
      return log.some((entry) => entry.event === 'start' && entry.text === expected);
    }, text);
    if (hit) return true;
    await sleep(150);
  }
  return false;
}

async function runFlowScenario(browser, name, spec, verify) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  watch(page, name);
  const settings = {
    fxSpeed: 16,
    autoAdvance: true,
    pacing: 'brisk',
  };
  await context.addInitScript((value) => {
    localStorage.setItem('fable.ui.settings', JSON.stringify(value));
  }, settings);
  try {
    await startGame(page, 16);
    const injected = await injectSell(page, spec);
    await page.locator('.sell-dialog').waitFor({ timeout: 15_000 });
    await sleep(300);
    await openOmakase(page);
    const texts = await dialogTexts(page);
    // 表示と同じ出典（buildSellPlan → sellAdviceLine）から、その案の場面の台詞を引く。
    const expected = await page.evaluate(async () => {
      const g = window.__fableGame;
      const myId = g.session.seatToPlayer(0);
      const advice = await import('/src/core/sellAdvice.ts');
      const { GAME_DATA } = await import('/src/data/index.ts');
      const advisorId = advice.sellAdvisorIdFor(g.state.players[myId]?.characterId);
      const plan = advice.buildSellPlan(GAME_DATA, g.state, myId);
      return {
        advisorId,
        reason: plan.reason,
        label: advice.SELL_REASON_LABEL[plan.reason],
        situation: advice.sellAdviceSituation(plan),
        line: advice.sellAdviceLine(advisorId, plan),
      };
    });
    const voiceOk = await waitVoiceStart(page, expected.line);
    if (voiceOk) report.voice[name] = expected.line;
    check(`${name}: 場面どおりの一言が表示される`, texts.line.includes(expected.line), `${expected.reason}/${expected.situation} ${texts.line}`);
    check(`${name}: 理由の分類が正しい`, texts.reason === expected.label, `${texts.reason} != ${expected.label}`);
    check(`${name}: 声が表示と同じ台詞で再生された`, voiceOk, expected.line);
    await shot(page, `${name}-preview`);

    if (spec.cancelFirst) {
      const before = await stateInfo(page, spec.tracked);
      await page.locator('.sell-omakase-back').click();
      await page.locator('.sell-omakase-start').waitFor({ timeout: 5000 });
      await sleep(400);
      const after = await stateInfo(page, spec.tracked);
      check(`${name}: 手で選ぶでは何も売らない`, after.cash === before.cash && after.ownedCount === before.ownedCount, JSON.stringify(after));
      check(`${name}: 元の一覧へ戻る`, (await page.locator('.sell-row').count()) === spec.tracked.length, String(await page.locator('.sell-row').count()));
      await openOmakase(page);
    }

    const beforeConfirm = await stateInfo(page, spec.tracked);
    await page.locator('.sell-omakase-confirm').click();
    // 最後の 1 件が受理され、売却フェーズを抜けるまで待つ（足りないシナリオは所有 0）。
    await waitFor(
      page,
      () => {
        const g = window.__fableGame;
        const s = g.state;
        const myId = g.session.seatToPlayer(0);
        const owned = Object.values(s.owner).filter((owner) => owner === myId).length;
        return s.phase.t !== 'sell' || owned === 0;
      },
      `${name}: settled`,
      40_000,
    );
    await sleep(1200);
    const after = await stateInfo(page, spec.tracked);
    await shot(page, `${name}-after`);
    report.states[name] = { injected, beforeConfirm, after, texts };
    verify(after, texts, spec);
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function runStopScenario(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  watch(page, 'stop');
  await context.addInitScript(() => {
    localStorage.setItem(
      'fable.ui.settings',
      JSON.stringify({ fxSpeed: 1, autoAdvance: false, pacing: 'standard' }),
    );
  });
  try {
    await startGame(page, 1);
    await injectSell(page, { cash: -100000, owner: Object.fromEntries([...TOKYO, OSAKA].map((id) => [id, 'me'])) });
    await page.locator('.sell-dialog').waitFor({ timeout: 15_000 });
    await openOmakase(page);
    await page.locator('.sell-omakase-confirm').click();
    await page.locator('.sell-omakase.is-running').waitFor({ timeout: 20_000 });
    await page.locator('.sell-omakase-stop').click();
    await sleep(2500);
    const after = await stateInfo(page, [...TOKYO, OSAKA]);
    const owned = after.ownedCount;
    check('stop: 受理済みだけ売れて、残りが残る', owned > 0 && owned < TOKYO.length + 1, `owned=${owned}`);
    check('stop: 止めたあと売却フェーズのまま手で選べる', after.phase === 'sell', after.phase);
    if (after.phase === 'sell' && owned > 0) {
      const rowButton = page.locator('.sell-row .sell-button').first();
      await rowButton.waitFor({ timeout: 8000 });
      await rowButton.click();
      await sleep(2500);
      const manual = await stateInfo(page, [...TOKYO, OSAKA]);
      check('stop: 止めたあと手売りが通る', manual.ownedCount < owned, `owned ${owned} -> ${manual.ownedCount}`);
    }
    await shot(page, 'stop-after');
    report.states.stop = after;
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function runUnassignedScenario(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  watch(page, 'unassigned');
  try {
    await startGame(page, 16);
    await injectSell(page, {
      cash: -10,
      owner: { [OSAKA]: 'me', 'tokyo-1': 'me', 'tokyo-2': 'me', 'tokyo-3': 'me', 'tokyo-4': 'me', 'tokyo-5': 'me', 'tokyo-6': 'me' },
      characterId: 'unknown_hero',
    });
    await page.locator('.sell-dialog').waitFor({ timeout: 15_000 });
    const info = await page.evaluate(() => ({
      hasButton: !!document.querySelector('.sell-omakase-start'),
      note: document.querySelector('.sell-omakase-note')?.textContent?.trim() ?? '',
      manualRows: document.querySelectorAll('.sell-row').length,
      noteAboveList: (() => {
        const note = document.querySelector('.sell-omakase-note');
        const row = document.querySelector('.sell-row');
        if (!note || !row) return false;
        return note.getBoundingClientRect().bottom <= row.getBoundingClientRect().top + 1;
      })(),
    }));
    check('unassigned: おまかせボタンを出さない', !info.hasButton);
    check(
      'unassigned: 相談相手がいないことを案内する',
      info.note.includes('まだ相談相手がいません') &&
        info.note.includes(`${CHARACTERS.length}人中${Object.keys(ADVICE.pairs).length}人`),
      info.note,
    );
    check('unassigned: 手売りは残る', info.manualRows === 7, String(info.manualRows));
    check('unassigned: 案内が一覧の上にある', info.noteAboveList, String(info.noteAboveList));
    await shot(page, 'unassigned');
    report.states.unassigned = info;
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** 合成した売却状態でダイアログを開き、4サイズのレイアウトを測る。 */
async function runLayoutScenario(browser) {
  const viewports = [
    { name: 'pc', width: 1568, height: 765, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
    { name: '380x675', width: 380, height: 675, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    { name: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    { name: '844x390', width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  ];
  for (const vp of viewports) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor,
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
    });
    const page = await context.newPage();
    watch(page, `layout-${vp.name}`);
    try {
      await page.goto(`${BASE}?speed=16`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(async () => {
        const { ModalHost } = await import('/src/ui/dom.ts');
        const { openSellDialog } = await import('/src/ui/components/phaseDialogs.ts');
        const state = {
          current: 0,
          year: 3,
          month: 4,
          phase: { t: 'sell' },
          owner: {
            'tokyo-1': 0, 'tokyo-2': 0, 'tokyo-3': 0, 'tokyo-4': 0, 'tokyo-5': 0, 'tokyo-6': 0,
            'osaka-1': 0,
          },
          priceMod: {},
          industryMods: [],
          cityMods: [],
          assetHistory: [],
          piper: { holder: null, level: 1, heldTurns: 0 },
          config: { years: 1 },
          players: [
            { id: 0, name: 'あなた', isCpu: false, characterId: 'momotaro', cash: -10, cards: [], nodeId: 'c:tokyo' },
            { id: 1, name: 'CPU 2', isCpu: true, characterId: 'red_hood', cash: 100, cards: [], nodeId: 'c:osaka' },
            { id: 2, name: 'CPU 3', isCpu: true, characterId: 'aladdin', cash: 100, cards: [], nodeId: 'c:cairo' },
            { id: 3, name: 'CPU 4', isCpu: true, characterId: 'kaguya', cash: 100, cards: [], nodeId: 'c:london' },
          ],
        };
        const host = new ModalHost();
        host.el.style.pointerEvents = 'auto';
        document.body.append(host.el);
        window.__probeHost = host;
        window.__probeSell = openSellDialog({
          modal: host,
          state,
          canAct: true,
          isSelf: true,
          onSell: () => undefined,
          onOmakaseConfirm: () => undefined,
          onOmakaseStop: () => undefined,
          omakaseRun: null,
        });
      });
      await page.locator('.sell-omakase-start').waitFor({ timeout: 10_000 });
      const startHeight = await page.locator('.sell-omakase-start').evaluate((el) => +el.getBoundingClientRect().height.toFixed(1));
      check(`layout ${vp.name}: 相談ボタンが44px以上`, startHeight >= 43.5, `${startHeight}px`);
      await shot(page, `layout-${vp.name}-start`);
      await page.locator('.sell-omakase-start').click();
      await page.locator('.sell-omakase').waitFor({ timeout: 10_000 });
      await page.waitForTimeout(250);
      const metrics = await page.evaluate(() => {
        const rect = (el) => {
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { left: +b.left.toFixed(1), right: +b.right.toFixed(1), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), width: +b.width.toFixed(1), height: +b.height.toFixed(1) };
        };
        const panel = document.querySelector('.modal-panel.sell-modal');
        const body = document.querySelector('.sell-modal .modal-body');
        const confirm = document.querySelector('.sell-omakase-confirm');
        const back = document.querySelector('.sell-omakase-back');
        const start = document.querySelector('.sell-omakase-start');
        const head = document.querySelector('.sell-omakase-head');
        const line = document.querySelector('.sell-omakase-line');
        const omakaseButtons = [...document.querySelectorAll('.sell-omakase button')];
        const rows = [...document.querySelectorAll('.sell-row')];
        const maxRight = Math.max(0, ...[...document.querySelectorAll('.sell-dialog *')].map((el) => el.getBoundingClientRect().right));
        return {
          innerWidth,
          innerHeight,
          docScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          panel: rect(panel),
          body: body ? { ...rect(body), scrollHeight: body.scrollHeight, clientHeight: body.clientHeight } : null,
          confirm: rect(confirm),
          back: rect(back),
          start: rect(start),
          head: rect(head),
          line: rect(line),
          confirmVisible: !!confirm && confirm.getBoundingClientRect().top >= 0 && confirm.getBoundingClientRect().bottom <= innerHeight + 1,
          headVisible: !!head && head.getBoundingClientRect().top >= 0 && head.getBoundingClientRect().bottom <= innerHeight + 1,
          lineVisible: !!line && line.getBoundingClientRect().top >= 0 && line.getBoundingClientRect().bottom <= innerHeight + 1,
          buttons: omakaseButtons.map((el) => ({ text: el.textContent.trim(), ...rect(el) })),
          sellButtonHeights: [...document.querySelectorAll('.sell-button')].map((el) => +el.getBoundingClientRect().height.toFixed(1)),
          rowCount: rows.length,
          maxRight,
          overflowX: Math.max(0, maxRight - innerWidth),
        };
      });
      report.layout[vp.name] = metrics;
      check(`layout ${vp.name}: 横はみ出しなし`, metrics.docScrollWidth <= metrics.innerWidth + 1 && metrics.overflowX <= 1, `scrollW=${metrics.docScrollWidth} maxRight=${metrics.maxRight}`);
      check(`layout ${vp.name}: ダイアログが画面内`, !!metrics.panel && metrics.panel.left >= -1 && metrics.panel.right <= metrics.innerWidth + 1, JSON.stringify(metrics.panel));
      check(`layout ${vp.name}: おまかせの押せる部分が44px以上`, metrics.buttons.every((button) => button.height >= 43.5), JSON.stringify(metrics.buttons));
      check(`layout ${vp.name}: 手売りの押せる部分が44px以上`, metrics.sellButtonHeights.every((height) => height >= 43.5), JSON.stringify(metrics.sellButtonHeights));
      check(`layout ${vp.name}: 確認ボタンが画面内`, metrics.confirmVisible, JSON.stringify(metrics.confirm));
      check(
        `layout ${vp.name}: 相談役の顔・台詞と確認ボタンが同時に見える`,
        metrics.headVisible && metrics.lineVisible && metrics.confirmVisible,
        JSON.stringify({ head: metrics.head, line: metrics.line, confirm: metrics.confirm }),
      );
      await shot(page, `layout-${vp.name}`);
    } finally {
      await context.close().catch(() => undefined);
    }
  }
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try {
    if (ONLY === 'all' || ONLY === 'flow') await runFlowScenario(
      browser,
      'protect',
      {
        cash: -10,
        owner: Object.fromEntries([...TOKYO, OSAKA].map((id) => [id, 'me'])),
        cancelFirst: true,
        tracked: [...TOKYO, OSAKA],
      },
      (after, texts) => {
        check('protect: 独占外の1件だけ売る', after.owner[OSAKA] === null && after.ownedCount === TOKYO.length, `owned=${after.ownedCount}`);
        check('protect: 独占都市は残る', TOKYO.every((id) => after.owner[id] === 0), JSON.stringify(after.owner));
        check('protect: 完済して売却フェーズを抜ける', after.cash >= 0 && after.phase !== 'sell', `cash=${after.cash} phase=${after.phase}`);
        check('protect: 独占を守る表示', texts.monopoly.includes('独占は残せます'), texts.monopoly);
        check('protect: 手取り合計が表示される', texts.total.includes('15.4'), texts.total);
      },
    );

    if (ONLY === 'all' || ONLY === 'flow') await runFlowScenario(
      browser,
      'break',
      {
        cash: -100,
        owner: Object.fromEntries([...TOKYO, OSAKA].map((id) => [id, 'me'])),
        cancelFirst: false,
        tracked: [...TOKYO, OSAKA],
      },
      (after, texts) => {
        check('break: 独占を手放す表示', texts.monopoly.includes('独占を手放す') && texts.monopoly.includes('東京'), texts.monopoly);
        check('break: 1件以上売れて完済', after.cash >= 0 && after.ownedCount < TOKYO.length + 1, `cash=${after.cash} owned=${after.ownedCount}`);
        check('break: 売却フェーズを抜ける', after.phase !== 'sell', after.phase);
      },
    );

    if (ONLY === 'all' || ONLY === 'flow') await runFlowScenario(
      browser,
      'short',
      {
        cash: -100000,
        owner: Object.fromEntries([...TOKYO, OSAKA].map((id) => [id, 'me'])),
        cancelFirst: false,
        tracked: [...TOKYO, OSAKA],
      },
      (after, texts) => {
        check('short: 残債を確認ボタンより上に出す', texts.warn.includes('全件売ってもあと'), texts.warn);
        check('short: 全件売る', after.ownedCount === 0, `owned=${after.ownedCount}`);
        check('short: 借金が残る', after.cash < 0 && after.phase !== 'sell', `cash=${after.cash} phase=${after.phase}`);
      },
    );

    if (ONLY === 'all' || ONLY === 'flow') await runStopScenario(browser);
    if (ONLY === 'all' || ONLY === 'flow') await runUnassignedScenario(browser);
    if (ONLY === 'all' || ONLY === 'layout') await runLayoutScenario(browser);
  } finally {
    await browser.close().catch(() => undefined);
    server.kill('SIGTERM');
  }

  report.ok = checks.every((entry) => entry.ok) && errors.length === 0;
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`report: ${path.join(OUT, 'report.json')}`);
  if (!report.ok) {
    console.error(`FAILED: ${checks.filter((entry) => !entry.ok).length} checks, ${errors.length} errors`);
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  fail(error instanceof Error ? `${error.stack ?? error.message}` : String(error));
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2)).catch(() => undefined);
  process.exitCode = 1;
});
