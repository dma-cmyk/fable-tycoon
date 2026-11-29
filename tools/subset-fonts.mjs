#!/usr/bin/env node
/**
 * Build the headline webfont subset.
 *
 * The theme uses Shippori Mincho B1 ExtraBold for headings only (body text stays on the
 * platform gothic, which costs no bytes). Shipping the full 15 MB face is out of the
 * question on the SO-53C, so the subset is built from the characters the game actually
 * sets in the display face:
 *
 *   1. `.tmp/fonts/headline-runtime.txt` — written by `tests/e2e/theme-shots.mjs`, which
 *      walks every screen and records the text of every element whose computed
 *      font-family resolves to the headline face. This is the authoritative set.
 *   2. `tools/headline-chars.txt` — committed fallback covering the static chrome, so a
 *      clean checkout without a browser still builds a usable font.
 *   3. Titles and names from `src/data/*.json` (events, cities, characters, cards, realms,
 *      board), so a newly added event title never falls back mid-word.
 *
 * Re-run after data or UI copy changes:
 *   node tools/subset-fonts.mjs
 *   node tools/subset-fonts.mjs --print-missing   # only report coverage gaps
 *
 * Requires fonttools:  python3 -m venv .tmp/fontenv && .tmp/fontenv/bin/pip install fonttools brotli
 * Override the interpreter with PYFTSUBSET=/path/to/pyftsubset.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * Noto Serif JP (OFL) at weight 800. Its glyf outlines land ~25% smaller than the
 * CFF Shippori Mincho subset for the same charset, which is what keeps the phone
 * headline payload under the 300 KB budget (255 KB vs 346 KB measured 2026-11-29).
 */
const SOURCE_URL = 'https://raw.githubusercontent.com/google/fonts/main/ofl/notoserifjp/NotoSerifJP%5Bwght%5D.ttf';
const VARIABLE = path.join(ROOT, 'tools/fonts-src/NotoSerifJP-variable.ttf');
const SOURCE = path.join(ROOT, 'tools/fonts-src/NotoSerifJP-wght800.ttf');
const OUT = path.join(ROOT, 'public/fonts/noto-serif-jp-800.woff2');
const RUNTIME_CHARS = path.join(ROOT, '.tmp/fonts/headline-runtime.txt');
const SHOT_RUNTIME_DIR = path.join(ROOT, '.tmp/e2e/report119/after');
const STATIC_CHARS = path.join(ROOT, 'tools/headline-chars.txt');
const BUDGET = 300 * 1024;

const args = new Set(process.argv.slice(2));

/** Pull every `<field>` string out of an arbitrary JSON tree. */
function collectFields(node, fields, into) {
  if (Array.isArray(node)) {
    for (const item of node) collectFields(item, fields, into);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && fields.has(key)) into.add(value);
    else collectFields(value, fields, into);
  }
}

const DATA_FIELDS = new Set(['title', 'name', 'label', 'heading', 'short', 'display', 'suffix', 'unit']);
const chars = new Set();

function addText(text) {
  for (const ch of text) {
    if (ch === '\n' || ch === '\t' || ch === '\r') continue;
    chars.add(ch);
  }
}

if (existsSync(RUNTIME_CHARS)) addText(readFileSync(RUNTIME_CHARS, 'utf8'));
// `tests/e2e/theme-shots.mjs` writes one dump per viewport; merge them when present.
if (existsSync(SHOT_RUNTIME_DIR)) {
  for (const file of readdirSync(SHOT_RUNTIME_DIR)) {
    if (!/^headline-runtime-.*\.txt$/.test(file)) continue;
    addText(readFileSync(path.join(SHOT_RUNTIME_DIR, file), 'utf8'));
  }
}
if (existsSync(STATIC_CHARS)) addText(readFileSync(STATIC_CHARS, 'utf8'));

const dataDir = path.join(ROOT, 'src/data');
for (const file of readdirSync(dataDir).filter((name) => name.endsWith('.json'))) {
  const strings = new Set();
  collectFields(JSON.parse(readFileSync(path.join(dataDir, file), 'utf8')), DATA_FIELDS, strings);
  for (const text of strings) addText(text);
}

// Keep the ASCII range whole: headings carry numbers, `×`, `%`, dashes and Latin names.
for (let code = 0x20; code <= 0x7e; code += 1) chars.add(String.fromCodePoint(code));
addText('　、。・「」『』（）［］｛｝【】〈〉《》〜～：；！？…‥——–ー／％＋－×÷＝′″°¥＄＃＆＊＠→←↑↓●○◆◇■□▲△▼▽★☆♪〒©®™');

const sorted = [...chars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
const text = sorted.join('');
mkdirSync(path.join(ROOT, '.tmp/fonts'), { recursive: true });
writeFileSync(path.join(ROOT, '.tmp/fonts/headline-chars.txt'), text);

const cjk = sorted.filter((ch) => {
  const code = ch.codePointAt(0);
  return (code >= 0x3040 && code <= 0x30ff) || (code >= 0x4e00 && code <= 0x9fff);
});
console.log(`[fonts] ${sorted.length} glyphs (${cjk.length} kana/kanji) from runtime + data + chrome`);

if (args.has('--print-missing')) process.exit(0);

async function ensureSource() {
  const fonttoolsCli = path.join(path.dirname(pyftsubset), 'fonttools');
  if (existsSync(SOURCE)) return;
  mkdirSync(path.dirname(VARIABLE), { recursive: true });
  if (!existsSync(VARIABLE)) {
    console.log(`[fonts] downloading ${SOURCE_URL}`);
    const res = await fetch(SOURCE_URL);
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    writeFileSync(VARIABLE, Buffer.from(await res.arrayBuffer()));
  }
  console.log('[fonts] instancing the variable font at wght=800');
  execFileSync(fonttoolsCli, ['varLib.instancer', VARIABLE, 'wght=800', '-o', SOURCE], { stdio: 'inherit' });
}

const pyftsubset =
  process.env.PYFTSUBSET ??
  [
    path.join(ROOT, '.tmp/fontenv/bin/pyftsubset'),
    path.join(ROOT, 'tools/fontenv/bin/pyftsubset'),
    '/tmp/fontenv/bin/pyftsubset',
  ].find((candidate) => existsSync(candidate));

if (!pyftsubset) {
  console.error('[fonts] pyftsubset not found; set PYFTSUBSET or install fonttools in .tmp/fontenv');
  process.exit(1);
}

await ensureSource();
mkdirSync(path.dirname(OUT), { recursive: true });
execFileSync(pyftsubset, [
  SOURCE,
  `--text-file=${path.join(ROOT, '.tmp/fonts/headline-chars.txt')}`,
  '--flavor=woff2',
  '--layout-features=kern',
  '--no-hinting',
  '--name-IDs=1,2,4,6',
  '--notdef-outline',
  `--output-file=${OUT}`,
], { stdio: 'inherit' });

const bytes = readFileSync(OUT).length;
const kb = (bytes / 1024).toFixed(1);
const budgetNote = bytes <= BUDGET ? 'within' : 'over';
console.log(`[fonts] public/fonts/noto-serif-jp-800.woff2 ${kb} KB (${budgetNote} the ${BUDGET / 1024} KB phone budget)`);