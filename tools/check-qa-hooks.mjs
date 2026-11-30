#!/usr/bin/env node
/**
 * check-qa-hooks.mjs — fail when a distribution bundle still contains a QA seam.
 *
 * The `?debug` globals and probe handles are compiled in for `vite dev` and `npm run build:qa`
 * only (`__QA_HOOKS__`, see vite.config.ts). Report 145 M2 requires the Pages build to contain
 * none of them, so this runs after `npm run build` locally and in the Pages workflow.
 *
 * Run: node tools/check-qa-hooks.mjs [dist-dir]
 * Exit code 1 when a hook name survives in a JS asset.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIST = resolve(ROOT, process.argv[2] ?? 'dist');
const HOOKS = [
  '__fableGame',
  '__fableGameData',
  '__fableFx',
  '__fableEnding',
  '__fableMood',
  '__fableMapView',
  '__fableNetDebug',
  '__fableVoice',
  '__fableVoiceLog',
  '__fableVoiceLogClear',
  '__audioDebug',
];

const assets = join(DIST, 'assets');
if (!existsSync(assets)) {
  console.error(`check-qa-hooks: ${assets} is missing (run \`npm run build\` first)`);
  process.exit(1);
}

const scripts = readdirSync(assets, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
  .map((entry) => join(entry.parentPath, entry.name));

const hits = [];
for (const file of scripts) {
  const text = readFileSync(file, 'utf8');
  for (const hook of HOOKS) {
    const index = text.indexOf(hook);
    if (index === -1) continue;
    const line = text.slice(0, index).split('\n').length;
    hits.push(`${relative(process.cwd(), file)}:${line}: ${hook}`);
  }
}

if (hits.length > 0) {
  console.error('check-qa-hooks: QA seams leaked into the distribution bundle:');
  for (const hit of hits) console.error(`  ${hit}`);
  console.error('Build the distribution with `npm run build` (not `build:qa`) and free the hook.');
  process.exit(1);
}

console.log(`check-qa-hooks: ${scripts.length} JS assets, 0 QA hooks`);