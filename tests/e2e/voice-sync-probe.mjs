// Report 153 probe: text/voice sync, player-advance cut, and no-late-voice.
//
//   npm run build:qa
//   (serve dist on 5187)   node tests/e2e/voice-sync-probe.mjs --url=http://127.0.0.1:5187/
//
// Drives the real `playSay`/MessageWindow/Audio path through a QA-built game screen:
//   1. a real event update with 3+ voiced lines (cold, then warm) measures
//      voice-start − text-shown per line and the p50/p95;
//   2. the same for a CPU event;
//   3. rapid window taps during a sequence: each tap cuts the speaking line, no voice starts
//      for a line the player skipped past;
//   4. a normal un-clicked sequence: every started voice also ends naturally;
//   5. the ending talk (if a game-over state can be built): taps cut its lines and skip stops it.
// `?audioDebug=1` + `__fableVoice`/`__fableVoiceLog` exist only in the QA build.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, '.tmp/e2e/report153');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const BASE = args.get('url') ?? 'http://127.0.0.1:5187/';
const LABEL = args.get('label') ?? 'run';
const VIEWPORT = args.get('viewport') ?? 'pc';
/** `--before=1`: measure the pre-fix path (no prefetch, no sync hold) on a cold voice cache. */
const BEFORE_ONLY = args.get('before') === '1';
/** Simulated per-clip network delay (ms) for a cold-connection run; 0 = localhost as-is. */
const SLOW_MS = Number(args.get('slow') ?? 0);
/** `--year=1`: autoplay a year with no message advance, then report every non-ended stop. */
const YEAR_MODE = args.get('year') === '1';
const SPEED = args.get('speed') ?? '1';
/** `--pacing=saku` measures the player's さくさく tempo (a setting that cuts voices). */
const PACING = args.get('pacing') === 'saku' ? 'brisk' : (args.get('pacing') ?? 'standard');
/** `--throttle=400`: CDP network latency in ms (cold-connection stand-in). */
const THROTTLE_MS = Number(args.get('throttle') ?? 0);
const YEAR_MS = Number(args.get('yearMs') ?? 240_000);
/** `--tempo=1`: seeded 1-human+3-CPU one-year game; reports CPU turn and year timings. */
const TEMPO_MODE = args.get('tempo') === '1';
const TEMPO_MS = Number(args.get('tempoMs') ?? 600_000);
const TEMPO_SEED = Number(args.get('seed') ?? 424242);
const ADVANCE_MS = Number(args.get('advanceMs') ?? 0);
const VP = VIEWPORT === 'phone'
  ? { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { width: 1568, height: 762, deviceScaleFactor: 1, isMobile: false, hasTouch: false };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(100);
  }
  throw new Error(`timeout ${label}`);
}

async function applyPacing(page, pacing) {
  await page.addInitScript((level) => {
    const key = 'fable.ui.settings';
    let current = {};
    try {
      current = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};
    } catch {
      current = {};
    }
    localStorage.setItem(key, JSON.stringify({ ...current, pacing: level }));
  }, pacing);
}

async function startGame(page) {
  await page.goto(new URL(`?speed=${SPEED}&audioDebug=1`, BASE).toString(), { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => page.locator('.setup-screen').isVisible(), 'setup', 20_000);
  // One CPU seat is enough; the second seat stays the human.
  const groups = page.locator('.setup-seats .seat-kind-seg');
  const count = await groups.count();
  for (let index = count - 1; index >= 1; index -= 1) {
    const group = groups.nth(index);
    const cpu = group.locator('.seg-btn').filter({ hasText: 'CPU' }).first();
    if ((await cpu.getAttribute('aria-pressed')) !== 'true') continue;
    await group.locator('.seg-btn').filter({ hasText: 'なし' }).first().click();
    await sleep(100);
  }
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => page.locator('.game-screen').isVisible(), 'game', 60_000);
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.map?.state), 'map', 180_000);
  // A real gesture unlocks the AudioContext.
  await page.mouse.click(VP.width / 2, VP.height / 2);
  await waitFor(page, () => page.evaluate(() => globalThis.__audioDebug?.()?.context === 'running'), 'audio', 30_000);
}

