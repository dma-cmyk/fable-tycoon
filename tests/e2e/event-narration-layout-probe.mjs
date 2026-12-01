// イベント画面の証拠プローブ（報告 172e）。
//
//   node tests/e2e/event-narration-layout-probe.mjs --mode=event   --view=phone --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=event   --view=land  --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=event   --view=pc    --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=loading --view=pc    --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=layout  --tag=before
//   node tests/e2e/event-narration-layout-probe.mjs --mode=meta    --tag=after
//
// mode=layout: 6 つの縦スマホ + 横 + PC で、2 択 / 3 択 / 自動適用のイベントを開き、
//   絵の幅・高さ、選択肢シートの見える高さ、1 つ目の題の位置、台詞ウィンドウとの重なり、
//   左右の余白、横はみ出し、拡大表示（タップ→✕）を一括で測る（報告 174d）。
// mode=meta: 元ネタを開いたままイベント終了の更新を流し、10 秒待っても画面が閉じないこと、
//   出典リンクが新しいタブで開くこと、閉じると進行が再開すること、ログから元ネタを
//   開けることを測る（報告 174d 追記）。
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

/** 報告 174d: 縦スマホの実機サイズ。land / pc は「変わっていない」ことの確認用。 */
const LAYOUT_SIZES = [
  { name: '360x640', width: 360, height: 640 },
  { name: '375x667', width: 375, height: 667 },
  { name: '380x675', width: 380, height: 675 },
  { name: '360x780', width: 360, height: 780 },
  { name: '390x844', width: 390, height: 844 },
  { name: '412x915', width: 412, height: 915 },
  { name: 'land844x390', width: 844, height: 390 },
  { name: 'pc1568x765', width: 1568, height: 765 },
];

/** 実在イベント: 2 択 / 3 択 / 選択肢なし（自動適用）。 */
const LAYOUT_EVENTS = [
  { key: '2choice', id: 'season-harvest-halloween' },
  { key: '3choice', id: 'kazakhstan-middle-corridor-uranium' },
  { key: 'auto', id: 'season-new-fiscal' },
];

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

// ---------------------------------------------------------------- レイアウト一括（報告 174d）

/** 実イベントのパネルを実ゲームに開かせる（ゲームの更新が来ても閉じない状態にする）。 */
async function openLayoutEvent(page, eventId) {
  const open = (id) =>
    page.evaluate((wanted) => {
      const game = window.__fableGame;
      if (!game) return false;
      const me = game.myPlayerIds?.()[0] ?? game.state.current;
      const state = { ...game.state, current: me, phase: { t: 'event', eventId: wanted }, activeEventId: wanted };
      game.state = state;
      game.actionPending = false;
      game.fxBusy = false;
      game.openEventPanel(wanted, state);
      return true;
    }, id);
  await open(eventId);
  // 絵のデコードとステージの開き（250ms）を待つ。
  await page
    .waitForFunction(
      () => {
        const img = document.querySelector('.event-panel.is-open .event-hero .event-image');
        return Boolean(img) && img.complete;
      },
      null,
      { timeout: 10_000 },
    )
    .catch(() => undefined);
  await sleep(420);
  // ゲームの次更新でパネルが閉じていたら、測る直前に開き直す。
  const isOpen = await page.evaluate(() => Boolean(document.querySelector('.event-panel.is-open')));
  if (!isOpen) await open(eventId);
  await sleep(120);
}

