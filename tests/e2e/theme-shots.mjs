// Theme QA walk: captures every restyled surface at PC 1280x720 and phone 360x748 DPR2,
// and records the characters the headline webfont is asked to render (for subsetting).
//
//   node tests/e2e/theme-shots.mjs [--only=title,hud] [--port=5293] [--out=.tmp/e2e/report119/after]
//
// Surfaces that need game state (year-end, result, dice, piper, errand, final year) are
// driven through the real components: the live `__fableGame` instance in dev, or a dynamic
// import of the component module. No production markup is replaced by mocks.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const PORT = Number(args.get('port') ?? 5293);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, args.get('out') ?? '.tmp/e2e/report119/after');
const ONLY = (args.get('only') ?? '').split(',').filter(Boolean);
/** `--no-theme` removes the theme stylesheet at runtime, which yields the pre-restyle look. */
const NO_THEME = process.argv.includes('--no-theme');
/** Remove the numbered theme section from this marker onward (e.g. 140), for before/after. */
const STRIP = args.get('strip') ?? '';
const VIEWPORTS = {
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phone390: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  pc1920: { width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  // Landscape phone (SO-53C rotated); exercises the short-viewport HUD block.
  land: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const VIEW_NAMES = (args.get('viewports') ?? 'pc,phone').split(',');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shots = [];
const errors = [];
const contrastIssues = [];
/** Headline-glyph coverage, accumulated in Node so Vite reloads cannot reset it. */
const headlineChars = new Set();

async function startDevServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited: ${log.slice(-500)}`);
    try {
      if ((await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error('vite dev server did not start');
}

/**
 * Other agents edit the shared tree while this runs; Vite then full-reloads the page and
 * `__fableGame` disappears. Re-enter a solo game instead of failing the capture.
 */
async function ensureGame(page) {
  const alive = await page.evaluate(() => Boolean(globalThis.__fableGame?.state)).catch(() => false);
  if (alive) return;
  await page.goto(`${BASE}/?speed=8&debug=1`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title (re-enter)');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => page.locator('.setup-screen').first().isVisible(), 'setup (re-enter)');
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(page, () => page.locator('.game-screen').first().isVisible(), 'game (re-enter)', 60_000);
  await page.waitForFunction(() => globalThis.__fableGame?.mapReady === true, null, { timeout: 120_000 });
  await page.waitForFunction(() => (globalThis.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
  await sleep(1200);
}

/**
 * Clear every transient layer (event stage, message window, dice, final-year, modals)
 * so a HUD/dialog capture shows the surface it names. State is staged through the real
 * game object; nothing is drawn by hand.
 */
/** Show one manual-advance line in the real message window (it stays until cleared). */
async function showMsg(page, text, characterIndex = 0) {
  await page.evaluate(async ({ text, characterIndex }) => {
    const g = globalThis.__fableGame;
    const { GAME_DATA } = await import('/src/data/index.ts');
    const character = GAME_DATA.characters[characterIndex];
    g.msgWindow.clear();
    void g.msgWindow.show({
      speaker: character?.id ?? 'narrator',
      name: character ? character.nameJa : 'ナレーター',
      text,
      ...(character ? { sprite: character.sprite, color: character.color } : {}),
      autoAdvance: false,
      speed: 8,
    });
    g.syncMessageWindowLayer?.();
  }, { text, characterIndex }).catch(() => {});
  await sleep(700);
}

async function settleHud(page) {
  await page.evaluate(() => {
    const g = globalThis.__fableGame;
    if (!g?.state) return;
    // Stop scheduled room work so a staged dialog cannot be replaced by the next
    // authoritative state tick while the screenshot is taken.
    try {
      g.interruptInFlightFx?.();
      g.flushPendingMessages?.();
    } catch { /* older build */ }
    const controller = g.session?.controller;
    if (controller?.alarm?.handle != null) {
      clearTimeout(controller.alarm.handle);
      controller.alarm = null;
    }
    const s = g.state;
    if (s.phase?.t === 'event') s.phase = { t: 'turn_start' };
    s.activeEventId = null;
    g.eventPanel?.hide?.();
    g.msgWindow?.clear?.();
    g.dice?.cancel?.();
    g.yearEnd?.close?.();
    g.yearEnd = null;
    g.shop?.close?.();
    g.shop = null;
    g.citySheet?.close?.();
    g.citySheet = null;
    g.piperShow?.hide?.();
    g.skillCutin?.hide?.();
    for (const el of document.querySelectorAll('.errand-cutin, .final-year-overlay, .final-year-card')) {
      el.remove();
    }
    g.app.toasts.el.replaceChildren();
  }).catch(() => {});
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(80);
  }
  await waitFor(
    page,
    () =>
      page.evaluate(
        () =>
          !document.querySelector('.event-panel.is-open') &&
          !document.querySelector('.msgwin:not([hidden])') &&
          !document.querySelector('.dice-overlay.is-visible') &&
          !document.querySelector('.modal-panel'),
      ),
    'hud settled',
    15_000,
  ).catch(() => {});
  await sleep(350);
}

async function waitFor(page, fn, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch (error) {
      last = error;
    }
    await sleep(120);
  }
  throw new Error(`timeout: ${label}${last ? ` (${last.message})` : ''}`);
}

function want(name) {
  return ONLY.length === 0 || ONLY.some((token) => name.includes(token));
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const server = await startDevServer();
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--force-color-profile=srgb'] });
  try {
    for (const view of VIEW_NAMES) {
      const vp = VIEWPORTS[view];
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: vp.deviceScaleFactor,
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        reducedMotion: 'no-preference',
      });
      if (NO_THEME) {
        // Vite injects each stylesheet as a <style data-vite-dev-id>. Drop the theme one
        // before first paint so the "before" set is the real old render, not a mock.
        await context.addInitScript(() => {
          const drop = () => {
            for (const node of document.querySelectorAll('style[data-vite-dev-id*="theme-paper"]')) node.remove();
            for (const node of document.querySelectorAll('link[href*="theme-paper"]')) node.remove();
          };
          document.addEventListener('DOMContentLoaded', drop);
          try {
            new MutationObserver(drop).observe(document, { childList: true, subtree: true });
          } catch {
            /* documentElement not ready; the interval below still removes the sheet. */
          }
          drop();
          const timer = setInterval(drop, 150);
          setTimeout(() => clearInterval(timer), 12_000);
        });
      }
      if (STRIP) {
        await context.addInitScript((marker) => {
          const strip = () => {
            for (const node of document.querySelectorAll('style[data-vite-dev-id*="theme-paper"]')) {
              const text = node.textContent || '';
              const i = text.indexOf('   ' + marker + ' —');
              if (i > 0) {
                const start = text.lastIndexOf('/*', i);
                if (start > 0) node.textContent = text.slice(0, start);
              }
            }
          };
          const timer = setInterval(strip, 80);
          setTimeout(() => clearInterval(timer), 20_000);
          strip();
        }, STRIP);
      }
      if (process.argv.includes('--clean')) {
        const { readdir, rm } = await import('node:fs/promises');
        for (const file of await readdir(OUT).catch(() => [])) {
          if (file.startsWith(`${view}-`) && file.endsWith('.png')) await rm(path.join(OUT, file), { force: true });
        }
      }
      await context.addInitScript(() => {
        try {
          localStorage.setItem(
            'fable.ui.settings',
            JSON.stringify({ fxSpeed: 2, autoAdvance: true, showChat: true, reducedMotion: false, pacing: 'standard' }),
          );
        } catch { /* private mode */ }
      });
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(`${view}: ${error.message}`));
      await page.goto(`${BASE}/?speed=8&debug=1`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
      await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title');

      const shot = async (name) => {
        if (!want(name)) return;
        const file = `${view}-${name}.png`;
        await pageshot(page, path.join(OUT, file));
        shots.push(file);
        const chars = await collectHeadlineChars(page);
        for (const ch of chars) headlineChars.add(ch);
        await auditContrast(page, name, view);
      };

      // 1. title
      await sleep(900);
      await shot('01-title');

      // 2. setup
      await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
      await waitFor(page, () => page.locator('.setup-screen').first().isVisible(), 'setup');
      await sleep(400);
      await shot('02-setup');
      if (process.env.DUMP_CSS) {
        console.log(JSON.stringify(await page.evaluate(() => {
          const pick = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const cs = getComputedStyle(el);
            return { bg: cs.backgroundColor, radius: cs.borderRadius, border: cs.borderColor, color: cs.color };
          };
          return {
            paper: getComputedStyle(document.documentElement).getPropertyValue('--paper-0').trim(),
            seatCard: pick('.seat-card'),
            seatChar: pick('.seat-char'),
            seatRandom: pick('.seat-char-random'),
            primary: pick('.setup-mobile-start') ?? pick('.setup-start'),
            sheets: [...document.styleSheets].map((s) => s.href ?? 'inline'),
          };
        }), null, 1));
      }

      // 4. online entry
      if (want('04-online')) {
      await page.goto(`${BASE}/?speed=8&debug=1`, { waitUntil: 'domcontentloaded' });
      await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title online');
      await page.locator('.title-menu-btn').filter({ hasText: 'オンライン' }).first().click();
      await waitFor(page, () => page.locator('.online-screen').first().isVisible(), 'online');
      await sleep(400);
      await shot('04-online');
      }

      // 5. game
      await page.goto(`${BASE}/?speed=8&debug=1`, { waitUntil: 'domcontentloaded' });
      await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title game');
      await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
      await waitFor(page, () => page.locator('.setup-screen').first().isVisible(), 'setup game');
      await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
      await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
      await waitFor(page, () => page.locator('.game-screen').first().isVisible(), 'game', 60_000);
      await page.waitForFunction(() => globalThis.__fableGame?.mapReady === true, null, { timeout: 120_000 });
      await page.waitForFunction(() => (globalThis.__fableGame?.state?.players?.length ?? 0) >= 2, null, { timeout: 20_000 });
      // A monthly event auto-opens on the first frame; close it so the HUD is unobstructed.
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        // Clear the active event id first, otherwise the next state sync re-opens the stage.
        g.state.activeEventId = null;
        g.eventPanel.hide();
        g.msgWindow.clear();
      }).catch(() => {});
      await sleep(900);
      await shot('05-hud');
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.primary.disabled = true;
        g.primaryLabel.textContent = 'CPU の番…';
        g.bottomBar.classList.add('is-waiting-turn');
      }).catch(() => {});
      await sleep(250);
      await shot('05b-primary-waiting');
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.primary.disabled = false;
        g.primaryLabel.textContent = 'サイコロをふる';
        g.bottomBar.classList.remove('is-waiting-turn');
      }).catch(() => {});
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        if (g.state.phase?.t === 'event') g.state.phase = { t: 'turn_start' };
        g.state.activeEventId = null;
        g.eventPanel.hide();
        document.querySelector('.game-screen')?.classList.remove('event-open');
        g.msgWindow.clear();
        g.syncMessageWindowLayer?.();
      }).catch(() => {});
      await sleep(400);
      await showMsg(page, 'さあ、今月の相場はどう動くかな。');
      await shot('05c-hud-msg');
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear()).catch(() => {});

      // 3b. lobby — the online lobby is mounted directly with a synthetic room (the network is
      // not part of this visual pass); LobbyScreen, its seats and chat are the real components.
      if (want('03-lobby')) {
        await page.evaluate(async () => {
          const { LobbyScreen } = await import('/src/ui/screens/lobby.ts');
          const { GAME_DATA } = await import('/src/data/index.ts');
          const g = globalThis.__fableGame;
          const chars = GAME_DATA.characters;
          const lobby = {
            roomId: 'FABLE-2961',
            status: 'lobby',
            seats: [
              { index: 0, kind: 'human', name: 'あなた', characterId: chars[0].id, cpuLevel: 2, connected: true, isHost: true, autoplay: false },
              { index: 1, kind: 'human', name: 'あかずきん', characterId: chars[24].id, cpuLevel: 2, connected: true, isHost: false, autoplay: false },
              { index: 2, kind: 'cpu', name: 'CPU わだち', characterId: chars[8].id, cpuLevel: 2, connected: true, isHost: false, autoplay: false },
              { index: 3, kind: 'open', name: '', characterId: null, cpuLevel: 2, connected: false, isHost: false, autoplay: false },
            ],
            settings: { years: 1, turnSeconds: 30, visibility: 'private' },
          };
          const listeners = new Set();
          const session = {
            mode: 'online',
            roomId: lobby.roomId,
            mySeats: () => [0],
            lobby: () => lobby,
            connection: () => 'open',
            seatToPlayer: (seat) => seat,
            playerToSeat: (playerId) => playerId,
            send: () => {},
            subscribe: (fn) => {
              listeners.add(fn);
              return () => listeners.delete(fn);
            },
            onConnection: () => () => {},
            close: () => {},
          };
          const screen = new LobbyScreen({
            session,
            modal: g.app.modal,
            toast: g.app.toasts,
            transportInfo: () => ({ broker: 'wss://broker.example', p2pPeers: 0, relayPeers: 3 }),
            onLeave: () => {},
            onGameStart: () => {},
          });
          document.body.append(screen.el);
          for (const fn of listeners) fn({ t: 'welcome', seat: 0, lobby, chat: [] });
          globalThis.__lobbyScreen = screen;
        }).catch((e) => errors.push(`${view}: lobby mount ${e.message}`));
        await sleep(900);
        await shot('03-lobby');
        await page.evaluate(() => {
          globalThis.__lobbyScreen?.destroy();
          globalThis.__lobbyScreen?.el.remove();
        }).catch(() => {});
      }


      // 6. command menu: PC opens it from the top-right ≡, phone from the command bar.
      const menuTrigger = (await page.locator('.top-action-menu').first().isVisible().catch(() => false))
        ? page.locator('.top-action-menu').first()
        : page.locator('.hud-other-btn').first();
      if (await menuTrigger.isVisible().catch(() => false)) {
        await menuTrigger.click();
        await waitFor(page, () => page.locator('.game-menu').first().isVisible(), 'command menu');
        await sleep(300);
        await shot('06-menu');
        await page.keyboard.press('Escape');
        await sleep(200);
      }

      // 7. settings (real app dialog; the top-bar secondary buttons are hidden on phone)
      await page.evaluate(() => globalThis.__fableGame.app.openSettings()).catch(() => {});
      await waitFor(page, () => page.locator('.modal-panel').first().isVisible(), 'settings dialog').catch(() => {});
      await sleep(400);
      await shot('07-settings');
      await page.keyboard.press('Escape');
      await sleep(250);

      // 8. help
      await page.evaluate(() => globalThis.__fableGame.app.openHelp()).catch(() => {});
      await waitFor(page, () => page.locator('.modal-panel').first().isVisible(), 'help dialog').catch(() => {});
      await sleep(400);
      await shot('08-help');
      await page.keyboard.press('Escape');
      await sleep(250);

      // 9. credits
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        g.app.openCredits();
      }).catch(() => {});
      await sleep(500);
      await shot('09-credits');
      await page.keyboard.press('Escape');
      await sleep(200);

      // 10. cards
      await page.locator('.hud-cmd-card').first().click({ force: true }).catch(() => {});
      await sleep(500);
      await shot('10-cards');
      await page.keyboard.press('Escape');
      await sleep(200);

      // 11. world map screen
      await page.locator('.hud-cmd-map').first().click({ force: true }).catch(() => {});
      await sleep(900);
      await shot('11-map');
      await page.keyboard.press('Escape');
      await sleep(300);

      // 12. save picker (local session)
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.app.openSavePicker(g.session);
      }).catch(() => {});
      await sleep(600);
      await shot('12-saves');
      await page.keyboard.press('Escape');
      await sleep(200);

      // 13. purchase sheet (buy phase, staged ownership so the buyout fold exists)
      await ensureGame(page);
      await settleHud(page);
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        const s = g.state;
        // The sheet is only interactive for the human seat; stage that seat first.
        s.current = s.players.find((p) => !p.isCpu)?.id ?? s.current;
        const { GAME_DATA } = await import('/src/data/index.ts');
        const city = GAME_DATA.cities[0];
        const propId = city.properties[0]?.id;
        const other = s.players.find((p) => p.id !== s.current)?.id ?? 0;
        if (propId) s.owner[propId] = other;
        s.phase = { t: 'buy', cityId: city.id };
        g.fxBusy = false;
        g.actionPending = false;
        g.updateAutoDialogs();
      }).catch((e) => errors.push(`${view}: city ${e.message}`));
      await waitFor(page, () => page.locator('.city-modal .modal-panel').first().isVisible(), 'buy sheet').catch(() => {});
      await sleep(600);
      await shot('13-city');

      // 13b. purchase in progress (「購入中…」 lock)
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        const { GAME_DATA } = await import('/src/data/index.ts');
        const city = GAME_DATA.cities[0];
        g.citySheet?.setPurchase?.({ kind: 'single', propertyId: city.properties[0]?.id, done: 0, total: 1 });
      }).catch(() => {});
      await sleep(400);
      await shot('13b-purchase');
      await showMsg(page, 'ここはいい物件だ。まとめて買ってしまおう。', 1);
      await page.evaluate(() => globalThis.__fableGame.syncMessageWindowLayer?.()).catch(() => {});
      await shot('13b-purchase-msg');
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear()).catch(() => {});
      await page.evaluate(() => globalThis.__fableGame.citySheet?.setPurchase?.(null)).catch(() => {});

      // 13c. buyout fold (another player owns a property in this city)
      const fold = page.locator('.buyout-fold-toggle').first();
      const foldCount = await page.locator('.buyout-fold').count();
      if (foldCount === 0) errors.push(`${view}: buyout fold missing (owner staged?)`);
      if (await fold.isVisible().catch(() => false)) {
        await fold.click();
        await sleep(260);
        await page.evaluate(() => {
          for (const scroller of document.querySelectorAll('.city-sheet-scroll, .city-sheet, .modal-body')) {
            scroller.scrollTop = scroller.scrollHeight;
          }
        }).catch(() => {});
        await sleep(350);
        await shot('13c-buyout');
      }

      // 14. event stage — intro, then Phase B choices, then the CPU cue
      await ensureGame(page);
      await settleHud(page);
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        const s = g.state;
        const events = globalThis.__fableGameData?.events ?? [];
        const event = events.find((e) => (e.choices?.length ?? 0) >= 2) ?? events[0];
        s.phase = { t: 'event', eventId: event.id };
        s.activeEventId = event.id;
        g.eventPanel.show(event, s, s.players[s.current].name);
        g.eventPanel.setWaiting(false);
        // Phase A: the stage is narrated and no choice sheet is offered yet.
        g.eventPanel.setState(s, false, { isMine: false, fxPlaying: false, earlyChoice: false });
      }).catch((e) => errors.push(`${view}: stage ${e.message}`));
      await sleep(1200);
      await shot('14-event');
      await showMsg(page, '世界のニュースが飛び込んできた。市場がざわめく。', 2);
      await shot('14b-event-msg');
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear()).catch(() => {});
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.eventPanel.setState(g.state, true, { isMine: true, fxPlaying: false, earlyChoice: true });
      }).catch(() => {});
      await sleep(700);
      await shot('15-event-choices');
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        const cpu = g.state.players.find((p) => p.isCpu);
        g.eventPanel.setCpuActor(cpu?.name ?? 'CPU');
      }).catch(() => {});
      await sleep(500);
      await shot('16-event-cpu');
      await showMsg(page, 'CPU が次の一手を考えているようだ。', 3);
      await shot('16b-event-cpu-msg');
      await page.evaluate(() => globalThis.__fableGame.msgWindow.clear()).catch(() => {});

      // 17. toast
      await ensureGame(page);
      await settleHud(page);
      await page.evaluate(() => {
        globalThis.__fableGame.app.toasts.show('紙の新聞を刷りました（テスト）', 'good', 8_000);
      }).catch(() => {});
      await waitFor(page, () => page.locator('.toast, .toast-host > *').first().isVisible().catch(() => false), 'toast', 5_000).catch(() => {});
      await sleep(300);
      await shot('17-toast');

      // 18. dice overlay
      await settleHud(page);
      await page.evaluate(() => {
        globalThis.__fableGame.dice.show([5, 3], 3_500);
      }).catch(() => {});
      await waitFor(page, () => page.locator('.dice-overlay.is-visible').first().isVisible().catch(() => false), 'dice', 5_000).catch(() => {});
      await sleep(500);
      await shot('18-dice');

      // 19. skill cut-in
      await ensureGame(page);
      await settleHud(page);
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        const { GAME_DATA } = await import('/src/data/index.ts');
        const character = GAME_DATA.characters[0];
        const fx = { t: 'skill', playerId: 0, characterId: character.id, name: character.skill?.name ?? '黄金の采配' };
        void g.skillCutin.play(fx, { character, budgetMs: 6_000 }, {
          speed: 1,
          skipped: false,
          wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          onSkip: () => () => {},
        });
      }).catch((e) => errors.push(`${view}: skill ${e.message}`));
      await waitFor(page, () => page.locator('.skill-cutin:not([hidden])').first().isVisible().catch(() => false), 'skill cut-in', 5_000).catch(() => {});
      await sleep(600);
      await shot('19-skill');
      await page.evaluate(() => globalThis.__fableGame.skillCutin.hide()).catch(() => {});

      // 20. errand cut-in (real component, mounted on the game screen)
      await settleHud(page);
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        const { showErrandCutin } = await import('/src/ui/components/errandCutin.ts');
        const { GAME_DATA } = await import('/src/data/index.ts');
        globalThis.__errand = showErrandCutin({
          host: document.querySelector('.game-screen'),
          requester: GAME_DATA.characters[1],
          title: '赤ずきんのお使い：ワインを届けて',
          cityName: 'パリ',
          steps: 4,
          bonus: 120,
          narration: '寄り道の依頼が届いた。',
          durationMs: 8_000,
        });
      }).catch((e) => errors.push(`${view}: errand ${e.message}`));
      await waitFor(page, () => page.locator('.errand-cutin').first().isVisible().catch(() => false), 'errand', 5_000).catch(() => {});
      await sleep(600);
      await shot('20-errand');
      await page.evaluate(() => globalThis.__errand?.close?.()).catch(() => {});

      // 21. final-year banner
      await settleHud(page);
      await page.evaluate(async () => {
        const { showFinalYearBanner } = await import('/src/ui/components/finalYearBanner.ts');
        globalThis.__fy = showFinalYearBanner({
          host: document.querySelector('.game-screen'),
          title: '最終年',
          year: 1,
          rules: ['目的地ボーナスが 2 倍', '取り立て屋が凶暴化'],
          narration: '最終年です。',
          durationMs: 8_000,
        });
      }).catch((e) => errors.push(`${view}: final year ${e.message}`));
      await waitFor(page, () => page.locator('.final-year-card').first().isVisible().catch(() => false), 'final year', 5_000).catch(() => {});
      await sleep(700);
      await shot('21-final-year');
      await page.evaluate(() => globalThis.__fy?.close?.()).catch(() => {});

      // 22. piper show (gift)
      await settleHud(page);
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        // Hold the gift card on screen: the component hides itself after FX_MS.piper_gift,
        // and a stray state apply also calls hide(). Keep the real DOM/CSS, pin it open.
        g.piperShow.__hide = g.piperShow.hide.bind(g.piperShow);
        g.piperShow.hide = () => {};
        const control = {
          speed: 1,
          skipped: false,
          wait: () => new Promise(() => {}),
          onSkip: () => () => {},
        };
        void g.piperShow.playGift({ t: 'piper_gift', holder: 0, amount: 300, title: '気まぐれな善行' }, control);
      }).catch((e) => errors.push(`${view}: piper ${e.message}`));
      // The gift card is its own element; the roulette panel stays hidden for a gift.
      await waitFor(
        page,
        () => page.locator('.piper-show:not([hidden]) .piper-show-gift-card, .piper-show:not([hidden]) .piper-show-panel').first().isVisible().catch(() => false),
        'piper',
        4_000,
      ).catch(() => {});
      await sleep(180);
      if (process.env.DEBUG_PIPER) {
        console.log('[piper]', JSON.stringify(await page.evaluate(() => {
          const root = document.querySelector('.piper-show');
          const gift = document.querySelector('.piper-show-gift');
          const card = document.querySelector('.piper-show-gift-card');
          const rect = card?.getBoundingClientRect();
          return {
            rootHidden: root?.hidden,
            rootClass: root?.className,
            rootDisplay: root ? getComputedStyle(root).display : null,
            giftHidden: gift?.hidden,
            cardDisplay: card ? getComputedStyle(card).display : null,
            cardOpacity: card ? getComputedStyle(card).opacity : null,
            rect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
          };
        })));
      }
      await shot('22-piper');
      await page.evaluate(() => {
        const show = globalThis.__fableGame.piperShow;
        show.hide = show.__hide ?? show.hide;
        show.hide?.();
      }).catch(() => {});

      // 23. shop (card stand)
      await settleHud(page);
      await page.evaluate(async () => {
        const g = globalThis.__fableGame;
        const { GAME_DATA } = await import('/src/data/index.ts');
        const s = g.state;
        s.phase = { t: 'shop', stock: GAME_DATA.cards.slice(0, 5).map((card) => card.id) };
        g.fxBusy = false;
        g.actionPending = false;
        g.updateAutoDialogs();
      }).catch((e) => errors.push(`${view}: shop ${e.message}`));
      await waitFor(page, () => page.locator('.shop-modal .modal-panel, .shop-dialog').first().isVisible().catch(() => false), 'shop', 6_000).catch(() => {});
      await sleep(600);
      await shot('23-shop');
      await page.keyboard.press('Escape');
      await sleep(300);

      // 24. year-end dialog
      await settleHud(page);
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        const s = g.state;
        s.current = s.players.find((p) => !p.isCpu)?.id ?? s.current;
        const players = s.players;
        s.phase = {
          t: 'year_end',
          report: {
            year: s.year,
            income: players.map((p, i) => ({ playerId: p.id, amount: 40 + i * 15 })),
            assets: players.map((p, i) => ({ playerId: p.id, total: 800 + i * 320 })),
            headline: '今年も世界は値上がりした',
          },
        };
        g.fxBusy = false;
        g.actionPending = false;
        g.updateAutoDialogs();
      }).catch((e) => errors.push(`${view}: yearend ${e.message}`));
      await waitFor(page, () => page.locator('.yearend-modal .modal-panel, .yearend').first().isVisible().catch(() => false), 'yearend', 6_000).catch(() => {});
      await sleep(800);
      await shot('24-yearend');
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        g.yearEnd?.close?.();
        g.yearEnd = null;
      }).catch(() => {});

      // 25. result screen
      await settleHud(page);
      await page.evaluate(() => {
        const g = globalThis.__fableGame;
        const s = g.state;
        s.phase = { t: 'game_over', ranking: s.players.map((p) => p.id) };
        g.showResult(s);
      }).catch((e) => errors.push(`${view}: result ${e.message}`));
      await waitFor(page, () => page.locator('.result-screen').first().isVisible().catch(() => false), 'result', 6_000).catch(() => {});
      await sleep(900);
      await shot('25-result');

      // 24. headline glyph coverage for the font subsetter
      await writeFile(path.join(OUT, `headline-runtime-${view}.txt`), [...headlineChars].join(''), 'utf8');

      await context.close();
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  console.log(`[theme-shots] ${shots.length} shots -> ${path.relative(ROOT, OUT)}`);
  if (contrastIssues.length) {
    console.log(`[theme-shots] contrast warnings: ${contrastIssues.length}`);
    const grouped = new Map();
    for (const issue of contrastIssues) {
      const key = `${issue.cls}|${issue.color}|${issue.bg}`;
      const entry = grouped.get(key) ?? { ...issue, screens: new Set() };
      entry.screens.add(`${issue.view}/${issue.screen}`);
      grouped.set(key, entry);
    }
    for (const entry of [...grouped.values()].slice(0, 80)) {
      console.log(`  [${entry.ratio}] ${entry.cls} color=${entry.color} bg=${entry.bg} text="${entry.text}" @ ${[...entry.screens].slice(0, 3).join(',')}`);
    }
    await writeFile(path.join(OUT, 'contrast.json'), JSON.stringify(contrastIssues, null, 2));
  }
  if (errors.length) {
    console.log('[theme-shots] errors:');
    for (const line of errors) console.log(`  - ${line}`);
  }
}

/** Screenshot without animations mid-flight: settle one frame first. */
async function pageshot(page, file) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ path: file, animations: 'disabled' });
}

/**
 * Report body text that no longer clears WCAG AA on the new paper surfaces.
 * Walks real computed colours, resolving the nearest painted ancestor background.
 */
async function auditContrast(page, name, view) {
  const issues = await page.evaluate(() => {
    const toRgb = (value) => {
      const nums = value.match(/[\d.]+/g);
      if (!nums) return null;
      const [r, g, b, a = 1] = nums.map(Number);
      return { r, g, b, a };
    };
    const lum = ({ r, g, b }) => {
      const f = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const avgStops = (image) => {
      const stops = [...image.matchAll(/rgba?\([^)]+\)/g)].map((m) => toRgb(m[0])).filter(Boolean);
      if (!stops.length) return null;
      // A gradient's visible tone is dominated by its first stops (the plate colour),
      // so average the first two opaque-ish stops instead of parsing every keyframe.
      const picked = stops.slice(0, 2);
      return {
        r: picked.reduce((a, c) => a + c.r, 0) / picked.length,
        g: picked.reduce((a, c) => a + c.g, 0) / picked.length,
        b: picked.reduce((a, c) => a + c.b, 0) / picked.length,
        a: Math.max(...picked.map((c) => c.a)),
      };
    };
    const bgOf = (el) => {
      let node = el;
      let alpha = 0;
      let rgb = { r: 243, g: 233, b: 210 };
      const layers = [];
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node);
        const c = toRgb(style.backgroundColor);
        let layer = c && c.a > 0 ? c : null;
        const image = style.backgroundImage;
        if (image && image !== 'none' && image.includes('gradient')) {
          const gradient = avgStops(image);
          if (gradient && gradient.a > 0.05) {
            layer = layer && layer.a >= gradient.a ? layer : gradient;
          }
        }
        if (layer) layers.push(layer);
        node = node.parentElement;
      }
      // Composite the stacking order bottom-up over the paper base.
      for (const layer of layers.reverse()) {
        rgb = {
          r: layer.r * layer.a + rgb.r * (1 - layer.a),
          g: layer.g * layer.a + rgb.g * (1 - layer.a),
          b: layer.b * layer.a + rgb.b * (1 - layer.a),
        };
        alpha = Math.min(1, alpha + layer.a);
      }
      return rgb;
    };
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('body *')) {
      if (!el.textContent || el.children.length > 0) continue;
      const text = el.textContent.trim();
      if (text.length < 2) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      if (rect.bottom < 0 || rect.top > innerHeight) continue;
      // Skip text covered by a modal/event scrim: the HUD audit runs on its own state.
      const hit = document.elementFromPoint(
        Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2)),
        Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2)),
      );
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.5) continue;
      const fg = toRgb(style.color);
      if (!fg) continue;
      if (fg.a < 0.5) continue;
      // Start at the element itself when it paints its own opaque plate (badge/chip),
      // otherwise the nearest painted ancestor.
      const own = toRgb(style.backgroundColor);
      const bg = bgOf(own && own.a >= 0.9 ? el : (el.parentElement ?? el));
      const l1 = lum(fg);
      const l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(style.fontSize);
      const bold = Number(style.fontWeight) >= 700;
      const large = size >= 24 || (bold && size >= 18.66);
      const need = large ? 3 : 4.5;
      if (ratio >= need) continue;
      const key = `${el.className}|${style.color}|${Math.round(ratio * 10)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        cls: String(el.className || el.tagName).slice(0, 60),
        color: style.color,
        bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
        ratio: Math.round(ratio * 100) / 100,
        need,
        text: text.slice(0, 18),
      });
    }
    return out;
  }).catch(() => []);
  for (const issue of issues) {
    contrastIssues.push({ view, screen: name, ...issue });
  }
}

async function collectHeadlineChars(page) {
  const text = await page.evaluate(() => {
    const chars = new Set();
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length > 0) continue;
      const value = el.textContent?.trim();
      if (!value) continue;
      const family = getComputedStyle(el).fontFamily ?? '';
      if (!family.includes('Fable Mincho')) continue;
      for (const ch of value) chars.add(ch);
    }
    return [...chars].join('');
  });
  return text;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});