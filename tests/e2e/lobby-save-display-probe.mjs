// Report 173f: lobby comm FAB contrast (G9), save-manager footer visibility (G10) and
// duplicate-aware import (G11).
//
//   /usr/bin/flock -w 3600 /tmp/fable-browser2.lock \
//     node tests/e2e/lobby-save-display-probe.mjs --tag=after
//
// Artifacts: .tmp/e2e/lobby-save/<tag>/{*.png,report.json}.

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Map(
  process.argv
    .filter((arg) => arg.startsWith('--') && arg.includes('='))
    .map((arg) => [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]),
);
const TAG = (args.get('tag') ?? 'run').replace(/[^A-Za-z0-9_-]/g, '') || 'run';
const PORT = Number(args.get('port') ?? 5202);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = path.join(ROOT, '.tmp/e2e/lobby-save', TAG);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const failures = [];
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
      if ((await fetch(BASE, { signal: AbortSignal.timeout(1000) })).ok) return child;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  child.kill('SIGTERM');
  throw new Error('vite did not start');
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), timeout: 60_000, animations: 'disabled' });
}

const CONTRAST_JS = `(fg, bg) => {
  const lum = (css) => {
    const [r, g, b] = css.match(/\\d+(\\.\\d+)?/g).slice(0, 3).map(Number).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}`;

/** Builds the real lobby FABs (ChatPanel + emote button) inside `.lobby-comm-slot`. */
async function buildLobbyFabs(page) {
  await page.evaluate(async (contrastSrc) => {
    const contrast = eval(contrastSrc);
    const { ChatPanel } = await import('/src/ui/components/chatPanel.ts');
    const { uiIcon } = await import('/src/ui/dom.ts');
    const chat = new ChatPanel({
      session: {},
      canChat: () => true,
      seatInfo: () => ({ name: '', characterId: null, color: '#fff' }),
      isMuted: () => false,
      showChat: () => true,
    });
    const emote = document.createElement('button');
    emote.className = 'comm-fab emote-fab';
    emote.setAttribute('type', 'button');
    emote.append(uiIcon('emote', '😏', 'comm-fab-icon'));
    const slot = document.createElement('div');
    slot.className = 'lobby-comm-slot lobby-comm-bottom';
    slot.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9999';
    slot.append(chat.fab, emote);
    document.body.append(slot);
    window.__probeContrast = contrast;
  }, CONTRAST_JS);
}

async function measureLobby(page) {
  return page.evaluate(() => {
    const out = [];
    for (const fab of document.querySelectorAll('.lobby-comm-slot .comm-fab')) {
      const icon = fab.querySelector('.comm-fab-icon');
      const fg = getComputedStyle(icon).color;
      const bg = getComputedStyle(fab).backgroundColor;
      out.push({
        cls: fab.className,
        iconColor: fg,
        background: bg,
        contrast: Math.round(window.__probeContrast(fg, bg) * 100) / 100,
        svg: !!icon.querySelector('svg'),
      });
    }
    return out;
  });
}

/** Seeds a manual save in slot 2 and an auto save of the same run; returns the export text. */
async function seedAndExport(page) {
  return page.evaluate(async () => {
    localStorage.clear();
    const store = await import('/src/net/saveStore.ts');
    const state = {
      version: 1, year: 5, month: 4, round: 1, current: 0,
      phase: { t: 'turn_start' },
      config: { years: 20, players: [] },
      players: [
        { id: 0, name: 'あなた', characterId: 'momotaro', isCpu: false, cpuLevel: 2, cash: 500, nodeId: 'c:tokyo', cards: [], skipTurns: 0, goals: 0 },
      ],
      owner: {}, priceMod: {}, industryMods: [], destination: 'paris',
      piper: { holder: null, level: 1, heldTurns: 0 }, usedOnceEvents: [], activeEventId: null,
      assetHistory: [], cityMods: [],
    };
    const room = JSON.stringify({
      v: 1, roomId: 'LOCAL', status: 'playing',
      settings: { years: 20, turnSeconds: 0, visibility: 'private' },
      seats: [{ index: 0, kind: 'human', name: 'P0' }],
      state,
    });
    store.writeManualSave({ slot: 2, gameId: 'probe-game', room, state, context: { mode: 'solo', years: 20, label: 'スロット2' } });
    store.writeAutoSave({ gameId: 'probe-game', room, state, context: { mode: 'solo', years: 20, label: '' }, createdAt: Date.now() });
    const exported = store.exportSaves();
    return exported.ok ? exported.text : '';
  });
}

async function openManager(page) {
  await page.evaluate(async () => {
    const { ModalHost, ToastHost } = await import('/src/ui/dom.ts');
    const { openSaveManager } = await import('/src/ui/components/saveSlots.ts');
    const modal = new ModalHost();
    modal.el.style.pointerEvents = 'auto';
    const toasts = new ToastHost();
    document.body.append(modal.el, toasts.el);
    window.__probeModal = modal;
    window.__probeToasts = toasts;
    openSaveManager({ modal, toasts, onLoad: () => false });
  });
  await page.locator('.save-manager').waitFor({ timeout: 15_000 });
  await sleep(500);
}