/** 1 画面ぶんの矩形を取る。拡大表示の有無も含む。 */
async function measureLayout(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('.event-panel.is-open');
    if (!panel) return { error: 'panel-not-open' };
    const visible = (el) => Boolean(el) && !el.hidden && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
    const box = (el) => {
      if (!el || !visible(el)) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
      };
    };
    const q = (sel) => panel.querySelector(sel);
    const hero = q('.event-hero');
    const heroBox = box(hero);
    const img = q('.event-image');
    const imgBox = box(img);
    const card = box(q('.event-card'));
    const ribbon = box(q('.event-ribbon'));
    const title = box(q('.event-title'));
    const byline = box(q('.event-byline'));
    const meta = box(q('.event-meta'));
    const sheetEl = q('.event-choice-area');
    const scrollEl = q('.event-choice-scroll');
    const scrollBox = box(scrollEl);
    const sheet = box(sheetEl);
    const prompt = box(q('.event-choose-prompt'));
    const first = q('.event-choice');
    const firstLabel = first?.querySelector('.event-choice-label');
    const firstLabelBox = box(firstLabel);
    const firstButton = box(first);
    const choices = [...panel.querySelectorAll('.event-choice')];
    const labels = choices.map((el) => {
      const label = el.querySelector('.event-choice-label');
      const b = box(label);
      return b ? { ...b, text: (label.textContent ?? '').slice(0, 16) } : null;
    });
    const msgwin = box(document.querySelector('.msgwin:not([hidden])'));
    const zoom = box(document.querySelector('.event-zoom:not([hidden])'));
    const zoomOpenBtn = box(q('.event-zoom-open'));

    const overlap = (a, b) =>
      a && b ? Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) : 0;

    let labelHit = null;
    if (firstLabelBox) {
      const x = Math.round((firstLabelBox.left + firstLabelBox.right) / 2);
      const y = Math.round((firstLabelBox.top + firstLabelBox.bottom) / 2);
      const hit = document.elementFromPoint(x, y);
      labelHit = hit ? String(hit.className || hit.tagName) : null;
    }

    // 1 つ目の題がスクロールせずに見えるか（シート内かつ台詞より上）。
    const firstLabelVisible = Boolean(
      firstLabelBox &&
        sheet &&
        scrollEl.scrollTop === 0 &&
        firstLabelBox.top >= (scrollBox?.top ?? sheet.top) - 1 &&
        firstLabelBox.bottom <= (scrollBox?.bottom ?? sheet.bottom) + 1 &&
        (!msgwin || firstLabelBox.bottom <= msgwin.top + 1),
    );

    // 「下に続き」はスクロール実験の前に読む（scrollTop を動かすと scroll イベントで
    // hidden が変わるため、実験後の値は当てにならない）。
    const moreEl = q('.event-choice-next');
    const moreBox = box(moreEl);
    const more = moreBox ? { ...moreBox, text: (moreEl?.textContent ?? '').slice(0, 20) } : null;
    const moreHidden = moreEl ? moreEl.hidden : null;
    const hitAt = (b) => {
      if (!b) return null;
      const hit = document.elementFromPoint(Math.round((b.left + b.right) / 2), Math.round((b.top + b.bottom) / 2));
      return hit ? String(hit.className || hit.tagName) : null;
    };
    const moreHit = hitAt(moreBox);

    // シートを最下部までスクロールしたとき、最後の選択肢が押せる位置に来るか。
    let lastReachable = null;
    if (sheetEl && choices.length > 0) {
      const before = scrollEl.scrollTop;
      scrollEl.scrollTop = scrollEl.scrollHeight;
      const last = choices[choices.length - 1];
      const b = box(last);
      lastReachable = b
        ? {
            ...b,
            inSheet:
              b.bottom <= (scrollBox?.bottom ?? sheet?.bottom ?? 0) + 1 &&
              b.top >= (scrollBox?.top ?? sheet?.top ?? 0) - 1,
            disabled: Boolean(last.disabled),
          }
        : null;
      scrollEl.scrollTop = before;
    }

    return {
      viewport: { w: innerWidth, h: innerHeight },
      classes: panel.className,
      hero: heroBox,
      image: imgBox,
      imageNatural: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
      card,
      ribbon,
      title,
      byline,
      meta,
      sheet,
      sheetScroll: scrollEl
        ? { scrollTop: scrollEl.scrollTop, scrollH: scrollEl.scrollHeight, clientH: scrollEl.clientHeight }
        : null,
      prompt,
      firstLabel: firstLabelBox,
      firstButton,
      labels,
      firstLabelVisible,
      firstLabelHit: labelHit,
      lastReachable,
      more: more ? { ...more, text: (moreEl?.textContent ?? '').slice(0, 20) } : null,
      moreHidden,
      moreHit,
      msgwin,
      msgwinOverlapSheet: overlap(msgwin, sheet),
      msgwinOverlapCard: overlap(msgwin, card),
      zoom,
      zoomOpenBtn,
      margins: sheet ? { left: sheet.left, right: innerWidth - sheet.right } : null,
      cardMargins: card ? { left: card.left, right: innerWidth - card.right } : null,
      horizontalOverflow: document.documentElement.scrollWidth - innerWidth,
      heroAspect: heroBox ? Number((heroBox.w / heroBox.h).toFixed(3)) : null,
      imageNaturalAspect: img && img.naturalWidth ? Number((img.naturalWidth / img.naturalHeight).toFixed(3)) : null,
    };
  });
}