/** Installs a text observer and a helper that runs one synthetic event update through the real fx path. */
const installProbe = () => {
  const g = globalThis.__fableGame;
  window.__probe = {
    texts: [],
    marks: [],
  };
  const msgs = g.msgWindow.el.querySelector('.msgwin-text');
  new MutationObserver(() => {
    const text = (msgs?.textContent ?? '').trim();
    if (!text) return;
    if (window.__probe.texts.at(-1)?.text === text) return;
    window.__probe.texts.push({ text, at: performance.now() });
  }).observe(msgs, { childList: true, characterData: true, subtree: true });

  window.__runEvent = (eventIndex, label) => {
    const events = globalThis.__fableGameData.events;
    const event = events[eventIndex % events.length];
    const state = g.state;
    const fx = [{ t: 'event_open', eventId: event.id, playerId: state.current }];
    for (const line of event.lines.slice(0, 4)) {
      fx.push({ t: 'say', speaker: line.speaker, text: line.text, lineKey: 'event' });
    }
    window.__probe.texts = [];
    globalThis.__fableVoice?.clearLog();
    g.fxPlayer.enqueue({ seq: g.seq, fx, state, deadline: null, gen: g.appliedGen });
    return { label, eventId: event.id, lines: event.lines.slice(0, 4).map((line) => line.text) };
  };
  window.__waitQuiet = async (ms) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  };
  window.__voiceLog = () => globalThis.__fableVoice?.log() ?? [];
  window.__audioState = () => globalThis.__audioDebug?.() ?? null;
  window.__advance = () => {
    const win = g.msgWindow;
    if (!win.visible) return false;
    win.el.click();
    return true;
  };
  window.__skipSequence = () => {
    g.fxPlayer.skipUpdate();
    return true;
  };
};

async function runEvent(page, eventIndex, label) {
  const spec = await page.evaluate(([index, name]) => window.__runEvent(index, name), [eventIndex, label]);
  // Let the update play (4 lines × ~4 s worst case); the auto-advance drives it.
  await waitFor(page, () => page.evaluate(() => !globalThis.__fableGame.fxBusy), `${label} finish`, 90_000);
  const data = await page.evaluate(() => ({ texts: window.__probe.texts, voice: window.__voiceLog() }));
  return { ...spec, ...data };
}

/**
 * lag = voice start − the moment that line's text first appeared. A line may be paged, so a text
 * observation counts for a start when either string is a prefix of the other.
 */
function lagRows(run) {
  const rows = [];
  const used = new Set();
  for (const entry of run.voice) {
    if (entry.event !== 'start') continue;
    let best = null;
    for (const [index, shown] of run.texts.entries()) {
      if (used.has(index)) continue;
      const same = shown.text.startsWith(entry.text.slice(0, 12)) || entry.text.startsWith(shown.text.slice(0, 12));
      if (!same) continue;
      if (Math.abs(shown.at - entry.at) > 4000) continue;
      if (!best || Math.abs(shown.at - entry.at) < Math.abs(best.shown.at - entry.at)) best = { index, shown };
    }
    if (!best) continue;
    used.add(best.index);
    rows.push({ text: entry.text.slice(0, 24), lag: Math.round(entry.at - best.shown.at) });
  }
  return rows;
}


