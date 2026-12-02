// 一歩ずつ (step mode) probe.
//
// Drives a real solo game with the saved テンポ = 一歩ずつ, lets the human take their own turn
// through the real controls, then verifies the CPU's beats stop on the 次へ slip:
//
//  - the slip is visible, its button is >= 44 px, it never covers the ranking plates or the
//    map centre;
//  - the applied state, the room's latest seq and the autosave do not move while the slip is up
//    (default 60 s);
//  - pressing 次へ (and Space) advances to the next beat;
//  - reloading mid-game resumes from the autosave (the title's 「つづきから」).
//
//   node tests/e2e/step-mode-probe.mjs --url=http://127.0.0.1:5198/
//        [--sizes=380x675,390x844,844x390,1568x765] [--wait=60] [--stops=3] [--label=run]
//
// Screenshots and report.json land in .tmp/step-mode/<label>/<size>/.

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const URL_BASE = args.get('url') ?? 'http://127.0.0.1:5198/';
const LABEL = args.get('label') ?? 'run';
const WAIT_S = Number(args.get('wait') ?? 60);
const STOP_COUNT = Number(args.get('stops') ?? 3);
const SIZES = (args.get('sizes') ?? '380x675,390x844,844x390,1568x765')
  .split(',')
  .map((pair) => {
    const [width, height] = pair.split('x').map(Number);
    if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error(`bad size ${pair}`);
    return { width, height, name: pair };
  });
const OUT = path.join(ROOT, '.tmp/step-mode', LABEL);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* page reloading / element missing */
    }
    await sleep(120);
  }
  throw new Error(`timeout: ${label}`);
}

/** Install the saved テンポ before any app script runs. */
const STEP_SETTINGS = () => {
  try {
    localStorage.setItem(
      'fable.ui.settings',
      JSON.stringify({
        fxSpeed: 1,
        autoAdvance: true,
        showChat: true,
        reducedMotion: false,
        pacing: 'step',
        fxIntensity: 'standard',
      }),
    );
  } catch {
    /* storage disabled: the probe cannot run, boot will show the default tempo */
  }
};