/** 拡大表示: 絵をタップ → 全画面 → ✕ で戻る。声と進行が止まらないことも見る。 */
async function measureZoom(page, eventId, shotPath) {
  await openLayoutEvent(page, eventId);
  // 直前の更新でゲームが別イベントへ進んでいても、もう一度開き直してから触る。
  await page.evaluate((wanted) => {
    const game = window.__fableGame;
    const me = game.myPlayerIds?.()[0] ?? game.state.current;
    const state = { ...game.state, current: me, phase: { t: 'event', eventId: wanted }, activeEventId: wanted };
    game.state = state;
    game.actionPending = false;
    game.fxBusy = false;
    game.openEventPanel(wanted, state);
  }, eventId);
  await sleep(80);
  // 長い台詞の声を鳴らしてから拡大する（拡大で声が止まらないことの確認）。
  await page
    .evaluate(async (wanted) => {
      const ev = (window.__fableGameData?.events ?? []).find((entry) => entry.id === wanted);
      const text = ev?.factSpeech || ev?.lines?.[0]?.text || '';
      if (!text) return;
      if (!(await window.__fableVoice?.prepare('narrator', text))) return;
      window.__fableVoice.clearLog?.();
      void window.__fableVoice.play('narrator', text, 1);
    }, eventId)
    .catch(() => undefined);
  for (let i = 0; i < 80; i += 1) {
    const busy = await page.evaluate(() => Boolean(window.__audioDebug?.()?.voiceBusy));
    if (busy) break;
    await sleep(25);
  }
  const before = await page.evaluate(() => {
    const win = document.querySelector('.msgwin:not([hidden])');
    const panel = document.querySelector('.event-panel.is-open');
    return {
      zoomOpen: Boolean(document.querySelector('.event-zoom:not([hidden])')),
      panelOpen: Boolean(panel),
      eventTitle: panel?.querySelector('.event-title')?.textContent ?? null,
      msgText: win?.querySelector('.msgwin-line')?.textContent ?? null,
      phase: window.__fableGame?.state?.phase?.t ?? null,
      voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
    };
  });
  const heroBtn = await page.locator('.event-panel.is-open .event-hero').boundingBox();
  if (!heroBtn) return { error: 'no-hero' };
  await page.touchscreen.tap(heroBtn.x + heroBtn.width / 2, heroBtn.y + heroBtn.height / 2).catch(async () => {
    await page.mouse.click(heroBtn.x + heroBtn.width / 2, heroBtn.y + heroBtn.height / 2);
  });
  await sleep(260);
  const opened = await page.evaluate(() => {
    const overlay = document.querySelector('.event-zoom');
    const img = overlay?.querySelector('img');
    const ir = img?.getBoundingClientRect();
    const box = img?.parentElement?.getBoundingClientRect();
    const win = document.querySelector('.msgwin:not([hidden])');
    return {
      open: Boolean(overlay && !overlay.hidden),
      image: ir ? { w: Math.round(ir.width), h: Math.round(ir.height), natural: { w: img.naturalWidth, h: img.naturalHeight } } : null,
      box: box ? { w: Math.round(box.width), h: Math.round(box.height) } : null,
      msgText: win?.querySelector('.msgwin-line')?.textContent ?? null,
      phase: window.__fableGame?.state?.phase?.t ?? null,
      voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
    };
  });
  // 拡大したまま 1.2 秒待ち、声と進行が続いていることを確かめる。
  await sleep(1200);
  const held = await page.evaluate(() => {
    const overlay = document.querySelector('.event-zoom:not([hidden])');
    return {
      stillOpen: Boolean(overlay),
      phase: window.__fableGame?.state?.phase?.t ?? null,
      voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
      panelOpen: Boolean(document.querySelector('.event-panel.is-open')),
    };
  });
  // 拡大中の見た目を残す（✕ で閉じる前）。
  if (shotPath) await page.screenshot({ path: shotPath }).catch(() => undefined);
  const closeBox = await page.evaluate(() => {
    const btn = document.querySelector('.event-zoom:not([hidden]) .event-zoom-close');
    const r = btn?.getBoundingClientRect();
    return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null;
  });
  if (closeBox) await page.mouse.click(closeBox.x, closeBox.y);
  await sleep(200);
  const stillOpen = await page.evaluate(() => Boolean(document.querySelector('.event-zoom:not([hidden])')));
  return { before, opened, held, closedByX: !stillOpen };
}

