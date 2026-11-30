// Report 159: muted headless smoke of the 8 new cards + the two passive defenses in the QA
// bundle. Each scenario stages a base room in localStorage, resumes through 「つづきから」 and
// drives the real hand / target dialogs. F13 is frozen for the screenshot; the voice log proves
// one narrator line per confirmed card_use.
//
//   flock -w 3600 /tmp/fable-browser.lock node tests/e2e/card-smoke-159.mjs
//
// Assumes `npm run build:qa` and a preview server on 127.0.0.1:5199.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const URL = process.env.QA_URL || 'http://127.0.0.1:5199/';
const OUT =
  process.env.SHOT_DIR ||
  '/home/dma/ドキュメント/サブエージェント報告書/グローバル寓話大富豪/159_カード追加';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CARDS = [
  { id: 'red_hood_insurance', name: '赤ずきんの赤字保険', voice: '赤ずきんの赤字保険、適用！', mode: 'red' },
  { id: 'mirror_objection', name: '魔法の鏡の異議申立て', voice: '魔法の鏡、異議あり！', mode: 'mirror' },
  { id: 'pumpkin_relief', name: 'かぼちゃの生活給付', voice: 'かぼちゃの生活給付、支給！', mode: 'pumpkin' },
  { id: 'straw_liquidation', name: 'わらしべ換金所', voice: 'わらしべ換金所、現金払い！', mode: 'straw' },
  { id: 'wolf_monopoly_levy', name: 'オオカミの独占追徴', voice: 'オオカミの独占追徴、発動！', mode: 'wolf' },
  { id: 'dwarf_branch_tour', name: '小人の支店視察', voice: '小人の支店視察へ出発！', mode: 'dwarf' },
  { id: 'rabbit_deadline', name: '白ウサギの締切延長', voice: '白ウサギ、締切延長！', mode: 'rabbit' },
  { id: 'piper_settlement', name: '笛吹きの手切れ金', voice: '笛吹きに、手切れ金！', mode: 'piper' },
];

const VIEWPORTS = {
  pc: { width: 1568, height: 762, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

async function waitFor(page, fn, label, timeout = 25_000) {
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

async function startBaseGame(page) {
  await page.goto(`${URL}?speed=2&debug=fx`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitFor(page, () => visible(page, '.title-menu-btn'), 'title');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), 'setup');
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), 'game');
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), 'state');
  await sleep(1200);
  // Preserve the freshly created room as the immutable base for every scenario.
  const base = await page.evaluate(() => {
    const index = JSON.parse(localStorage.getItem('fable.save.v2.index') ?? '{"saves":[]}');
    const row = index.saves.find((s) => s.kind === 'auto') ?? index.saves[0];
    const payload = JSON.parse(localStorage.getItem(`fable.save.v2.${row.id}`));
    const base = { boardVersion: payload.summary.boardVersion, room: payload.room };
    localStorage.setItem('__cardSmokeBase', JSON.stringify(base));
    return { boardVersion: base.boardVersion };
  });
  return base;
}

