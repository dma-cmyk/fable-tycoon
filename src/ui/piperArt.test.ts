// 取り立て屋の舞台絵は「場面 → 絵」の表だけで決まる。絵を足し忘れた場面・
// サイズ違い・重すぎる webp はここで落ちる（配信前に気づくための hard gate）。
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PIPER_CONFISCATE_EVENT, PIPER_DEAL_EVENT, PIPER_DISASTERS } from '../core/piperLines';
import { EVENT_IMAGE_IDS } from './assetManifest';
import {
  PIPER_SCENE_IMAGE,
  PIPER_SCENE_KEYS,
  piperDisasterScene,
  piperFormScene,
  piperGiftScene,
  piperHandoverScene,
} from './piperArt';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const MAX_BYTES = 100 * 1024;

/** Read a WebP's pixel size from its VP8 / VP8L / VP8X header. */
function webpSize(path: string): { width: number; height: number } | null {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}

describe('collector stage art', () => {
  it('has a picture for every collector scene', () => {
    const missing = PIPER_SCENE_KEYS.filter((scene) => !existsSync(`${PUBLIC}${PIPER_SCENE_IMAGE[scene]}`));
    expect(missing).toEqual([]);
  });

  it('keeps every picture in the event-art manifest, 16:9 and under 100 KB', () => {
    const problems: string[] = [];
    for (const scene of PIPER_SCENE_KEYS) {
      const path = `${PUBLIC}${PIPER_SCENE_IMAGE[scene]}`;
      const stem = PIPER_SCENE_IMAGE[scene].split('/').pop()?.replace(/\.webp$/, '') ?? '';
      if (!EVENT_IMAGE_IDS.has(stem)) problems.push(`${scene}: not in EVENT_IMAGE_IDS`);
      if (!existsSync(path)) continue;
      if (statSync(path).size > MAX_BYTES) problems.push(`${scene}: ${statSync(path).size} bytes`);
      const size = webpSize(path);
      if (!size) problems.push(`${scene}: unreadable webp`);
      else if (size.width !== 800 || size.height !== 450) problems.push(`${scene}: ${size.width}x${size.height}`);
    }
    expect(problems).toEqual([]);
  });

  it('maps every collector form and every king disaster to a scene', () => {
    expect([1, 2, 3].map(piperFormScene)).toEqual(['piper-lv1', 'piper-lv2', 'piper-lv3']);
    for (const disaster of PIPER_DISASTERS) {
      expect(PIPER_SCENE_KEYS).toContain(piperDisasterScene(disaster.kind));
    }
    expect(piperDisasterScene('hell_ride')).toBe('piper-hell');
    expect(piperDisasterScene('city_fire_sale')).toBe('piper-seize');
    expect(piperDisasterScene('king_tax')).toBe('piper-lv3');
    expect(piperGiftScene()).toBe('piper-gift');
    expect(piperHandoverScene()).toBe('piper-pass');
  });

  it('points the two collector events at their stage art', () => {
    expect(PIPER_DEAL_EVENT.image).toBe('assets/events/piper-deal.webp');
    expect(PIPER_CONFISCATE_EVENT.image).toBe('assets/events/piper-seize.webp');
    for (const event of [PIPER_DEAL_EVENT, PIPER_CONFISCATE_EVENT]) {
      const stem = event.image?.split('/').pop()?.replace(/\.webp$/, '') ?? '';
      expect(EVENT_IMAGE_IDS.has(stem)).toBe(true);
    }
  });
});