/** Shown/hidden occurrences of the message window, matched to the voice log by line text. */
function analyzeVoiceTimeline(log, timeline) {
  const intervals = [];
  for (let i = 0; i < timeline.length; i += 1) {
    if (timeline[i].event !== 'shown') continue;
    const hidden = timeline.slice(i + 1).find((row) => row.event === 'hidden');
    intervals.push({ text: timeline[i].text, shownAt: timeline[i].at, hiddenAt: hidden?.at ?? null });
  }
  // The voice log truncates long lines and display numerals differ (`2022年` vs `二千二十二年`),
  // so match on the shared 80-char prefix; a line that never matches is not checked here.
  const same = (a, b) => {
    const x = a.slice(0, 80);
    const y = b.slice(0, 80);
    return x.startsWith(y) || y.startsWith(x);
  };
  const starts = log.filter((entry) => entry.event === 'start');
  const ends = log.filter((entry) => entry.event === 'end');
  const used = new Set();
  const violations = { voiceAfterTextGone: 0, startAfterHidden: 0, lateEnd: [], lateStarted: 0 };
  for (const line of intervals) {
    const st = starts.find((entry) => !used.has(entry) && same(line.text, entry.text) && entry.at >= line.shownAt - 1000);
    if (!st) continue;
    used.add(st);
    if (line.hiddenAt !== null && st.at > line.hiddenAt) violations.startAfterHidden += 1;
    if (st.at - line.shownAt > 1500) violations.lateStarted += 1;
    if (line.hiddenAt === null) continue;
    // A clip is at most a few seconds; bounding the search keeps a repeated line from taking a
    // much later occurrence's end.
    const end = ends.find((entry) => same(line.text, entry.text) && entry.at >= st.at && entry.at < st.at + 15_000);
    const cut = log.find((entry) => (entry.event === 'cut' || entry.event === 'stop') && entry.at >= st.at && entry.at <= line.hiddenAt + 400);
    if (end && end.at > line.hiddenAt + 50) {
      violations.lateEnd.push({ text: line.text.slice(0, 12), overMs: Math.round(end.at - line.hiddenAt) });
    }
    if (!end && !cut) violations.voiceAfterTextGone += 1;
  }
  return { violations, textLines: intervals.length, checkedLines: used.size };
}

function stats(rows) {
  if (rows.length === 0) return { n: 0, p50: null, p95: null };
  const values = rows.map((row) => row.lag).sort((a, b) => a - b);
  const pick = (p) => values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)];
  return { n: values.length, p50: pick(0.5), p95: pick(0.95), values };
}

/**
 * Seeded 1-human + 3-CPU one-year game started through App.startLocal (same seed in every build).
 * Polls the public state; reports CPU turn durations, the year wall time, and every stop reason.
 */