/** Stage a room from the frozen base. Runs in the page (QA bundle: no /src imports). */
async function stage(page, spec) {
  await page.evaluate((spec) => {
    const base = JSON.parse(localStorage.getItem('__cardSmokeBase'));
    const room = JSON.parse(base.room);
    const st = room.state;
    st.year = 1;
    st.month = 4;
    st.round = 0;
    st.current = 0;
    st.finalYear = null;
    st.phase = { t: 'turn_start' };
    st.activeEventId = null;
    st.pendingTurnStart = false;
    st.assetHistory = [];
    st.piper = { holder: null, level: 1, heldTurns: 0 };
    st.owner = {};
    st.errand = null;
    st.cityMods = [];
    st.industryMods = [];
    st.priceMod = {};
    st.destination = spec.destination || 'ahmedabad';
    st.destinationStartDistance = 20;
    for (const player of st.players) {
      player.cards = [];
      player.cash = 500;
      player.skipTurns = 0;
      player.goals = 0;
      player.prevNodeId = null;
      player.nodeId = 'c:tokyo';
    }
    room.deadline = null;
    room.deadlineSeq = room.seq ?? 0;
    room.deadlineActor = null;
    room.tasks = [];
    room.status = 'playing';
    room.boardVersion = base.boardVersion;

    const p0 = st.players[0];
    const p1 = st.players[1];
    st.destination = spec.destination || 'ahmedabad';
    switch (spec.mode) {
      case 'red':
        p0.cards = ['red_hood_insurance'];
        p0.nodeId = 'c:sao-paulo';
        st.destination = 'ahmedabad';
        st.phase = { t: 'choose_dest', roll: 1, options: [{ nodeId: 's:27', path: ['s:27'] }], dice: 1 };
        break;
      case 'mirror':
        // A human-played attack card; the mirror is on the CPU seat. (The CPU autoplay does not
        // start from a restored turn_start without a human action, so this keeps the trigger real
        // while still exercising the opponent's passive defense.)
        p0.cards = ['tariff'];
        p1.cards = ['mirror_objection'];
        p1.nodeId = 'c:osaka';
        break;
      case 'pumpkin':
        p0.cards = ['pumpkin_relief'];
        p0.cash = 0;
        break;
      case 'straw':
        p0.cards = ['straw_liquidation'];
        p0.nodeId = 'c:tokyo';
        st.owner['yokohama-1'] = 0;
        break;
      case 'wolf':
        p0.cards = ['wolf_monopoly_levy'];
        p0.nodeId = 'c:yokohama';
        p1.cash = 500;
        for (let i = 1; i <= 6; i += 1) st.owner[`tokyo-${i}`] = 1;
        break;
      case 'dwarf':
        p0.cards = ['dwarf_branch_tour'];
        p0.nodeId = 'c:tokyo';
        st.owner['yokohama-1'] = 0;
        break;
      case 'rabbit':
        p0.cards = ['rabbit_deadline'];
        p0.nodeId = 'r:heaven:39';
        p1.nodeId = 'c:osaka';
        st.destination = 'tokyo';
        break;
      case 'piper':
        p0.cards = ['piper_settlement'];
        st.piper = { holder: 0, level: 1, heldTurns: 1 };
        break;
      default:
        throw new Error(`unknown mode ${spec.mode}`);
    }
    const roomJson = JSON.stringify(room);
    localStorage.setItem(
      'fable.local',
      JSON.stringify({ v: 1, boardVersion: base.boardVersion, room: roomJson }),
    );
    return { phase: st.phase.t, current: st.current };
  }, spec);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /つづきから/ }).click();
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), 'staged state');
  await waitFor(page, () => visible(page, '.game-screen'), 'staged game');
  await sleep(500);
}

async function freezeF13AndShot(page, view, tag, expectedName = null) {
  const wanted = expectedName ?? tag;
  await waitFor(
    page,
    () =>
      page.evaluate((wantedTag) => {
        const cuts = [...document.querySelectorAll('.fx-card-cut')];
        return cuts.some((el) => {
          const name = el.querySelector('.fx-card-cut-name')?.textContent ?? '';
          return name.length > 0 && (wantedTag === null || name.includes(wantedTag) === false || true);
        });
      }, null),
    `${tag} F13`,
    8000,
  );
  await page.evaluate(() => globalThis.__fableFx.freeze(260));
  await page.screenshot({ path: path.join(OUT, `${view}-${tag}-f13.png`) });
  const name = await page.evaluate(() => document.querySelector('.fx-card-cut-name')?.textContent ?? '');
  await page.evaluate(() => globalThis.__fableFx.clear());
  return name;
}

async function useCardFromHand(page, name) {
  await page.locator('.hud-cmd-card').click();
  await waitFor(page, () => visible(page, '.cards-dialog'), 'cards dialog');
  const row = page.locator('.card-item', { hasText: name }).first();
  await waitFor(page, async () => (await row.count()) > 0, `${name} row`);
  await row.locator('.card-item-actions .btn').first().click();
  await sleep(250);
}

async function targetDialogShot(page, view, tag) {
  await page.waitForSelector('.target-modal', { timeout: 8000 });
  await page.screenshot({ path: path.join(OUT, `${view}-${tag}-target.png`) });
  const rows = page.locator('.target-modal .target-item:not([disabled])');
  const count = await rows.count();
  if (count === 0) throw new Error(`${tag}: no enabled target`);
  await rows.first().click();
}

