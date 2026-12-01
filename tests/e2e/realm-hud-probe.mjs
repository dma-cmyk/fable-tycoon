// 異世界 HUD probe (audit 173a G2/G3/G6).
//
// Drives the real game in Chromium through the dev-only `__fableGame` seam:
//  - injects a real realm node (hell / heaven / space) into the public state,
//  - checks the always-on realm guide, the plate's own destination, the exit marker /
//    exit candidate chip and the world-map exit marker,
//  - simulates solo / hotseat / online seat mappings to prove the plate follows its owner.
//
//   node tests/e2e/realm-hud-probe.mjs --view=pc --label=after
//   node tests/e2e/realm-hud-probe.mjs --view=phoneV --label=after
//   node tests/e2e/realm-hud-probe.mjs --view=phoneV2 --label=after
//   node tests/e2e/realm-hud-probe.mjs --view=phoneL --label=after
//
// Screenshots + report.json land in .tmp/realm-hud/<label>/.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5180/';
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const VIEW = args.get('view') ?? 'pc';
const LABEL = args.get('label') ?? 'after';
const OUT = path.join(ROOT, '.tmp/realm-hud', LABEL);

const VIEWS = {
  pc: { width: 1568, height: 765, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phoneV: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phoneV2: { width: 380, height: 675, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phoneL: { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const vp = VIEWS[VIEW];
if (!vp) throw new Error(`unknown --view=${VIEW}`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      /* page reloading / not ready */
    }
    await sleep(200);
  }
  throw new Error(`timeout: ${label}`);
}

async function boot(page) {
  await page.goto(new URL('?speed=8', DEV_URL).toString(), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(() => page.locator('.title-menu-btn').first().isVisible().catch(() => false), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(() => page.locator('.setup-screen').first().isVisible().catch(() => false), 'setup', 30_000);
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  await page.locator('.setup-start:visible, .setup-mobile-start:visible').first().click();
  await waitFor(() => page.locator('.game-screen').first().isVisible().catch(() => false), 'game');
  await waitFor(() => page.evaluate(() => !!globalThis.__fableGame?.state && !!globalThis.__fableGame?.map?.state), 'map', 90_000);
  await sleep(900);
}

/** Freeze session updates and close everything that would cover the board. */
async function freeze(page) {
  await page.evaluate(() => {
    const g = globalThis.__fableGame;
    g.onMessage = () => {};
    g.applyState = () => {};
    if (g.fxPlayer) g.fxPlayer.enqueue = () => {};
    g.fxBusy = false;
    g.actionPending = false;
    g.app.modal.closeAll();
    g.eventPanel.hide();
    g.hideGameBanner();
    g.turnBanner.hidden = true;
    g.handoff.hidden = true;
    g.handoffBackdrop.hidden = true;
    g.yearEnd?.close();
    g.shop?.close();
    g.citySheet?.close();
    g.msgWindow.clear();
  });
}

/** Put player 0 at `nodeId` and build a legal-looking choose_dest tray from the real edges. */
async function injectAt(page, nodeId, realm) {
  return page.evaluate(
    ({ nodeId, realm }) => {
      const g = globalThis.__fableGame;
      const map = g.map;
      g.state.current = 0;
      const player = g.state.players[0];
      player.nodeId = nodeId;
      player.prevNodeId = null;
      const edges = map.graphEdges.filter((edge) => edge.a === nodeId || edge.b === nodeId);
      const options = edges.slice(0, 8).map((edge) => {
        const to = edge.a === nodeId ? edge.b : edge.a;
        return { nodeId: to, path: [nodeId, to] };
      });
      g.state.phase = { t: 'choose_dest', roll: 6, options, dice: 1 };
      // A hand-off/dice cue can still hold the fx lock on slower phone emulation; the tray
      // (and its 出口まで labels) only renders when the action lock is clear.
      g.fxBusy = false;
      g.actionPending = false;
      g.fx?.clearAll?.();
      g.fxPlayer?.clear?.();
      map.setState(g.state);
      map.setView(realm);
      const node = map.nodeById.get(nodeId);
      const cam = map.camera;
      cam.zoom = cam.clampZoom(0.95);
      cam.x = node.x;
      cam.y = node.y;
      g.renderHud();
      for (let i = 0; i < 3; i += 1) map.draw(performance.now());
      map.requestRender();
      return { nodeId, options: options.map((option) => option.nodeId) };
    },
    { nodeId, realm },
  );
}

/** Node ids for a realm, read from the live map (no src import needed in the probe). */
async function realmNodes(page, realm) {
  return page.evaluate((realm) => {
    const map = globalThis.__fableGame.map;
    const nodes = map.realmNodes.get(realm) ?? [];
    const gate = nodes.find((node) => String(node.cityId || '').endsWith('-gate')) ?? nodes.find((node) => node.kind === 'city');
    const portals = nodes.filter((node) => node.kind === 'portal');
    return { gate: gate?.id ?? null, portals: portals.map((node) => node.id) };
  }, realm);
}

async function topbarMetrics(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return null;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      return { selector, text: (el.innerText || '').replace(/\s+/g, ' ').trim(), x: r.x, y: r.y, w: r.width, h: r.height };
    };
    const el = document.querySelector('.realm-chip');
    return {
      realmChip: rect('.realm-chip'),
      realmName: document.querySelector('.realm-chip-name')?.textContent ?? null,
      realmFeat: document.querySelector('.realm-chip-feat')?.textContent ?? null,
      realmStop: document.querySelector('.realm-chip-stop')?.textContent ?? null,
      realmHidden: el ? el.hidden : true,
      plate: rect('.player-plate'),
      plateDest: rect('.player-plate-dest'),
      destChip: rect('.dest-chip'),
      year: rect('.game-year-chip'),
      errand: rect('.errand-chip'),
      ranking: rect('.pc-topbar-ranking'),
      actions: rect('.top-actions'),
      moveChips: [...document.querySelectorAll('.move-chip')].filter((chip) => chip.getBoundingClientRect().width > 2).map((chip) => ({
        text: (chip.innerText || '').replace(/\s+/g, ' ').trim(),
        isExit: chip.classList.contains('is-realm-exit'),
      })),
      exitMarkerChips: document.querySelectorAll('.move-chip.is-realm-exit').length,
      moveInfo: {
        hostHidden: globalThis.__fableGame.moveOptionsHost?.hidden ?? null,
        count: document.querySelectorAll('.move-chip').length,
        phase: globalThis.__fableGame.state?.phase?.t ?? null,
        actor: globalThis.__fableGame.state?.current ?? null,
        fxBusy: globalThis.__fableGame.fxBusy ?? null,
        actionPending: globalThis.__fableGame.actionPending ?? null,
        html: (document.querySelector('.move-options')?.innerText || '').replace(/\s+/g, ' ').slice(0, 220),
      },
    };
  });
}

function overlaps(a, b, pad = 2) {
  if (!a || !b) return false;
  return !(a.x + a.w + pad <= b.x || a.x >= b.x + b.w + pad || a.y + a.h + pad <= b.y || a.y >= b.y + b.h + pad);
}

async function shot(page, name) {
  const file = path.join(OUT, `${VIEW}-${LABEL}-${name}.png`);
  await page.screenshot({ path: file });
  console.log('[realm-hud]', path.relative(ROOT, file));
  return file;
}

async function runRealm(page, realm, report) {
  const ids = await realmNodes(page, realm);
  if (!ids.gate) throw new Error(`${realm} gate not found`);
  const injected = await injectAt(page, ids.gate, realm);
  await sleep(600);
  const after = await topbarMetrics(page);
  if (after.realmHidden) throw new Error(`${realm}: realm chip is hidden`);
  const expectedName = { heaven: '天下り天国', hell: '借金地獄', space: '宇宙ビジネス特区' }[realm];
  if (after.realmName !== expectedName) throw new Error(`${realm}: chip name=${after.realmName}`);
  if (!after.realmFeat?.includes('×')) throw new Error(`${realm}: chip feature=${after.realmFeat}`);
  if (!after.realmStop || !/止まるか通過|帰還/.test(after.realmStop)) {
    throw new Error(`${realm}: exit rule is missing from the realm chip: ${after.realmStop}`);
  }
  const destText = after.plateDest && after.plateDest.w > 0 ? after.plateDest.text : after.destChip?.text;
  if (!destText?.includes('出口')) throw new Error(`${realm}: HUD does not show 出口 (${destText})`);
  for (const other of [after.plate, after.year, after.errand, after.ranking, after.actions]) {
    if (overlaps(after.realmChip, other)) throw new Error(`${realm}: realm chip overlaps ${other.selector} ${JSON.stringify({ realmChip: after.realmChip, other })}`);
  }
  const exitText = after.moveChips.find((chip) => /出口まで/.test(chip.text));
  if (!exitText) throw new Error(`${realm}: move tray does not show 出口まで ${JSON.stringify(after.moveInfo)}`);
  const afterShot = await shot(page, `${realm}-hud`);

  // Reproduce the pre-fix look for comparison: icon-only chip and no board exit marker.
  const beforeStyle = await page.addStyleTag({
    content: '.realm-chip-text{display:none!important}.realm-chip-tag{display:none!important}',
  });
  await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    map.setHiddenLayers({ destination: true, errand: false, cityMods: false, players: false });
    for (let i = 0; i < 2; i += 1) map.draw(performance.now());
  });
  await sleep(300);
  const beforeShot = await shot(page, `${realm}-hud-before`);
  await page.evaluate(() => {
    const map = globalThis.__fableGame.map;
    map.setHiddenLayers({ destination: false, errand: false, cityMods: false, players: false });
    for (let i = 0; i < 2; i += 1) map.draw(performance.now());
  });
  await beforeStyle.evaluate((el) => el.remove());
  await sleep(200);

  // Legal exit candidate: stand on the city next to the portal so the tray offers it.
  if (ids.portals.length > 0) {
    const adjacent = await page.evaluate((portalId) => {
      const map = globalThis.__fableGame.map;
      const edge = map.graphEdges.find((entry) => entry.a === portalId || entry.b === portalId);
      return edge ? (edge.a === portalId ? edge.b : edge.a) : null;
    }, ids.portals[0]);
    if (adjacent) {
      await injectAt(page, adjacent, realm);
      await sleep(400);
      const exitTray = await topbarMetrics(page);
      if (exitTray.exitMarkerChips < 1) throw new Error(`${realm}: exit candidate chip is not marked`);
      if (!exitTray.moveChips.some((chip) => /出口まで あと0マス/.test(chip.text))) {
        throw new Error(`${realm}: exit chip does not say 出口まで あと0マス`);
      }
      report[`${realm}ExitChip`] = await shot(page, `${realm}-exit-chip`);
    }
  }

  // World map: the exit must be findable on the realm tab without opening the play map.
  await page.evaluate((realm) => globalThis.__fableGame.openMapScreen(realm), realm);
  await waitFor(() => page.locator('.map-screen-marker.is-exit').first().isVisible().catch(() => false), `${realm} map exit`, 20_000);
  report[`${realm}Map`] = await page.evaluate(() => ({
    exitMarkers: [...document.querySelectorAll('.map-screen-marker.is-exit')].map((el) => el.textContent.replace(/\s+/g, ' ').trim()),
    hint: document.querySelector('.map-screen-realm-hint')?.textContent ?? null,
  }));
  report[`${realm}MapShot`] = await shot(page, `${realm}-map`);
  await page.evaluate(() => globalThis.__fableGame.closeMapScreen?.());
  await sleep(400);

  // Restore the player at the gate for the next realm.
  await injectAt(page, ids.gate, realm);
  report[realm] = { injected, after: afterShot, before: beforeShot };
}