async function runTempo(page) {
  if (THROTTLE_MS > 0 && !page.__throttled) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: THROTTLE_MS,
      downloadThroughput: (1.2 * 1024 * 1024) / 8,
      uploadThroughput: (0.6 * 1024 * 1024) / 8,
      connectionType: 'cellular3g',
    });
    page.__throttled = true;
  }
  await startGame(page);
  await page.evaluate(([seed, speedNow, pacing]) => {
    globalThis.__probePacing = pacing;
    globalThis.__fableGame.app.startLocal({
      players: [
        { name: 'あなた', characterId: 'momotaro', isCpu: false },
        { name: 'CPU1', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
        { name: 'CPU2', characterId: 'alice', isCpu: true, cpuLevel: 2 },
        { name: 'CPU3', characterId: 'sinbad', isCpu: true, cpuLevel: 2 },
      ],
      years: 1,
      seed,
      speed: speedNow,
      getSpeed: () => speedNow,
      getTempoLevel: () => (globalThis.__probePacing ?? 'standard'),
    });
  }, [TEMPO_SEED, Number(SPEED), PACING]);
  await waitFor(page, () => page.evaluate(() => globalThis.__fableGame?.map?.state && globalThis.__fableGame?.state?.players?.length === 4), 'seeded game', 90_000);
  await page.mouse.click(VP.width / 2, VP.height / 2);
  await sleep(300);
  await page.evaluate(() => {
    // Round-7 invariant: one entry per *line*, not per typewriter tick. A line is "shown" at the
    // first non-empty text and "hidden" when the text box empties; page turns keep the line.
    globalThis.__fableVoice?.clearLog?.();
    const el = globalThis.__fableGame.msgWindow.el.querySelector('.msgwin-text');
    window.__tl = [];
    let visible = null;
    new MutationObserver(() => {
      const text = (el?.textContent ?? '').trim();
      if (text && visible === null) {
        // Keep the growing text on the *same* object: the shown entry must end up with the full
        // line, not the first typewriter tick (the voice log stores the whole text).
        visible = { text, at: performance.now(), event: 'shown' };
        window.__tl.push(visible);
      } else if (text && visible !== null) {
        if (text.length > visible.text.length) visible.text = text;
      } else if (!text && visible !== null) {
        window.__tl.push({ text: visible.text, at: performance.now(), event: 'hidden' });
        visible = null;
      }
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  const startedAt = Date.now();
  const cpuTurns = [];
  let actor = null;
  let actorCpu = false;
  let turnStart = 0;
  let lastYear = null;
  let gameOverAt = null;
  let advances = 0;
  let lastAdvanceAt = 0;
  const end = startedAt + TEMPO_MS;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      const s = g?.state;
      if (!g || !s) return { wait: true };
      return {
        phase: s.phase.t,
        year: s.year,
        current: s.current,
        cpu: s.players[s.current]?.isCpu === true,
        fxBusy: g.fxBusy,
        pending: g.actionPending,
        eventOpen: g.eventPanel?.isOpen === true,
      };
    });
    const now = Date.now();
    if (st.wait) { await sleep(120); continue; }
    if (st.phase === 'game_over') { gameOverAt = now; break; }
    if (st.current !== actor) {
      if (actor !== null && actorCpu) cpuTurns.push(now - turnStart);
      actor = st.current; actorCpu = st.cpu; turnStart = now;
    }
    if (lastYear === null) lastYear = st.year;
    if (ADVANCE_MS > 0 && now - lastAdvanceAt >= ADVANCE_MS) {
      lastAdvanceAt = now;
      const advanced = await page.evaluate(() => {
        const win = globalThis.__fableGame?.msgWindow;
        if (!win?.visible) return false;
        win.el.click();
        return true;
      });
      if (advanced) { advances += 1; continue; }
    }
    if (st.fxBusy || st.pending) { await sleep(120); continue; }
    await page.evaluate(() => {
      const g = globalThis.__fableGame;
      // Re-check atomically: an fx can start between the poll and this click. Clicking 購入を終える
      // while an fx is busy is a player skip and would cut the voice (a harness race, not the game).
      if (!g || g.fxBusy || g.actionPending) return;
      const s = g.state;
      if (s.phase.t === 'event' && g.eventPanel?.isOpen) {
        const button = [...document.querySelectorAll('.event-choice:not(:disabled)')][0];
        if (button) { button.click(); return; }
        return;
      }
      const ack = document.querySelector('.yearend-ack:not(:disabled)');
      if (ack) {
        // A player listens to the year-end narration before acknowledging it.
        if (!(globalThis.__audioDebug?.()?.voiceBusy ?? false) && !g.fxBusy) ack.click();
        return;
      }
      const primary = document.querySelector('.dice-primary:not(:disabled), .primary:not(:disabled)');
      if (primary) { primary.click(); return; }
      if (s.phase.t === 'choose_dest') {
        const chip = document.querySelector('.move-options .move-chip:not(:disabled)');
        if (chip) { chip.click(); return; }
      }
      if (s.phase.t === 'buy' || s.phase.t === 'shop') {
        const button = document.querySelector('.city-end-buy:not(:disabled), .shop-leave:not(:disabled)');
        if (button) button.click();
      }
    });
    await sleep(120);
  }
  const last = await page.evaluate(() => {
    const s = globalThis.__fableGame?.state;
    return { year: s?.year ?? null, phase: s?.phase?.t ?? null };
  });
  const log = await page.evaluate(() => globalThis.__fableVoice?.log?.() ?? []);
  const timeline = await page.evaluate(() => window.__tl ?? []);
  const stops = log.filter((entry) => entry.event === 'stop' || entry.event === 'cut');
  // Match each voice start to the line's text shown, and its end to when that text left.
  // Pair each *occurrence* in order: a repeated line (a CPU quip can repeat) must not be
  // matched to an earlier occurrence's show/hide.
  const { violations, textLines, checkedLines } = analyzeVoiceTimeline(log, timeline);
  const lateDropCount = log.filter((entry) => entry.event === 'drop' && entry.reason === 'late-drop').length;
  return {
    textLines,
    violations,
    seed: TEMPO_SEED,
    speed: Number(SPEED),
    pacing: PACING,
    advances,
    ms: (gameOverAt ?? Date.now()) - startedAt,
    yearReached: last.year,
    phase: last.phase,
    cpuTurns: cpuTurns.length,
    avgCpuTurnMs: cpuTurns.length ? Math.round(cpuTurns.reduce((a, b) => a + b, 0) / cpuTurns.length) : null,
    cpuTurnMs: cpuTurns.map((value) => Math.round(value)),
    starts: log.filter((entry) => entry.event === 'start').length,
    ends: log.filter((entry) => entry.event === 'end').length,
    stops: stops.map((entry) => ({ reason: entry.reason ?? 'other', event: entry.event, text: entry.text })),
    lateDrops: lateDropCount,
    drops: log.filter((entry) => entry.event === 'drop').map((entry) => ({ reason: entry.reason, text: entry.text.slice(0, 32), at: entry.at })),
    throttleMs: THROTTLE_MS,
    ...(args.get('dump') === '1' ? { voiceLog: log, timeline } : {}),
  };
}

/** Autoplay without touching the message window: actions only, no skips/advances. */
async function runYear(page) {
  await page.evaluate(() => globalThis.__fableVoice?.clearLog());
  const end = Date.now() + YEAR_MS;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      const s = g?.state;
      if (!g || !s) return { wait: true };
      if (s.phase.t === 'game_over') return { done: true, year: s.year };
      if (g.fxBusy || g.actionPending) return { wait: true, year: s.year };
      if (s.phase.t === 'event' && g.eventPanel?.isOpen) {
        const button = [...document.querySelectorAll('.event-choice:not(:disabled)')][0];
        if (button) { button.click(); return { acted: 'choice', year: s.year }; }
        return { wait: true, year: s.year };
      }
      const primary = document.querySelector('.dice-primary:not(:disabled), .primary:not(:disabled)');
      if (primary) { primary.click(); return { acted: 'primary', year: s.year }; }
      if (s.phase.t === 'choose_dest') {
        const chip = document.querySelector('.move-options .move-chip:not(:disabled)');
        if (chip) { chip.click(); return { acted: 'move', year: s.year }; }
      }
      if (s.phase.t === 'buy' || s.phase.t === 'shop') {
        const end = document.querySelector('.city-end-buy:not(:disabled), .shop-leave:not(:disabled)');
        if (end) { end.click(); return { acted: 'end', year: s.year }; }
      }
      return { wait: true, year: s.year };
    });
    if (st.done) break;
    if (st.year !== undefined) globalThis.__lastYear = st.year;
    await sleep(150);
  }
  const state = await page.evaluate(() => {
    const s = globalThis.__fableGame?.state;
    return { year: s?.year ?? null, phase: s?.phase?.t ?? null, lastYear: globalThis.__lastYear ?? null };
  });
  const log = await page.evaluate(() => globalThis.__fableVoice?.log?.() ?? []);
  const timeline = await page.evaluate(() => window.__tl ?? []);
  const stops = log.filter((entry) => entry.event === 'stop' || entry.event === 'cut');
  // Match each voice start to the line's text shown, and its end to when that text left.
  const violations = { voiceAfterTextGone: 0, startAfterHidden: 0, lateEnd: [] };
  for (const entry of log) {
    if (entry.event !== 'start') continue;
    const key = entry.text.slice(0, 12);
    // The timeline only records whole lines; the voice log truncates at 80 chars. Match on the
    // shared prefix and take the closest show/hide pair around the start.
    const shown = timeline.find((row) => row.event === 'shown' && row.text.slice(0, 12) === key);
    if (!shown) continue;
    const hidden = timeline.find((row) => row.event === 'hidden' && row.text.slice(0, 12) === key && row.at >= shown.at);
    const end = log.find((row) => row.event === 'end' && row.text.slice(0, 12) === key && row.at >= entry.at);
    const cut = log.find((row) => row.event === 'cut' && row.at >= entry.at);
    if (hidden && entry.at > hidden.at) violations.startAfterHidden += 1;
    if (hidden && end && end.at > hidden.at + 50) violations.lateEnd.push({ text: key, overMs: Math.round(end.at - hidden.at) });
    if (hidden && !end && !cut) violations.voiceAfterTextGone += 1;
  }
  const lateDropCount = log.filter((entry) => entry.event === 'drop' && entry.reason === 'late-drop').length;
  return {
    textLines: timeline.filter((row) => row.event === 'shown').length,
    violations,
    ...state,
    starts: log.filter((entry) => entry.event === 'start').length,
    ends: log.filter((entry) => entry.event === 'end').length,
    stops: stops.map((entry) => ({ reason: entry.reason ?? 'other', event: entry.event, text: entry.text })),
    lateDrops: lateDropCount,
    drops: log.filter((entry) => entry.event === 'drop').map((entry) => ({ reason: entry.reason, text: entry.text.slice(0, 32), at: entry.at })),
    throttleMs: THROTTLE_MS,
  };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  const context = await browser.newContext({ viewport: { width: VP.width, height: VP.height }, deviceScaleFactor: VP.deviceScaleFactor, isMobile: VP.isMobile, hasTouch: VP.hasTouch, locale: 'ja-JP' });
  const page = await context.newPage();
  if (PACING !== 'standard') await applyPacing(page, PACING);
  if (SLOW_MS > 0) {
    // A cold-connection stand-in: every voice mp3 takes SLOW_MS before it answers. The app
    // registers no SW under Playwright (navigator.webdriver), so this hits the real fetch.
    await page.route('**/assets/voice/*.mp3*', async (route) => {
      await sleep(SLOW_MS);
      await route.continue().catch(() => undefined);
    });
  }
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const report = { label: LABEL, viewport: VIEWPORT, base: BASE, errors, runs: {} };
  try {
    await startGame(page);
    await page.evaluate(installProbe);
    if (TEMPO_MODE) {
      report.runs.tempo = await runTempo(page);
      await writeFile(path.join(OUT, `${LABEL}-${VIEWPORT}-tempo.json`), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (YEAR_MODE) {
      report.runs.year = await runYear(page);
      await writeFile(path.join(OUT, `${LABEL}-${VIEWPORT}-year.json`), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (BEFORE_ONLY) {
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.prefetchSayVoices = () => {};
        globalThis.__fableVoice.module.prefetchVoice = () => {};
        globalThis.__fableVoice.module.prepareVoice = () => Promise.resolve(false);
      });
      report.runs.eventBefore = await runEvent(page, 0, 'event-before');
      report.runs.eventLagBefore = stats(lagRows(report.runs.eventBefore));
      await writeFile(path.join(OUT, `${LABEL}-${VIEWPORT}-before.json`), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    // Cold event (no media cache yet in this profile for these clips).
    report.runs.eventCold = await runEvent(page, 0, 'event-cold');
    report.runs.eventWarm = await runEvent(page, 0, 'event-warm');
    report.runs.eventLagCold = stats(lagRows(report.runs.eventCold));
    report.runs.eventLagWarm = stats(lagRows(report.runs.eventWarm));
    // Pre-fix behaviour in the same build: no prefetch window and no sync hold (prepare resolves
    // false at once, so playSay shows text while the clip is still fetched).
    await page.evaluate(() => {
      const g = globalThis.__fableGame;
      window.__savedPrefetch = g.prefetchSayVoices.bind(g);
      g.prefetchSayVoices = () => {};
      window.__savedPrepare = globalThis.__fableVoice.module.prepareVoice;
      globalThis.__fableVoice.module.prepareVoice = () => Promise.resolve(false);
    });
    report.runs.eventBefore = await runEvent(page, 0, 'event-before');
    report.runs.eventLagBefore = stats(lagRows(report.runs.eventBefore));
    await page.evaluate(() => {
      const g = globalThis.__fableGame;
      g.prefetchSayVoices = window.__savedPrefetch;
      globalThis.__fableVoice.module.prepareVoice = window.__savedPrepare;
    });
    report.runs.cpuEvent = await runEvent(page, 7, 'cpu-event');
    report.runs.cpuEventLag = stats(lagRows(report.runs.cpuEvent));

    // Rapid taps during a fresh event: each tap should cut the speaking line.
    await page.evaluate(() => window.__runEvent(0, 'rapid'));
    await page.evaluate(() => globalThis.__fableVoice?.clearLog());
    let taps = 0;
    const burstEnd = Date.now() + 2000;
    while (Date.now() < burstEnd) {
      if (await page.evaluate(() => window.__advance())) taps += 1;
      await sleep(160);
    }
    await sleep(400);
    const rapid = await page.evaluate(() => ({ log: window.__voiceLog(), audio: window.__audioState() }));
    const cuts = rapid.log.filter((entry) => entry.event === 'cut').length;
    let live = 0;
    let maxLive = 0;
    for (const entry of rapid.log) {
      if (entry.event === 'start') live += 1;
      if (entry.event === 'end' || entry.event === 'stop' || entry.event === 'cut') live = Math.max(0, live - 1);
      maxLive = Math.max(maxLive, live);
    }
    report.runs.rapid = { taps, cuts, maxLive, liveAfter: live, log: rapid.log.slice(-24), audio: rapid.audio };

    // Normal un-clicked sequence: every start must have a matching end.
    await page.evaluate(() => window.__runEvent(1, 'normal'));
    await waitFor(page, () => page.evaluate(() => !globalThis.__fableGame.fxBusy), 'normal finish', 90_000);
    await sleep(600);
    const normal = await page.evaluate(() => window.__voiceLog());
    const starts = normal.filter((entry) => entry.event === 'start').length;
    const ends = normal.filter((entry) => entry.event === 'end').length;
    const stopAfterSkip = normal.filter((entry, index) => entry.event === 'stop' && normal.slice(index + 1).some((later) => later.event === 'start'));
    report.runs.normal = { starts, ends, stops: normal.filter((entry) => entry.event === 'stop').length, stopAfterSkip: stopAfterSkip.length, log: normal.slice(-20) };

    // Skip whole sequence: no start after the skip marker.
    await page.evaluate(() => window.__runEvent(2, 'skip'));
    await sleep(300);
    await page.evaluate(() => window.__skipSequence());
    const skipMark = await page.evaluate(() => window.__voiceLog().length);
    await sleep(1200);
    const skipLog = await page.evaluate(() => window.__voiceLog());
    report.runs.skip = { startsAfterSkip: skipLog.slice(skipMark).filter((entry) => entry.event === 'start').length };

    // Ending talk, if a game-over state can be assembled from this local game.
    const ending = await page.evaluate(async () => {
      const g = globalThis.__fableGame;
      const state = structuredClone(g.state);
      state.phase = { t: 'game_over', ranking: state.players.map((p) => p.id) };
      const opened = globalThis.__fableEnding?.play(state) ?? false;
      if (!opened) return { opened: false };
      return { opened: true, lines: globalThis.__fableEnding?.build(state).length ?? 0 };
    });
    if (ending.opened) {
      await sleep(800);
      const before = await page.evaluate(() => window.__voiceLog());
      let endingTaps = 0;
      for (let i = 0; i < 8; i += 1) {
        const ok = await page.evaluate(() => {
          const win = globalThis.__fableGame.endingTalkStage?.msgWindow;
          if (!win?.visible) return false;
          win.el.click();
          return true;
        });
        if (ok) endingTaps += 1;
        await sleep(160);
      }
      const after = await page.evaluate(() => window.__voiceLog());
      report.runs.ending = {
        lines: ending.lines,
        taps: endingTaps,
        cuts: after.slice(before.length).filter((entry) => entry.event === 'cut').length,
        starts: after.slice(before.length).filter((entry) => entry.event === 'start').length,
      };
      await page.evaluate(() => globalThis.__fableEnding?.skip());
    } else {
      report.runs.ending = { opened: false };
    }
  } finally {
    await context.close();
    await browser.close();
  }
  await writeFile(path.join(OUT, `${LABEL}-${VIEWPORT}-report.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (errors.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
