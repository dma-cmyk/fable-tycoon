// 起動時の先読みは、画面が実際に描く URL と同じファイルを指していなければならない。
// 以前の idle 段は REALMS/イベント/NPC の `assets/` を削ってから assetUrl に渡していたため、
// 1 セッションで 40 本以上（実測 40）の 404 と 3 回ずつの再試行が出ていた（報告172f F4）。
// ここでは各段のパスが public/ に実在することと、イベント・異世界・NPC のパスが
// データ側の値と一字一句同じであることを固定する。直す前の実装では両方落ちる。

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REALMS } from '../core/realm';
import type { RealmId } from '../core/types';
import { GAME_DATA } from '../data/index';
import { EVENT_IMAGE_IDS } from './assetManifest';
import { assetPathsForTier, type AssetTier } from './assetPreload';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const TIERS: AssetTier[] = ['title', 'picker', 'map', 'idle'];

afterEach(() => vi.unstubAllGlobals());

describe('boot preloader paths', () => {
  it('names real files under public/ in every tier', () => {
    const problems: string[] = [];
    for (const tier of TIERS) {
      for (const path of assetPathsForTier(tier)) {
        if (!path.startsWith('assets/')) {
          problems.push(`${tier}: ${path} (not public-relative)`);
        } else if (!existsSync(`${PUBLIC}${path}`)) {
          problems.push(`${tier}: ${path} (missing)`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('skips the bulk event art on saveData or 3G', () => {
    for (const connection of [{ saveData: true }, { effectiveType: 'slow-2g' }, { effectiveType: '2g' }, { effectiveType: '3g' }]) {
      vi.stubGlobal('navigator', { connection });
      const paths = assetPathsForTier('idle');
      expect(paths.filter((path) => path.startsWith('assets/events/'))).toEqual([]);
      expect(paths.some((path) => path.startsWith('assets/realms/'))).toBe(true);
    }
  });

  it('does not warm the whole roster or every expression on a slow link', () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } });
    const picker = assetPathsForTier('picker');
    expect(picker.length).toBeLessThan(GAME_DATA.characters.length);
    expect(picker).toEqual(GAME_DATA.characters.slice(0, picker.length).map((character) => character.sprite));
    const idle = assetPathsForTier('idle');
    expect(idle.filter((path) => /_joy\.webp$|_sad\.webp$/.test(path))).toEqual([]);
    expect(idle.filter((path) => GAME_DATA.characters.some((character) => character.sprite === path))).toEqual([]);
  });

  it('keeps the bulk event art on a fast link', () => {
    vi.stubGlobal('navigator', { connection: { saveData: false, effectiveType: '4g' } });
    const paths = assetPathsForTier('idle');
    expect(paths.filter((path) => path.startsWith('assets/events/')).length).toBeGreaterThan(100);
  });

  it('warms the same path the realm, event and npc screens draw', () => {
    const idle = new Set(assetPathsForTier('idle'));
    const expected: string[] = [];
    for (const id of Object.keys(REALMS) as RealmId[]) expected.push(REALMS[id].background);
    for (const event of GAME_DATA.events) {
      if (!event.image) continue;
      const stem = event.image.split('/').pop()?.replace(/\.[a-z]+$/i, '');
      // 画面（eventPanel）は manifest 未登録の絵を描かず、先読みもしない。
      if (stem && EVENT_IMAGE_IDS.has(stem)) expected.push(event.image);
    }
    for (const npc of GAME_DATA.npcs) if (npc.sprite) expected.push(npc.sprite);
    expect(expected.filter((path) => !idle.has(path))).toEqual([]);
  });
});