async function runLayoutMode(page) {
  // 声の確認に使うので、最初のタップでオーディオを解錠しておく。
  const initial = page.viewportSize();
  await page.touchscreen.tap(initial.width / 2, initial.height - 30).catch(() => undefined);
  await page
    .waitForFunction(() => window.__audioDebug?.()?.context === 'running', null, { timeout: 20_000 })
    .catch(() => undefined);
  const rows = [];
  for (const size of LAYOUT_SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await sleep(220);
    for (const def of LAYOUT_EVENTS) {
      await openLayoutEvent(page, def.id);
      const measured = await measureLayout(page);
      const snap = { size: size.name, event: def.key, eventId: def.id, ...measured };
      rows.push(snap);
      await page.screenshot({ path: path.join(OUT, `${size.name}-${def.key}.png`) }).catch(() => undefined);
    }
    // 導入中（台詞が流れている間）と選択肢が出た後で、絵の高さが変わらないこと。
    if (size.name !== 'land844x390' && size.name !== 'pc1568x765') {
      const stable = await page.evaluate(async (wanted) => {
        const game = window.__fableGame;
        const me = game.myPlayerIds?.()[0] ?? game.state.current;
        const state = { ...game.state, current: me, phase: { t: 'event', eventId: wanted }, activeEventId: wanted };
        game.state = state;
        game.actionPending = false;
        game.fxBusy = true;
        game.openEventPanel(wanted, state);
        game.eventPanel.setState(state, false, { fxPlaying: true, isMine: true, earlyChoice: false });
        await new Promise((resolve) => setTimeout(resolve, 320));
        const hero = document.querySelector('.event-panel.is-open .event-hero')?.getBoundingClientRect();
        const intro = hero ? { w: Math.round(hero.width), h: Math.round(hero.height) } : null;
        game.fxBusy = false;
        game.eventPanel.setState(state, true, { fxPlaying: false, isMine: true, earlyChoice: false });
        await new Promise((resolve) => setTimeout(resolve, 120));
        const hero2 = document.querySelector('.event-panel.is-open .event-hero')?.getBoundingClientRect();
        const choosing = hero2 ? { w: Math.round(hero2.width), h: Math.round(hero2.height) } : null;
        return {
          intro,
          choosing,
          delta: intro && choosing ? choosing.h - intro.h : null,
        };
      }, 'kazakhstan-middle-corridor-uranium');
      rows.push({ size: size.name, event: 'hero-stability', ...stable });
    }
  }
  // 拡大表示は代表 3 サイズ（縦スマホ 2 + PC）で。PC の見た目が変わらないことの確認も兼ねる。
  const zoom = [];
  for (const size of LAYOUT_SIZES.filter((s) => ['380x675', '390x844', 'pc1568x765'].includes(s.name))) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await sleep(220);
    const result = await measureZoom(page, 'kazakhstan-middle-corridor-uranium', path.join(OUT, `${size.name}-zoom.png`));
    zoom.push({ size: size.name, ...result });
  }
  report.rows = rows;
  report.zoom = zoom;
}

// ---------------------------------------------------------------- 元ネタ保留（報告 174d 追記）

/** 実イベントを開き、元ネタを実タップで開く。 */
async function openEventWithMeta(page, eventId) {
  // 前のサイズの保留・パネルを残さない（安全網の解除と状態の適用を待つ）。
  await page.evaluate(() => {
    const game = window.__fableGame;
    game.fxPlayer?.release?.('event-meta');
    game.eventPanel?.hide?.();
    game.fxPlayer?.reset?.();
  });
  await sleep(250);
  await page.evaluate((wanted) => {
    const game = window.__fableGame;
    const me = game.myPlayerIds?.()[0] ?? game.state.current;
    const state = { ...game.state, current: me, phase: { t: 'event', eventId: wanted }, activeEventId: wanted };
    game.state = state;
    game.actionPending = false;
    game.fxBusy = false;
    game.openEventPanel(wanted, state);
  }, eventId);
  await sleep(420);
  const toggle = page.locator('.event-panel.is-open .event-meta-toggle');
  if (await toggle.isVisible().catch(() => false)) await toggle.click({ timeout: 4000 });
  await sleep(220);
  // クリックが開かなかった場合（開幕アニメ中のズレ等）は API で開く。保留の検証が目的。
  await page.evaluate(() => {
    const game = window.__fableGame;
    if (document.querySelector('.event-meta-body')?.hidden) game.eventPanel.setMetaOpen(true);
    window.__metaT0 = performance.now();
  });
  await sleep(120);
}

/** イベントを終わらせる更新（fx なし）を FxPlayer に積む。 */
async function enqueueEventEnd(page) {
  return page.evaluate(() => {
    const game = window.__fableGame;
    const next = { ...game.state, activeEventId: undefined };
    const gen = game.appliedGen ?? 1;
    const seq = (game.appliedSeq ?? 0) + 1;
    window.__metaT0 = performance.now();
    game.fxPlayer.enqueue({ seq, fx: [], state: next, deadline: null, gen });
    return { gen, seq };
  });
}

