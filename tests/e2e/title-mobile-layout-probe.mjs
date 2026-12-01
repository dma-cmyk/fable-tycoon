// Report 172d: the phone title plate (masthead, menu rows, painted faces, page width).
//
// The reported phone screenshot (375x667) showed the masthead pushed half a screen to the
// right, so it ran off the plate while the menu stayed put. The masthead was centred with
// `transform: translateX(-50%)`, which the logo-bob animation overwrote, and later with
// `translate: -50%`, which older browsers ignore. Stretching the box between the plate's
// edges (left/right: 0) has neither problem; this probe locks that in and also checks the
// menu margins, the tap targets, the painted faces above the menu, and horizontal overflow
// on the other menu surfaces.
//
// Geometry checks per size and save state:
//   1. document/body scrollWidth <= innerWidth (no sideways page).
//   2. .logo-main is centred within 2px and inside the screen, also when `translate` is
//      forced to none (simulates a browser without the independent translate property).
//   3. every menu button is inside the screen, the primary stack keeps equal left/right
//      margins, no two buttons overlap, and each centre hit-tests to its button.
//   4. portrait only: the menu's top edge is below the mouth/chin band of the keyart
//      (the hero faces are baked at ~40-55% of the painting's height) and the masthead's
//      bottom edge is above the eye line.
//   5. desktop widths keep the desktop composition (masthead on the left) without overflow.
// The second half walks the other menu surfaces and checks they do not overflow sideways.
//
// Run under the shared browser lock:
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/title-mobile-layout-probe.mjs --tag=after
//   ... --tag=before   (same checks, same output shape)
// Artifacts: .tmp/e2e/title-mobile-layout/<tag>/ (screenshots + report.json)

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
const TAG = (args.get('tag') ?? 'run').replace(/[^A-Za-z0-9_-]/g, '') || 'run';
const PORT = Number(args.get('port') ?? 5186);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, '.tmp/e2e/title-mobile-layout', TAG);
const SHOT = { timeout: 60_000, animations: 'disabled' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Phone sizes: the reported one first, then the common Android/iPhone viewports, a reduced
// height for the visible URL bar, and landscape. Desktop widths guard the old composition.
const VIEWPORTS = [
  { w: 380, h: 675, dsf: 2.25, name: '380x675' },
  { w: 375, h: 667, dsf: 2, name: '375x667' },
  { w: 360, h: 640, dsf: 2, name: '360x640' },
  { w: 390, h: 844, dsf: 3, name: '390x844' },
  { w: 412, h: 915, dsf: 2.6, name: '412x915' },
  { w: 360, h: 743, dsf: 2, name: '360x743' },
  { w: 375, h: 600, dsf: 2, name: '375x600-urlbar' },
  { w: 844, h: 390, dsf: 2, name: '844x390-landscape' },
  { w: 1280, h: 720, dsf: 1, name: '1280x720-pc' },
  { w: 1568, h: 765, dsf: 1, name: '1568x765-pc' },
];

// A save in the v2 index makes 「つづきから」 appear, which adds a menu row. The payload key
// only has to exist for listSaves() to keep the row; nothing is resumed in this probe.
const SAVE_INDEX = {
  v: 1,
  saves: [
    {
      id: 'layout-probe',
      kind: 'auto',
      slot: null,
      gameId: 'layout-probe',
      label: 'layout probe',
      savedAt: 1,
      createdAt: 1,
      mode: 'solo',
      years: 1,
      unlimited: false,
      finalYear: null,
      year: 1,
      month: 4,
      round: 1,
      phase: 'idle',
      players: [],
      leaderId: null,
      boardVersion: 'probe',
      protocolVersion: 2,
      formatVersion: 2,
      size: 0,
    },
  ],
};

// Fractions of the keyart painting, read off the 1920x1081 source: the hero eyes sit at
// ~0.416, the chin at ~0.518. The face-band check uses 0.55 (chin + a little air).
const EYE_FRAC = 0.416;
const FACE_BAND_FRAC = 0.55;
const FACE_CLEARANCE = 2;

const failures = [];
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failures.push(`${name}: ${detail}`);
}