async function boot(page) {
  await page.goto(`${URL_BASE}?speed=8`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(() => page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().isVisible(), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(() => page.locator('.setup-screen').first().isVisible(), 'setup', 30_000);
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click({ force: true });
  await waitFor(() => page.locator('.game-screen').first().isVisible(), 'game');
  await waitFor(() => page.evaluate(() => !!globalThis.__fableGame?.state && !!globalThis.__fableGame?.map), 'seam');
  await waitFor(() => page.evaluate(() => !globalThis.__fableGame.fxPlayer?.busy), 'intro fx');
  return page.evaluate(() => ({
    pacing: JSON.parse(localStorage.getItem('fable.ui.settings') ?? '{}').pacing ?? null,
    phase: globalThis.__fableGame.state.phase.t,
    actor: globalThis.__fableGame.state.current,
    seq: globalThis.__fableGame.appliedSeq,
  }));
}

/** The slip's current content and geometry (null when hidden). */
function readSlip(p) {
  return p.evaluate(() => {
    const el = document.querySelector('.step-gate:not([hidden])');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const btn = el.querySelector('.step-gate-next');
    const br = btn?.getBoundingClientRect();
    const rankRows = [...document.querySelectorAll('.rank-row')];
    const overlaps = (other) => {
      const rr = other.getBoundingClientRect();
      return !(rect.right <= rr.left || rect.left >= rr.right || rect.bottom <= rr.top || rect.top >= rr.bottom);
    };
    const coveredRank = rankRows.filter(overlaps).length;
    const money = document.querySelector('.money-panel');
    const coversMoney = money ? overlaps(money) : false;
    const center = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
    const skipHint = document.querySelector('.skip-hint');
    return {
      title: el.querySelector('.step-gate-title')?.textContent ?? '',
      lines: [...el.querySelectorAll('.step-gate-line-text')].map((node) => node.textContent ?? ''),
      amounts: [...el.querySelectorAll('.step-gate-amount')].map((node) => node.textContent ?? ''),
      cashExpected: el.dataset.cash === '1',
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      button: br ? { w: Math.round(br.width), h: Math.round(br.height) } : null,
      coveredRank,
      coversMoney,
      coversMapCenter: center ? center.closest('.step-gate') !== null : false,
      skipHintHidden: skipHint ? skipHint.hidden : null,
      appliedSeq: globalThis.__fableGame.appliedSeq,
      latestSeq: globalThis.__fableGame.latestSeq,
      state: {
        phase: globalThis.__fableGame.state.phase.t,
        actor: globalThis.__fableGame.state.current,
        year: globalThis.__fableGame.state.year,
        month: globalThis.__fableGame.state.month,
        round: globalThis.__fableGame.state.round,
      },
    };
  });
}

/** Play the human's own turn until a CPU step slip appears (or the loop gives up). */
async function driveToStep(page) {
  for (let i = 0; i < 80; i += 1) {
    const slip = await readSlip(page);
    if (slip) return slip;
    const info = await page.evaluate(() => {
      const g = globalThis.__fableGame;
      const s = g.state;
      if (!s || g.fxPlayer.busy || g.fxBusy || g.actionPending) return { busy: true };
      return {
        busy: false,
        mine: !s.players[s.current]?.isCpu,
        phase: s.phase.t,
        options: s.phase.t === 'choose_dest' ? (s.phase.options ?? []).map((option) => option.nodeId) : [],
      };
    });
    if (info.busy) {
      await sleep(120);
      continue;
    }
    if (!info.mine) {
      await sleep(200);
      continue;
    }
    // The player's own turn is untouched by 一歩ずつ. Send the same client messages the UI sends
    // (`sendAction` is the QA seam every probe uses); the 次へ slip itself is clicked for real.
    if (info.phase === 'turn_start') {
      await page.evaluate(() => globalThis.__fableGame.sendAction({ t: 'roll' }));
    } else if (info.phase === 'choose_dest' && info.options.length > 0) {
      await page.evaluate((nodeId) => globalThis.__fableGame.sendAction({ t: 'move', nodeId }), info.options[0]);
    } else if (info.phase === 'event') {
      await page.evaluate(() => globalThis.__fableGame.sendAction({ t: 'choose', index: 0 }));
    } else if (info.phase === 'buy') {
      await page.evaluate(() => globalThis.__fableGame.sendAction({ t: 'end_buy' }));
    } else if (info.phase === 'shop') {
      await page.evaluate(() => globalThis.__fableGame.sendAction({ t: 'end_shop' }));
    } else if (info.phase === 'year_end') {
      await page.evaluate(() => globalThis.__fableGame.sendAction({ t: 'ack' }));
    } else if (info.phase === 'sell') {
      await page.evaluate(() => {
        const game = globalThis.__fableGame;
        const owned = Object.entries(game.state.owner).find(([, owner]) => owner === game.state.current);
        game.sendAction(owned ? { t: 'sell', propertyId: owned[0] } : { t: 'ack' });
      });
    } else if (info.phase === 'discard') {
      await page.evaluate(() => {
        const game = globalThis.__fableGame;
        const cardId = game.state.players[game.state.current]?.cards?.[0];
        game.sendAction(cardId ? { t: 'discard', cardId } : { t: 'ack' });
      });
    } else {
      await page.evaluate(() => globalThis.__fableGame.sendAction({ t: 'cancel' }));
    }
    await sleep(300);
  }
  throw new Error('no CPU step gate appeared');
}

/**
 * R11: force a choice-bearing event onto a CPU update (the QA seam) and verify the slip stays
 * away and every choice button is the topmost element at its centre. This is the scene that
 * occurs naturally when a monthly event lands on the last CPU seat's update.
 */
async function forceChoiceEvent(page, out, label) {
  // The resume can land on a held slip; release/reset the presentation queue first.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    game.stepGate?.advance?.();
    game.fxPlayer?.reset?.();
  });
  await page.waitForTimeout(250);
  const eventId = await page.evaluate(async () => {
    const data = await import('/src/data/index.ts');
    const game = globalThis.__fableGame;
    const event = data.GAME_DATA.events.find((candidate) => Array.isArray(candidate.choices) && candidate.choices.length > 0);
    if (!event) throw new Error('no choice-bearing event in GAME_DATA');
    const state = structuredClone(game.state);
    // A CPU update drew the event; the human still has the choice.
    state.current = 0;
    state.phase = { t: 'event', eventId: event.id };
    state.activeEventId = event.id;
    game.openEventPanel(event.id, state);
    // The QA fixture opens the stage outside the normal intro, so enable the choices directly.
    game.eventPanel.setState(state, true, { fxPlaying: false, isMine: true, earlyChoice: true });
    globalThis.__forcedEventState = state;
    return event.id;
  });
  await waitFor(async () => (await page.locator('.event-panel.is-open').count()) > 0, 'forced event panel', 20_000);
  await waitFor(async () => (await page.locator('.event-choice').count()) > 0, 'forced event choices', 20_000);
  // Run the exact R11 step-pause path while the stage is open. It must resolve without a slip;
  // the turn fx guarantees `stepCardFor` would otherwise produce a heading-only card.
  await page.evaluate(() => {
    const game = globalThis.__fableGame;
    const state = globalThis.__forcedEventState;
    const seq = game.latestSeq + 1;
    const turn = { t: 'turn', playerId: 1 };
    void game.openStepGate({
      at: 'end',
      update: { seq, by: 1, fx: [turn], state, deadline: null, gen: 1 },
      fx: turn,
      index: 0,
    });
  });
  await page.waitForTimeout(350);
  const info = await page.evaluate(() => {
    const gate = document.querySelector('.step-gate:not([hidden])');
    const choices = [...document.querySelectorAll('.event-choice')];
    const clickable = choices.map((button) => {
      button.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = button.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        disabled: button.disabled === true,
        inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight && rect.left >= 0 && rect.right <= window.innerWidth,
        topIsButton: top === button || button.contains(top),
      };
    });
    const z = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const value = Number(getComputedStyle(el).zIndex);
      return Number.isFinite(value) ? value : null;
    };
    return {
      gateVisible: gate !== null,
      choices: clickable,
      layers: {
        eventPanel: z('.event-panel'),
        stepGate: z('.step-gate'),
        handoff: z('.handoff-backdrop'),
        piper: z('.piper-show'),
        skill: z('.skill-cutin'),
        errand: z('.errand-cutin'),
        result: z('.result-screen'),
        map: z('.map-screen'),
        modal: z('.modal-host'),
        fx: z('.fx-cue-root'),
      },
    };
  });
  const shot = path.join(out, `event-${label}.png`);
  await page.screenshot({ path: shot });
  return { ...info, eventId, shot };
}

