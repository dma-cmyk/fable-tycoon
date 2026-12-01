// ナレーション（声）が流れている最中にイベントの選択肢を押すと、イベントが完了しない ── 実ブラウザ再現プローブ。
//
//   node tests/e2e/event-voice-choice-probe.mjs --view=pc    --tag=before
//   node tests/e2e/event-voice-choice-probe.mjs --view=phone --tag=after
//
// やること:
//   1. ソロ（人間 1 + CPU 1）を開始し、人間の手番を自動で進める。
//   2. 人間の選択肢イベントが「開いた直後」（イベントの更新をまだ採用していない＝
//      game.state.phase がイベント前のフェーズのまま）に、声が鳴っているのを確認して
//      選択肢 1 を実タップする（PC は mouse、スマホは touchscreen）。
//   3. 押した後に choice アクションが送られたか、イベントが閉じてフェーズが進むまでを測る。
//      結果のタップ待ちは実プレイヤーと同じようにメッセージ窓を送って進める。
// Artifacts: .tmp/e2e/event-voice-choice/<tag>/report.json, *.png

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
const PORT = Number(args.get('port') ?? 5282);
const BASE = `http://127.0.0.1:${PORT}`;
const VIEW = args.get('view') ?? 'pc';
const TAG = args.get('tag') ?? VIEW;
const SPEED = Number(args.get('speed') ?? 2);
/** 声が鳴り始めてからタップするまでの待ち（実ユーザーの「聞きながら押す」に近づける）。 */
const CLICK_AFTER_VOICE_MS = Number(args.get('clickAfterMs') ?? 600);
/** イベント完了を待つ上限。 */
const COMPLETE_TIMEOUT_MS = Number(args.get('completeTimeoutMs') ?? 60_000);
/** 探索（イベントが来るまで遊ぶ）の上限。 */
const SEARCH_TIMEOUT_MS = Number(args.get('searchTimeoutMs') ?? 5 * 60_000);
const ATTEMPTS = Number(args.get('attempts') ?? 1);
const STOP_ON_FAIL = args.get('stopOnFail') !== '0';
const OUT = path.join(ROOT, '.tmp/e2e/event-voice-choice', TAG);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { view: VIEW, speed: SPEED, tag: TAG, attempts: [], errors: [], console: [], findings: [] };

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