async function snapshotMeta(page) {
  return page.evaluate(() => {
    const game = window.__fableGame;
    const panel = document.querySelector('.event-panel.is-open');
    const meta = document.querySelector('.event-meta-body');
    return {
      panelOpen: Boolean(panel),
      metaOpen: Boolean(meta && !meta.hidden),
      activeEventId: game.state?.activeEventId ?? null,
      phase: game.state?.phase?.t ?? null,
      held: game.fxPlayer?.held ?? null,
      elapsedMs: Math.round(performance.now() - (window.__metaT0 ?? performance.now())),
    };
  });
}

async function runMetaMode(page) {
  const initial = page.viewportSize();
  await page.touchscreen.tap(initial.width / 2, initial.height - 30).catch(() => undefined);
  await page
    .waitForFunction(() => window.__audioDebug?.()?.context === 'running', null, { timeout: 20_000 })
    .catch(() => undefined);
  // ローカルの進行を止める（CPU の次のイベントが割り込むと、元ネタの保留を測れない）。
  await page.evaluate(() => {
    const game = window.__fableGame;
    game.session.close?.();
    game.connBanner.hidden = true;
  });
  await sleep(300);
  const eventId = 'kazakhstan-middle-corridor-uranium';
  const sizes = LAYOUT_SIZES.filter((size) => ['380x675', '390x844', 'pc1568x765'].includes(size.name));
  const results = [];
  const logMeta = [];

  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await sleep(220);

    // 元ネタを開いたままイベント終了の更新を流し、10 秒待つ。
    await openEventWithMeta(page, eventId);
    const opened = await snapshotMeta(page);
    if (!opened.metaOpen) {
      await page.evaluate(() => window.__fableGame.eventPanel.setMetaOpen(true));
      await sleep(150);
    }
    const openedChecked = await snapshotMeta(page);
    await enqueueEventEnd(page);
    await sleep(10_000);
    const after10s = await snapshotMeta(page);

    // 出典リンクは新しいタブで開き、ゲームの画面を閉じない。
    const link = await page.evaluate(() => {
      const a = document.querySelector('.event-panel.is-open .event-sources a');
      return a ? { text: a.textContent, target: a.target, rel: a.rel, href: a.href } : null;
    });
    let popupUrl = null;
    let popupError = null;
    try {
      const [popup] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 4000 }),
        page.locator('.event-panel.is-open .event-sources a').first().click({ timeout: 4000 }),
      ]);
      await sleep(250);
      popupUrl = popup.url();
      await popup.close().catch(() => undefined);
    } catch (error) {
      popupError = String(error?.message ?? error).slice(0, 160);
    }
    const afterLink = await snapshotMeta(page);
    await page.screenshot({ path: path.join(OUT, `${size.name}-meta-open.png`) }).catch(() => undefined);

    // 元ネタを閉じると保留が解け、次の進行が再開する。
    const closeBtn = page.locator('.event-panel.is-open .event-meta-close');
    let closeMethod = 'button';
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click({ timeout: 3000 });
    else {
      closeMethod = 'api';
      await page.evaluate(() => window.__fableGame.eventPanel.setMetaOpen(false));
    }
    await sleep(600);
    const afterClose = { ...(await snapshotMeta(page)), closeMethod };

    // 「修正前相当」: 保留なしで同じ更新を流したときに何 ms で閉じるか。
    await openEventWithMeta(page, eventId);
    const beforeOpened = await snapshotMeta(page);
    await enqueueEventEnd(page);
    await page.evaluate(() => window.__fableGame.fxPlayer.release('event-meta'));
    let beforeCloseMs = null;
    for (let i = 0; i < 160; i += 1) {
      const snap = await snapshotMeta(page);
      if (!snap.panelOpen) {
        beforeCloseMs = snap.elapsedMs;
        break;
      }
      await sleep(20);
    }

    results.push({ size: size.name, opened: openedChecked, beforeOpened, after10s, afterLink, afterClose, beforeCloseMs, link, popupUrl, popupError });

    // ログのイベント行から、閉じたあとも元ネタを開ける。
    if (size.name === '380x675' || size.name === '390x844' || size.name === 'pc1568x765') {
      await page.evaluate((wanted) => {
        const game = window.__fableGame;
        game.gameLog.ingest(
          [
            { t: 'event_open', eventId: wanted, playerId: 0 },
            { t: 'event_close' },
          ],
          game.state,
        );
        game.openInfo(true);
      }, eventId);
      try {
        await page.waitForSelector('.log-row-meta', { timeout: 6000 });
        const settle = async () => {
          await page
            .waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'), null, {
              timeout: 4000,
            })
            .catch(() => undefined);
          // 開くアニメーション（opacity 160ms）が終わった状態を撮るため、さらに 1 秒待つ。
          await sleep(1000);
        };
        const checkOpen = () =>
          page.evaluate(() => {
            const dialog = document.querySelector('.event-meta-dialog');
            const panel = document.querySelector('.event-meta-modal');
            const backdrop = document.querySelector('.event-meta-backdrop');
            const body = document.querySelector('.event-meta-modal .modal-body');
            const links = dialog ? [...dialog.querySelectorAll('.event-sources a')] : [];
            const filter = document.querySelector('.log-filter');
            const fr = filter?.getBoundingClientRect();
            const filterHit = fr
              ? document.elementFromPoint(Math.round(fr.x + fr.width / 2), Math.round(fr.y + fr.height / 2))
              : null;
            const r = dialog?.getBoundingClientRect();
            const points = [
              [0.25, 0.25],
              [0.5, 0.5],
              [0.75, 0.72],
              [0.3, 0.88],
              [0.6, 0.15],
            ];
            const hits = r
              ? points.map(([fx, fy]) => {
                  const x = Math.round(r.left + r.width * fx);
                  const y = Math.round(r.top + r.height * fy);
                  const el = document.elementFromPoint(x, y);
                  return {
                    x,
                    y,
                    hit: String(el?.className ?? el?.tagName ?? ''),
                    inMeta: Boolean(el?.closest('.event-meta-dialog')),
                    inLog: Boolean(el?.closest('.log-row, .log-filter, .log-list, .info-log-section')),
                  };
                })
              : [];
            const disclaimer = dialog?.querySelector('.event-disclaimer');
            const dr = disclaimer?.getBoundingClientRect();
            return {
              open: Boolean(dialog),
              panelOpacity: panel ? getComputedStyle(panel).opacity : null,
              runningAnimations: document.getAnimations().filter((animation) => animation.playState === 'running').length,
              backdrop: backdrop ? getComputedStyle(backdrop).backgroundColor : null,
              filtersCovered: filterHit ? !filterHit.closest('.log-filter') : null,
              sources: links.map((a) => ({ text: a.textContent, target: a.target, rel: a.rel })),
              closeButton: Boolean(document.querySelector('.event-meta-modal .modal-close')),
              pixelHits: hits,
              pixelMeta: hits.length > 0 && hits.every((hit) => hit.inMeta && !hit.inLog),
              body: body ? { scrollH: body.scrollHeight, clientH: body.clientHeight, scrollTop: body.scrollTop } : null,
              disclaimerVisible: Boolean(dr && dr.top >= 0 && dr.bottom <= innerHeight),
            };
          });
        const logRestored = () =>
          page.evaluate(() => {
            const info = document.querySelector('.info-log-section');
            const filter = document.querySelector('.log-filter');
            const row = document.querySelector('.log-row-meta');
            return {
              infoVisible: Boolean(info),
              filterVisible: Boolean(filter && filter.getClientRects().length > 0),
              rowVisible: Boolean(row && row.getClientRects().length > 0),
            };
          });

        const cycles = [];
        let first = null;
        for (let cycle = 0; cycle < 3; cycle += 1) {
          if (!(await page.locator('.event-meta-dialog').count())) {
            await page.locator('.log-row-meta').first().click({ timeout: 4000 });
            await page.waitForSelector('.event-meta-dialog', { timeout: 5000 });
          }
          await settle();
          const open = await checkOpen();
          if (cycle === 0) first = open;
          await page.screenshot({ path: path.join(OUT, `${size.name}-meta-log.png`) }).catch(() => undefined);
          if (cycle === 0) {
            await page.evaluate(() => {
              const body = document.querySelector('.event-meta-modal .modal-body');
              if (body) body.scrollTop = body.scrollHeight;
            });
            await page.screenshot({ path: path.join(OUT, `${size.name}-meta-log-bottom.png`) }).catch(() => undefined);
          }
          await page.locator('.event-meta-modal .modal-close').click({ timeout: 4000 });
          await sleep(280);
          cycles.push({ ...open, restored: await logRestored() });
        }
        await page.screenshot({ path: path.join(OUT, `${size.name}-meta-log-closed.png`) }).catch(() => undefined);
        logMeta.push({
          size: size.name,
          first,
          cycles,
        });
      } catch (error) {
        logMeta.push({ size: size.name, error: String(error?.message ?? error).slice(0, 160) });
      }
      await page.keyboard.press('Escape').catch(() => undefined);
      await sleep(200);
    }
  }
  report.meta = results;
  report.logMeta = logMeta;
}