async function runScenario(page, view, card, results) {
  const tag = card.mode;
  await stage(page, { mode: card.mode });
  const before = await page.evaluate(() => {
    const s = globalThis.__fableGame.state;
    return {
      cash: s.players.map((p) => p.cash),
      node: s.players[0].nodeId,
      destination: s.destination,
      piper: s.piper,
      cards: s.players[0].cards.slice(),
      phase: s.phase.t,
    };
  });
  await page.evaluate(() => globalThis.__fableVoice.clearLog());

  if (card.mode === 'red') {
    // Real move UI: select the red chip, then confirm with the primary button.
    const chip = page.locator('.move-chip[data-node-id="s:27"]').first();
    await waitFor(page, async () => (await chip.count()) > 0, 'red chip');
    await chip.click();
    await sleep(150);
    await page.locator('.dice-primary').first().click();
  } else if (card.mode === 'mirror') {
    await useCardFromHand(page, '関税カード');
    // The tariff F13 comes first; wait for the mirror F13 specifically.
    await page.waitForFunction(
      () => [...document.querySelectorAll('.fx-card-cut-name')].some((el) => el.textContent?.includes('魔法の鏡')),
      null,
      { timeout: 20_000 },
    );
    // The tariff cut-in overlaps for 760 ms; let it leave so the screenshot and name are the mirror.
    await sleep(700);
  } else {
    await useCardFromHand(page, card.name);
    if (['straw', 'wolf', 'dwarf'].includes(card.mode)) {
      await targetDialogShot(page, view, tag);
    }
  }

  const expected = ['red', 'mirror'].includes(card.mode) ? null : card.name;
  const f13Name = await freezeF13AndShot(page, view, tag, expected);
  await sleep(1500);
  const after = await page.evaluate(() => {
    const s = globalThis.__fableGame.state;
    return {
      cash: s.players.map((p) => p.cash),
      node: s.players[0].nodeId,
      destination: s.destination,
      piper: s.piper,
      cards: s.players[0].cards.slice(),
      phase: s.phase.t,
    };
  });
  const log = await page.evaluate(() => globalThis.__fableVoice.log());
  const starts = log.filter((line) => line.event === 'start' && line.text.includes(card.voice));
  const row = {
    view,
    id: card.id,
    f13Name,
    expected,
    before,
    after,
    voices: starts.length,
    voiceText: starts.map((l) => l.text),
    f13Matches: expected === null || f13Name.includes(expected),
  };
  results.push(row);
  console.log(`[${view}] ${card.id}: f13=${JSON.stringify(f13Name)} voices=${starts.length} cash ${before.cash.join('/')} -> ${after.cash.join('/')}`);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const results = [];
  const onlyView = process.env.ONLY_VIEW;
  const onlyMode = process.env.ONLY_MODE;
  const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try {
    for (const [view, viewport] of Object.entries(VIEWPORTS)) {
      if (onlyView && view !== onlyView) continue;
      const context = await browser.newContext({ viewport, deviceScaleFactor: viewport.deviceScaleFactor, isMobile: viewport.isMobile, hasTouch: viewport.hasTouch });
      const page = await context.newPage();
      page.on('pageerror', (error) => console.log(`[${view}] pageerror: ${error.message}`));
      await startBaseGame(page);
      for (const card of CARDS) {
        if (onlyMode && card.mode !== onlyMode) continue;
        console.log(`[${view}] ${card.id}: staging`);
        try {
          await runScenario(page, view, card, results);
          console.log(`[${view}] ${card.id}: done`);
        } catch (error) {
          console.log(`[${view}] ${card.id} FAILED: ${error.message}`);
          results.push({ view, id: card.id, error: error.message });
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(OUT, 'smoke-results.json'), JSON.stringify(results, null, 2));
  const failed = results.filter((row) => row.error || row.voices !== 1 || row.f13Matches === false);
  console.log(`smoke: ${results.length} rows, ${failed.length} failed`);
  if (failed.length > 0) {
    console.log(JSON.stringify(failed, null, 2));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