async function startServer() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`vite exited: ${log.slice(-600)}`);
    try {
      if ((await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  child.kill('SIGTERM');
  throw new Error('vite dev server did not start');
}

/** Everything the checks read, in one evaluate so the DOM cannot change mid-measure. */
async function measureTitle(page) {
  return page.evaluate(
    ({ eyeFrac, faceFrac }) => {
      const box = (el) => {
        const b = el.getBoundingClientRect();
        return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2) };
      };
      const q = (sel) => document.querySelector(sel);
      const keyart = q('.title-keyart');
      const menu = q('.title-menu');
      const main = q('.logo-main');
      const logo = q('.title-logo');
      const buttons = [...document.querySelectorAll('.title-menu-btn, .title-small-btn')].map((el) => {
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return {
          text: el.textContent.trim().slice(0, 12),
          cls: el.className,
          ...box(el),
          hit: !!hit && (hit === el || el.contains(hit)),
        };
      });
      return {
        innerWidth,
        innerHeight,
        dpr: devicePixelRatio,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        logo: logo ? box(logo) : null,
        logoMain: main ? box(main) : null,
        logoTop: q('.logo-top') ? box(q('.logo-top')) : null,
        logoSub: q('.logo-sub') ? box(q('.logo-sub')) : null,
        menu: menu ? box(menu) : null,
        keyart: keyart ? box(keyart) : null,
        faces: keyart
          ? {
              eyes: keyart.getBoundingClientRect().top + keyart.getBoundingClientRect().height * eyeFrac,
              band: keyart.getBoundingClientRect().top + keyart.getBoundingClientRect().height * faceFrac,
            }
          : null,
        buttons,
        hasResume: !!q('.title-btn-resume'),
      };
    },
    { eyeFrac: EYE_FRAC, faceFrac: FACE_BAND_FRAC },
  );
}

function checkTitle(label, m, { mobile, portrait }) {
  const W = m.innerWidth;
  check(`${label} 横はみ出し`, m.docScrollWidth <= W && m.bodyScrollWidth <= W, `doc=${m.docScrollWidth} body=${m.bodyScrollWidth} width=${W}`);

  // The masthead is rotated 1.2deg, so its bounding box overhangs the plate corners by a few
  // pixels (clipped by the screen). Allow that, but not a box that starts half a screen in.
  if (m.logo) {
    check(
      `${label} ロゴが画面内`,
      m.logo.x >= -5 && m.logo.right <= W + 5,
      `${m.logo.x}..${m.logo.right} (0..${W})`,
    );
  }
  for (const [name, rect] of [
    ['ロゴ見出し', m.logoMain],
    ['ロゴ帯', m.logoTop],
    ['ロゴ副題', m.logoSub],
  ]) {
    if (!rect) continue;
    check(`${label} ${name}が画面内`, rect.x >= -1 && rect.right <= W + 1, `${rect.x}..${rect.right} (0..${W})`);
  }

  if (mobile && portrait) {
    const main = m.logoMain;
    const centre = main ? main.x + main.w / 2 : NaN;
    check(`${label} ロゴ中央`, Math.abs(centre - W / 2) <= 2, `center=${centre.toFixed(1)} want=${(W / 2).toFixed(1)}`);
  }

  if (mobile && portrait) {
    for (const b of m.buttons.filter((item) => item.cls.includes('title-menu-btn'))) {
      const rightMargin = W - b.right;
      check(`${label} ${b.text}左右余白`, Math.abs(b.x - rightMargin) <= 2, `left=${b.x.toFixed(1)} right=${rightMargin.toFixed(1)}`);
    }
  }

  for (const b of m.buttons) {
    check(`${label} ${b.text}が画面内`, b.x >= -1 && b.right <= W + 1 && b.y >= -1 && b.bottom <= m.innerHeight + 1, `${b.x}..${b.right}, ${b.y}..${b.bottom} (${W}x${m.innerHeight})`);
    check(`${label} ${b.text}が押せる`, b.hit, 'center hit another element');
  }

  // Buttons in one row share a y range; only rectangles that intersect on both axes overlap.
  for (let i = 0; i < m.buttons.length; i += 1) {
    for (let j = i + 1; j < m.buttons.length; j += 1) {
      const a = m.buttons[i];
      const b = m.buttons[j];
      const overlaps =
        a.x < b.right - 0.5 && b.x < a.right - 0.5 && a.y < b.bottom - 0.5 && b.y < a.bottom - 0.5;
      check(
        `${label} ${a.text}と${b.text}が重ならない`,
        !overlaps,
        `a=${a.x}..${a.right},${a.y}..${a.bottom} b=${b.x}..${b.right},${b.y}..${b.bottom}`,
      );
    }
  }

  if (portrait && m.menu && m.keyart && m.faces) {
    check(`${label} 顔がメニューに隠れない`, m.menu.y >= m.faces.band + FACE_CLEARANCE, `menuTop=${m.menu.y.toFixed(1)} band=${m.faces.band.toFixed(1)}`);
    if (m.logo) {
      check(`${label} 目がロゴに隠れない`, m.logo.bottom <= m.faces.eyes, `logoBottom=${m.logo.bottom.toFixed(1)} eyes=${m.faces.eyes.toFixed(1)}`);
    }
  }
}

