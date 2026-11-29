// CPU-event liveness probe: does a CPU player's event stage ever look frozen?
//
//   node tests/e2e/cpu-event-liveness-probe.mjs [--url=http://127.0.0.1:5280/] [--net=slow3g|fast3g|none]
//        [--cpu=4] [--pacing=standard|brisk] [--budget=180] [--events=3] [--label=name] [--shots=1]
//
// Runs a solo game (1 human + 3 CPU) on the SO-53C profile (360×748, DPR 2, touch, 4× CPU) and
// records, for every event stage whose actor is a CPU:
//   - when the stage opened / the first text appeared / it closed
//   - every message-window text change, with the voice clip that started around it
//   - every interval >= STALL_MS in which nothing visible changed (screenshotted)
// Needs the dev server (or a QA build: `npm run build:qa`) because it drives `__fableGame`.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const URL_BASE = args.get('url') ?? 'http://127.0.0.1:5280/';
const NET = args.get('net') ?? 'slow3g';
const CPU = Number(args.get('cpu') ?? 4);
const PACING = args.get('pacing') ?? 'standard';
const BUDGET_MS = Number(args.get('budget') ?? 180) * 1000;
const MAX_EVENTS = Number(args.get('events') ?? 3);
const LABEL = args.get('label') ?? 'run';
const SHOTS = args.get('shots') === '1';
const OUT = path.join(ROOT, '.tmp/e2e/report107');
/** Nothing on screen for this long = the player thinks the game froze. */
const STALL_MS = 1500;

const NET_PROFILES = {
  slow3g: { offline: false, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8, latency: 400 },
  fast3g: { offline: false, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 150 },
  none: { offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0 },
};

const INIT = String.raw`
(() => {
  const L = (window.__voiceLog = { sources: [] });
  const Orig = window.AudioContext || window.webkitAudioContext;
  const P = Orig.prototype;
  const rec = (node) => { const r = { at: 0, end: 0, dur: 0 }; node.__rec = r; L.sources.push(r); };
  const create = P.createBufferSource;
  P.createBufferSource = function (...a) { const n = create.apply(this, a); rec(n); return n; };
  const start = window.AudioBufferSourceNode.prototype.start;
  window.AudioBufferSourceNode.prototype.start = function (...a) {
    const r = this.__rec;
    if (r) { r.at = performance.now(); r.dur = this.buffer ? this.buffer.duration : 0; r.loop = this.loop; }
    return start.apply(this, a);
  };
  const stop = window.AudioBufferSourceNode.prototype.stop;
  window.AudioBufferSourceNode.prototype.stop = function (...a) {
    const r = this.__rec;
    if (r) r.cut = performance.now();
    return stop.apply(this, a);
  };
})();
`;

async function startGame(page) {
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().waitFor({ timeout: 90_000 });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await page.locator('.setup-screen').first().waitFor({ timeout: 30_000 });
  const mobile = page.locator('.setup-mobile-start').first();
  if ((await mobile.count().catch(() => 0)) > 0 && (await mobile.isVisible().catch(() => false))) await mobile.click();
  else await page.locator('.setup-start').first().click();
  await page.locator('.game-screen').first().waitFor({ timeout: 90_000 });
  await page.waitForFunction(() => Boolean(globalThis.__fableGame?.state), null, { timeout: 150_000 });
  await page.waitForTimeout(1500);
}

