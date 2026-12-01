// G1（報告 173a）: PC speed=8 で選択肢を選んだあと、イベントのパネルが閉じるまでの時間と、
// 押下が受理されたか（拒否されたか）を 1 回ごとに記録する再現プローブ。
//
//   node tests/e2e/event-choice-stall-probe.mjs --view=pc --tag=before --events=60
//   node tests/e2e/event-choice-stall-probe.mjs --view=phone --tag=after  --events=15
//
// 条件: ソロ（人間 1 + CPU 1）、?speed=8、選択肢が出たら即押す。押した後は何も押さない。
// 20 秒を超えて開いていたら「 stall」として記録し、その後 1 回だけ押し直してゲームを進める。
// Artifacts: .tmp/e2e/event-choice-stall/<tag>/report.json, *.png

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
const PORT = Number(args.get('port') ?? 5292);
const BASE = `http://127.0.0.1:${PORT}`;
const VIEW = args.get('view') ?? 'pc';
const TAG = args.get('tag') ?? VIEW;
const MAX_EVENTS = Number(args.get('events') ?? 60);
const MAX_MS = Number(args.get('maxMs') ?? 12 * 60_000);
const STALL_MS = Number(args.get('stallMs') ?? 20_000);
const OUT = path.join(ROOT, '.tmp/e2e/event-choice-stall', TAG);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { view: VIEW, tag: TAG, events: [], errors: [], console: [] };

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

async function startSolo(page) {
  await page.goto(`${BASE}/?speed=8`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /ひとりで/ }).click();
  await page.locator('.setup-screen').waitFor({ timeout: 40_000 });
  const groups = page.locator('.setup-seats .seat-kind-seg');
  const count = await groups.count();
  for (let index = count - 1; index >= 2; index -= 1) {
    const none = groups.nth(index).locator('.seg-btn').filter({ hasText: 'なし' }).first();
    if ((await none.getAttribute('aria-pressed')) !== 'true') {
      await none.click();
      await sleep(60);
    }
  }
  await page.locator('.btn-gold.setup-start:visible, .setup-mobile-start:visible').first().click();
  await page.waitForFunction(() => window.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (window.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await sleep(400);
  // 押下の受理/拒否と、送ったアクションを記録する。
  await page.evaluate(() => {
    const game = window.__fableGame;
    window.__probe = { clicks: [], sends: [] };
    if (!game.__probeSend) {
      const orig = game.session.send.bind(game.session);
      game.session.send = (msg) => {
        if (msg && msg.t === 'action') window.__probe.sends.push({ at: Math.round(performance.now()), action: msg.action, seq: msg.seq });
        return orig(msg);
      };
      game.__probeSend = true;
    }
    if (!game.eventPanel.__probePick) {
      const panel = game.eventPanel;
      const orig = panel.pickChoice.bind(panel);
      panel.pickChoice = function patched(index) {
        const before = {
          at: Math.round(performance.now()),
          phase: game.state?.phase?.t ?? null,
          fxBusy: Boolean(game.fxBusy),
          actionPending: Boolean(game.actionPending),
          gen: [game.appliedGen, game.latestGen],
          seq: [game.seq, game.latestSeq],
          panelPhase: panel.state?.phase?.t ?? null,
          stageLive: Boolean(panel.choiceLive),
          pending: game.pendingEventChoice ?? null,
          enabled: Boolean(panel.choicesEnabled),
        };
        orig(index);
        window.__probe.clicks.push({ ...before, chosenAfter: Boolean(panel.chosen) });
      };
      panel.__probePick = true;
    }
  });
  return page;
}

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
    const panel = game?.eventPanel;
    return {
      at: Math.round(performance.now()),
      phase: game?.state?.phase?.t ?? null,
      open: Boolean(panel?.isOpen),
      chosen: Boolean(panel?.chosen),
      choosing: Boolean(panel?.el?.classList.contains('is-choosing')),
      fxBusy: Boolean(game?.fxBusy),
      actionPending: Boolean(game?.actionPending),
      pending: game?.pendingEventChoice ?? null,
      msg: (game?.msgWindow?.currentText ?? '').slice(0, 30),
      manual: Boolean(game?.msgWindow?.isManualWaiting),
      toast: [...document.querySelectorAll('.toast')].map((el) => (el.textContent || '').slice(0, 50)).slice(-2),
      seq: [game?.seq, game?.latestSeq],
      gen: [game?.appliedGen, game?.latestGen],
    };
  });
}

