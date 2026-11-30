// Report 159: the mirror defense in a solo game, with a CPU takeover card.
// P0 owns tokyo-1 and holds mirror; P1 (Lv3 CPU) holds takeover. P0 ends the turn from the shop
// square next to Tokyo, P1 attacks, P0's mirror nullifies it. Captures the mirror F13 and the
// voice log at 1568x762 and 390x844.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const URL = process.env.QA_URL || 'http://127.0.0.1:5199/';
const OUT = '/home/dma/ドキュメント/サブエージェント報告書/グローバル寓話大富豪/159_カード追加';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWS = {
  pc: { width: 1568, height: 762, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

async function waitFor(page, fn, label, timeout = 30_000) {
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
const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);

async function boot(page) {
  await page.goto(`${URL}?speed=2&debug=fx`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(page, () => visible(page, '.title-menu-btn'), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), 'setup');
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), 'state');
  await sleep(1200);
  await page.evaluate(() => {
    const index = JSON.parse(localStorage.getItem('fable.save.v2.index') ?? '{"saves":[]}');
    const row = index.saves.find((s) => s.kind === 'auto') ?? index.saves[0];
    const payload = JSON.parse(localStorage.getItem(`fable.save.v2.${row.id}`));
    localStorage.setItem('__mirrorBase', JSON.stringify({ boardVersion: payload.summary.boardVersion, room: payload.room }));
  });
}

async function stage(page) {
  await page.evaluate(() => {
    const base = JSON.parse(localStorage.getItem('__mirrorBase'));
    const room = JSON.parse(base.room);
    const st = room.state;
    st.year = 1;
    st.month = 4;
    st.round = 0;
    st.finalYear = null;
    st.activeEventId = null;
    st.pendingTurnStart = false;
    st.assetHistory = [];
    st.owner = {};
    st.errand = null;
    st.cityMods = [];
    st.industryMods = [];
    st.priceMod = {};
    st.destination = 'ahmedabad';
    st.destinationStartDistance = 20;
    st.piper = { holder: null, level: 1, heldTurns: 0 };
    for (const player of st.players) {
      player.cards = [];
      player.cash = 500;
      player.skipTurns = 0;
      player.goals = 0;
      player.prevNodeId = null;
      player.nodeId = 'c:tokyo';
    }
    st.current = 0;
    st.players[0].cards = ['mirror_objection'];
    st.players[0].nodeId = 'c:tokyo';
    st.players[1].cards = ['takeover'];
    st.players[1].cpuLevel = 3;
    st.owner['tokyo-1'] = 0;
    // One step onto the shop square; leaving the shop ends the turn without a character line.
    st.phase = { t: 'choose_dest', roll: 1, options: [{ nodeId: 's:652', path: ['s:652'] }], dice: 1 };
    room.deadline = null;
    room.deadlineSeq = room.seq ?? 0;
    room.deadlineActor = null;
    room.tasks = [];
    room.status = 'playing';
    localStorage.setItem('fable.local', JSON.stringify({ v: 1, boardVersion: base.boardVersion, room: JSON.stringify(room) }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /つづきから/ }).click();
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), 'staged state');
  await waitFor(page, () => visible(page, '.game-screen'), 'game');
  await sleep(500);
}

async function run(page, view, results) {
  await stage(page);
  const before = await page.evaluate(() => {
    const s = globalThis.__fableGame.state;
    return {
      owner: s.owner['tokyo-1'],
      cash: s.players.map((p) => p.cash),
      node: s.players[0].nodeId,
    };
  });
  await page.evaluate(() => globalThis.__fableVoice.clearLog());
  // P0: chip -> dice -> shop -> leave. This ends the turn and hands it to the CPU.
  const chip = page.locator('.move-chip[data-node-id="s:652"]').first();
  await waitFor(page, async () => (await chip.count()) > 0, 'shop chip');
  await chip.click();
  await sleep(150);
  await page.locator('.dice-primary').first().click();
  await waitFor(page, () => visible(page, '.shop-dialog'), 'shop');
  await page.locator('.shop-leave').first().click();
  // CPU P1: takeover -> target -> mirror.
  await page.waitForFunction(
    () => [...document.querySelectorAll('.fx-card-cut-name')].some((el) => el.textContent?.includes('魔法の鏡')),
    null,
    { timeout: 40_000 },
  );
  // Keep only the mirror cut-in (the takeover F13 may still overlap) and freeze it.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.fx-card-cut')) {
      const name = el.querySelector('.fx-card-cut-name')?.textContent ?? '';
      if (!name.includes('魔法の鏡')) el.remove();
    }
    globalThis.__fableFx.freeze(260);
  });
  await page.screenshot({ path: path.join(OUT, `${view}-mirror-f13.png`) });
  const f13 = await page.evaluate(() => {
    const el = document.querySelector('.fx-card-cut');
    const name = el?.querySelector('.fx-card-cut-name')?.textContent ?? '';
    const rect = el?.getBoundingClientRect();
    const fly = el ? { x: el.style.getPropertyValue('--fx-fly-x'), y: el.style.getPropertyValue('--fx-fly-y') } : null;
    const center = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
    const view = document.querySelector('canvas')?.__fableMapView;
    const token = view?.screenPositionOfNode?.('s:652') ?? null;
    return { name, fly, center, token };
  });
  await page.evaluate(() => globalThis.__fableFx.clear());
  await sleep(1800);
  const after = await page.evaluate(() => {
    const s = globalThis.__fableGame.state;
    return {
      owner: s.owner['tokyo-1'],
      cash: s.players.map((p) => p.cash),
      node: s.players[0].nodeId,
      turn: s.current,
    };
  });
  const log = await page.evaluate(() => globalThis.__fableVoice.log());
  const starts = log.filter((l) => l.event === 'start');
  const mirrorStarts = starts.filter((l) => l.text.includes('魔法の鏡、異議あり！'));
  const row = { view, f13, starts, log, mirrorStarts: mirrorStarts.length, before, after, voices: starts.map((l) => l.text) };
  results.push(row);
  console.log(`[${view}] mirror f13=${JSON.stringify(f13.name)} voiceStarts=${mirrorStarts.length} owner ${before.owner}->${after.owner} cash ${before.cash}->${after.cash}`);
  console.log(`[${view}] voices=${JSON.stringify(starts.map((l) => l.text))}`);
}

await mkdir(OUT, { recursive: true });
const results = [];
const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
try {
  for (const [view, viewport] of Object.entries(VIEWS)) {
    const context = await browser.newContext({ ...viewport });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log(`[${view}] pageerror: ${e.message}`));
    await boot(page);
    await run(page, view, results);
    await context.close();
  }
} finally {
  await browser.close();
}
await writeFile(path.join(OUT, 'mirror-smoke-results.json'), JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.mirrorStarts !== 1 || r.before.owner !== r.after.owner);
console.log(`mirror smoke: ${results.length} views, ${bad.length} failed`);
if (bad.length) process.exitCode = 1;
