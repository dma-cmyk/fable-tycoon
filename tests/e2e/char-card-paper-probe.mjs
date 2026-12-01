// Report 174b probe: the character picker's detail card reads as a newspaper person feature.
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock node tests/e2e/char-card-paper-probe.mjs --tag=before
//   ... --tag=after
//
// What it locks in:
//   1. The picker opens from the setup seat, a card selects, the detail card paints, and the
//      portrait / detail element screenshots cover PC and phone sizes (1568x765, 1280x720,
//      390x844, 380x675, 360x780, 844x390 landscape).
//   2. No sideways overflow on the page or inside the detail card.
//   3. Long names / long skills / long bios (rumpel, lamp_genie, kalulu, condor) keep their
//      name, skill head and body inside the card.
//   4. The picker still works: select, region filter + reset, random, close.
//   5. Paper-look contract (after only): no shield/sparkles emoji and no ✓ in cards or the
//      detail, the detail paints on paper stock (computed background is the cream token),
//      and every visible text pair in the card clears 4.5:1.
//
// The dev server is spawned on its own port and killed in `finally`; the shared browser lock
// is held by the caller. Artifacts: .tmp/char-card/<tag>/ (screenshots + report.json).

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
const PORT = Number(args.get('port') ?? 5190);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/char-card', TAG);
const SHOT = { timeout: 60_000, animations: 'disabled' };

const VIEWPORTS = [
  { name: 'pc-1568x765', width: 1568, height: 765, dsf: 1, mobile: false },
  { name: 'pc-1280x720', width: 1280, height: 720, dsf: 1, mobile: false },
  { name: 'phone-390x844', width: 390, height: 844, dsf: 2, mobile: true },
  { name: 'phone-380x675', width: 380, height: 675, dsf: 2, mobile: true },
  { name: 'phone-360x780', width: 360, height: 780, dsf: 2, mobile: true },
  { name: 'phone-844x390', width: 844, height: 390, dsf: 2, mobile: true },
];