/** Records CPU event stages until the budget runs out (or MAX_EVENTS stages). */
async function recordStages(page) {
  return page.evaluate(
    async ({ budgetMs, maxEvents, stallMs }) => {
      const game = globalThis.__fableGame;
      const panel = game.eventPanel.el;
      const msg = document.querySelector('.msgwin');
      const msgText = msg?.querySelector('.msgwin-text');
      const pager = msg?.querySelector('.msgwin-pager');
      const img = panel.querySelector('.event-image');
      const voices = window.__voiceLog.sources;
      const stages = [];
      let current = null;
      const now = () => Math.round(performance.now());
      const nextEl = msg?.querySelector('.msgwin-next');
      // The hold bar is a CSS ::after pseudo-element; its transform changes every frame while the
      // wait runs, which is exactly what the player sees.
      const barTransform = () => {
        if (!msg) return '';
        try {
          return getComputedStyle(msg, '::after').transform;
        } catch {
          return '';
        }
      };
      const cueEl = panel.querySelector('.event-cpu-cue');
      const visibleState = () => ({
        open: panel.classList.contains('is-open'),
        // Something on screen is animating (hold bar, CPU cue, blinking ▼): the player can see
        // that the game is working even while the text has not changed yet.
        alive:
          (msg?.classList.contains('is-holding') ?? false) ||
          (cueEl ? !cueEl.hidden : false) ||
          (nextEl?.classList.contains('is-ready') ?? false),
        bar: barTransform(),
        title: panel.querySelector('.event-title')?.textContent ?? '',
        text: msgText?.textContent ?? '',
        pager: pager?.textContent ?? '',
        msgHidden: msg ? msg.hidden : true,
        art: img.naturalWidth,
        load: panel.querySelector('.event-hero')?.classList.contains('is-loading') ?? false,
        choices: (() => {
          const area = panel.querySelector('.event-choice-area');
          if (!area || area.hidden) return 'hidden';
          const note = panel.querySelector('.event-choices-note')?.textContent ?? '';
          return `visible:${note}`;
        })(),
      });

      const sample = () => {
        const open = panel.classList.contains('is-open');
        if (open && !current) {
          const s = visibleState();
          const actor = game.state?.current ?? null;
          current = {
            openedAt: now(),
            actor,
            actorName: game.state?.players?.[actor]?.name ?? String(actor),
            cpu: game.state?.players?.[actor]?.isCpu === true,
            firstTextAt: s.text.length > 0 && !s.msgHidden ? now() : null,
            lastChangeAt: now(),
            last: JSON.stringify([s.text, s.pager, s.msgHidden, s.art, s.load, s.choices, s.alive, s.bar]),
            events: [{ at: now(), kind: 'open', ...s }],
            stalls: [],
          };
          if (!current.cpu) {
            // Not a CPU event: drop it right away, we only measure CPU stages.
            current = { skip: true };
          }
        } else if (open && current && !current.skip) {
          const s = visibleState();
          if (current.firstTextAt === null && s.text.length > 0 && !s.msgHidden) current.firstTextAt = now();
          const key = JSON.stringify([s.text, s.pager, s.msgHidden, s.art, s.load, s.choices, s.alive, s.bar]);
          if (key !== current.last) {
            current.last = key;
            current.lastChangeAt = now();
            current.events.push({ at: now(), kind: 'change', ...s });
          } else if (now() - current.lastChangeAt >= stallMs) {
            // One entry per unchanged interval (its start identifies the interval).
            const lastStall = current.stalls.at(-1);
            if (!lastStall || lastStall.at !== current.lastChangeAt) {
              current.stalls.push({ at: current.lastChangeAt, forMs: now() - current.lastChangeAt, ...s });
            } else {
              lastStall.forMs = now() - current.lastChangeAt;
            }
          }
        } else if (!open && current) {
          if (!current.skip) {
            current.closedAt = now();
            stages.push(current);
          }
          current = null;
        }
      };
      const timer = setInterval(sample, 80);

      const deadline = now() + budgetMs;
      while (now() < deadline && stages.length < maxEvents) {
        const s = game.state;
        if (!s) {
          await new Promise((r) => setTimeout(r, 100));
          continue;
        }
        if (!game.fxBusy && !game.fxPlayer?.busy && !s.players[s.current]?.isCpu) {
          const owned = Object.keys(s.owner ?? {}).find((id) => s.owner[id] === s.current);
          const action =
            s.phase.t === 'turn_start' ? { t: 'roll' }
            : s.phase.t === 'choose_dest' ? (s.phase.options?.[0] ? { t: 'move', nodeId: s.phase.options[0].nodeId } : null)
            : s.phase.t === 'buy' ? { t: 'end_buy' }
            : s.phase.t === 'event' ? { t: 'choose', index: 0 }
            : s.phase.t === 'year_end' ? { t: 'ack' }
            : s.phase.t === 'shop' ? { t: 'end_shop' }
            : s.phase.t === 'discard' ? (s.players[s.current].cards?.[0] ? { t: 'discard', cardId: s.players[s.current].cards[0] } : null)
            : s.phase.t === 'sell' ? (owned ? { t: 'sell', propertyId: owned } : null)
            : null;
          if (action) game.sendAction(action);
        }
        await new Promise((r) => setTimeout(r, 90));
      }
      clearInterval(timer);
      if (current && !current.skip) {
        current.closedAt = now();
        stages.push(current);
      }
      // Attach the voice clips that started during each stage.
      for (const st of stages) {
        st.voices = voices
          .filter((v) => v.at >= st.openedAt - 500 && v.at <= (st.closedAt ?? st.openedAt) + 500 && !v.loop)
          .map((v) => ({ at: Math.round(v.at), dur: Math.round((v.dur ?? 0) * 1000), end: Math.round(v.at + (v.dur ?? 0) * 1000) }));
        st.stalls = st.stalls.map((x) => ({ ...x, forMs: Math.round(x.forMs) }));
        const textChanges = st.events.filter((e) => e.text.length > 0);
        st.textGaps = textChanges
          .slice(1)
          .map((e, i) => ({ at: textChanges[i].at - st.openedAt, gap: e.at - textChanges[i].at }))
          .sort((a, b) => b.gap - a.gap)
          .slice(0, 5);
      }
      return stages;
    },
    { budgetMs: BUDGET_MS, maxEvents: MAX_EVENTS, stallMs: STALL_MS },
  );
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const context = await browser.newContext({
  viewport: { width: 360, height: 748 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'ja-JP',
});
await context.addInitScript(INIT);
await context.addInitScript(() => {
  const record = (kind) => {
    window.__reloads = window.__reloads || [];
    window.__reloads.push({ kind, stack: String(new Error().stack).split('\n').slice(1, 5).join(' | ') });
  };
  const origReload = location.reload.bind(location);
  location.reload = () => { record('reload'); return origReload(); };
  const origAssign = location.assign.bind(location);
  location.assign = (u) => { record('assign ' + u); return origAssign(u); };
});
await context.addInitScript(
  ([pacing]) => {
    try {
      localStorage.setItem(
        'fable.ui.settings',
        JSON.stringify({ fxSpeed: 1, autoAdvance: true, showChat: true, reducedMotion: false, pacing }),
      );
    } catch {}
  },
  [PACING],
);
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
await cdp.send('Network.enable');
if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });

