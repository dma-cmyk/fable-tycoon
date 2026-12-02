// 年末決算「寓話経済新聞・決算取材」の実ブラウザ検証（2026-12-02 / 報告175d）。
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/yearend-interview-probe.mjs
//
// 1年の CPU 戦を4つの画面（PC 1568×765 / 380×675 / 390×844 / 844×390）で終局まで遊び、
//   - 決算画面に取材（記者の質問・本人の回答・「ほかの取材を見る」）が出る
//   - 標準テンポで先頭取材の声が実際に始まる（__fableVoiceLog）
//   - 「最終結果を見る」をすぐ押しても待たされず、状態が game_over へ進む
//   - 横はみ出し 0、再生ボタン 44px 以上
// を確かめる。3年の CPU 戦では第1年決算の「次の年へ」を声の完了前に押し、
// 第2年が始まること（取材が進行を止めないこと）を確かめる。
//
// スクリーンショットと report.json は .tmp/e2e/yearend-interview/ に置く。

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PORT ?? 5197);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/yearend-interview');
const VIEWPORTS = {
  pc: { width: 1568, height: 765, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  m380: { width: 380, height: 675, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  m390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  land: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const errors = [];
const shots = [];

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
  child.stdout.on('data', (chunk) => {
    log += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    log += String(chunk);
  });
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

async function makeContext(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    isMobile: viewport.isMobile,
    hasTouch: viewport.hasTouch,
    locale: 'ja-JP',
  });
  await context.addInitScript(() => {
    const key = 'fable.ui.settings';
    const current = JSON.parse(localStorage.getItem(key) ?? '{}');
    // 標準テンポ・1倍速: 取材の自動朗読が有効な条件。headline の声も含めて順に流れる。
    localStorage.setItem(key, JSON.stringify({ ...current, fxSpeed: 1, autoAdvance: true, pacing: 'standard' }));
  });
  return context;
}

async function startGame(page, years) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.waitForSelector('.setup-screen');
  await page.locator('.seg-btn').filter({ hasText: new RegExp(`^${years}年$`) }).click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (window.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await page.evaluate(() => {
    window.__probeBuyCity = null;
    window.__probeBusySince = 0;
  });
}

async function stepPlay(page, holdYear) {
  return page.evaluate(async (hold) => {
    const g = window.__fableGame;
    if (!g || !g.state) return { kind: 'wait' };
    const s = g.state;
    if (s.phase.t === 'game_over') return { kind: 'done' };
    if (g.fxBusy) {
      window.__probeBusySince ??= performance.now();
      if (performance.now() - window.__probeBusySince > 400) {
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
    if (!window.__probeData) {
      // The first cold transform can lose the race with the app's own module graph; retry.
      for (let attempt = 0; attempt < 6 && !window.__probeData; attempt += 1) {
        try {
          const module = await import('/src/data/index.ts');
          window.__probeData = module.GAME_DATA;
        } catch (error) {
          if (attempt === 5) throw error;
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      }
    }
    const GAME_DATA = window.__probeData;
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
        const free = city?.properties.find(
          (property) => s.owner[property.id] === undefined && p.cash >= property.price * 2.2,
        );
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
        for (const city of GAME_DATA.cities) {
          for (const property of city.properties) {
            if (s.owner[property.id] === myId) all.push(property.id);
          }
        }
        return all[0] ? act({ t: 'sell', propertyId: all[0] }) : { kind: 'wait' };
      }
      case 'discard':
        return p.cards[0] ? act({ t: 'discard', cardId: p.cards[0] }) : { kind: 'wait' };
      case 'shop':
        return act({ t: 'end_shop' });
      case 'year_end':
        return hold && s.year >= hold ? { kind: 'year_end', year: s.year } : act({ t: 'ack' });
      case 'card_target':
      case 'skill_target':
        return act({ t: 'cancel' });
      default:
        return { kind: 'wait', phase: s.phase.t };
    }
  }, holdYear);
}

async function waitForYearEnd(page) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await page.locator('.yearend-modal .yearend-interview-card').count()) return true;
    await sleep(150);
  }
  return false;
}