async function runSize(size, { waitMs }) {
  const out = path.join(OUT, size.name);
  await mkdir(out, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height } });
  await context.addInitScript(STEP_SETTINGS);
  const page = await context.newPage();
  const report = { size: size.name, steps: [], freeze: null, reload: null };
  try {
    report.boot = await boot(page);
    const first = await driveToStep(page);
    report.steps.push({ ...first, shot: path.join(out, 'step-1.png') });
    await page.screenshot({ path: path.join(out, 'step-1.png') });

    // Count every new slip show. The same element is reused, so its `hidden` attribute is the
    // reliable edge between two stops (a mid-update stop and the next update can share a seq).
    await page.evaluate(() => {
      const el = document.querySelector('.step-gate');
      globalThis.__stepGateShows = 0;
      globalThis.__stepGateHides = 0;
      if (el) {
        new MutationObserver(() => {
          if (el.hidden) globalThis.__stepGateHides += 1;
          else globalThis.__stepGateShows += 1;
        }).observe(el, { attributes: true, attributeFilter: ['hidden'] });
      }
    });
    const shows = () => page.evaluate(() => globalThis.__stepGateShows ?? 0);
    const hides = () => page.evaluate(() => globalThis.__stepGateHides ?? 0);

    // Freeze check: no state / seq / autosave movement while the slip is up.
    if (waitMs > 0) {
      const saveKeyPrefix = 'fable.save.v2.';
      const snap = () =>
        page.evaluate((prefix) => {
          const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
          return {
            seq: globalThis.__fableGame.appliedSeq,
            latest: globalThis.__fableGame.latestSeq,
            state: JSON.stringify({
              phase: globalThis.__fableGame.state.phase,
              current: globalThis.__fableGame.state.current,
              round: globalThis.__fableGame.state.round,
              year: globalThis.__fableGame.state.year,
              month: globalThis.__fableGame.state.month,
            }),
            saves: keys.map((key) => localStorage.getItem(key) ?? '').join('|'),
          };
        }, saveKeyPrefix);
      const before = await snap();
      await page.screenshot({ path: path.join(out, 'step-1-frozen-before.png') });
      await sleep(waitMs);
      const after = await snap();
      report.freeze = {
        waitedMs: waitMs,
        before,
        after,
        unchanged:
          before.seq === after.seq && before.latest === after.latest && before.state === after.state && before.saves === after.saves,
      };
      await page.screenshot({ path: path.join(out, 'step-1-frozen-after.png') });
    }

    // R2: a tap outside the slip must not advance the held beat, and the old skip hint must be
    // gone while the slip is up. Dispatch the pointerdown the real capture handler listens for.
    const beforeTap = await readSlip(page);
    await page.evaluate(() => {
      document.querySelector('.map-wrap')?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 300 }),
      );
    });
    await sleep(400);
    const afterTap = await readSlip(page);
    report.outsideTap = {
      beforeSeq: beforeTap.appliedSeq,
      afterSeq: afterTap?.appliedSeq ?? null,
      stillOpen: afterTap !== null,
      ignoreWorks: afterTap !== null && afterTap.appliedSeq === beforeTap.appliedSeq,
    };

    // Press 次へ through the real button and record the next stops. If the CPU turn ends and the
    // human is next, `driveToStep` also plays that human turn (their own controls are unchanged).
    for (let i = 1; i < STOP_COUNT; i += 1) {
      await page.locator('.step-gate-next').click();
      const next = await driveToStep(page);
      const shot = path.join(out, `step-${i + 1}.png`);
      await page.screenshot({ path: shot });
      report.steps.push({ ...next, shot });
    }

    // Keyboard advance: Space releases the slip exactly like the 次へ button.
    if (await page.locator('.step-gate:not([hidden])').count()) {
      const beforeShows = await shows();
      const beforeHides = await hides();
      await page.keyboard.press('Space');
      await waitFor(async () => (await shows()) > beforeShows || (await hides()) > beforeHides, 'space advance', 15_000);
      report.spaceAdvanced = true;
    }

    // Reload while the CPU's next beat is due; the autosave must bring the game back.
    const seqBeforeReload = await page.evaluate(() => globalThis.__fableGame.appliedSeq);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
    await waitFor(() => page.locator('.title-btn-resume').first().isVisible(), 'resume button', 60_000);
    await page.locator('.title-btn-resume').first().click();
    await waitFor(() => page.locator('.game-screen').first().isVisible(), 'resumed game');
    await waitFor(() => page.evaluate(() => !!globalThis.__fableGame?.state), 'resumed seam');
    await waitFor(
      () =>
        page.evaluate(
          () => !globalThis.__fableGame.fxPlayer?.busy || !!document.querySelector('.step-gate:not([hidden])'),
        ),
      'resume fx',
      60_000,
    );
    const resumed = await readSlip(page);
    const resumedState = await page.evaluate(() => ({
      year: globalThis.__fableGame.state.year,
      month: globalThis.__fableGame.state.month,
      phase: globalThis.__fableGame.state.phase.t,
      seq: globalThis.__fableGame.appliedSeq,
    }));
    await page.screenshot({ path: path.join(out, 'resumed.png') });
    report.reload = { seqBeforeReload, resumedState, slipAfterResume: resumed, shot: path.join(out, 'resumed.png') };

    // R11: the choice-bearing event stage on a CPU update. Checked on phone portrait and PC.
    if (size.name === '380x675' || size.name === '1568x765') {
      report.event = await forceChoiceEvent(page, out, size.name === '380x675' ? '380' : 'pc');
    }

    // Assertions: the slip is usable and does not cover the ranking or the map centre.
    for (const step of report.steps) {
      if (!step) throw new Error(`${size.name}: missing step`);
      if (!step.button || step.button.h < 44 || step.button.w < 44) {
        throw new Error(`${size.name}: 次へ button below 44px (${JSON.stringify(step.button)})`);
      }
      if (step.coveredRank > 0) throw new Error(`${size.name}: slip covers ${step.coveredRank} ranking plate(s)`);
      if (step.coversMapCenter) throw new Error(`${size.name}: slip covers the map centre`);
      if (step.coversMoney) throw new Error(`${size.name}: slip covers the money panel`);
      if (step.skipHintHidden !== true) throw new Error(`${size.name}: click-to-skip hint is visible with the slip`);
      if (step.cashExpected && step.amounts.length === 0) {
        throw new Error(`${size.name}: cash stop has no amount chip (R13)`);
      }
    }
    if (report.outsideTap && !report.outsideTap.ignoreWorks) {
      throw new Error(`${size.name}: a tap outside the slip advanced the held beat`);
    }
    if (report.event) {
      if (report.event.gateVisible) throw new Error(`${size.name}: slip is visible over the event stage`);
      for (const [index, choice] of report.event.choices.entries()) {
        if (choice.disabled) throw new Error(`${size.name}: event choice ${index + 1} is disabled`);
        if (!choice.inViewport) throw new Error(`${size.name}: event choice ${index + 1} is outside the viewport`);
        if (!choice.topIsButton) throw new Error(`${size.name}: event choice ${index + 1} is covered`);
      }
      for (const [name, z] of Object.entries(report.event.layers)) {
        if (z === null || name === 'eventPanel' || name === 'stepGate') continue;
        if (!(z > 60)) throw new Error(`${size.name}: ${name} layer z=${z} is not above the slip`);
      }
    }
    if (report.freeze && !report.freeze.unchanged) throw new Error(`${size.name}: state advanced during the 60s pause`);
    if (report.reload && report.reload.resumedState.seq < seqBeforeReload) {
      throw new Error(`${size.name}: resume rolled back the sequence`);
    }
    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = String(error?.stack ?? error);
    await page.screenshot({ path: path.join(out, 'failed.png') }).catch(() => undefined);
  } finally {
    await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser.close();
  }
  return report;
}

await mkdir(OUT, { recursive: true });
const reports = [];
for (const [index, size] of SIZES.entries()) {
  // The long freeze check only needs one size; the rest verify the slip's layout and advance.
  const waitMs = index === 0 ? WAIT_S * 1000 : 0;
  const report = await runSize(size, { waitMs });
  reports.push({ size: size.name, ok: report.ok, error: report.error ?? null, freeze: report.freeze, steps: report.steps.length });
  console.log(`${size.name}: ${report.ok ? 'OK' : 'FAIL'}${report.error ? ` — ${report.error.split('\n')[0]}` : ''}`);
}
await writeFile(path.join(OUT, 'summary.json'), JSON.stringify(reports, null, 2));
console.log(`report: ${path.join(OUT, 'summary.json')}`);
if (reports.some((entry) => !entry.ok)) process.exitCode = 1;