async function runSeatCheck(page, report) {
  // Solo: the plate is the acting CPU, so 出口 is correct for that plate.
  const solo = await page.evaluate(() => {
    const g = globalThis.__fableGame;
    const map = g.map;
    const hell = map.realmNodes.get('hell');
    const gate = hell.find((node) => String(node.cityId || '').endsWith('-gate'));
    g.state.current = 1;
    g.state.players[0].nodeId = 'c:tokyo';
    g.state.players[1].nodeId = gate.id;
    g.state.players[1].prevNodeId = null;
    g.state.phase = { t: 'roll', roll: null };
    g.renderHud();
    return { plate: g.playerPlateDest?.innerText?.replace(/\s+/g, ' ').trim(), name: g.playerPlateName?.textContent };
  });
  // Online: my plate is on the world while the rival's turn is in hell; it must NOT say 出口.
  const online = await page.evaluate(() => {
    const g = globalThis.__fableGame;
    g.session.mode = 'online';
    g.session.mySeats = () => [0];
    const map = g.map;
    const hell = map.realmNodes.get('hell');
    const gate = hell.find((node) => String(node.cityId || '').endsWith('-gate'));
    g.state.current = 1;
    g.state.players[0].nodeId = 'c:tokyo';
    g.state.players[0].prevNodeId = null;
    g.state.players[1].nodeId = gate.id;
    g.state.phase = { t: 'roll', roll: null };
    g.renderHud();
    return {
      plate: g.playerPlateDest?.innerText?.replace(/\s+/g, ' ').trim(),
      plateFull: g.playerPlate?.innerText?.replace(/\s+/g, ' ').trim(),

      boardChip: document.querySelector('.dest-chip')?.innerText?.replace(/\s+/g, ' ').trim(),
      chipName: document.querySelector('.realm-chip-name')?.textContent ?? null,
    };
  });
  report.solo = solo;
  report.online = online;
  report.onlineShot = await shot(page, 'seats-online');
  // Hotseat: the plate is the acting local human in a realm, so 出口 is correct again.
  const hotseat = await page.evaluate(() => {
    const g = globalThis.__fableGame;
    g.session.mode = 'local';
    g.session.mySeats = () => [0, 1];
    const map = g.map;
    const hell = map.realmNodes.get('hell');
    const gate = hell.find((node) => String(node.cityId || '').endsWith('-gate'));
    g.state.current = 1;
    g.state.players[1].nodeId = gate.id;
    g.state.phase = { t: 'roll', roll: null };
    g.renderHud();
    return { plate: g.playerPlateDest?.innerText?.replace(/\s+/g, ' ').trim() };
  });
  if (!solo.plate?.includes('出口')) throw new Error(`solo: plate=${solo.plate}`);
  if (online.plate?.includes('出口')) throw new Error(`online: grounded plate still says 出口 (${online.plate})`);
  if (!online.plate?.includes('あと')) throw new Error(`online: plate lost its distance (${online.plate})`);
  if (!online.boardChip?.includes('出口')) throw new Error(`online: board chip lost the rival's exit (${online.boardChip})`);
  if (!hotseat.plate?.includes('出口')) throw new Error(`hotseat: plate=${hotseat.plate}`);
  report.hotseat = hotseat;
  report.seatsShot = await shot(page, 'seats-hotseat');
}

