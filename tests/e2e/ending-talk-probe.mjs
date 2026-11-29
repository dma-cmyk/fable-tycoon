// Report 136 probe: the ending conversation (決算パーティー) on a forced 4-player game over.
//
//   npm run build:qa
//   flock -w 3600 /tmp/fable-browser.lock node tests/e2e/ending-talk-probe.mjs
//
// The probe drives `__fableGame`/`__fableEnding`, which only exist in a QA build
// (`npm run build:qa`); the Pages build strips them.
//
// What it does:
//  1. starts a local 4-player game (1 human + 3 CPU, unlimited years) with the ending characters
//     alice + white_rabbit among the seats (a real pair from endingTalk.json),
//  2. plays a few months through the real UI/actions so the board has owners and assetHistory,
//  3. snapshots localStorage (the local autosave), then for each viewport (PC / phone portrait /
//     phone landscape) restores that snapshot, resumes, and forces `end_game` now,
//  4. drives the conversation with taps (auto-advance off) and captures the open, a rank line,
//     the award card, pair banter, the winner intro, winner, farewell, the coronation and the
//     result board,
//  5. checks the subtitle (`msgwin`) never intersects the skip button / viewport,
//  6. checks the winner is not identified before the `winner` line (報告145 M1): no coronation,
//     crown or 「あなたの勝ち！」, the winner's rank row stays 「？？？」 and their cast badge
//     stays 「？」, and no hero shows rank 1. The coronation must appear only after the winner
//     line; a skipped talk must go straight to the result board with no coronation at all,
//  7. checks the result board's title / rematch buttons still navigate,
//  8. fails on any page error or error-level console message.
//
// Screenshots land in .tmp/e2e/ending-talk/<label>-<viewport>-<frame>.png plus report.json.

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
const PORT = Number(args.get('port') ?? 5186);
const BASE = args.get('url') ?? `http://127.0.0.1:${PORT}/`;
const LABEL = args.get('label') ?? 'run';
const OUT = path.join(ROOT, '.tmp/e2e/ending-talk');
const PLAY_MS = Number(args.get('play') ?? 25_000);
const TARGET_ROUNDS = Number(args.get('rounds') ?? 8);
const VIEWPORTS = {
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  land: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const VIEW_NAMES = (args.get('viewports') ?? 'pc,phone,land').split(',').filter(Boolean);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errors = [];
const frames = [];
const checks = [];
/** One real 4-player script from the probe's final state (written to report-script.json). */
let generatedScript = null;

function fail(message) {
  errors.push(message);
  console.error(`FAIL ${message}`);
}

async function waitFor(page, fn, label, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(100);
  }
  throw new Error(`timeout: ${label}`);
}