async function interviewInfo(page) {
  return page.evaluate(() => {
    const card = document.querySelector('.yearend-modal .yearend-interview-card');
    const modal = document.querySelector('.yearend-modal .modal-panel');
    const text = card?.querySelector('.yearend-interview-text')?.textContent?.trim() ?? '';
    const question = card?.querySelector('.yearend-interview-question')?.textContent?.trim() ?? '';
    const answerCount = card?.querySelectorAll('.yearend-interview-item').length ?? 0;
    const play = card?.querySelector('.yearend-interview-play');
    const ack = document.querySelector('.yearend-ack');
    const cardBox = card?.getBoundingClientRect();
    const ackBox = ack?.getBoundingClientRect();
    return {
      hasCard: Boolean(card),
      text,
      question,
      answerCount,
      playHeight: play?.getBoundingClientRect().height ?? 0,
      ackVisible: Boolean(ack) && ackBox.height > 0 && ackBox.top >= 0 && ackBox.bottom <= innerHeight + 1,
      ackTop: ackBox?.top ?? null,
      ackBottom: ackBox?.bottom ?? null,
      cardBox: cardBox ? { left: cardBox.left, right: cardBox.right, width: cardBox.width } : null,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
      modalExists: Boolean(modal),
    };
  });
}

async function voiceLog(page) {
  return page.evaluate(() => (window.__fableVoiceLog ? window.__fableVoiceLog() : null));
}

/**
 * Waits for the *presented* state. The host adopts a state only after its fx finish, so skip the
 * queued ceremony while waiting (the ack itself was sent immediately).
 */
async function waitForState(page, predicate, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await page.evaluate(predicate)) return true;
    await page.evaluate(() => {
      const g = window.__fableGame;
      if (!g) return;
      if (g.eventPanel?.isOpen) g.skipEventIntro();
      else if (g.fxBusy) g.fxPlayer.skip();
      if (g.endingTalkStage) g.endingTalkStage.skip?.();
    });
    await sleep(200);
  }
  return false;
}

async function screenshot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  shots.push(file);
}

async function runFinalYear(browser, name, viewport) {
  const context = await makeContext(browser, viewport);
  const page = await context.newPage();
  watch(page, name);
  try {
    await startGame(page, 1);
    let held = false;
    const driveDeadline = Date.now() + 240_000;
    while (Date.now() < driveDeadline) {
      const result = await stepPlay(page, 1);
      if (result.kind === 'year_end') {
        held = true;
        break;
      }
      if (result.kind === 'done') break;
      await sleep(40);
    }
    check(`${name}: year-end reached`, held);
    if (!held) return;
    if (!(await waitForYearEnd(page))) {
      fail(`${name}: year-end interview did not appear`);
      return;
    }
    const info = await interviewInfo(page);
    check(`${name}: interview card is visible`, info.hasCard);
    check(`${name}: reporter question is shown`, info.question.includes('記者') && info.question.length > 8, info.question.slice(0, 60));
    check(`${name}: character answer is shown`, info.text.length >= 10, info.text.slice(0, 60));
    check(`${name}: ack button is visible without scrolling`, info.ackVisible, `${info.ackTop}..${info.ackBottom}`);
    check(`${name}: no horizontal overflow`, info.scrollWidth <= info.innerWidth + 1, `${info.scrollWidth} / ${info.innerWidth}`);
    check(`${name}: interview play button is at least 44px`, info.playHeight >= 44, `${Math.round(info.playHeight)}px`);
    check(
      `${name}: the card stays inside the viewport`,
      Boolean(info.cardBox) && info.cardBox.left >= -1 && info.cardBox.right <= info.innerWidth + 1,
      info.cardBox ? `${info.cardBox.left}..${info.cardBox.right}` : 'no box',
    );
    await screenshot(page, `${name}-yearend`);

    // ほかの取材: 4人戦なら先頭以外の3席が同じ画面内で開ける。
    const all = page.locator('.yearend-modal .yearend-interview-all');
    if (await all.count()) {
      await all.click();
      await sleep(150);
      const listed = await page.evaluate(() => {
        const card = document.querySelector('.yearend-modal .yearend-interview-card');
        return {
          items: card?.querySelectorAll('.yearend-interview-item').length ?? 0,
          listVisible: (card?.querySelector('.yearend-interview-list')?.getBoundingClientRect().height ?? 0) > 0,
        };
      });
      check(`${name}: all interviews open in the same screen`, listed.listVisible && listed.items >= 4, `${listed.items} entries`);
      await screenshot(page, `${name}-all-interviews`);
      await all.click();
    }

    // 朗読: 先頭取材の回答が実際に始まる（見出しの声の後ろに並ぶ）。
    const prefix = info.text.slice(0, 8);
    let started = false;
    for (let i = 0; i < 120; i += 1) {
      const log = await voiceLog(page);
      if (Array.isArray(log) && log.some((entry) => entry.event === 'start' && entry.text.startsWith(prefix))) {
        started = true;
        break;
      }
      await sleep(250);
    }
    check(`${name}: interview answer voice starts`, started, prefix);

    // 声を待たずにすぐ終局へ。ack はすぐ送られ、状態は演出の完了後に採用される。
    await page.locator('.yearend-ack').click();
    const over = await waitForState(
      page,
      () => window.__fableGame?.state?.phase?.t === 'game_over',
      60_000,
    );
    check(`${name}: ack moves to game_over without waiting for voice`, over);
    const stopped = await page.evaluate(() => {
      const log = window.__fableVoiceLog?.() ?? [];
      return log.some((entry) => entry.event === 'stop' || entry.event === 'cut');
    });
    check(`${name}: closing the year end stops the interview voice`, stopped);
  } finally {
    await page.close();
    await context.close();
  }
}