async function runEvent(page, index) {
  const rec = { index, ok: false, clickedAt: null, closedAt: null, accepted: false, tries: [] };
  const deadline = Date.now() + 40_000;
  let box = null;
  while (Date.now() < deadline) {
    const snap = await snapshot(page);
    if (!snap.open) break;
    if (snap.chosen) {
      await sleep(80);
      continue;
    }
    box = await page.evaluate(() => {
      const el = document.querySelector('.event-choice:not(:disabled)');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2));
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), hitSelf: Boolean(hit) && el.contains(hit) };
    });
    if (box) break;
    await sleep(50);
  }
  if (!box) {
    rec.error = 'no-enabled-choice';
    return rec;
  }
  rec.title = await page.evaluate(() => window.__fableGame.eventPanel?.event?.title ?? '');
  rec.early = !(await page.evaluate(() => !window.__fableGame.fxBusy));
  const clickOnce = async () => {
    const before = await snapshot(page);
    if (VIEW === 'pc') await page.mouse.click(box.x, box.y);
    else await page.touchscreen.tap(box.x, box.y);
    const clickedAt = Date.now();
    await sleep(160);
    const after = await snapshot(page);
    const click = await page.evaluate(() => window.__probe.clicks[window.__probe.clicks.length - 1] ?? null);
    return { before, after, click, clickedAt, accepted: Boolean(after.chosen), sent: await page.evaluate(() => window.__probe.sends.slice(-1)[0] ?? null) };
  };
  const first = await clickOnce();
  rec.tries.push({ phase: first.before.phase, fx: first.before.fxBusy, pending: first.before.pending, accepted: first.accepted, click: first.click, sent: first.sent, toast: first.after.toast });
  rec.clickedAt = first.clickedAt;
  rec.accepted = first.accepted;

  // 結果の文字が出た時刻（押した後に最初に変わったメッセージ）と、パネルが閉じた時刻。
  let resultAt = null;
  let lastText = first.before.msg;
  let closedAt = null;
  while (Date.now() - first.clickedAt < 60_000) {
    const snap = await snapshot(page);
    if (resultAt === null && snap.msg && snap.msg !== lastText) resultAt = Date.now();
    if (snap.msg) lastText = snap.msg;
    if (!snap.open) {
      closedAt = Date.now();
      break;
    }
    await sleep(80);
  }
  rec.closedAfterMs = closedAt ? closedAt - first.clickedAt : null;
  rec.resultAfterMs = resultAt ? resultAt - first.clickedAt : null;
  rec.stalled = !closedAt || rec.closedAfterMs > STALL_MS;
  if (!closedAt) {
    // ゲームを進めるためだけに 1 回押し直す（記録は残す）。
    const retry = await clickOnce();
    rec.retry = { accepted: retry.accepted, sent: retry.sent };
    const retryDeadline = Date.now() + 20_000;
    while (Date.now() < retryDeadline) {
      const snap = await snapshot(page);
      if (!snap.open) break;
      await sleep(100);
    }
    rec.retryClosed = !(await snapshot(page)).open;
    await page.screenshot({ path: path.join(OUT, `${index}-stall.png`) }).catch(() => undefined);
  }
  rec.ok = true;
  return rec;
}

async function run() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const context = await browser.newContext(
      VIEW === 'pc'
        ? { viewport: { width: 1280, height: 720 } }
        : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    );
    const page = await context.newPage();
    page.on('pageerror', (e) => report.errors.push(String(e.message).slice(0, 300)));
    page.on('console', (msg) => { if (msg.type() === 'error') report.console.push(msg.text().slice(0, 300)); });
    await startSolo(page);
    const started = Date.now();
    let guard = 0;
    while (report.events.length < MAX_EVENTS && Date.now() - started < MAX_MS) {
      const snap = await snapshot(page);
      if (snap.open && !snap.chosen) {
        const info = await page.evaluate(() => {
          const game = window.__fableGame;
          const panel = game.eventPanel;
          return {
            choices: document.querySelectorAll('.event-choice').length,
            mine: Boolean(panel.state && game.myPlayerIds?.().includes(panel.state.current)),
          };
        });
        if (info.choices > 0 && info.mine) {
          const rec = await runEvent(page, report.events.length);
          report.events.push(rec);
          console.log(
            `${rec.accepted ? 'OK  ' : 'REF '} #${rec.index} early=${rec.early} accepted=${rec.accepted} result=${rec.resultAfterMs}ms closed=${rec.closedAfterMs}ms ${rec.stalled ? 'STALL' : ''} ${rec.title?.slice(0, 20) ?? ''}`,
          );
          continue;
        }
      }
      if (snap.open) { await sleep(120); continue; }
      await advanceTurn(page);
      guard += 1;
      await sleep(guard % 5 === 0 ? 60 : 20);
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  const closed = report.events.filter((e) => e.closedAfterMs !== null).map((e) => e.closedAfterMs).sort((a, b) => a - b);
  const results = report.events.filter((e) => e.resultAfterMs !== null).map((e) => e.resultAfterMs).sort((a, b) => a - b);
  const median = (list) => (list.length === 0 ? null : list[Math.floor(list.length / 2)]);
  report.summary = {
    events: report.events.length,
    accepted: report.events.filter((e) => e.accepted).length,
    refused: report.events.filter((e) => !e.accepted).length,
    closedMedian: median(closed),
    closedMax: closed.length ? closed[closed.length - 1] : null,
    resultMedian: median(results),
    resultMax: results.length ? results[results.length - 1] : null,
    stalls: report.events.filter((e) => e.stalled).length,
  };
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  console.log('RESULT', JSON.stringify(report.summary), 'errors', report.errors.length);
  console.log('report', path.join(OUT, 'report.json'));
}

await run();