// Longest name (12), longest skill (10), longest bio (40) and a second long skill/bio.
const LONG_CHARS = ['rumpel', 'lamp_genie', 'kalulu', 'condor'];
const LONG_SHOTS = new Set(['pc-1280x720', 'phone-390x844']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const failures = [];
const consoleErrors = [];

function check(ok, label, detail = '') {
  const entry = { ok, label, detail };
  checks.push(entry);
  if (!ok) {
    failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    console.log(`ok   ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function waitFor(page, fn, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch (error) {
      last = error;
    }
    await sleep(80);
  }
  throw new Error(`timeout: ${label}${last ? ` (${last.message})` : ''}`);
}

async function startDev() {
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += String(chunk); });
  child.stderr.on('data', (chunk) => { log += String(chunk); });
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`dev server exited: ${log.slice(-800)}`);
    try {
      if ((await fetch(BASE, { signal: AbortSignal.timeout(900) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  child.kill('SIGTERM');
  throw new Error(`dev server did not start: ${log.slice(-800)}`);
}

async function openPicker(page) {
  await page.goto(`${BASE}?speed=8`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => page.locator('.title-menu-btn').first().isVisible(), 'title menu');
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => page.locator('.setup-screen').first().isVisible(), 'setup screen');
  await page.locator('.seat-card').first().locator('.seat-char').click();
  await waitFor(page, () => page.locator('.char-card').first().isVisible(), 'character cards', 120_000);
  await waitFor(page, () => page.locator('.char-card img').first().isVisible(), 'portrait paint', 120_000);
}

async function detailOpen(page) {
  const detail = page.locator('.char-detail');
  return detail.evaluate((el) => el.classList.contains('is-open'));
}

async function selectCard(page, characterId) {
  const compact = page.locator('.char-detail-compact');
  // A portrait-phone detail sheet covers the grid: collapse it before picking the next face.
  if (await compact.isVisible()) {
    if (await detailOpen(page)) {
      await compact.click();
      await sleep(120);
    }
  }
  const card = page.locator(`.char-card[data-character="${characterId}"]`);
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await waitFor(page, async () => (await page.locator('.char-detail-name').textContent()) !== null, `detail ${characterId}`);
  await sleep(140);
  if (await compact.isVisible()) {
    if (!(await detailOpen(page))) {
      await compact.click();
      await sleep(180);
    }
  }
  await waitFor(page, () => page.locator('.char-detail-body').isVisible(), `detail body ${characterId}`);
}

/** Client-side WCAG contrast audit over the text nodes that carry the card copy. */
async function auditContrast(page) {
  return page.evaluate(() => {
    const parse = (value) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match) return [0, 0, 0, 0];
      const parts = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    };
    const blend = (fg, bg) => {
      const a = fg[3];
      return [
        fg[0] * a + bg[0] * (1 - a),
        fg[1] * a + bg[1] * (1 - a),
        fg[2] * a + bg[2] * (1 - a),
        1,
      ];
    };
    const bgOf = (el) => {
      let node = el;
      let acc = [0, 0, 0, 0];
      while (node && node !== document.documentElement) {
        const layer = parse(getComputedStyle(node).backgroundColor);
        if (layer[3] > 0) acc = acc[3] > 0 ? blend(acc, layer) : layer;
        if (acc[3] >= 1) return acc;
        node = node.parentElement;
      }
      const page = parse(getComputedStyle(document.body).backgroundColor);
      return acc[3] > 0 ? blend(acc, page) : page;
    };
    const lum = (rgb) => {
      const c = rgb.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const targets = [
      '.char-detail-name',
      '.char-detail-current',
      '.char-detail-origin',
      '.char-detail-personality',
      '.char-detail-role',
      '.char-detail-perk-kind',
      '.char-detail-perk-label',
      '.char-detail-perk-desc',
      '.char-detail-profile summary',
      '.char-card-name',
      '.char-card-origin',
      '.char-card-perk-label',
      '.char-card-skill',
      '.char-card-role',
      '.char-card-current',
      '.char-card-taken',
    ];
    const rows = [];
    for (const selector of targets) {
      for (const el of document.querySelectorAll(selector)) {
        if (el.getClientRects().length === 0) continue;
        const style = getComputedStyle(el);
        const text = (el.textContent ?? '').trim();
        if (!text) continue;
        const fgRaw = parse(style.color);
        const bg = bgOf(el);
        const fg = fgRaw[3] < 1 ? blend(fgRaw, bg) : fgRaw;
        const size = Number.parseFloat(style.fontSize);
        const weight = Number.parseInt(style.fontWeight, 10) || 400;
        const large = size >= 24 || (weight >= 700 && size >= 18.66);
        const value = ratio(fg, bg);
        rows.push({
          selector,
          text: text.slice(0, 28),
          ratio: Math.round(value * 100) / 100,
          size,
          bold: weight >= 700,
          required: large ? 3 : 4.5,
          bg: bg.slice(0, 3).map((v) => Math.round(v)),
          fg: fg.slice(0, 3).map((v) => Math.round(v)),
        });
      }
    }
    return rows;
  });
}

async function auditEmoji(page) {
  return page.evaluate(() => {
    const roots = [...document.querySelectorAll('.char-detail, .char-card')];
    const bad = [];
    for (const root of roots) {
      if (root.getClientRects().length === 0) continue;
      const text = root.textContent ?? '';
      if (/\p{Extended_Pictographic}/u.test(text) || text.includes('✓')) {
        bad.push(text.replace(/\s+/g, ' ').trim().slice(0, 80));
      }
    }
    return bad;
  });
}

async function auditPaper(page) {
  return page.evaluate(() => {
    const rgb = (value) => (value.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    const detail = document.querySelector('.char-detail');
    if (!detail) return null;
    const style = getComputedStyle(detail);
    return {
      background: rgb(style.backgroundColor),
      color: rgb(style.color),
      borderRadius: Number.parseFloat(style.borderTopLeftRadius) || 0,
      backgroundImage: style.backgroundImage,
    };
  });
}

async function geometry(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const detail = document.querySelector('.char-detail');
    const rect = detail?.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: doc.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      detailScrollWidth: detail?.scrollWidth ?? 0,
      detailClientWidth: detail?.clientWidth ?? 0,
      detailRect: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height } : null,
      viewportHeight: window.innerHeight,
    };
  });
}

async function pageShot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), ...SHOT });
}

async function elementShot(page, selector, name) {
  const locator = page.locator(selector).first();
  await locator.scrollIntoViewIfNeeded();
  await locator.screenshot({ path: path.join(OUT, `${name}.png`), ...SHOT });
}

async function runOperations(page) {
  // Select: a new card drives the confirm button.
  const before = await page.locator('.char-card.is-previewed').getAttribute('data-character');
  const target = before === 'alice' ? 'sindbad' : 'alice';
  const targetCard = page.locator(`.char-card[data-character="${target}"]`);
  if (await targetCard.isVisible()) {
    await targetCard.click();
    await sleep(120);
  }
  const previewed = await page.locator('.char-card.is-previewed').getAttribute('data-character');
  check(previewed === target, '操作: カードを選ぶとプレビューが切り替わる', `${before} → ${previewed}`);
  check(await page.locator('.char-confirm').isEnabled(), '操作: 選ぶと確定ボタンが有効になる');

  // Filter: region chips narrow the count, reset restores it.
  const totalText = await page.locator('.char-count').textContent();
  await page.locator('[data-filter-key="region:japan"]').click();
  await sleep(160);
  const filteredText = await page.locator('.char-count').textContent();
  const filteredCount = await page.locator('.char-card').count();
  check(filteredText !== totalText && filteredCount > 0, '操作: 絞り込みで件数が変わる', `${totalText} → ${filteredText}`);
  await page.locator('.char-filter-reset').click();
  await sleep(160);
  const resetText = await page.locator('.char-count').textContent();
  check(resetText === totalText, '操作: 条件リセットで件数が戻る', `${filteredText} → ${resetText}`);

  // Random: the shuffle lands on another preview and keeps the confirm enabled.
  let changed = false;
  for (let attempt = 0; attempt < 4 && !changed; attempt += 1) {
    const beforeRandom = await page.locator('.char-card.is-previewed').getAttribute('data-character');
    await page.locator('.char-random').click();
    await sleep(900);
    const afterRandom = await page.locator('.char-card.is-previewed').getAttribute('data-character');
    changed = beforeRandom !== afterRandom;
  }
  check(changed, '操作: ランダムで別のキャラがプレビューされる');
  check(await page.locator('.char-confirm').isEnabled(), '操作: ランダム後も確定ボタンが有効');

  // Close: the modal exits.
  await page.locator('.modal-close').click();
  await waitFor(page, async () => !(await page.locator('.char-picker-modal').isVisible()), 'picker close', 10_000);
  check(true, '操作: 閉じるでキャラ選択が閉じる');
}

const dev = await startDev();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--force-color-profile=srgb'] });
const report = { tag: TAG, startedAt: new Date().toISOString(), viewports: [], checks, failures };

try {
  await mkdir(OUT, { recursive: true });
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.dsf,
      isMobile: vp.mobile,
      hasTouch: vp.mobile,
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => {
      consoleErrors.push(`${vp.name}: pageerror: ${error.message}`);
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/AudioContext|autoplay|play\(\) failed/i.test(text)) return;
      consoleErrors.push(`${vp.name}: console: ${text}`);
    });

    const row = { viewport: vp.name, characters: [] };
    report.viewports.push(row);
    try {
      await openPicker(page);
      await selectCard(page, 'momotaro');
      const geo = await geometry(page);
      row.geometry = geo;
      check(geo.docScrollWidth <= geo.innerWidth, `${vp.name}: 横はみ出しなし`, `doc ${geo.docScrollWidth} / ${geo.innerWidth}`);
      check(
        geo.detailScrollWidth <= geo.detailClientWidth + 1,
        `${vp.name}: 詳細カード内の横はみ出しなし`,
        `${geo.detailScrollWidth} / ${geo.detailClientWidth}`,
      );
      check(
        !!geo.detailRect && geo.detailRect.left >= -1 && geo.detailRect.right <= geo.innerWidth + 1,
        `${vp.name}: 詳細カードが画面内`,
        geo.detailRect ? `left ${Math.round(geo.detailRect.left)} right ${Math.round(geo.detailRect.right)}` : 'missing',
      );

      await pageShot(page, `${vp.name}-momotaro-page`);
      await elementShot(page, '.char-detail', `${vp.name}-momotaro-detail`);

      const scrollable = await page.locator('.char-detail').evaluate((el) => el.scrollHeight > el.clientHeight + 2);
      if (scrollable) {
        await page.locator('.char-detail').evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await sleep(120);
        await elementShot(page, '.char-detail', `${vp.name}-momotaro-detail-bottom`);
        await page.locator('.char-detail').evaluate((el) => { el.scrollTop = 0; });
      }

      const fit = await page.evaluate(() => {
        const detail = document.querySelector('.char-detail');
        const body = document.querySelector('.char-detail-body');
        if (!detail || !body || body.getClientRects().length === 0) return null;
        const card = detail.getBoundingClientRect();
        const content = body.getBoundingClientRect();
        const meta = [...document.querySelectorAll('.char-card-meta-text')]
          .filter((el) => el.getClientRects().length > 0)
          .map((el) => ({
            text: (el.textContent ?? '').trim(),
            clipped: el.scrollWidth > el.clientWidth + 1,
            fitsParent: el.getBoundingClientRect().right <= (el.closest('.char-card')?.getBoundingClientRect().right ?? Infinity) + 1,
          }));
        return {
          deadBottom: Math.round(card.bottom - content.bottom),
          meta,
        };
      });
      row.fit = fit;
      if (fit) {
        // 12px desktop / 8px mobile card padding; anything more is dead paper below the copy.
        check(fit.deadBottom <= 16, `${vp.name}: カード下に大きな空きなし`, `body差 ${fit.deadBottom}px`);
        const spill = fit.meta.filter((item) => !item.fitsParent);
        check(spill.length === 0, `${vp.name}: 一覧カードの特性・固有技が枠内`, spill.map((i) => i.text).join(' / '));
      }

      const compact = page.locator('.char-detail-compact');
      if (await compact.isVisible()) {
        await compact.click();
        await sleep(160);
        await pageShot(page, `${vp.name}-momotaro-closed`);
        await compact.click();
        await sleep(160);
      }

      if (TAG === 'after') {
        const emoji = await auditEmoji(page);
        check(emoji.length === 0, `${vp.name}: カードに絵文字・✓がない`, emoji.join(' | '));
        const paper = await auditPaper(page);
        check(
          !!paper && paper.background[0] >= 240 && paper.background[1] >= 230 && paper.background[2] >= 210,
          `${vp.name}: 詳細カードが紙の地`,
          paper ? `rgb(${paper.background.join(',')}) radius ${paper.borderRadius}` : 'missing',
        );
        const contrast = await auditContrast(page);
        row.contrast = contrast;
        const low = contrast.filter((item) => item.ratio < item.required);
        check(low.length === 0, `${vp.name}: 文字コントラスト 4.5:1 以上`, low.map((i) => `${i.selector}=${i.ratio}`).join(' '));
      }

      if (LONG_SHOTS.has(vp.name)) {
        for (const id of LONG_CHARS) {
          await selectCard(page, id);
          const cardAudit = await page.evaluate((characterId) => {
            const detail = document.querySelector('.char-detail');
            const name = document.querySelector('.char-detail-name')?.textContent ?? '';
            const label = document.querySelector('.char-detail-perk-label')?.textContent ?? '';
            const desc = document.querySelector('.char-detail-perk-desc')?.textContent ?? '';
            return {
              characterId,
              name,
              label,
              descLength: desc.length,
              overflowX: detail ? detail.scrollWidth > detail.clientWidth + 1 : true,
              nameFits: (() => {
                const el = document.querySelector('.char-detail-name');
                if (!el) return false;
                const range = document.createRange();
                range.selectNodeContents(el);
                const rect = range.getBoundingClientRect();
                const box = el.getBoundingClientRect();
                return rect.left >= box.left - 1 && rect.right <= box.right + 1;
              })(),
            };
          }, id);
          check(!cardAudit.overflowX, `${vp.name}: 長文 ${id} で横はみ出しなし`);
          check(cardAudit.nameFits, `${vp.name}: 長文 ${id} の名前が枠内`, cardAudit.name);
          row.characters.push(cardAudit);
          await elementShot(page, '.char-detail', `${vp.name}-long-${id}-detail`);
        }
      }

      if (vp.name === 'pc-1280x720') {
        await runOperations(page);
      }
    } catch (error) {
      failures.push(`${vp.name}: ${error.message}`);
      console.error(`FAIL ${vp.name}: ${error.stack ?? error.message}`);
      await pageShot(page, `${vp.name}-error`).catch(() => {});
    } finally {
      await context.close();
    }
  }

  check(consoleErrors.length === 0, 'ページエラー・コンソールエラーなし', consoleErrors.slice(0, 4).join(' | '));
} finally {
  report.finishedAt = new Date().toISOString();
  report.consoleErrors = consoleErrors;
  await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close();
  dev.kill('SIGTERM');
}

console.log(`\n${TAG}: ${checks.length - failures.length}/${checks.length} checks passed`);
if (failures.length) {
  console.error(`FAILURES (${failures.length}):\n${failures.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log('all checks passed');
}
