// イベント画面の証拠プローブ（報告 172e）。
//
//   node tests/e2e/event-narration-layout-probe.mjs --mode=event   --view=phone --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=event   --view=land  --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=event   --view=pc    --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=loading --view=pc    --tag=before
//
// mode=event: 実イベントの長い台詞（声つき）を実 fx 経路で流し、
//   - 1 行が複数ページになること、
//   - 2 ページ目に入った瞬間に声がまだ鳴っているか（cut/stop が起きていないか）、
//   - 台詞ウィンドウが選択肢シートに隠れていないか（矩形と elementFromPoint）
// を測る。
// mode=loading: ゲーム開始直後、読み込みの膜（.game-loading）が操作を横取りしている時間と、
//   サイコロの主ボタンが押せる瞬間を測る。
// Artifacts: .tmp/e2e/event-narration-layout/<tag>/report.json, *.png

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
const PORT = Number(args.get('port') ?? 5290);
const BASE = `http://127.0.0.1:${PORT}`;
const MODE = args.get('mode') ?? 'event';
const VIEW = args.get('view') ?? 'phone';
const TAG = args.get('tag') ?? `${MODE}-${VIEW}`;
const OUT = path.join(ROOT, '.tmp/e2e/event-narration-layout', TAG);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWPORT = {
  pc: { viewport: { width: 1280, height: 720 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  phone360: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  phone375: { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  phone640: { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  phone380: { viewport: { width: 380, height: 675 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  phone412: { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  land: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
}[VIEW] ?? { viewport: { width: 390, height: 844 } };

const report = { mode: MODE, view: VIEW, tag: TAG, errors: [], console: [] };

async function startDevServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (c) => (output += String(c)));
  child.stderr.on('data', (c) => (output += String(c)));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite dev exited: ${output.slice(-400)}`);
    try {
      if ((await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error('vite dev server timeout');
}

async function openSolo(page, { waitMap = true } = {}) {
  await page.goto(`${BASE}/?speed=2`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-screen').waitFor({ timeout: 40_000 });
  const groups = page.locator('.setup-seats .seat-kind-seg');
  const count = await groups.count();
  for (let index = count - 1; index >= 2; index -= 1) {
    const none = groups.nth(index).locator('.seg-btn').filter({ hasText: 'なし' }).first();
    if ((await none.getAttribute('aria-pressed')) !== 'true') {
      await none.click();
      await sleep(80);
    }
  }
  await page.locator('.btn-gold.setup-start:visible, .setup-mobile-start:visible').first().click();
  if (waitMap) {
    await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  }
}

/** 実在するイベント台詞から「声があり、いちばん長い」ものを選ぶ。 */
async function pickLongVoicedEvent(page) {
  return page.evaluate(async () => {
    const events = window.__fableGameData?.events ?? [];
    const candidates = [];
    for (const event of events) {
      const lines = [];
      if (event.factSpeech) lines.push({ speaker: 'narrator', text: event.factSpeech });
      for (const line of event.lines ?? []) lines.push({ speaker: line.speaker, text: line.text });
      for (const line of lines) {
        if ([...line.text].length >= 55) candidates.push({ eventId: event.id, speaker: line.speaker, text: line.text });
      }
    }
    const choiceCount = new Map(events.map((event) => [event.id, (event.choices ?? []).length]));
    candidates.sort((a, b) => (choiceCount.get(b.eventId) >= 3 ? 1 : 0) - (choiceCount.get(a.eventId) >= 3 ? 1 : 0) || [...b.text].length - [...a.text].length);
    for (const candidate of candidates) {
      const ok = await window.__fableVoice?.prepare(candidate.speaker, candidate.text);
      if (ok) return candidate;
    }
    return null;
  });
}

async function runEventMode(page) {
  const size = page.viewportSize();
  if (VIEW === 'phone' || VIEW === 'phone360') await page.touchscreen.tap(size.width / 2, size.height - 30);
  else await page.mouse.click(size.width / 2, size.height - 30);
  await page.waitForFunction(() => window.__audioDebug?.()?.context === 'running', null, { timeout: 20_000 }).catch(() => undefined);

  const forcedEvent = args.get('event');
  const candidate = forcedEvent
    ? await page.evaluate(async (id) => {
        const events = window.__fableGameData?.events ?? [];
        const event = events.find((entry) => entry.id === id);
        if (!event) return null;
        const lines = [];
        if (event.factSpeech) lines.push({ speaker: 'narrator', text: event.factSpeech });
        for (const line of event.lines ?? []) lines.push({ speaker: line.speaker, text: line.text });
        for (const line of lines) {
          if (await window.__fableVoice?.prepare(line.speaker, line.text)) return { eventId: event.id, speaker: line.speaker, text: line.text };
        }
        return null;
      }, forcedEvent)
    : await pickLongVoicedEvent(page);
  report.candidate = candidate;
  if (!candidate) throw new Error('no voiced candidate line');
  await page.evaluate(() => {
    const game = window.__fableGame;
    window.__probe = { pages: [], voice: [] };
    window.__fableVoice?.clearLog?.();
    // ページが描き直されるたびに「何ページ目か」「声が鳴っているか」を記録する。
    const win = game.msgWindow;
    if (!win.__probeRenderPage) {
      const orig = win.renderPage.bind(win);
      win.renderPage = function patched() {
        orig();
        window.__probe.pages.push({
          at: Math.round(performance.now()),
          page: this.pageIndex + 1,
          total: this.pages.length,
          text: (this.pages[this.pageIndex] ?? '').slice(0, 20),
          voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
          voiceQueue: window.__audioDebug?.()?.voiceQueue ?? null,
          log: (window.__fableVoiceLog?.() ?? []).slice(-3).map((entry) => `${entry.event}:${entry.reason ?? ''}`),
        });
      };
      win.__probeRenderPage = true;
    }
  });

  // 実イベントのパネルを開き、実クリップを鳴らしながら実 MessageWindow でその台詞を出す。
  // 声が鳴っている最中に自動送りと同じ `advance()` でページを送り、声が切られないかを見る。
  const measured = await page.evaluate(async (cand) => {
    const game = window.__fableGame;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const me = game.myPlayerIds?.()[0] ?? game.state.current;
    const state = {
      ...game.state,
      current: me,
      phase: { t: 'event', eventId: cand.eventId },
      activeEventId: cand.eventId,
    };
    // 実画面の now-state も人間のイベント状態にする（readiness が実 state を見るため）。
    game.state = state;
    game.actionPending = false;
    game.fxBusy = false;
    game.openEventPanel(cand.eventId, state);
    game.msgWindow.clear();
    const gate = Promise.withResolvers();
    void game.msgWindow.show({
      speaker: 'narrator',
      name: 'ナレーター',
      text: cand.text,
      speed: 8,
      readFloor: { perCharMs: 167, minMs: 1500 },
      voiceDone: gate.promise,
      voiceStarted: () => true,
      onHoldCut: () => window.__fableVoice.stop(),
    });
    window.__fableVoice.clearLog();
    const voice = window.__fableVoice.play(cand.speaker, cand.text, 1);
    void voice.then(() => gate.resolve());
    for (let i = 0; i < 120 && !window.__audioDebug?.()?.voiceBusy; i += 1) await sleep(25);
    // ページ 1 を確実に表示してから、自動送りと同じ経路で 2 ページ目へ送る。
    await sleep(120);
    const pagerOf = () => game.msgWindow.el.querySelector('.msgwin-pager')?.textContent ?? '';
    const before = {
      at: Math.round(performance.now()),
      pager: pagerOf(),
      voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
      voiceQueue: window.__audioDebug?.()?.voiceQueue ?? null,
      log: (window.__fableVoiceLog?.() ?? []).map((entry) => `${entry.event}:${entry.reason ?? ''}`),
    };
    game.msgWindow.advance();
    await sleep(160);
    const after = {
      at: Math.round(performance.now()),
      pager: pagerOf(),
      voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
      voiceQueue: window.__audioDebug?.()?.voiceQueue ?? null,
      log: (window.__fableVoiceLog?.() ?? []).map((entry) => `${entry.event}:${entry.reason ?? ''}`),
    };
    return { eventId: cand.eventId, len: [...cand.text].length, before, after };
  }, candidate);
  report.measure = measured;
  report.page2 = { second: { voiceBusy: measured.after.voiceBusy, log: measured.after.log.slice(-4), pager: measured.after.pager } };

  // レイアウト: 台詞ウィンドウが選択肢シートに隠れていないか。
  // 実ゲームの次更新が来るとパネルが閉じるので、測る直前に同じ状態で開き直す。
  await page.evaluate((cand) => {
    const game = window.__fableGame;
    const me = game.myPlayerIds?.()[0] ?? game.state.current;
    const state = { ...game.state, current: me, phase: { t: 'event', eventId: cand.eventId }, activeEventId: cand.eventId };
    game.state = state;
    game.actionPending = false;
    game.fxBusy = false;
    game.openEventPanel(cand.eventId, state);
  }, candidate);
  const layout = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el || el.hidden || getComputedStyle(el).display === 'none') return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) };
    };
    const win = document.querySelector('.msgwin:not([hidden])');
    const wr = win?.getBoundingClientRect();
    const center = wr ? { x: Math.round(wr.x + wr.width / 2), y: Math.round(wr.y + wr.height / 2) } : null;
    const hit = center ? document.elementFromPoint(center.x, center.y) : null;
    const sheet = document.querySelector('.event-choice-area');
    const cards = [...document.querySelectorAll('.event-choice')].map((el) => {
      const r = el.getBoundingClientRect();
      return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) };
    });
    const note = document.querySelector('.event-choices-note');
    const nr = note && !note.hidden && getComputedStyle(note).display !== 'none' ? note.getBoundingClientRect() : null;
    const noteCenter = nr ? { x: Math.round(nr.x + nr.width / 2), y: Math.round(nr.y + nr.height / 2) } : null;
    const noteHit = noteCenter ? document.elementFromPoint(noteCenter.x, noteCenter.y) : null;
    const titles = [...document.querySelectorAll('.event-choice')].map((el) => {
      const label = el.querySelector('.event-choice-label');
      const r = label ? label.getBoundingClientRect() : el.getBoundingClientRect();
      return { l: Math.round(r.left), r: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), text: (label?.textContent ?? '').slice(0, 18) };
    });
    const last = document.querySelectorAll('.event-choice');
    const lastCard = last.length > 0 ? last[last.length - 1] : null;
    let lastReachable = null;
    if (sheet && lastCard) {
      const beforeTop = sheet.scrollTop;
      sheet.scrollTop = sheet.scrollHeight;
      const r = lastCard.getBoundingClientRect();
      lastReachable = { l: Math.round(r.left), r: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), inViewport: r.top >= 0 && r.bottom <= innerHeight, disabled: Boolean(lastCard.disabled), count: last.length };
      sheet.scrollTop = beforeTop;
    }
    return {
      lastReachable,
      titles,
      viewport: { w: innerWidth, h: innerHeight },
      msgwin: rect('.msgwin:not([hidden])'),
      choiceArea: rect('.event-choice-area'),
      card: rect('.event-card'),
      note: nr ? { y: Math.round(nr.y), h: Math.round(nr.height), text: (note.textContent || '').slice(0, 30) } : null,
      sheet: sheet ? (() => { const r = sheet.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), scrollW: sheet.scrollWidth, clientW: sheet.clientWidth, scrollH: sheet.scrollHeight, clientH: sheet.clientHeight }; })() : null,
      rail: (() => { const el = document.querySelector('.event-rail'); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) }; })(),
      cards,
      cardsInView: cards.every((c) => c.l >= 0 && c.r <= innerWidth),
      margins: sheet ? { left: Math.round(sheet.getBoundingClientRect().left), right: Math.round(innerWidth - sheet.getBoundingClientRect().right) } : null,
      horizontalScroll: { doc: document.documentElement.scrollWidth, inner: innerWidth, body: document.body.scrollWidth },
      msgwinTopVisible: Boolean(win) && Boolean(hit) && win.contains(hit),
      hitClass: hit ? String(hit.className || hit.tagName) : null,
      noteVisible: Boolean(noteHit) && Boolean(note) && note.contains(noteHit),
      noteHitClass: noteHit ? String(noteHit.className || noteHit.tagName) : null,
      overlap:
        wr && rect('.event-choice-area')
          ? Math.max(0, Math.min(Math.round(wr.bottom), rect('.event-choice-area').bottom) - Math.max(Math.round(wr.y), rect('.event-choice-area').y))
          : null,
    };
  });
  report.layout = layout;
  await page.screenshot({ path: path.join(OUT, 'event.png') }).catch(() => undefined);
}

async function runLoadingMode(page) {
  // SPA のまま開始するので、タイトル表示の時点で記録を仕込み、ゲーム画面へ入るまでを取り続ける。
  await page.evaluate(() => {
    window.__loadingProbe = { samples: [], start: performance.now() };
    const tick = () => {
      const loading = document.querySelector('.game-loading');
      const primary = document.querySelector('.dice-primary');
      const pr = primary ? primary.getBoundingClientRect() : null;
      const point = pr ? { x: Math.round(pr.x + pr.width / 2), y: Math.round(pr.y + pr.height / 2) } : null;
      const hit = point ? document.elementFromPoint(point.x, point.y) : null;
      const cs = loading ? getComputedStyle(loading) : null;
      window.__loadingProbe.samples.push({
        at: Math.round(performance.now()),
        state: Boolean(window.__fableGame?.state),
        mapReady: Boolean(window.__fableGame?.mapReady),
        loadingHidden: loading ? loading.hidden : null,
        loadingDisplay: cs?.display ?? null,
        loadingPointer: cs?.pointerEvents ?? null,
        primaryRect: pr ? { y: Math.round(pr.y), h: Math.round(pr.height) } : null,
        primaryDisabled: primary ? primary.disabled : null,
        hit: hit ? String(hit.className || hit.tagName) : null,
        interceptedByLoading: hit ? Boolean(hit.closest('.game-loading')) : false,
        hudVisibility: (() => { const bar = document.querySelector('.game-bottom-bar'); return bar ? getComputedStyle(bar).visibility : null; })(),
        skipHint: (() => { const hint = document.querySelector('.skip-hint'); return hint ? { hidden: hint.hidden, font: getComputedStyle(hint).fontSize, bg: getComputedStyle(hint).backgroundColor } : null; })(),
      });
      if (performance.now() - window.__loadingProbe.start < 20_000) setTimeout(tick, 80);
    };
    tick();
  });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-screen').waitFor({ timeout: 40_000 });
  const startAt = Date.now();
  await page.locator('.btn-gold.setup-start:visible, .setup-mobile-start:visible').first().click();
  // 開始直後に実際にサイコロを押そうとする（膜に横取りされるなら押せない）。
  await page.waitForTimeout(900);
  const box = await page.evaluate(() => {
    const el = document.querySelector('.dice-primary');
    const r = el?.getBoundingClientRect();
    const hit = r ? document.elementFromPoint(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)) : null;
    return r ? {
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
      hit: hit ? String(hit.className || hit.tagName) : null,
      intercepted: hit ? Boolean(hit.closest('.game-loading')) : false,
    } : null;
  });
  if (box) await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(3500);
  const samples = await page.evaluate(() => window.__loadingProbe.samples);
  report.samples = samples;
  report.click = { box, sinceStartMs: Date.now() - startAt };
  report.firstStateAt = samples.find((s) => s.state)?.at ?? null;
  report.firstMapReadyAt = samples.find((s) => s.mapReady)?.at ?? null;
  report.loadingGoneAt = samples.find((s) => s.loadingHidden === true || s.loadingDisplay === 'none')?.at ?? null;
  report.intercepted = samples.filter((s) => s.interceptedByLoading);
  report.hudWhileLoading = samples.filter((s) => s.loadingHidden === false).map((s) => s.hudVisibility);
  report.skipHint = samples.map((s) => s.skipHint).find((hint) => hint && hint.hidden === false) ?? null;
  report.firstIntercept = report.intercepted[0] ?? null;
  report.lastIntercept = report.intercepted[report.intercepted.length - 1] ?? null;
  await page.screenshot({ path: path.join(OUT, 'loading.png') }).catch(() => undefined);
}

async function run() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const context = await browser.newContext(VIEWPORT);
    const page = await context.newPage();
    page.on('pageerror', (e) => report.errors.push(String(e.message).slice(0, 300)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') report.console.push(msg.text().slice(0, 300));
    });
    if (MODE === 'event') {
      await openSolo(page, { waitMap: true });
      await runEventMode(page);
    } else {
      await page.goto(`${BASE}/?speed=2`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.title-menu-btn', { timeout: 30_000 });
      await runLoadingMode(page);
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  console.log('RESULT', JSON.stringify({
    mode: MODE,
    view: VIEW,
    page2VoiceBusy: report.page2?.second?.voiceBusy ?? null,
    page2Log: report.page2?.second?.log ?? null,
    pages: report.page2?.pages?.length ?? 0,
    layout: report.layout
      ? { msgwin: report.layout.msgwin, rail: report.layout.rail, sheet: report.layout.sheet, margins: report.layout.margins, titles: report.layout.titles, last: report.layout.lastReachable, hscroll: report.layout.horizontalScroll, visible: report.layout.msgwinTopVisible, noteVisible: report.layout.noteVisible }
      : null,
    firstStateAt: report.firstStateAt,
    firstMapReadyAt: report.firstMapReadyAt,
    loadingGoneAt: report.loadingGoneAt,
    interceptMs: report.firstIntercept && report.lastIntercept ? report.lastIntercept.at - report.firstIntercept.at : null,
  }));
  console.log('report', path.join(OUT, 'report.json'));
}

await run();