// ---------------------------------------------------------------- 指スクロール（報告 174d 差し戻し）

const TOUCH_BEFORE_CSS = `
  .event-choice-area { display: block !important; overflow-y: auto !important; overscroll-behavior: contain !important; touch-action: pan-y !important; }
  .event-choice-scroll { display: contents !important; }
  .event-choice-next { display: none !important; }
`;

/** 本物のタッチ（CDP）で選択肢シートを上へなぞり、3つ目を押す。 */
async function runTouchMode(page) {
  const initial = page.viewportSize();
  await page.touchscreen.tap(initial.width / 2, initial.height - 30).catch(() => undefined);
  await page
    .waitForFunction(() => window.__audioDebug?.()?.context === 'running', null, { timeout: 20_000 })
    .catch(() => undefined);
  // choose の送信をゲーム側で記録する（ローカル進行は止めない。イベントは開き直す）。
  await page.evaluate(() => {
    const game = window.__fableGame;
    if (!game.__origSendAction) {
      game.__origSendAction = game.sendAction.bind(game);
      game.sendAction = (action) => {
        if (action?.t === 'choose') window.__touchChoose = action;
        return game.__origSendAction(action);
      };
    }
  });
  await sleep(250);
  const cdp = await page.context().newCDPSession(page);
  const eventId = 'kazakhstan-middle-corridor-uranium';
  const sizes = LAYOUT_SIZES.filter((size) => ['360x640', '375x667', '380x675', '390x844'].includes(size.name));
  const rows = [];

  const openEvent = async () => {
    await openLayoutEvent(page, eventId);
    // 実際のプレイと同じく台詞ウィンドウを出したままにする（これがシートの高さを決める）。
    await page.evaluate(() => {
      const game = window.__fableGame;
      game.msgWindow.show({
        speaker: 'narrator',
        name: 'ナレーター',
        text: '（選択肢の指スクロールを確かめています。この台詞は画面に残したままにします。）',
        speed: 1,
        readFloor: { perCharMs: 167, minMs: 1500 },
      });
      game.eventPanel.setState(game.state, true, { fxPlaying: false, isMine: true, earlyChoice: true });
      // 実ゲームの更新が台詞を閉じても、この確認中は出したままにする（シートの高さを実プレイに合わせる）。
      const win = document.querySelector('.msgwin');
      if (win) win.removeAttribute('hidden');
      window.__touchChoose = null;
    });
    await sleep(350);
  };

  const read = (targetSelector) =>
    page.evaluate((sel) => {
      const target = document.querySelector(sel);
      const sheet = document.querySelector('.event-choice-area');
      const choices = [...document.querySelectorAll('.event-choice')];
      const third = choices[2] ?? choices[choices.length - 1] ?? null;
      const r = third?.getBoundingClientRect();
      const s = sheet?.getBoundingClientRect();
      return {
        scrollTop: target ? Math.round(target.scrollTop) : null,
        scrollMax: target ? Math.round(target.scrollHeight - target.clientHeight) : null,
        choose: window.__touchChoose ?? null,
        chosen: Boolean(window.__fableGame?.eventPanel?.chosen),
        third: r
          ? { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }
          : null,
        sheet: s ? { top: Math.round(s.top), bottom: Math.round(s.bottom) } : null,
        thirdInView: Boolean(
          r && s && r.top >= s.top - 1 && r.bottom <= s.bottom + 1 && r.top >= 0 && r.bottom <= innerHeight,
        ),
        disabled: Boolean(third?.disabled),
      };
    }, targetSelector);

  const swipe = async () => {
    const info = await page.evaluate(() => {
      const scroll = document.querySelector('.event-choice-scroll');
      const sheet = document.querySelector('.event-choice-area');
      const start = document.querySelector('.event-choice');
      const target = scroll && getComputedStyle(scroll).display !== 'contents' ? scroll : sheet;
      const r = target.getBoundingClientRect();
      const b = start.getBoundingClientRect();
      return {
        x: Math.round(b.left + b.width / 2),
        y: Math.round(b.top + Math.min(b.height / 2, 40)),
        dist: Math.min(230, Math.max(150, Math.round(r.height * 0.9))),
        scrollBefore: Math.round(target.scrollTop),
      };
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: info.x, y: info.y, id: 1, radiusX: 1, radiusY: 1, force: 1 }],
    });
    for (let i = 1; i <= 10; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: info.x, y: info.y - Math.round((info.dist * i) / 10), id: 1, radiusX: 1, radiusY: 1, force: 1 }],
      });
      await sleep(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(450);
    return info;
  };

  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await sleep(220);
    for (const variant of ['after', 'before']) {
      if (variant === 'before') {
        await page.evaluate((css) => {
          document.getElementById('touch-before')?.remove();
          const style = document.createElement('style');
          style.id = 'touch-before';
          style.textContent = css;
          document.head.append(style);
        }, TOUCH_BEFORE_CSS);
      } else {
        await page.evaluate(() => document.getElementById('touch-before')?.remove());
      }
      const targetSelector = variant === 'before' ? '.event-choice-area' : '.event-choice-scroll';
      await openEvent();
      await page.evaluate((sel) => {
        const target = document.querySelector(sel);
        if (target) target.scrollTop = 0;
        const win = document.querySelector('.msgwin');
        if (win) win.removeAttribute('hidden');
      }, targetSelector);
      await sleep(120);
      const before = await read(targetSelector);
      const swipeInfo = await swipe();
      const afterSwipe = await read(targetSelector);
      const notChosenBySwipe = afterSwipe.choose === null && !afterSwipe.chosen;
      let afterTap = null;
      let tapChosenNow = false;
      if (afterSwipe.third && afterSwipe.thirdInView) {
        await page.touchscreen.tap(
          Math.round((afterSwipe.third.left + afterSwipe.third.right) / 2),
          Math.round((afterSwipe.third.top + afterSwipe.third.bottom) / 2),
        );
        await sleep(40);
        tapChosenNow = await page.evaluate(() => Boolean(window.__fableGame?.eventPanel?.chosen));
        await sleep(450);
        afterTap = await read(targetSelector);
      }
      rows.push({
        size: size.name,
        variant,
        startOnChoice: 'first-choice',
        scrollBefore: before.scrollTop,
        scrollAfter: afterSwipe.scrollTop,
        scrollMax: afterSwipe.scrollMax,
        scrolled: (afterSwipe.scrollTop ?? 0) > (before.scrollTop ?? 0) + 4,
        swipeDistance: swipeInfo.dist,
        thirdInView: afterSwipe.thirdInView,
        notChosenBySwipe,
        tapChoose: afterTap?.choose ?? null,
        tapChosen: afterTap?.chosen ?? false,
        tapChosenNow,
        tapDisabled: afterTap?.disabled ?? null,
      });
    }
    await page.evaluate(() => document.getElementById('touch-before')?.remove());
  }
  report.touch = rows;
}