async function startSoloGame(page) {
  await page.goto(`${BASE}/?speed=${SPEED}`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.removeItem('fable.ui.settings')).catch(() => undefined);
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-screen').waitFor({ timeout: 40_000 });
  // 2 人（人間 1 + CPU 1）に減らして、人間の手番・イベントを早く回す。
  const groups = page.locator('.setup-seats .seat-kind-seg');
  const count = await groups.count();
  for (let index = count - 1; index >= 2; index -= 1) {
    const none = groups.nth(index).locator('.seg-btn').filter({ hasText: 'なし' }).first();
    if ((await none.getAttribute('aria-pressed')) !== 'true') {
      await none.click();
      await sleep(80);
    }
  }
  await page.locator('.seg-btn', { hasText: /^1年$/ }).first().click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (window.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await sleep(500);
  // 最初の実ジェスチャで AudioContext を起こす（無音でも再生中の状態は進む）。
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  if (VIEW === 'pc') await page.mouse.click(Math.round(size.width / 2), Math.round(size.height - 40));
  else await page.touchscreen.tap(Math.round(size.width / 2), Math.round(size.height - 40));
  await page.waitForFunction(() => window.__audioDebug?.()?.context === 'running', null, { timeout: 20_000 }).catch(() => undefined);
  // 送ったアクションと声のタイムラインを記録する。
  await page.evaluate(() => {
    const game = window.__fableGame;
    window.__probeSent = [];
    if (!game.__probeSendWrapped) {
      const orig = game.session.send.bind(game.session);
      game.session.send = (msg) => {
        if (msg && msg.t === 'action') window.__probeSent.push({ at: Math.round(performance.now()), action: msg.action });
        return orig(msg);
      };
      game.__probeSendWrapped = true;
    }
  });
}

/** 1 手番ぶん進める。戻り値は「何か操作したか」。 */
async function advanceTurn(page) {
  return page.evaluate(() => {
    const game = window.__fableGame;
    const visible = (el) => Boolean(el) && !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
    const enabled = (el) => visible(el) && !(el instanceof HTMLButtonElement && el.disabled);
    const click = (el) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      el.click();
      return true;
    };
    const q = (s) => document.querySelector(s);
    if (game.fxBusy || game.actionPending) return 'wait';
    const handoff = q('.handoff-start');
    if (enabled(handoff)) return click(handoff) ? 'handoff' : false;
    const endBuy = q('.city-end-buy');
    if (enabled(endBuy)) return click(endBuy) ? 'end-buy' : false;
    const shopLeave = q('.shop-leave');
    if (enabled(shopLeave)) return click(shopLeave) ? 'shop-leave' : false;
    const moveOptions = q('.move-options');
    if (visible(moveOptions)) {
      const selected = q('.move-chip.is-selected');
      if (selected) {
        const primary = q('.dice-primary');
        if (enabled(primary)) return click(primary) ? 'confirm-move' : false;
      }
      const chip = [...document.querySelectorAll('.move-chip')].find((el) => enabled(el) && !el.classList.contains('is-selected'));
      if (chip) return click(chip) ? 'move-chip' : false;
    }
    const primary = q('.dice-primary');
    if (enabled(primary)) return click(primary) ? 'primary' : false;
    if (q('.modal-backdrop')) {
      const btn = [...document.querySelectorAll('.modal-panel button')].find(
        (el) => enabled(el) && /とじる|閉じる|つぎへ|次へ|OK|了解|決算を確認|確認/.test(el.textContent || ''),
      );
      if (btn) return click(btn) ? 'modal-ok' : false;
      return false;
    }
    if (game.state?.phase?.t === 'event' && game.eventPanel?.isOpen) return false;
    return false;
  });
}

async function snapshot(page) {
  return page.evaluate(() => {
    const game = window.__fableGame;
    const s = game?.state;
    const frame = game?.eventPanel;
    return {
      at: Math.round(performance.now()),
      phase: s?.phase?.t ?? null,
      round: s?.round ?? null,
      eventId: frame?.eventId ?? null,
      panelPhase: frame?.state?.phase?.t ?? null,
      panelOpen: Boolean(frame?.isOpen),
      choosing: Boolean(frame?.el?.classList.contains('is-choosing')),
      chosen: Boolean(frame?.chosen),
      stageLive: Boolean(frame?.choiceLive),
      fxBusy: Boolean(game?.fxBusy),
      actionPending: Boolean(game?.actionPending),
      pendingEventChoice: game?.pendingEventChoice ?? null,
      myTurn: Boolean(s && game.myPlayerIds?.().includes(s.current)),
      msgText: (game?.msgWindow?.currentText ?? '').slice(0, 40),
      manual: Boolean(game?.msgWindow?.isManualWaiting),
      voice: window.__audioDebug?.() ?? null,
      sent: (window.__probeSent ?? []).slice(-3),
      voiceLog: (window.__fableVoiceLog?.() ?? []).slice(-4).map((e) => ({ event: e.event, text: e.text.slice(0, 24) })),
      toast: [...document.querySelectorAll('.toast')].map((el) => (el.textContent || '').slice(0, 60)).slice(-2),
    };
  });
}