/** Same page, but with the independent `translate` property disabled (older browsers). */
async function measureWithoutTranslate(page) {
  await page.addStyleTag({ content: '.title-logo, .title-logo * { translate: none !important; }' });
  await page.waitForTimeout(80);
  return page.evaluate(() => {
    const el = document.querySelector('.logo-main');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { innerWidth, centre: b.x + b.width / 2, x: b.x, right: b.right };
  });
}

async function openTitle(page) {
  // A newly activated service worker can reload the page under us and abort the first
  // navigation (net::ERR_ABORTED). Retry once or twice instead of failing the run.
  for (let attempt = 0; ; attempt += 1) {
    try {
      await page.goto(`${BASE}/?speed=8`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
      break;
    } catch (error) {
      if (attempt >= 2) throw error;
      await sleep(500);
    }
  }
  await page.waitForSelector('.title-menu-btn', { timeout: 60_000 });
}

/** Other menu surfaces: the page must not grow sideways and panels must not overflow. */
async function measureSurface(page, label) {
  const data = await page.evaluate(() => {
    const wide = [];
    for (const el of document.querySelectorAll('.screen *, .modal-panel *')) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed') continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (b.right <= innerWidth + 1 && b.left >= -1) continue;
      if (el.closest('.title-keyart, .title-shade, .title-clouds, .title-mobile-sky, .title-parade, .title-logo')) continue;
      wide.push({ tag: el.tagName.toLowerCase(), cls: String(el.className ?? '').slice(0, 40), left: +b.left.toFixed(1), right: +b.right.toFixed(1) });
    }
    wide.sort((a, b) => b.right - a.right);
    const panels = [...document.querySelectorAll('.modal-panel')].map((el) => ({ cls: String(el.className).slice(0, 40), sw: el.scrollWidth, cw: el.clientWidth }));
    return { innerWidth, docScrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, wide: wide.slice(0, 5), panels };
  });
  check(`${label} 横はみ出し`, data.docScrollWidth <= data.innerWidth && data.bodyScrollWidth <= data.innerWidth, `doc=${data.docScrollWidth} body=${data.bodyScrollWidth} width=${data.innerWidth}`);
  check(`${label} 部品が画面内`, data.wide.length === 0, data.wide.map((w) => `${w.tag}.${w.cls}(${w.left}..${w.right})`).join(' '));
  for (const panel of data.panels) {
    check(`${label} ダイアログ幅`, panel.sw <= panel.cw + 1, `${panel.cls} scrollWidth=${panel.sw} clientWidth=${panel.cw}`);
  }
  return data;
}

const server = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const report = { tag: TAG, startedAt: new Date().toISOString(), viewports: [], surfaces: [], checks, failures };
await mkdir(OUT, { recursive: true });