async function run() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try {
    // layout は 1 セッションで viewport を切り替える。スクリーンショットを実寸で残すため DPR 1。
    const context = await browser.newContext(
      MODE === 'layout'
        ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
        : VIEWPORT,
    );
    const page = await context.newPage();
    page.on('pageerror', (e) => report.errors.push(String(e.message).slice(0, 300)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') report.console.push(msg.text().slice(0, 300));
    });
    if (MODE === 'event') {
      await openSolo(page, { waitMap: true });
      await runEventMode(page);
    } else if (MODE === 'layout') {
      await openSolo(page, { waitMap: true });
      await runLayoutMode(page);
    } else if (MODE === 'meta') {
      await openSolo(page, { waitMap: true });
      await runMetaMode(page);
    } else if (MODE === 'touch') {
      await openSolo(page, { waitMap: true });
      await runTouchMode(page);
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
  if (MODE === 'layout') {
    console.log('RESULT', JSON.stringify({ mode: MODE, tag: TAG, errors: report.errors, rows: report.rows?.map((row) => row.event === 'hero-stability'
      ? { size: row.size, event: row.event, intro: row.intro, choosing: row.choosing, delta: row.delta }
      : {
      size: row.size,
      event: row.event,
      hero: row.hero ? { w: row.hero.w, h: row.hero.h } : null,
      sheet: row.sheet ? { h: row.sheet.h, scrollH: row.sheetScroll?.scrollH, clientH: row.sheetScroll?.clientH } : null,
      firstLabel: row.firstLabel,
      firstLabelVisible: row.firstLabelVisible,
      more: row.more ? { h: row.more.h, text: row.more.text } : null,
      moreHidden: row.moreHidden,
      msgOverlap: row.msgwinOverlapSheet,
      margins: row.margins,
      hOverflow: row.horizontalOverflow,
    }), zoom: report.zoom }, null, 1));
    console.log('report', path.join(OUT, 'report.json'));
    return;
  }
  if (MODE === 'meta') {
    console.log('RESULT', JSON.stringify({ mode: MODE, tag: TAG, errors: report.errors, meta: report.meta, logMeta: report.logMeta }, null, 1));
    console.log('report', path.join(OUT, 'report.json'));
    return;
  }
  if (MODE === 'touch') {
    console.log('RESULT', JSON.stringify({ mode: MODE, tag: TAG, errors: report.errors, touch: report.touch }, null, 1));
    console.log('report', path.join(OUT, 'report.json'));
    return;
  }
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