async function measureFooter(page) {
  return page.evaluate(() => {
    const body = document.querySelector('.modal-body');
    const footer = document.querySelector('.save-footer');
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1), height: +b.height.toFixed(1) };
    };
    return {
      innerHeight,
      body: body ? { ...rect(body), scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight } : null,
      footer: rect(footer),
      visible: !!footer && rect(footer).top >= 0 && rect(footer).bottom <= innerHeight + 1,
      position: footer ? getComputedStyle(footer).position : null,
    };
  });
}

const report = { tag: TAG, checks, failures, viewports: {} };
await mkdir(OUT, { recursive: true });
const server = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--disable-dev-shm-usage'] });
try {
  for (const [name, view] of [
    ['pc', { viewport: { width: 1568, height: 765 }, deviceScaleFactor: 1 }],
    ['phoneV', { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
    ['phoneH', { ...devices['iPhone 13 landscape'], viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
  ]) {
    const ctx = await browser.newContext({ ...view, locale: 'ja-JP' });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await sleep(1200);

    // ---------------------------------------------------------- G9
    await buildLobbyFabs(page);
    const fabs = await measureLobby(page);
    await shot(page, `g9-lobby-${name}`);
    check(`G9 ${name}: ロビー FAB のアイコンが読める`, fabs.length >= 1 && fabs.every((f) => f.contrast >= 4.5 && f.svg), JSON.stringify(fabs));
    await page.evaluate(() => document.querySelector('.lobby-comm-slot')?.remove());

    // ---------------------------------------------------------- G10 / G11 (PC only for the import flow)
    const exportText = await seedAndExport(page);
    await openManager(page);
    const footer = await measureFooter(page);
    await shot(page, `g10-save-${name}`);
    check(`G10 ${name}: 入出力ボタンが最初から見える`, footer.visible && footer.position === 'sticky', JSON.stringify(footer));

    if (name === 'pc') {
      // G11 preview: the manual save is already registered, the auto save was deleted from the
      // index so it is importable. The confirm must say 1 import / 1 duplicate.
      await page.evaluate(async () => {
        const store = await import('/src/net/saveStore.ts');
        const auto = store.listSaves().find((save) => save.kind === 'auto');
        if (auto) store.deleteSave(auto.id);
      });
      const fileInput = page.locator('.save-file-input');
      await fileInput.setInputFiles({ name: 'fable-saves.json', mimeType: 'application/json', buffer: Buffer.from(exportText) });
      await page.locator('.save-import-confirm').waitFor({ timeout: 10_000 });
      await sleep(400); // let the modal-pop animation finish before the screenshot
      const confirm = await page.evaluate(() => ({
        text: document.querySelector('.save-import-confirm')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        buttons: [...document.querySelectorAll('.save-import-confirm button')].map((b) => b.textContent.trim()),
      }));
      await shot(page, 'g11-confirm-pc');
      check('G11 取り込み前に件数と重複数を表示', /2 件/.test(confirm.text) && /1 件を取り込みます/.test(confirm.text) && /1 件は同じゲームID・保存時刻/.test(confirm.text), JSON.stringify(confirm));
      await page.locator('.save-import-confirm button', { hasText: '取り込む' }).click();
      await sleep(900);
      const after = await page.evaluate(async () => {
        const store = await import('/src/net/saveStore.ts');
        return {
          feedback: document.querySelector('.save-feedback')?.textContent?.trim() ?? '',
          saves: store.listSaves().map((save) => save.id),
        };
      });
      await shot(page, 'g11-after-pc');
      check('G11 重複を登録しない（1件のみ取り込み）', /1 件のセーブを読み込みました/.test(after.feedback) && /1 件は同じセーブがあるため飛ばしました/.test(after.feedback), JSON.stringify(after));
      check('G11 スロットが増えすぎない', after.saves.length === 2, JSON.stringify(after.saves));

      // Second import of the same file: everything is now registered, so no dialog appears.
      await fileInput.setInputFiles({ name: 'fable-saves.json', mimeType: 'application/json', buffer: Buffer.from(exportText) });
      await sleep(900);
      const again = await page.evaluate(() => ({
        confirm: !!document.querySelector('.save-import-confirm'),
        feedback: document.querySelector('.save-feedback')?.textContent?.trim() ?? '',
        toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()),
      }));
      await shot(page, 'g11-again-pc');
      check('G11 2回目は全て重複として取り込まない', !again.confirm && /同じセーブが既に 2 件あるため、取り込みませんでした/.test(`${again.feedback} ${again.toasts.join(' ')}`), JSON.stringify(again));
      report.viewports.g11 = { confirm, after, again };
    }
    report.viewports[name] = { fabs, footer };
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

await writeFile(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ tag: TAG, checks, failures }, null, 1));
if (failures.length > 0) process.exitCode = 1;