await mkdir(OUT, { recursive: true });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('crash', () => errors.push('page crash'));
page.on('framenavigated', async (f) => {
  if (f !== page.mainFrame()) return;
  const reloads = await page.evaluate(() => window.__reloads ?? []).catch(() => 'gone');
  errors.push(`navigated: ${f.url().slice(0, 60)} reloads=${JSON.stringify(reloads).slice(0, 300)}`);
});

const url = new URL(URL_BASE);
url.searchParams.set('debug', '1');
url.searchParams.set('speed', '1');
await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 150_000 });
await startGame(page);
if (NET !== 'none') await cdp.send('Network.emulateNetworkConditions', NET_PROFILES[NET] ?? NET_PROFILES.slow3g);

let stages = [];
try {
  stages = await recordStages(page);
} catch (error) {
  console.error('probe aborted:', String(error).slice(0, 120), 'url=', page.url(), 'errors=', JSON.stringify(errors.slice(0, 6)));
  stages = [];
}

// Screenshot the longest stall of each stage (the frame the player stares at).
const longest = stages
  .flatMap((s) => s.stalls.map((x) => ({ ...x, stageOpenedAt: s.openedAt })))
  .sort((a, b) => b.forMs - a.forMs)
  .slice(0, 3);
if (SHOTS) {
  for (const [i, stall] of longest.entries()) {
    await page.screenshot({ path: path.join(OUT, `${LABEL}-stall-${i}.png`) }).catch(() => undefined);
  }
  await page.screenshot({ path: path.join(OUT, `${LABEL}-last.png`) }).catch(() => undefined);
}

const allStalls = stages.flatMap((s) => s.stalls.map((x) => x.forMs));
const summary = {
  label: LABEL,
  net: NET,
  cpu: CPU,
  pacing: PACING,
  stages: stages.length,
  cpuStages: stages.filter((s) => s.cpu).length,
  longestStallMs: allStalls.length > 0 ? Math.max(...allStalls) : 0,
  stallsOver1500: allStalls.length,
  stageMs: stages.map((s) => (s.closedAt ?? s.openedAt) - s.openedAt),
  firstTextMs: stages.map((s) => (s.firstTextAt === null ? null : s.firstTextAt - s.openedAt)),
  perStage: stages.map((s) => ({
    actor: s.actorName,
    cpu: s.cpu,
    durationMs: (s.closedAt ?? s.openedAt) - s.openedAt,
    firstTextMs: s.firstTextAt === null ? null : s.firstTextAt - s.openedAt,
    textChanges: s.events.filter((e) => e.kind === 'change' && e.text.length > 0).length,
    voices: s.voices.length,
    stalls: s.stalls.map((x) => ({
      forMs: x.forMs,
      text: (x.text || '').slice(0, 24),
      msgHidden: x.msgHidden,
      art: x.art,
      alive: x.alive,
      load: x.load,
      choices: x.choices,
    })),
    textGaps: s.textGaps,
    timeline: s.events.map((e) => ({
      at: e.at - s.openedAt,
      text: (e.text || '').slice(0, 26),
      pager: e.pager,
      msgHidden: e.msgHidden,
      art: e.art,
      choices: e.choices,
    })),
  })),
  errors: errors.slice(0, 5),
};
console.log(JSON.stringify(summary, null, 2));
await writeFile(path.join(OUT, `${LABEL}.json`), JSON.stringify(summary, null, 2));
await context.close();
await browser.close();