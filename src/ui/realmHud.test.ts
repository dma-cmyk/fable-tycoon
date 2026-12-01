import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { shortestDistance, nodeForCity, reachableInExactly } from '../core/graph';
import { distance } from '../core/engine';
import { portalNodeIds, realmEntryNodeId } from '../core/realm';
import type { RealmId } from '../core/types';
import { citiesById, cityNodeId, realmOfNode } from './format';
import { REALM_MULTIPLIER_ROWS, squareInfoOf } from './squareInfo';
import { hudDestinations, realmChipModel, realmGuide, type HudDestinationInput } from './realmHud';

const TOKYO = nodeForCity(GAME_DATA, 'tokyo')!;
const PARIS = nodeForCity(GAME_DATA, 'paris')!;
const HELL_GATE = realmEntryNodeId(GAME_DATA, 'hell')!;
const HEAVEN_GATE = realmEntryNodeId(GAME_DATA, 'heaven')!;
const HELL_EXIT = portalNodeIds(GAME_DATA, 'hell')[0]!;

function input(overrides: Partial<HudDestinationInput> = {}): HudDestinationInput {
  return {
    turnNodeId: TOKYO,
    plateNodeId: TOKYO,
    destinationCityId: 'paris',
    realmOf: realmOfNode,
    cityNodeOf: cityNodeId,
    cityNameOf: (cityId) => citiesById.get(cityId)?.nameJa,
    exitOf: (realm: RealmId) => portalNodeIds(GAME_DATA, realm)[0] ?? null,
    distance: (from, to) => distance(GAME_DATA, from, to),
    ...overrides,
  };
}

describe('hudDestinations', () => {
  it('keeps my plate on the world destination while a rival is at a realm exit (G6)', () => {
    const { board, plate } = hudDestinations(input({ turnNodeId: HELL_GATE, plateNodeId: TOKYO }));
    expect(board).toMatchObject({ realm: 'hell', isRealm: true, label: '出口', targetNodeId: HELL_EXIT });
    expect(plate).toMatchObject({ realm: 'world', isRealm: false, label: 'パリ', targetNodeId: PARIS });
    expect(plate?.steps).toBe(shortestDistance(GAME_DATA, TOKYO, PARIS));
    expect(plate?.stepsLabel).toBe(`あと${shortestDistance(GAME_DATA, TOKYO, PARIS)}マス`);
  });

  it('switches the plate to 出口 only when the plate owner is in a realm', () => {
    const { plate } = hudDestinations(input({ turnNodeId: TOKYO, plateNodeId: HELL_GATE }));
    expect(plate).toMatchObject({ realm: 'hell', isRealm: true, label: '出口', targetNodeId: HELL_EXIT });
    expect(plate?.steps).toBe(shortestDistance(GAME_DATA, HELL_GATE, HELL_EXIT));
  });

  it('follows each realm separately when the plate and turn player are in different realms', () => {
    const { board, plate } = hudDestinations(input({ turnNodeId: HELL_GATE, plateNodeId: HEAVEN_GATE }));
    expect(board?.realm).toBe('hell');
    expect(plate?.realm).toBe('heaven');
    expect(plate?.label).toBe('出口');
  });

  it('falls back to the board target when no plate seat is known', () => {
    const { board, plate } = hudDestinations(input({ plateNodeId: undefined }));
    expect(board?.label).toBe('パリ');
    expect(plate).toEqual(board);
  });
});

describe('realmChipModel', () => {
  it('shows the acting player\'s realm with features from the real data', () => {
    const model = realmChipModel({ turnRealm: 'hell', myRealm: 'world', viewRealm: 'world' });
    const row = REALM_MULTIPLIER_ROWS.find((entry) => entry.id === 'hell')!;
    expect(model).toMatchObject({
      realm: 'hell',
      subject: 'turn',
      nameJa: row.name,
      feature: `青${row.blueMult} 赤${row.redMult}`,
      stopRule: squareInfoOf('portal').summary,
      stopRuleShort: '止まるか通過で帰還',
      exitWhere: '蜘蛛の糸の隣',
      alsoMine: null,
    });
  });

  it('keeps my own realm visible when the acting player is on the world', () => {
    const model = realmChipModel({ turnRealm: 'world', myRealm: 'heaven', viewRealm: 'world' });
    expect(model).toMatchObject({ realm: 'heaven', subject: 'mine', nameJa: '天下り天国' });
  });

  it('falls back to the manually viewed realm, and reports my realm when it differs', () => {
    expect(realmChipModel({ turnRealm: 'world', myRealm: 'world', viewRealm: 'space' })).toMatchObject({
      realm: 'space',
      subject: 'view',
    });
    expect(realmChipModel({ turnRealm: 'hell', myRealm: 'heaven', viewRealm: 'world' })).toMatchObject({
      realm: 'hell',
      subject: 'turn',
      alsoMine: 'heaven',
    });
  });

  it('hides the chip when nobody is in a realm and the world is viewed', () => {
    expect(realmChipModel({ turnRealm: 'world', myRealm: 'world', viewRealm: 'world' })).toBeNull();
  });
});

describe('realmGuide', () => {
  it('names the exit landmark from the board edges, not from a hand-typed list', () => {
    expect(realmGuide('hell').exitWhere).toBe('蜘蛛の糸の隣');
    expect(realmGuide('heaven').exitWhere).toBe('天国の門の隣');
    expect(realmGuide('space').exitWhere).toBe('2か所（宇宙港・軌道データセンターの隣）');
  });

  it('matches the engine rule: a roll that reaches the exit stops there even with steps left', () => {
    const stops = new Set(portalNodeIds(GAME_DATA, 'hell'));
    // 蜘蛛の糸 is one edge from the exit; a 6 would otherwise overshoot, but the exit stops the move.
    const options = reachableInExactly(GAME_DATA, 'c:hell-spider-thread', 6, null, null, stops);
    expect(options.some((option) => option.nodeId === HELL_EXIT)).toBe(true);
  });

  it('lets heaven and space entries reach their exit on any first roll (stop/through rule)', () => {
    for (const realm of ['heaven', 'space'] as const) {
      const entry = realmEntryNodeId(GAME_DATA, realm)!;
      const stops = new Set(portalNodeIds(GAME_DATA, realm));
      for (const die of [1, 2, 3, 4, 5, 6]) {
        expect(
          reachableInExactly(GAME_DATA, entry, die, null, null, stops).some((option) => stops.has(option.nodeId)),
        ).toBe(true);
      }
    }
  });
});