async function runWorldCheck(page, report) {
  const world = await page.evaluate(() => {
    const g = globalThis.__fableGame;
    g.session.mode = 'local';
    g.session.mySeats = () => [0];
    g.state.current = 0;
    g.state.players.forEach((player) => {
      player.nodeId = 'c:tokyo';
      player.prevNodeId = null;
    });
    g.state.phase = { t: 'roll', roll: null };
    g.map.setState(g.state);
    g.map.setView('world');
    g.renderHud();
    return {
      realmHidden: document.querySelector('.realm-chip')?.hidden,
      plate: g.playerPlateDest?.innerText?.replace(/\s+/g, ' ').trim(),
      chip: document.querySelector('.realm-chip')?.innerText?.replace(/\s+/g, ' ').trim() ?? '',
    };
  });
  if (world.realmHidden !== true) throw new Error('world-only game shows the realm chip');
  if (world.plate?.includes('出口')) throw new Error(`world-only plate still says 出口 (${world.plate})`);
  if (!world.plate?.includes('あと')) throw new Error(`world-only plate lost its distance (${world.plate})`);
  report.world = world;
  report.worldShot = await shot(page, 'world-only');
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const context = await browser.newContext({
  viewport: { width: vp.width, height: vp.height },
  deviceScaleFactor: vp.deviceScaleFactor,
  isMobile: vp.isMobile,
  hasTouch: vp.hasTouch,
  locale: 'ja-JP',
  reducedMotion: 'reduce',
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
const report = { view: VIEW, label: LABEL, viewport: vp, pageErrors };
try {
  await mkdir(OUT, { recursive: true });
  await boot(page);
  await freeze(page);
  for (const realm of ['hell', 'heaven', 'space']) {
    const alive = await page.evaluate(() => !!globalThis.__fableGame?.map?.state).catch(() => false);
    if (!alive) {
      await boot(page);
      await freeze(page);
    }
    await runRealm(page, realm, report);
  }
  await runSeatCheck(page, report);
  await runWorldCheck(page, report);
} finally {
  if (pageErrors.length > 0) report.error = pageErrors.join('\n');
  await writeFile(path.join(OUT, `report-${VIEW}-${LABEL}.json`), JSON.stringify(report, null, 1));
  await browser.close();
}
if (pageErrors.length > 0) throw new Error(`page errors: ${pageErrors.join(' | ')}`);
console.log('OK', VIEW, LABEL);