/** 人間の選択肢イベントが開いた直後（導入の演出中）に、声を聞きながら選択肢 1 を押す。 */
async function runAttempt(page, attempt) {
  const record = { attempt, ok: false, log: [] };
  const searchStarted = Date.now();
  let opened = null;
  let ticks = 0;
  while (Date.now() - searchStarted < SEARCH_TIMEOUT_MS) {
    const snap = await snapshot(page);
    // ステージが開いた瞬間。GameScreen.state はまだイベント前のフェーズのことがある。
    if (snap.panelOpen && (snap.choosing || snap.chosen)) {
      opened = snap;
      break;
    }
    if (snap.panelOpen) {
      await sleep(150);
      continue;
    }
    await advanceTurn(page);
    ticks += 1;
    if (ticks % 60 === 0) {
      console.log(
        `search attempt#${attempt} ${Math.round((Date.now() - searchStarted) / 1000)}s ` +
          `phase=${snap.phase} round=${snap.round} acting=${snap.myTurn}`,
      );
    }
    await sleep(160);
  }
  if (!opened) {
    record.error = 'no-event-stage-found';
    record.lastSnapshot = await snapshot(page);
    return record;
  }
  record.openedSnapshot = opened;
  record.eventId = opened.eventId;
  record.openedAt = opened.at;
  await page.screenshot({ path: path.join(OUT, `${attempt}-open.png`) }).catch(() => undefined);

  // 声が「鳴り始める」まで待つ（イベントが開いた後の新しい start）。
  const logStartLen = await page.evaluate(() => (window.__fableVoiceLog?.() ?? []).length);
  const voiceWaitStarted = Date.now();
  let voiceStartedAt = null;
  let voiceText = '';
  while (Date.now() - voiceWaitStarted < 20_000) {
    const info = await page.evaluate((from) => {
      const fresh = (window.__fableVoiceLog?.() ?? []).slice(from);
      const start = fresh.find((entry) => entry.event === 'start');
      return {
        start: start ? { at: Math.round(start.at), text: start.text } : null,
        panelOpen: Boolean(window.__fableGame?.eventPanel?.isOpen),
        voiceBusy: Boolean(window.__audioDebug?.()?.voiceBusy),
      };
    }, logStartLen);
    if (info.start) {
      voiceStartedAt = info.start.at;
      voiceText = info.start.text;
      break;
    }
    if (!info.panelOpen) break;
    await sleep(30);
  }
  record.voiceStarted = voiceStartedAt !== null;
  record.voiceText = voiceText;
  if (voiceStartedAt === null) record.note = 'voice did not start; pressing anyway while fx play';

  await sleep(voiceStartedAt !== null ? CLICK_AFTER_VOICE_MS : 200);
  const before = await snapshot(page);
  record.beforeClick = before;
  const box = await page.evaluate(() => {
    const el = document.querySelector('.event-choice:not(:disabled)');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2));
    return {
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
      h: Math.round(r.height),
      hitSelf: Boolean(hit) && el.contains(hit),
    };
  });
  record.choiceBox = box;
  if (!box) {
    record.error = 'no-enabled-choice-at-click-time';
    return record;
  }
  if (VIEW === 'pc') await page.mouse.click(box.x, box.y);
  else await page.touchscreen.tap(box.x, box.y);
  record.clickedAt = Date.now();
  await page.screenshot({ path: path.join(OUT, `${attempt}-clicked.png`) }).catch(() => undefined);

  const deadline = Date.now() + COMPLETE_TIMEOUT_MS;
  let last = null;
  let lastStamp = '';
  let sentAt = null;
  let sentIndex = null;
  while (Date.now() < deadline) {
    const snap = await snapshot(page);
    const choiceSent = (snap.sent ?? []).filter((entry) => entry.action?.t === 'choose');
    if (choiceSent.length > 0 && sentAt === null) {
      sentAt = Date.now();
      sentIndex = choiceSent[choiceSent.length - 1].action.index;
    }
    const stamp = `${snap.phase}|${snap.panelOpen}|${snap.choosing}|${snap.chosen}|${snap.fxBusy}|${snap.actionPending}|${snap.pendingEventChoice}|${snap.msgText}|${snap.manual}`;
    if (stamp !== lastStamp) {
      lastStamp = stamp;
      record.log.push({
        t: snap.at,
        phase: snap.phase,
        panelPhase: snap.panelPhase,
        panelOpen: snap.panelOpen,
        choosing: snap.choosing,
        chosen: snap.chosen,
        fxBusy: snap.fxBusy,
        actionPending: snap.actionPending,
        pending: snap.pendingEventChoice,
        manual: snap.manual,
        msg: snap.msgText,
        voiceBusy: snap.voice?.voiceBusy ?? null,
        sent: sentAt !== null,
      });
    }
    last = snap;
    if (!snap.panelOpen && snap.phase !== 'event') {
      record.ok = true;
      record.completedAt = Date.now();
      record.completeAfterMs = record.completedAt - record.clickedAt;
      record.sentAfterMs = sentAt !== null ? sentAt - record.clickedAt : null;
      record.sentIndex = sentIndex;
      record.after = snap;
      break;
    }
    // 実プレイヤーと同じように、結果のタップ待ちは窓を送って進める。
    if (snap.manual) {
      if (VIEW === 'pc') await page.mouse.click(640, 640);
      else await page.touchscreen.tap(195, 760);
      await sleep(120);
      continue;
    }
    await sleep(120);
  }
  if (!record.ok) {
    record.after = last;
    record.failedAfterMs = Date.now() - record.clickedAt;
    record.sentIndex = sentIndex;
    record.sentAfterMs = sentAt !== null ? sentAt - record.clickedAt : null;
    await page.screenshot({ path: path.join(OUT, `${attempt}-stuck.png`) }).catch(() => undefined);
    record.stuck = {
      phase: last?.phase,
      panelPhase: last?.panelPhase,
      panelOpen: last?.panelOpen,
      chosen: last?.chosen,
      choosing: last?.choosing,
      stageLive: last?.stageLive,
      fxBusy: last?.fxBusy,
      actionPending: last?.actionPending,
      pending: last?.pendingEventChoice,
      msgText: last?.msgText,
      voiceBusy: last?.voice?.voiceBusy,
      toast: last?.toast,
      sent: last?.sent,
    };
  }
  return record;
}