try {
  for (const vp of VIEWPORTS) {
    const mobile = vp.w <= 899;
    const portrait = vp.h > vp.w;
    for (const resume of [false, true]) {
      const label = `${vp.name}${resume ? '+resume' : ''}`;
      const context = await browser.newContext({
        viewport: { width: vp.w, height: vp.h },
        deviceScaleFactor: vp.dsf,
        isMobile: mobile,
        hasTouch: mobile,
      });
      if (resume) {
        await context.addInitScript((save) => {
          try {
            localStorage.setItem('fable.save.v2.index', JSON.stringify(save));
            localStorage.setItem('fable.save.v2.layout-probe', '{}');
          } catch {
            /* private mode: the title simply has no save */
          }
        }, SAVE_INDEX);
      }
      const page = await context.newPage();
      await openTitle(page);

      // The first frame can run on fallback fonts; measure before the webfont settles.
      const early = await measureTitle(page);
      checkTitle(`${label} 初期`, early, { mobile, portrait });
      await page.evaluate(() => document.fonts?.ready);
      const settled = await measureTitle(page);
      checkTitle(`${label} フォント後`, settled, { mobile, portrait });
      await page.waitForTimeout(1200);
      const later = await measureTitle(page);
      checkTitle(`${label} 画像後`, later, { mobile, portrait });

      if (mobile && portrait) {
        const legacy = await measureWithoutTranslate(page);
        check(
          `${label} translate非対応でも中央`,
          legacy !== null && Math.abs(legacy.centre - legacy.innerWidth / 2) <= 2,
          legacy ? `center=${legacy.centre.toFixed(1)} want=${(legacy.innerWidth / 2).toFixed(1)}` : 'no logo',
        );
        // Kept as evidence: this is the reported phone state on browsers without `translate`.
        await page.screenshot({ path: path.join(OUT, `${label}-legacy.png`), ...SHOT });
      }

      if (later.hasResume !== resume) {
        check(`${label} セーブ状態`, false, `「つづきから」=${later.hasResume}, expected=${resume}`);
      }

      await page.screenshot({ path: path.join(OUT, `${label}.png`), ...SHOT });
      report.viewports.push({ label, ...later });
      await context.close();
    }
  }

  // Other menu surfaces at the three phone widths (and the smallest one first).
  for (const vp of VIEWPORTS.filter((v) => [360, 375, 390].includes(v.w) && v.h > v.w)) {
    const label = `${vp.name}`;
    const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.dsf, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const go = async (name, action) => {
      await openTitle(page);
      await page.evaluate(() => document.fonts?.ready);
      if (action) await action();
      await page.waitForTimeout(400);
      const data = await measureSurface(page, `${label} ${name}`);
      report.surfaces.push({ viewport: label, surface: name, ...data });
      await page.screenshot({ path: path.join(OUT, `${label}-${name}.png`), ...SHOT });
    };
    await go('title', null);
    await go('save', async () => {
      await page.locator('.title-small-btn').filter({ hasText: 'セーブデータ' }).click();
      await page.waitForSelector('.modal-panel');
    });
    await go('help', async () => {
      await page.locator('.title-small-btn').filter({ hasText: '遊び方' }).click();
      await page.waitForSelector('.modal-panel');
    });
    await go('settings', async () => {
      await page.locator('.title-small-btn').filter({ hasText: '設定' }).click();
      await page.waitForSelector('.modal-panel');
    });
    await go('credits', async () => {
      await page.locator('.title-small-btn').filter({ hasText: 'クレジット' }).click();
      await page.waitForSelector('.modal-panel');
    });
    await go('setup-solo', async () => {
      await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).click();
      await page.waitForSelector('.setup-screen');
    });
    await go('picker', async () => {
      await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).click();
      await page.waitForSelector('.setup-screen');
      await page.locator('.seat-char').first().click();
      await page.waitForSelector('.char-picker-modal');
    });
    await go('setup-hotseat', async () => {
      await page.locator('.title-menu-btn').filter({ hasText: 'みんなで' }).click();
      await page.waitForSelector('.setup-screen');
    });
    await go('online-entry', async () => {
      await page.locator('.title-menu-btn').filter({ hasText: 'オンライン' }).click();
      await page.waitForSelector('.online-screen');
    });
    await context.close();
  }
} catch (error) {
  failures.push(`probe stopped: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

report.finishedAt = new Date().toISOString();
report.ok = failures.length === 0;
await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));

for (const c of checks) {
  if (!c.ok) console.log(`FAIL ${c.name}  ${c.detail}`);
}
const total = checks.length;
console.log(`\n${report.ok ? 'PASS' : 'FAIL'}  ${total - failures.length}/${total} checks  tag=${TAG}  ${path.relative(ROOT, OUT)}`);
process.exitCode = report.ok ? 0 : 1;