async function startPreview() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`preview exited: ${log.slice(-500)}`);
    try {
      if ((await fetch(BASE, { signal: AbortSignal.timeout(800) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  child.kill('SIGTERM');
  throw new Error(`preview did not start: ${log.slice(-500)}`);
}

/** Installs page-level error capture. */
function watchErrors(page, label) {
  page.on('pageerror', (error) => fail(`${label}: pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    // Expected in a headless, muted run: autoplay/audio context messages are not game failures.
    if (/AudioContext|autoplay|play\(\) failed/i.test(text)) return;
    fail(`${label}: console error: ${text}`);
  });
}

/** A local 4p game (1 human + 3 CPU), unlimited years, with a real ending pair on the seats. */
async function setupSeedGame(page) {
  await page.goto(`${BASE}?speed=8&debug=1`, { waitUntil: 'domcontentloaded' });
  // Tap-to-advance for the ending: the probe takes the screenshots one line at a time.
  await page.evaluate(() => {
    const key = 'fable.ui.settings';
    const current = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...current, autoAdvance: false, fxSpeed: 8 }));
  });
  // uiSettings() caches on first read; reload so the seed game also runs with the probe settings.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => page.locator('.setup-screen').first().isVisible(), 'setup');
  await page.locator('.seg-btn').filter({ hasText: /^無制限$/ }).first().click();

  // Seat 2 → alice, seat 3 → white_rabbit: a pair in endingTalk.json (alice + white_rabbit).
  for (const [seatIndex, characterId] of [[1, 'alice'], [2, 'white_rabbit']]) {
    const card = page.locator('.seat-card').nth(seatIndex);
    await card.locator('.seat-char').click();
    await waitFor(page, () => page.locator('.char-card').first().isVisible(), `char picker ${seatIndex}`);
    await page.locator(`.char-card[data-character="${characterId}"]`).click();
    await page.locator('.char-confirm:not([disabled])').click();
    await sleep(120);
  }

  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => page.locator('.game-screen').first().isVisible(), 'game', 60_000);
  await page.waitForFunction(() => globalThis.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (globalThis.__fableGame?.state?.players?.length ?? 0) === 4, null, { timeout: 20_000 });

  // Play a few months of the real game so landlord / rocket / crash have data. Actions use the
  // same private seam existing probes use; the UI is skipped forward after each beat.
  const report = await page.evaluate(
    async ({ playMs, targetRounds }) => {
      const g = globalThis.__fableGame;
      const started = performance.now();
      const counts = { actions: 0, skips: 0, rounds: 0, owners: 0 };
      const click = (selector) => {
        const el = document.querySelector(selector);
        if (el && !el.disabled) {
          el.click();
          return true;
        }
        return false;
      };
      const act = () => {
        const s = g.state;
        if (!s || s.phase.t === 'game_over') return 'done';
        const player = s.players[s.current];
        if (!player || player.isCpu) return 'wait';
        switch (s.phase.t) {
          case 'turn_start':
            if (click('.game-screen .dice-primary')) return 'roll';
            g.sendAction({ t: 'roll' });
            return 'roll-api';
          case 'choose_dest': {
            const chips = [...document.querySelectorAll('.game-screen .move-options .move-chip')];
            const pick = chips.find((chip) => chip.dataset.kind === 'city') ?? chips[0];
            if (!pick) return 'wait';
            pick.click();
            const moveBtn = document.querySelector('.game-screen .dice-primary');
            if (moveBtn && !moveBtn.disabled) {
              moveBtn.click();
              return 'move';
            }
            g.sendAction({ t: 'move', nodeId: pick.dataset.nodeId });
            return 'move-api';
          }
          case 'buy':
            if (click('.city-buy-all')) return 'buy-all';
            if (click('.city-end-buy')) return 'end-buy';
            return 'wait';
          case 'shop':
            g.sendAction({ t: 'end_shop' });
            return 'shop';
          case 'event':
            g.sendAction({ t: 'choose', index: 0 });
            return 'event';
          case 'card_target':
            g.sendAction(s.phase.options?.[0] ? { t: 'card_target', target: s.phase.options[0] } : { t: 'cancel' });
            return 'card-target';
          case 'skill_target':
            g.sendAction(s.phase.options?.[0] ? { t: 'skill_target', target: s.phase.options[0] } : { t: 'cancel' });
            return 'skill-target';
          case 'discard':
            g.sendAction(player.cards?.[0] ? { t: 'discard', cardId: player.cards[0] } : { t: 'end_buy' });
            return 'discard';
          case 'sell': {
            const owned = Object.keys(s.owner ?? {}).find((id) => s.owner[id] === s.current);
            g.sendAction(owned ? { t: 'sell', propertyId: owned } : { t: 'end_buy' });
            return 'sell';
          }
          case 'year_end':
            g.sendAction({ t: 'ack' });
            return 'ack';
          default:
            return 'wait';
        }
      };
      while (performance.now() - started < playMs) {
        const s = g.state;
        if (!s) { await new Promise((r) => setTimeout(r, 80)); continue; }
        counts.rounds = s.round;
        if (s.phase.t === 'game_over' || s.round >= targetRounds) break;
        if (g.fxBusy || g.fxPlayer?.busy) {
          g.fxPlayer?.skip();
          counts.skips += 1;
          await new Promise((r) => setTimeout(r, 30));
          continue;
        }
        if (g.actionPending) { await new Promise((r) => setTimeout(r, 40)); continue; }
        const result = act();
        if (result !== 'wait' && result !== 'done') counts.actions += 1;
        await new Promise((r) => setTimeout(r, 45));
      }
      counts.owners = Object.keys(g.state?.owner ?? {}).length;
      counts.rounds = g.state?.round ?? 0;
      return counts;
    },
    { playMs: PLAY_MS, targetRounds: TARGET_ROUNDS },
  );
  console.log('seed game:', report);
  return report;
}

/** Reads every localStorage key (the local autosave lives here). */
async function snapshotStorage(page) {
  return page.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key) out[key] = localStorage.getItem(key) ?? '';
    }
    return out;
  });
}

/** Resumes the snapshotted game and forces a game over. */
async function openForcedGameOver(page, storage, label) {
  // localStorage is origin-scoped: write it after a first navigation (not from about:blank), then
  // reload so the app boots with the resumed save already in place.
  await page.goto(`${BASE}?debug=1`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((entries) => {
    localStorage.clear();
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, storage);
  await page.goto(`${BASE}?speed=1&debug=1`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), `${label} title`, 30_000);
  const resume = page.locator('.title-small-btn').filter({ hasText: /つづきから|続きから/ }).first();
  if ((await resume.count()) === 0) {
    // Fall back to the save manager if the title's quick-resume was not offered.
    await page.locator('.title-small-btn').filter({ hasText: 'セーブデータ' }).first().click();
    await waitFor(page, () => page.locator('.modal-panel').first().isVisible(), `${label} save slots`, 15_000);
    await page.locator('.modal-panel button').filter({ hasText: '読み込む' }).first().click();
  } else {
    await resume.click();
  }
  await waitFor(page, () => page.locator('.game-screen').first().isVisible(), `${label} resumed game`, 60_000);
  await page.waitForFunction(() => globalThis.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => Boolean(globalThis.__fableGame?.state), null, { timeout: 30_000 });
  // 報告145 M1 witness, installed BEFORE `end_game` so a pre-talk coronation is caught: the
  // coronation may only appear after the ending conversation's `winner` line. The cue lives
  // 1.1 s, so its contents are captured from the DOM the moment the veil is inserted.
  await page.evaluate(() => {
    const witness = { winnerLineSeen: false, coronationSeen: false, winnerLineBeforeCoronation: false, coronation: null };
    const capture = () => {
      const kind = document.querySelector('.ending-talk')?.dataset.kind ?? null;
      if (kind === 'winner') witness.winnerLineSeen = true;
      const veil = document.querySelector('.fx-coronation');
      if (!veil) return;
      if (!witness.coronationSeen) {
        witness.coronationSeen = true;
        witness.winnerLineBeforeCoronation = witness.winnerLineSeen;
      }
      if (!witness.coronation) {
        witness.coronation = {
          name: veil.querySelector('.fx-coronation-name')?.textContent ?? '',
          crown: veil.querySelector('.fx-coronation-crown')?.textContent ?? '',
          win: veil.querySelector('.fx-coronation-win')?.textContent ?? null,
          portrait: veil.querySelector('.fx-coronation-portrait')?.getAttribute('src') ?? null,
          kicker: veil.querySelector('.fx-coronation-kicker')?.textContent ?? '',
        };
      }
    };
    new MutationObserver(capture).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-kind'],
    });
    capture();
    globalThis.__endingProbeWitness = witness;
  });
  // A resumed save can land mid-beat. Clear the presentation lock first, then send `end_game`
  // exactly once: never skip the resulting game_over fx, because that batch owns the neutral
  // curtain, the ending conversation and the post-talk coronation. If the UI guard refuses, the
  // direct session action is the fallback.
  let sent = false;
  for (let attempt = 0; attempt < 40 && !sent; attempt += 1) {
    const result = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      if (!g?.state) return 'wait';
      if (g.state.phase?.t === 'game_over') return 'already';
      if (g.fxBusy) {
        g.fxPlayer?.skip?.();
        return 'skip';
      }
      g.actionPending = false;
      g.sendAction({ t: 'end_game', mode: 'now' });
      return 'sent';
    }).catch(() => 'wait');
    if (result === 'already' || result === 'sent') sent = true;
    else await sleep(250);
  }
  const appearedEarly = await waitFor(
    page,
    () => page.locator('.ending-talk').first().isVisible(),
    `${label} ending talk (early)`,
    8_000,
  ).then(() => true).catch(() => false);
  if (!appearedEarly) {
    // The UI path was refused (e.g. a stale generation): send once more through the session,
    // but only when no cutscene is already playing, so the game_over fx batch is not doubled.
    const idle = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      return Boolean(g?.state && g.state.phase?.t !== 'game_over' && !g.fxBusy);
    });
    if (idle) {
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.actionPending = false;
        g.session?.send?.({ t: 'action', seq: g.seq, action: { t: 'end_game', mode: 'now' } });
      });
    }
  }
  await waitFor(page, () => page.locator('.ending-talk').first().isVisible(), `${label} ending talk`, 45_000);
}

/** Rects and overlap check for the current subtitle. */
async function layoutEvidence(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const overlap = (a, b) => (a && b ? !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top) : false);
    const win = rect('.ending-talk .msgwin');
    const skip = rect('.ending-talk-skip');
    const masthead = rect('.ending-talk-masthead');
    const award = rect('.ending-talk-award');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const centerHit = win
      ? document.elementFromPoint(Math.min(vw - 1, Math.max(0, win.left + win.width / 2)), Math.min(vh - 1, Math.max(0, win.top + win.height / 2)))
      : null;
    const hero = document.querySelector('.ending-talk-hero:not([hidden])');
    const heroImg = hero?.querySelector('.ending-talk-hero-img');
    const coronation = document.querySelector('.fx-coronation');
    const rankRows = [...document.querySelectorAll('.ending-talk-vignette-rankrow')];
    const castRanks = {};
    for (const cell of document.querySelectorAll('.ending-talk-cell')) {
      const seat = cell.dataset.seat;
      if (seat == null) continue;
      castRanks[seat] = {
        rank: cell.querySelector('.ending-talk-rank')?.textContent ?? '',
        marked: cell.hasAttribute('data-rank'),
      };
    }
    return {
      viewport: { width: vw, height: vh },
      kind: document.querySelector('.ending-talk')?.dataset.kind ?? null,
      awardId: document.querySelector('.ending-talk')?.dataset.award ?? null,
      win,
      skip,
      masthead,
      award,
      winInsideViewport: win ? win.left >= -0.5 && win.top >= -0.5 && win.right <= vw + 0.5 && win.bottom <= vh + 0.5 : false,
      winOverlapsSkip: overlap(win, skip),
      winOverlapsMasthead: overlap(win, masthead),
      winOverlapsAward: overlap(win, award),
      centerHitsMsgwin: Boolean(centerHit?.closest?.('.msgwin')),
      subtitle: document.querySelector('.ending-talk .msgwin-text')?.textContent ?? '',
      speaker: document.querySelector('.ending-talk .msgwin-name')?.textContent ?? '',
      heroVisible: Boolean(hero),
      heroNamed: hero?.querySelector('.ending-talk-hero-name')?.textContent ?? '',
      heroRank: hero?.querySelector('.ending-talk-hero-rank')?.textContent ?? '',
      heroImageReady: Boolean(heroImg && heroImg.tagName === 'IMG' && !heroImg.hidden && heroImg.naturalWidth > 0),
      rankRowNames: rankRows.map((row) => row.querySelector('.ending-talk-vignette-rankname')?.textContent ?? ''),
      rankRowFaces: rankRows.map((row) => Boolean(row.querySelector('.ending-talk-vignette-rankface img'))),
      castRanks,
      coronationVisible: Boolean(coronation),
      coronationName: coronation?.querySelector('.fx-coronation-name')?.textContent ?? null,
      coronationPortrait: coronation?.querySelector('.fx-coronation-portrait')?.getAttribute('src') ?? null,
      coronationCrown: coronation?.querySelector('.fx-coronation-crown')?.textContent ?? null,
      coronationWin: coronation?.querySelector('.fx-coronation-win')?.textContent ?? null,
      vignetteVisible: Boolean(document.querySelector('.ending-talk-vignette:not([hidden])')),
      vignetteHeadline: document.querySelector('.ending-talk-vignette-headline')?.textContent ?? '',
      vignetteDateline: document.querySelector('.ending-talk-vignette-dateline')?.textContent ?? '',
      vignetteRankRows: document.querySelectorAll('.ending-talk-vignette-rankrow').length,
      vignetteAwardsVisible: Boolean(document.querySelector('.ending-talk-vignette-awards:not([hidden])')),
      vignetteSideTitle: document.querySelector('.ending-talk-vignette-awards .ending-talk-vignette-section')?.textContent ?? '',
      awardRecipientVisible: Boolean(document.querySelector('.ending-talk-award-recipient:not([hidden])')),
      awardRecipientName: document.querySelector('.ending-talk-award-name')?.textContent ?? '',
      particleCount: document.querySelectorAll('.ending-talk > .fx-particle').length,
    };
  });
}

/** Advances one line (tap on the message window / stage). */
async function advance(page) {
  await page.locator('.ending-talk .msgwin').first().click({ position: { x: 12, y: 12 }, force: true }).catch(() => {});
  await sleep(70);
}

/** Tap until the stage reaches `kind`, then let the reveal settle and capture. */
async function reachAndShot(page, view, kind, frame, timeout = 25_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const current = await page.evaluate(() => document.querySelector('.ending-talk')?.dataset.kind ?? null);
    if (current === kind) {
      await sleep(850);
      const evidence = await layoutEvidence(page);
      const file = path.join(OUT, `${LABEL}-${view}-${frame}.png`);
      await page.screenshot({ path: file, fullPage: false });
      frames.push({ view, frame, file: path.relative(ROOT, file), ...evidence });
      if (!evidence.winInsideViewport) fail(`${view}/${frame}: subtitle outside viewport`);
      if (evidence.winOverlapsSkip) fail(`${view}/${frame}: subtitle overlaps the skip button`);
      if (evidence.winOverlapsMasthead) fail(`${view}/${frame}: subtitle overlaps the masthead`);
      if (evidence.winOverlapsAward) fail(`${view}/${frame}: subtitle overlaps the award card`);
      if (!evidence.centerHitsMsgwin) fail(`${view}/${frame}: subtitle is covered by another layer`);
      return evidence;
    }
    if (current === null) {
      // The talk may already have finished; fall through to the result board.
      break;
    }
    await advance(page);
  }
  fail(`${view}/${frame}: never reached kind "${kind}"`);
  return null;
}

async function runViewport(browser, storage, view, name, mode) {
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.deviceScaleFactor, isMobile: view.isMobile, hasTouch: view.hasTouch });
  const page = await context.newPage();
  watchErrors(page, name);
  const result = { view: name, mode, frames: [], checks: [] };
  try {
    await openForcedGameOver(page, storage, name);
    // 報告145 M1: the pre-talk curtain must be neutral (no names/ranks). The winner's identity
    // is needed to prove the talk never marks them as rank 1 before its winner line.
    const opening = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      const lines = globalThis.__fableEnding?.build(g.state) ?? [];
      const winner = lines.find((line) => line.kind === 'winner');
      const speaker = winner && typeof winner.speaker === 'object' ? winner.speaker : null;
      return {
        banner: document.querySelector('.game-banner')?.textContent?.trim() ?? null,
        winnerSeat: speaker ? speaker.seat : null,
        localSeats: g.myPlayerIds?.() ?? [],
      };
    });
    result.checks.push({ check: 'neutralPrelude', ok: opening.banner === '📜 決算発表', banner: opening.banner });
    if (opening.banner !== '📜 決算発表') {
      fail(`${name}: game_over opened with "${opening.banner}" instead of the neutral 決算発表 curtain`);
    }
    if (opening.winnerSeat === null) fail(`${name}: could not read the winner from the ending script`);

    // The spoiler witness was installed before `end_game` (see openForcedGameOver); read it at
    // the end of the run to prove the coronation came after the `winner` line.

    const preWinner = [];
    const pcShot = async (frame, kind, beforeWinner = false) => {
      const evidence = await reachAndShot(page, name, kind, frame);
      if (evidence) result.frames.push({ frame, kind, award: evidence.awardId, text: evidence.subtitle });
      if (beforeWinner && evidence) preWinner.push({ frame, ...evidence });
      return evidence;
    };

    const open = await pcShot('01-open', 'open', true);
    result.checks.push({ check: 'narratorVignette', ok: Boolean(open?.vignetteVisible && !open?.heroVisible) });
    result.checks.push({
      check: 'vignetteContent',
      ok: Boolean(
        open?.vignetteHeadline &&
          open.vignetteHeadline === open.subtitle &&
          open.vignetteDateline.includes('決算号') &&
          open.vignetteRankRows === 4 &&
          open.vignetteSideTitle === '決算メモ',
      ),
      headline: open?.vignetteHeadline ?? null,
      dateline: open?.vignetteDateline ?? null,
      ranks: open?.vignetteRankRows ?? 0,
      side: open?.vignetteSideTitle ?? null,
    });
    if (!open?.vignetteHeadline || open.vignetteRankRows !== 4) fail(`${name}: narrator vignette is missing its headline or rank table`);
    const rank = await pcShot('02-rank', 'rank', true);
    result.checks.push({
      check: 'heroSpeaker',
      ok: Boolean(rank?.heroVisible && rank?.heroImageReady && rank?.heroNamed),
      name: rank?.heroNamed ?? null,
    });
    if (!rank?.heroVisible || !rank?.heroImageReady) fail(`${name}: large speaker art missing on the rank line`);
    if (name === 'pc') {
      const intro = await pcShot('03a-award-intro', 'awardIntro', true);
      result.checks.push({ check: 'awardSidebar', ok: intro?.vignetteSideTitle === '本日の特別賞', side: intro?.vignetteSideTitle ?? null });
      if (intro?.vignetteSideTitle !== '本日の特別賞') fail('pc: award sidebar missing on the award intro');
    }
    // The award card shows the recipient medallion on their acceptance line.
    const award = await pcShot('03-award', 'awardLine', true);
    result.checks.push({
      check: 'awardCardWithRecipient',
      ok: Boolean(award?.awardId && award?.awardRecipientVisible && award?.awardRecipientName),
      award: award?.awardId ?? null,
      recipient: award?.awardRecipientName ?? null,
    });
    if (!award?.awardRecipientVisible) fail(`${name}: award card does not show the recipient on awardLine`);
    await pcShot('04-pair', 'pair', true);
    // The narrator's winner introduction names nobody and keeps the rank table masked.
    await pcShot('05a-winner-intro', 'winnerIntro', true);
    const winner = await pcShot('05-winner', 'winner');
    // 報告145 M1: nothing before the winner line may identify the winner. Participant names and
    // faces are always visible (cast row), so the check targets the winner's *markers*: rank 1,
    // the unmasked rank row / badge, the crown and 「あなたの勝ち！」 / the coronation veil.
    const winnerSeat = opening.winnerSeat;
    const winnerName = winner?.heroNamed ?? null;
    const leaks = [];
    for (const frame of preWinner) {
      if (frame.coronationVisible) leaks.push(`${frame.frame}: coronation visible`);
      if (frame.coronationCrown) leaks.push(`${frame.frame}: crown "${frame.coronationCrown}"`);
      if (frame.coronationWin) leaks.push(`${frame.frame}: "${frame.coronationWin}"`);
      if (frame.heroRank === '1') leaks.push(`${frame.frame}: hero rank 1`);
      if (winnerSeat === null) continue;
      const rowName = frame.rankRowNames?.[0] ?? null;
      if (rowName !== '？？？') leaks.push(`${frame.frame}: winner rank row "${rowName}"`);
      if (frame.rankRowFaces?.[0] !== false) leaks.push(`${frame.frame}: winner rank face revealed`);
      const badge = frame.castRanks?.[String(winnerSeat)];
      if (badge && badge.rank !== '？') leaks.push(`${frame.frame}: winner badge "${badge.rank}"`);
      if (badge?.marked) leaks.push(`${frame.frame}: winner badge has data-rank`);
    }
    // The pre-`end_game` witness catches a coronation that was inserted and removed between the
    // frame captures (the old pre-talk order would show it here with the winner line unseen).
    const witnessAtWinner = await page.evaluate(() => globalThis.__endingProbeWitness);
    if (witnessAtWinner?.coronationSeen && !witnessAtWinner.winnerLineBeforeCoronation) {
      leaks.push('witness: the coronation first appeared before the winner line');
    }
    result.checks.push({
      check: 'winnerMaskedBeforeWinnerLine',
      ok: leaks.length === 0,
      winnerSeat,
      winnerName,
      witness: witnessAtWinner,
      problems: leaks,
    });
    if (leaks.length > 0) fail(`${name}: the winner was identified before the winner line: ${leaks.join('; ')}`);

    const winnerBadge = winnerSeat === null ? null : winner?.castRanks?.[String(winnerSeat)];
    result.checks.push({
      check: 'winnerRevealedAtWinnerLine',
      ok: Boolean(
        winner?.heroVisible &&
          winner.heroRank === '1' &&
          winner.rankRowNames?.[0] === winnerName &&
          winner.rankRowFaces?.[0] === true &&
          winnerBadge?.rank === '1',
      ),
      heroRank: winner?.heroRank ?? null,
      rankRow: winner?.rankRowNames?.[0] ?? null,
      rowFace: winner?.rankRowFaces?.[0] ?? null,
      badge: winnerBadge?.rank ?? null,
    });
    if (!winner?.heroVisible || winner.heroRank !== '1') fail(`${name}: the winner line does not reveal rank 1`);
    if (winner.rankRowNames?.[0] !== winnerName) fail(`${name}: the winner line does not unmask the winner's rank row`);
    result.checks.push({ check: 'winnerConfetti', ok: (winner?.particleCount ?? 0) > 0, particles: winner?.particleCount ?? 0 });
    await pcShot('06-farewell', 'farewell');

    if (mode === 'skip') {
      await page.locator('.ending-talk-skip').click();
      await waitFor(page, () => page.locator('.result-screen').first().isVisible(), `${name} result after skip`, 10_000);
      await sleep(300);
      const stillThere = await page.locator('.ending-talk').count();
      const witness = await page.evaluate(() => globalThis.__endingProbeWitness);
      result.checks.push({ check: 'skipLandsOnResult', ok: true });
      result.checks.push({ check: 'skipRemovesStage', ok: stillThere === 0 });
      result.checks.push({ check: 'skipSkipsCoronation', ok: witness?.coronationSeen === false, witness });
      if (stillThere !== 0) fail(`${name}: ending stage stayed after skip`);
      if (witness?.coronationSeen) fail(`${name}: the coronation ran after a skipped talk (result board expected)`);
    } else {
      // Let the conversation run to the end (auto-advance is off, so keep tapping). The crown may
      // only appear after the `winner` line; the witness records that order regardless of polls.
      const end = Date.now() + 90_000;
      while (Date.now() < end) {
        if (await page.locator('.fx-coronation').count() > 0) break;
        if (await page.locator('.result-screen').first().isVisible().catch(() => false)) break;
        if (await page.locator('.ending-talk').count() > 0) {
          await advance(page);
          continue;
        }
        await sleep(40);
      }
      const witness = await page.evaluate(() => globalThis.__endingProbeWitness);
      result.checks.push({
        check: 'coronationOnlyAfterWinnerLine',
        ok: witness?.coronationSeen === true && witness.winnerLineBeforeCoronation === true,
        witness,
      });
      if (witness?.coronationSeen !== true) fail(`${name}: the coronation did not play after the completed talk`);
      if (witness?.winnerLineBeforeCoronation !== true) fail(`${name}: the coronation appeared before the winner line`);
      if (witness?.coronation) {
        const isLocalWinner = winnerSeat !== null && (opening.localSeats ?? []).includes(winnerSeat);
        const coronation = witness.coronation;
        result.checks.push({
          check: 'coronationNamesWinner',
          ok: Boolean(coronation.name && coronation.name === winnerName && coronation.portrait),
          name: coronation.name,
          portrait: coronation.portrait,
        });
        result.checks.push({ check: 'coronationCrown', ok: coronation.crown === '👑' });
        result.checks.push({
          check: 'coronationWinCue',
          ok: (coronation.win === 'あなたの勝ち！') === isLocalWinner,
          win: coronation.win,
          isLocalWinner,
        });
        if (!coronation.name || coronation.name !== winnerName) {
          fail(`${name}: the coronation names "${coronation.name}" instead of "${winnerName}"`);
        }
        if (coronation.crown !== '👑') fail(`${name}: the coronation has no crown`);
        if ((coronation.win === 'あなたの勝ち！') !== isLocalWinner) {
          fail(`${name}: the coronation win text does not match the local result`);
        }
      } else {
        fail(`${name}: the coronation contents were not captured`);
      }
      // Screenshot the cue while it is up (1.1 s at 1x). A missed window is not a failure: the
      // witness above already proved and captured it.
      if (await page.locator('.fx-coronation').count() > 0) {
        await sleep(320);
        const coronationFile = path.join(OUT, `${LABEL}-${name}-07-coronation.png`);
        await page.screenshot({ path: coronationFile, fullPage: false });
        frames.push({ view: name, frame: '07-coronation', file: path.relative(ROOT, coronationFile) });
      }
      await waitFor(page, () => page.locator('.result-screen').first().isVisible(), `${name} result after finish`, 15_000);
      result.checks.push({ check: 'finishLandsOnResult', ok: true });
    }
    await sleep(350);
    const resultFile = path.join(OUT, `${LABEL}-${name}-08-result.png`);
    await page.screenshot({ path: resultFile, fullPage: false });
    frames.push({ view: name, frame: '08-result', file: path.relative(ROOT, resultFile) });
    if (!generatedScript) {
      generatedScript = await page.evaluate(() => globalThis.__fableEnding.build(globalThis.__fableGame.state));
    }

    // Result board controls still exist and navigate.
    const buttons = await page.locator('.result-btn').count();
    result.checks.push({ check: 'resultButtons', ok: buttons >= 2, buttons });
    if (mode === 'title') {
      await page.locator('.result-btn').filter({ hasText: 'タイトルへ' }).click();
      await waitFor(page, () => page.locator('.title-screen').first().isVisible(), `${name} title after result`, 15_000);
      result.checks.push({ check: 'titleWorks', ok: true });
    } else if (mode === 'rematch') {
      await page.locator('.result-btn').filter({ hasText: 'もう一度' }).click();
      // A resumed local game has no remembered setup, so rematch opens the setup screen; a fresh
      // game rematches straight into the board. Both are the real, working rematch path.
      await waitFor(
        page,
        () => page.locator('.game-screen, .setup-screen').first().isVisible(),
        `${name} rematch target`,
        30_000,
      );
      const rematchScreen = await page.locator('.game-screen').count() > 0 ? 'game' : 'setup';
      result.checks.push({ check: 'rematchWorks', ok: true, screen: rematchScreen });
    }
  } catch (error) {
    fail(`${name}: ${error.message}`);
  } finally {
    result.frames = frames.filter((frame) => frame.view === name).map((frame) => frame.frame);
    await context.close();
  }
  return result;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  let server = null;
  let browser = null;
  try {
    if (!args.get('url')) {
      try {
        await readFile(path.join(ROOT, 'dist/index.html'));
      } catch {
        throw new Error('dist/index.html is missing: run `npm run build:qa` first');
      }
      server = await startPreview();
    }
    browser = await chromium.launch();
    const seedContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const seedPage = await seedContext.newPage();
    watchErrors(seedPage, 'seed');
    const seedReport = await setupSeedGame(seedPage);
    const storage = await snapshotStorage(seedPage);
    await seedContext.close();
    if (Object.keys(storage).length === 0) throw new Error('no local save was written by the seed game');
    if ((seedReport.owners ?? 0) < 1) throw new Error(`seed game produced too few owned properties (${seedReport.owners})`);

    // PC takes the full path (talk → coronation → result) so the crown is captured on the
    // widest viewport; the phone verifies the skip path goes straight to the result board.
    const modes = args.get('mode')
      ? [args.get('mode'), args.get('mode'), args.get('mode')]
      : ['title', 'skip', 'rematch'];
    const views = [];
    const names = VIEW_NAMES.length > 0 ? VIEW_NAMES : ['pc', 'phone', 'land'];
    for (let i = 0; i < names.length; i += 1) {
      const name = names[i];
      const view = VIEWPORTS[name];
      if (!view) throw new Error(`unknown viewport "${name}"`);
      views.push(await runViewport(browser, storage, view, name, modes[i % modes.length]));
    }
    for (const view of views) {
      for (const check of view.checks) checks.push({ view: view.view, ...check });
    }

    const report = {
      label: LABEL,
      base: BASE,
      seed: seedReport,
      views,
      frames: frames.map((frame) => ({
        view: frame.view,
        frame: frame.frame,
        file: frame.file ?? null,
        kind: frame.kind ?? null,
        award: frame.awardId ?? null,
        text: frame.subtitle ?? null,
        speaker: frame.speaker ?? null,
        win: frame.win,
        winInsideViewport: frame.winInsideViewport,
        winOverlapsSkip: frame.winOverlapsSkip,
        winOverlapsMasthead: frame.winOverlapsMasthead,
        winOverlapsAward: frame.winOverlapsAward,
      })),
      checks,
      errors,
      ok: errors.length === 0,
    };
    await writeFile(path.join(OUT, `${LABEL}-report.json`), JSON.stringify(report, null, 2));
    if (generatedScript) {
      await writeFile(
        path.join(OUT, `${LABEL}-script.json`),
        JSON.stringify(
          {
            lines: generatedScript,
            lineCount: generatedScript.length,
            estimatedVoiceSeconds: generatedScript.length * 4.5,
          },
          null,
          2,
        ),
      );
    }
    console.log(JSON.stringify({ ok: report.ok, frames: frames.length, checks, errors }, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await browser?.close();
    server?.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});