async function runNextYear(browser, name, viewport) {
  const context = await makeContext(browser, viewport);
  const page = await context.newPage();
  watch(page, name);
  try {
    await startGame(page, 3);
    let held = false;
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      const result = await stepPlay(page, 1);
      if (result.kind === 'year_end') {
        held = true;
        break;
      }
      await sleep(40);
    }
    check(`${name}: year 1 year-end reached`, held);
    if (!held) return;
    if (!(await waitForYearEnd(page))) {
      fail(`${name}: year-end interview did not appear`);
      return;
    }
    const info = await interviewInfo(page);
    check(`${name}: interview exists before next year`, info.hasCard);
    const prefix = info.text.slice(0, 8);
    let voiceStarted = false;
    for (let i = 0; i < 80; i += 1) {
      const log = await voiceLog(page);
      if (Array.isArray(log) && log.some((entry) => entry.event === 'start' && entry.text.startsWith(prefix))) {
        voiceStarted = true;
        break;
      }
      await sleep(250);
    }
    check(`${name}: interview voice starts before next year`, voiceStarted, prefix);
    await screenshot(page, `${name}-year1`);
    const started = Date.now();
    await page.locator('.yearend-ack').click();
    const advanced = await waitForState(
      page,
      () => {
        const g = window.__fableGame;
        return g?.state?.year === 2 && g?.state?.phase?.t !== 'year_end';
      },
      60_000,
    );
    check(`${name}: next year starts immediately without waiting for voice`, advanced, `${Date.now() - started}ms`);
    const year = await page.evaluate(() => window.__fableGame?.state?.year ?? 0);
    check(`${name}: state advanced to year 2`, year === 2, `year ${year}`);
  } finally {
    await page.close();
    await context.close();
  }
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const selected = (process.env.VIEWS ?? 'pc,m380,m390,land')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name in VIEWPORTS);
    for (const name of selected) {
      await runFinalYear(browser, name, VIEWPORTS[name]);
    }
    const nextSelected = (process.env.NEXT_VIEWS ?? 'pc,m380')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name in VIEWPORTS);
    for (const name of nextSelected) {
      await runNextYear(browser, `next-${name}`, VIEWPORTS[name]);
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  const failed = checks.filter((entry) => !entry.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    checks,
    errors,
    screenshots: shots,
    pass: failed.length === 0 && errors.length === 0,
  };
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed, ${errors.length} errors`);
  if (!report.pass) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