async function run() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const context = await browser.newContext(
      VIEW === 'pc'
        ? { viewport: { width: 1280, height: 720 } }
        : {
            viewport: { width: 390, height: 844 },
            deviceScaleFactor: 3,
            isMobile: true,
            hasTouch: true,
            userAgent:
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
          },
    );
    const page = await context.newPage();
    page.on('pageerror', (e) => report.errors.push(String(e.message).slice(0, 300)));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        const text = msg.text();
        if (/slow update|watchdog|exceeded|\[fx\]/i.test(text)) report.findings.push(text.slice(0, 300));
        if (msg.type() === 'error') report.console.push(text.slice(0, 300));
      }
    });
    await startSoloGame(page);
    report.audio = await page.evaluate(() => window.__audioDebug?.() ?? null);

    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const record = await runAttempt(page, attempt);
      report.attempts.push(record);
      console.log(
        `${record.ok ? 'OK  ' : 'FAIL'} attempt#${attempt} ${record.eventId ?? '(none)'} ` +
          `voiceStarted=${record.voiceStarted} sentAfter=${record.sentAfterMs}ms completeAfter=${record.completedAt ? record.completeAfterMs : record.failedAfterMs}ms ` +
          `stuck=${JSON.stringify(record.stuck ?? null)}`,
      );
      if (!record.ok && STOP_ON_FAIL) break;
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  report.counts = {
    attempts: report.attempts.length,
    ok: report.attempts.filter((a) => a.ok).length,
    failed: report.attempts.filter((a) => !a.ok).length,
  };
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  console.log('RESULT', JSON.stringify(report.counts), 'errors', report.errors.length);
  console.log('report', path.join(OUT, 'report.json'));
}

await run();