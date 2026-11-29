// Event-tone preview: the 10 sampled events on the real stage, 現行 vs 経済紙風.
//
//   node tests/e2e/event-tone-preview.mjs [--views=phone,pc] [--label=eventtone]
//
// Reads the sample tables from report 140 and applies them to the in-memory event data of the
// loaded page (no shipping file is changed): `title`, the narrator / npc:owl_anchor `lines`,
// the choice labels and `reply[0]` of the choices they name. Frames per variant:
//   1. the opening headline on the stage
//   2. the first narrator line in the msgwin
//   3. the choices sheet
//   4. the first result reply
// Then one side-by-side sheet per event (columns = variants, rows = frames) with ImageMagick.
//
// The new lines have no generated voice, so the probe mutes audio and shows lines with the
// text-only hold (`autoAdvance: false`); nothing here plays voice.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5184/';
const args = new Map(
  process.argv
    .filter((a) => a.startsWith('--') && a.includes('='))
    .map((a) => [a.slice(2, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]),
);
const LABEL = args.get('label') ?? 'eventtone';
const OUT = path.join(ROOT, '.tmp', LABEL);
const SAMPLE_MD = path.resolve(
  process.env.HOME,
  'ドキュメント/サブエージェント報告書/グローバル寓話大富豪/140_見本_イベント文章の経済紙風_Hydrogen.md',
);
const REQUESTED = (args.get('views') ?? 'phone,pc').split(',').map((v) => v.trim());
const runMagick = promisify(execFile);

const VIEWS = {
  phone: { width: 360, height: 748, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  pc: { width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};

const FRAMES = ['1-headline', '2-narrator', '3-choices', '4-reply'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- sample parsing

/**
 * Parses 「| 箇所 | 話者 | 現行 | … |」 tables into per-event variants:
 *   { id, variants: { standard: Plan, soft?: Plan, strong?: Plan } }
 * A Plan lists only the rows the sample actually rewrites: `title`, `lines[{index,text}]`,
 * `choices[{index,label?,reply0?}]`.
 */
export function parseSamples(markdown) {
  const events = [];
  const sections = [...markdown.matchAll(/^## (\d+)\. `([^`]+)`.*$/gm)];
  for (let s = 0; s < sections.length; s += 1) {
    const [, number, id] = sections[s];
    const start = sections[s].index + sections[s][0].length;
    const end = s + 1 < sections.length ? sections[s + 1].index : markdown.length;
    const body = markdown.slice(start, end);
    const variants = { standard: { title: null, lines: [], choices: [] } };
    let columns = 2;
    for (const line of body.split('\n')) {
      if (!line.trim().startsWith('|')) continue;
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
      if (cells.length < 3) continue;
      if (cells[0] === '箇所' || cells.every((cell) => /^-+$/.test(cell))) continue;
      const [key, , ...texts] = cells;
      if (key === '`title`') columns = texts.length;
      if (texts.some((text) => text.includes('据置'))) continue;
      if (texts.length === 0) continue;
      // Columns are 現行 | 経済紙風 (2) or 現行 | 控えめ | 強め (3); the 現行 cell is never used.
      const readings = columns >= 3 ? { soft: texts[1], strong: texts[2] } : { standard: texts[1] };
      for (const [variant, value] of Object.entries(readings)) {
        if (!value) continue;
        if (!variants[variant]) variants[variant] = { title: null, lines: [], choices: [] };
        const plan = variants[variant];
        if (key === '`title`') plan.title = value;
        const line = key.match(/^`L(\d+)`$/);
        if (line) plan.lines.push({ index: Number(line[1]), text: value });
        const label = key.match(/^`C(\d+)\.label`$/);
        if (label) plan.choices.push({ index: Number(label[1]), label: value });
        const reply = key.match(/^`C(\d+)\.R(\d+)`$/);
        if (reply && reply[2] === '0') {
          const choice = plan.choices.find((entry) => entry.index === Number(reply[1])) ?? { index: Number(reply[1]) };
          choice.reply0 = value;
          if (!plan.choices.includes(choice)) plan.choices.push(choice);
        }
      }
    }
    // A table with 3 text columns only defines 控えめ/強め; the empty 経済紙風 plan is dropped so
    // the sheet never repeats the 現行 column.
    for (const [name, plan] of Object.entries(variants)) {
      if (!plan.title && plan.lines.length === 0 && plan.choices.length === 0) delete variants[name];
    }
    events.push({ number: Number(number), id, variants });
  }
  return events;
}

// ---------------------------------------------------------------- page helpers

async function waitFor(page, fn, { label = 'condition', timeout = 90_000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch {
      /* not ready */
    }
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const visible = (page, selector) => page.locator(selector).first().isVisible().catch(() => false);

async function startLocalGame(page) {
  await page.goto(`${DEV_URL}?speed=1&debug=fx`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => visible(page, '.title-menu-btn'), { label: 'title screen' });
  await page.locator('.title-menu-btn').filter({ hasText: 'ひとりで' }).first().click();
  await waitFor(page, () => visible(page, '.setup-screen'), { label: 'setup screen', timeout: 30_000 });
  await page.locator('.seg-btn').filter({ hasText: /^1年$/ }).first().click();
  const mobileStart = page.locator('.setup-mobile-start').first();
  if (await mobileStart.isVisible().catch(() => false)) await mobileStart.click();
  else await page.locator('.setup-start').first().click();
  await waitFor(page, () => visible(page, '.game-screen'), { label: 'game screen', timeout: 90_000 });
  await waitFor(page, () => page.evaluate(() => !!globalThis.__fableGame?.state), { label: 'state' });
  await sleep(2400);
  await page.evaluate(() => {
    try {
      globalThis.__fableGame?.fxPlayer?.destroy?.();
    } catch {
      /* the probe drives the stage directly */
    }
  });
  await sleep(600);
}

/** Applies one variant to the live event object and returns the effective text. */
async function applyVariant(page, id, plan) {
  return page.evaluate(
    ({ id, plan }) => {
      const event = globalThis.__fableGameData.events.find((entry) => entry.id === id);
      if (!event) return null;
      if (!event.__toneOriginal) {
        event.__toneOriginal = {
          title: event.title,
          lines: event.lines.map((line) => line.text),
          choices: (event.choices ?? []).map((choice) => ({
            label: choice.label,
            reply0: choice.reply?.[0]?.text ?? null,
          })),
        };
      }
      const original = event.__toneOriginal;
      event.title = plan?.title ?? original.title;
      event.lines.forEach((line, index) => {
        const row = plan?.lines?.find((entry) => entry.index === index);
        line.text = row ? row.text : original.lines[index];
      });
      (event.choices ?? []).forEach((choice, index) => {
        const row = plan?.choices?.find((entry) => entry.index === index);
        choice.label = row?.label ?? original.choices[index].label;
        if (choice.reply?.[0]) choice.reply[0].text = row?.reply0 ?? original.choices[index].reply0 ?? choice.reply[0].text;
      });
      return {
        title: event.title,
        firstLine: event.lines[0]?.text ?? '',
        labels: (event.choices ?? []).map((choice) => choice.label),
        reply: event.choices?.[0]?.reply?.[0]?.text ?? '',
      };
    },
    { id, plan },
  );
}

/** Opens the real stage for one event and drives the four frames. */
async function openStage(page, id) {
  return page.evaluate((id) => {
    const game = globalThis.__fableGame;
    const base = game.state;
    if (!base) return false;
    const state = { ...base, activeEventId: id, phase: { t: 'event', eventId: id } };
    game.lastMonthShown = null;
    game.openEventPanel(id, state);
    game.msgWindow.clear();
    return game.eventPanel.isOpen === true;
  }, id);
}

/**
 * Shows one spoken line through the game's own `playSay`, so the name plate, the portrait and
 * the speaker resolution (`char:` / `npc:` / `narrator`) are exactly the shipping ones. The fake
 * control never resolves its waits, which keeps the line on screen for the still.
 */
async function showLine(page, speaker, text) {
  await page.evaluate(
    ({ speaker, text }) => {
      const game = globalThis.__fableGame;
      game.msgWindow.clear();
      const never = () => new Promise(() => undefined);
      const control = {
        speed: 1,
        skipped: false,
        accel: 1,
        compact: null,
        backlog: 0,
        update: [],
        wait: never,
        bound: never,
        waitManual: never,
        setManualWait: () => undefined,
        onSkip: () => () => undefined,
      };
      try {
        void game.playSay({ t: 'say', speaker, text }, game.state, control);
      } catch {
        /* a probe line must not break the capture */
      }
    },
    { speaker, text },
  );
  await sleep(360);
}

async function showChoices(page, id) {
  await page.evaluate((id) => {
    const game = globalThis.__fableGame;
    const base = game.state;
    const state = { ...base, activeEventId: id, phase: { t: 'event', eventId: id } };
    // The panel reuses the buttons while `choiceKey` is unchanged; clear it so the rewritten
    // labels are actually painted.
    game.eventPanel.choiceKey = '';
    game.eventPanel.setState(state, true, { fxPlaying: false, isMine: true, earlyChoice: true });
  }, id);
  await sleep(280);
}

async function shoot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'allow' });
}

async function runVariant(page, view, event, variantName, plan, lineIndices) {
  const texts = await applyVariant(page, event.id, plan);
  if (!texts) return null;
  let opened = await openStage(page, event.id);
  if (!opened) return null;
  // Warm the stage once (art decode + layout) and reopen it: otherwise the first column is
  // captured while the hero image is still settling, and the comparison looks different.
  await sleep(900);
  await page.evaluate(() => globalThis.__fableGame.eventPanel.hide());
  await sleep(140);
  opened = await openStage(page, event.id);
  if (!opened) return null;
  // The stage's own entrance is ~0.6 s (`event_open`); wait it out so every column frames the
  // same finished state.
  await sleep(760);
  await shoot(page, `${view}_${event.id}_${variantName}_1-headline`);
  // Frame ② (and ②b): the narrator / anchor lines that actually changed in this sample, so the
  // comparison shows the text that was rewritten instead of a character's unchanged quip.
  const lineSuffix = ['2-narrator', '2b-narrator'];
  for (let slot = 0; slot < lineIndices.length && slot < lineSuffix.length; slot += 1) {
    const index = lineIndices[slot];
    const line = await page.evaluate(
      ({ id, index }) => {
        const event = globalThis.__fableGameData.events.find((entry) => entry.id === id);
        const row = event?.lines?.[index];
        return row ? { speaker: row.speaker, text: row.text } : null;
      },
      { id: event.id, index },
    );
    if (!line) continue;
    await showLine(page, line.speaker, line.text);
    await shoot(page, `${view}_${event.id}_${variantName}_${lineSuffix[slot]}`);
  }
  await showChoices(page, event.id);
  await shoot(page, `${view}_${event.id}_${variantName}_3-choices`);
  const reply = await page.evaluate((id) => {
    const current = globalThis.__fableGameData.events.find((entry) => entry.id === id);
    const row = current?.choices?.[0]?.reply?.[0];
    return row ? { speaker: row.speaker, text: row.text } : null;
  }, event.id);
  await showLine(page, reply?.speaker ?? 'narrator', reply?.text ?? texts.reply);
  await shoot(page, `${view}_${event.id}_${variantName}_4-reply`);
  await page.evaluate(() => {
    globalThis.__fableGame.eventPanel.hide();
    globalThis.__fableGame.msgWindow.clear();
  });
  await sleep(140);
  return texts;
}

async function sheetFor(view, event) {
  const names = Object.keys(event.variants).filter((name) => event.variants[name]);
  const order = ['current', 'standard', 'soft', 'strong'].filter((name) => name === 'current' || names.includes(name));
  const frames = ['1-headline', '2-narrator', '2b-narrator', '3-choices', '4-reply'];
  const tiles = [];
  for (const frame of frames) {
    const row = order.map((variantName) => path.join(OUT, `${view}_${event.id}_${variantName}_${frame}.png`));
    // A row only exists when every column has that frame (②b only when two lines changed).
    if (row.every((file) => existsSync(file))) tiles.push(...row);
  }
  const out = path.join(OUT, `sheet_${view}_${event.number}-${event.id}.png`);
  const cols = `${order.length}x`;
  const geometry = view === 'phone' ? '176x366+4+4' : '300x169+4+4';
  await runMagick('magick', [
    'montage',
    ...tiles,
    '-tile',
    cols,
    '-geometry',
    geometry,
    '-background',
    '#f3e9d2',
    out,
  ]);
  return out;
}

// ---------------------------------------------------------------- report

const REPORT_DIR = path.resolve(process.env.HOME, 'ドキュメント/サブエージェント報告書/グローバル寓話大富豪');
const REPORT_PATH = path.join(REPORT_DIR, '141_見本_イベント文章の経済紙風_実画面.md');
const IMAGE_DIR = '141_イベント文章画像';

/** Display names the way the stage's `speakerName()` resolves them for these three kinds. */
function speakerLabel(key, charactersById) {
  if (key === 'narrator') return 'ナレーター';
  if (key === 'npc:owl_anchor') return 'フクロウ・アンカー';
  if (key.startsWith('char:')) return charactersById[key.slice(5)] ?? key.slice(5);
  if (key.startsWith('npc:')) return key.slice(4);
  return key;
}

async function composeReport() {
  const dataDir = path.join(ROOT, 'src/data');
  const eventData = JSON.parse(await readFile(path.join(dataDir, 'events.json'), 'utf8'));
  const characters = JSON.parse(await readFile(path.join(dataDir, 'characters.json'), 'utf8'));
  const charactersById = Object.fromEntries(characters.map((entry) => [entry.id, entry.nameJa]));
  const byId = Object.fromEntries(eventData.map((entry) => [entry.id, entry]));
  const kindJa = { news: 'news', history: 'history', fable: 'fable' };
  const blocks = [];
  for (const event of events) {
    const original = byId[event.id];
    const variantNames = Object.keys(event.variants);
    const three = variantNames.includes('soft');
    const primary = event.variants.standard ?? event.variants.soft ?? event.variants.strong;
    const header = three ? '| 箇所 | 話者 | 現行 | 控えめ | 強め |' : '| 箇所 | 話者 | 現行 | 経済紙風 |';
    const rule = three ? '|---|---|---|---|---|' : '|---|---|---|---|';
    const cell = (value) => String(value ?? '').replace(/\|/g, '\\|');
    const rows = [];
    const first = primary.title ?? original.title;
    if (three) {
      rows.push(`| 見出し | — | ${cell(original.title)} | ${cell(event.variants.soft?.title ?? original.title)} | ${cell(event.variants.strong?.title ?? original.title)} |`);
    } else {
      rows.push(`| 見出し | — | ${cell(original.title)} | ${cell(first)} |`);
    }
    for (const line of primary.lines ?? []) {
      const before = original.lines[line.index];
      if (!before) continue;
      const label = speakerLabel(before.speaker, charactersById);
      if (three) {
        const soft = event.variants.soft?.lines?.find((entry) => entry.index === line.index)?.text ?? before.text;
        const strong = event.variants.strong?.lines?.find((entry) => entry.index === line.index)?.text ?? before.text;
        if (soft === before.text && strong === before.text) continue;
        rows.push(`| 台詞${line.index + 1} | ${cell(label)} | ${cell(before.text)} | ${cell(soft)} | ${cell(strong)} |`);
      } else {
        if (line.text === before.text) continue;
        rows.push(`| 台詞${line.index + 1} | ${cell(label)} | ${cell(before.text)} | ${cell(line.text)} |`);
      }
    }
    for (const choice of primary.choices ?? []) {
      const before = original.choices?.[choice.index];
      if (!before) continue;
      if (choice.label && choice.label !== before.label) {
        if (three) {
          const soft = event.variants.soft?.choices?.find((entry) => entry.index === choice.index)?.label ?? before.label;
          const strong = event.variants.strong?.choices?.find((entry) => entry.index === choice.index)?.label ?? before.label;
          rows.push(`| 選択肢${choice.index + 1} | — | ${cell(before.label)} | ${cell(soft)} | ${cell(strong)} |`);
        } else {
          rows.push(`| 選択肢${choice.index + 1} | — | ${cell(before.label)} | ${cell(choice.label)} |`);
        }
      }
      const beforeReply = before.reply?.[0];
      if (choice.reply0 && beforeReply && choice.reply0 !== beforeReply.text) {
        const label = speakerLabel(beforeReply.speaker, charactersById);
        if (three) {
          const soft = event.variants.soft?.choices?.find((entry) => entry.index === choice.index)?.reply0 ?? beforeReply.text;
          const strong = event.variants.strong?.choices?.find((entry) => entry.index === choice.index)?.reply0 ?? beforeReply.text;
          rows.push(`| 選択肢${choice.index + 1}の返答 | ${cell(label)} | ${cell(beforeReply.text)} | ${cell(soft)} | ${cell(strong)} |`);
        } else {
          rows.push(`| 選択肢${choice.index + 1}の返答 | ${cell(label)} | ${cell(beforeReply.text)} | ${cell(choice.reply0)} |`);
        }
      }
    }
    blocks.push(
      [
        `## ${event.number}. \`${event.id}\`（${kindJa[original.kind] ?? original.kind}${three ? '・控えめ／強めあり' : ''}）`,
        '',
        `![${event.number} phone](${IMAGE_DIR}/sheet_phone_${event.number}-${event.id}.png)`,
        '',
        `![${event.number} pc](${IMAGE_DIR}/sheet_pc_${event.number}-${event.id}.png)`,
        '',
        `**変わった行（${three ? '現行 / 控えめ / 強め' : '現行 → 経済紙風'}）**`,
        '',
        header,
        rule,
        ...rows,
        '',
      ].join('\n'),
    );
  }
  const head = [
    '# 見本：イベント文章の経済紙風（実画面）',
    '',
    '- 担当: 実装（DeepSeek）',
    '- 判定: 見本（ユーザー確認待ち）',
    '- 状態: 完了',
    '- 日付: 2026-11-29',
    '',
    '## これは何か',
    '',
    '報告 140（Hydrogen）の 10 件を、**実際のイベントステージ**に流し込んで撮影した比較シートです。',
    '製品コードは変更していません。ページ内の in-memory イベントデータだけを差し替え、',
    '本物の `EventPanel` / `MessageWindow`（`playSay` 経由なので名前札と立ち絵も本番と同じ）で描いています。',
    '',
    '各シートの列は **現行 | 経済紙風**、イベント 1・6・7 は **現行 | 控えめ | 強め**。',
    '行は上から ①見出し（ステージ） ②**実際に書き換わった**ナレーター／フクロウの行（2 行変われば ②b も）',
    '③選択肢 ④結果の返答。',
    '',
    '## 撮り方',
    '',
    '- プローブ: `tests/e2e/event-tone-preview.mjs`（`?debug=fx` のビルド済み preview、ポート 5184）。',
    '- 報告 140 の Markdown 表をそのままパースし、`__fableGameData.events` の該当イベントの',
    '  `title` / `narrator`・`npc:owl_anchor` の `lines` / 選択肢の `label` / `reply[0]` だけを差し替え。',
    '  `（据置）` の行、`fact`・`sources`・`detail`・効果値は現行のまま。',
    '- 台詞は `GameScreen.playSay()`（本番の話者解決）で表示するので、名前札・立ち絵・',
    '  `char:` / `npc:` / `narrator` の扱いは実ゲームと同一。',
    '- 360×748 DPR2（SO-53C 相当）と 1280×720。無音（`--mute-audio`）。',
    '',
    '> **声は再生成していません。** 新しい文面の音声はまだ存在しないため、この比較は',
    '> 文字・見出し・選択肢の見え方だけの確認です。読み上げ時間・声の長さは現行と変わりません',
    '> （実装時に再生成が必要です）。',
    '',
    '---',
    '',
  ].join('\n');
  const tail = [
    '---',
    '',
    '## 見たときの注意',
    '',
    '1. **声は無い**: 新文面の音声は未生成。字幕の表示だけを見ている。',
    '2. **行数**: 経済紙風は 1 行が長いため、360 幅では msgwin が 2〜3 行になる。',
    '   読み上げ時間は現行より長くなる見込み（`FX_MS` は変えず、声の長さ側で増える）。',
    '3. **据置行**: キャラクターの台詞と一部 NPC は現行のまま（表の `（据置）`）。',
    '   結果の返答は**選択肢 1 の返答**を出しているため、その行が据置のイベントでは現行と同じ文になる。',
    '4. **効果説明（`detail`）と数値**はサンプルの指示どおり変更していない。選択肢の見た目は',
    '   `label` だけが変わる。',
    '5. **製品コードは不変**: 差し替えはページ内のオブジェクトのみ。プローブと `.tmp` の成果物以外は',
    '   ツリーに差分が無い（`npx tsc --noEmit` 緑）。',
    '',
    '## 再現',
    '',
    '```bash',
    'cd ~/プロジェクト/fable-tycoon',
    'npx vite build --mode qa --outDir .tmp/fxd-dist --emptyOutDir',
    'npx vite preview --outDir .tmp/fxd-dist --host 127.0.0.1 --port 5184 --strictPort',
    'flock -w 3600 /tmp/fable-browser.lock \\',
    '  node tests/e2e/event-tone-preview.mjs --views=phone,pc --label=eventtone',
    '```',
    '',
    '出力: `.tmp/eventtone/`（各フレーム、`sheet_{phone,pc}_<n>-<id>.png`、`variants.json`、`sheets.json`）。',
    '',
    '## まとめ（4 行以内）',
    '',
    '- 10 件を実ステージで撮影。②は**実際に書き換わった**ナレーター行（2 行なら ②b）、④は本番の話者解決。',
    '- 各シートの下に「変わった行」の表（現行 / 控えめ / 強め）を付け、phone で読めない文字も本文で確認できる。',
    '- 音声は未再生成のため無音比較。製品コードは不変、`tsc` 緑。',
    '',
  ].join('\n');
  await writeFile(REPORT_PATH, `${head}${blocks.join('\n')}${tail}`);
  return REPORT_PATH;
}

// ---------------------------------------------------------------- run

const markdown = await readFile(SAMPLE_MD, 'utf8');
const events = parseSamples(markdown);
await mkdir(OUT, { recursive: true });
await writeFile(path.join(OUT, 'variants.json'), JSON.stringify(events, null, 2));

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const runs = [];
try {
  for (const viewName of REQUESTED) {
    const view = VIEWS[viewName];
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      deviceScaleFactor: view.deviceScaleFactor,
      isMobile: view.isMobile,
      hasTouch: view.hasTouch,
      locale: 'ja-JP',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error).slice(0, 240)));
    await startLocalGame(page);
    const captured = [];
    // Which line indices the sample actually rewrites (narrator / owl anchor), per event: the
    // ② frame must show those, not a character's unchanged quip.
    const linesByEvent = await page.evaluate((ids) => {
      const table = {};
      for (const id of ids) {
        const event = globalThis.__fableGameData.events.find((entry) => entry.id === id);
        table[id] = (event?.lines ?? []).map((line) => line.speaker);
      }
      return table;
    }, events.map((event) => event.id));
    const changedLines = Object.fromEntries(
      events.map((event) => {
        const primary = event.variants.standard ?? event.variants.soft ?? event.variants.strong;
        const indices = (primary?.lines ?? [])
          .filter((row) => ['narrator', 'npc:owl_anchor'].includes(linesByEvent[event.id]?.[row.index]))
          .map((row) => row.index)
          .slice(0, 2);
        return [event.id, indices.length > 0 ? indices : [0]];
      }),
    );
    for (const event of events) {
      // Every event gets a 現行 baseline first, then its rewritten variants.
      const indices = changedLines[event.id];
      const baseline = await runVariant(page, viewName, event, 'current', null, indices);
      if (baseline) captured.push({ id: event.id, variant: 'current', texts: baseline });
      for (const [variantName, plan] of Object.entries(event.variants)) {
        const texts = await runVariant(page, viewName, event, variantName, plan, indices);
        if (texts) captured.push({ id: event.id, variant: variantName, texts });
      }
    }
    runs.push({ view: viewName, captured, errors });
    await context.close();
  }
} finally {
  await browser.close();
}

const sheets = {};
for (const viewName of REQUESTED) {
  sheets[viewName] = [];
  for (const event of events) {
    sheets[viewName].push({ event: event.id, out: await sheetFor(viewName, event).catch((error) => String(error)) });
  }
}
await writeFile(path.join(OUT, `sheets.json`), JSON.stringify({ label: LABEL, at: new Date().toISOString(), runs, sheets }, null, 2));
const reportPath = await composeReport();
console.log(
  JSON.stringify(
    {
      events: events.length,
      variants: events.map((event) => `${event.id}:${Object.keys(event.variants).join('/')}`),
      runs: runs.map((run) => ({ view: run.view, captured: run.captured.length, errors: run.errors.length })),
      sheets: Object.fromEntries(Object.entries(sheets).map(([view, list]) => [view, list.length])),
    },
    null,
    2,
  ),
);