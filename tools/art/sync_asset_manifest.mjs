#!/usr/bin/env node
/**
 * sync_asset_manifest.mjs — refresh the generated id sets in src/ui/assetManifest.ts.
 *
 * Only the sets that are pure directory listings are rewritten (events + sprite moods);
 * everything else in that file stays byte-identical so unrelated art work is not churned.
 *
 *   node tools/art/sync_asset_manifest.mjs [--check]
 *
 * --check exits 1 when the file is stale, without writing.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const MANIFEST = join(ROOT, 'src/ui/assetManifest.ts');
const CHARS = join(ROOT, 'public/assets/chars');
const EVENTS = join(ROOT, 'public/assets/events');

function stems(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.webp'))
    .map((name) => name.slice(0, -'.webp'.length))
    .sort();
}

const all = stems(CHARS);
const joy = all.filter((id) => id.endsWith('_joy')).map((id) => id.slice(0, -'_joy'.length)).sort();
const sad = all.filter((id) => id.endsWith('_sad')).map((id) => id.slice(0, -'_sad'.length)).sort();
const events = stems(EVENTS);

const sets = {
  EVENT_IMAGE_IDS: events,
  JOY_SPRITE_IDS: joy,
  SAD_SPRITE_IDS: sad,
};

let text = readFileSync(MANIFEST, 'utf8');
let changed = 0;
for (const [name, ids] of Object.entries(sets)) {
  const line = `export const ${name} = new Set<string>(${JSON.stringify(ids)});`;
  const pattern = new RegExp(`export const ${name} = new Set<string>\\(\\[[^\\]]*\\]\\);`);
  if (!pattern.test(text)) {
    console.error(`missing ${name} in assetManifest.ts`);
    process.exit(2);
  }
  const next = text.replace(pattern, line);
  if (next !== text) changed += 1;
  text = next;
}

if (process.argv.includes('--check')) {
  const before = readFileSync(MANIFEST, 'utf8');
  if (changed) {
    console.error(`assetManifest.ts is stale (${changed} set(s))`);
    process.exit(1);
  }
  console.log(`assetManifest.ts is up to date (${all.length} sprites, ${events.length} events)`);
  process.exit(0);
}

writeFileSync(MANIFEST, text);
console.log(
  `assetManifest.ts: ${changed} set(s) rewritten — ${all.length} sprites ` +
    `(${joy.length} joy, ${sad.length} sad), ${events.length} event images`,
);