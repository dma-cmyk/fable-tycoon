// Presentation helpers for the realm (heaven / hell / space) HUD.
//
// The plate at the top of the screen belongs to one player. Its destination must follow
// THAT player's board, not the player whose turn is currently being shown: in an online
// match the plate is always mine while the camera follows the acting seat, so keying the
// plate off the actor told the grounded player they were "at the exit" whenever a rival
// was in a realm (audit 173a G6). The board-level chip / arrow follow the acting player.

import { GAME_DATA } from '../data/index';
import { getGraph } from '../core/graph';
import type { RealmId } from '../core/types';
import { REALM_MULTIPLIER_ROWS, squareInfoOf } from './squareInfo';

export type RealmView = RealmId | 'world';

export interface DestTarget {
  realm: RealmView;
  isRealm: boolean;
  /** City name on the world board, or 出口 inside a realm. */
  label: string;
  /** Board node the distance is measured to; null when the target is unknown. */
  targetNodeId: string | null;
  steps: number;
  stepsLabel: string;
}

export interface HudDestinations {
  /** The acting player's target (top destination chip, board arrow). */
  board: DestTarget | null;
  /** The player whose plate is on screen (top-left plate). */
  plate: DestTarget | null;
}

export interface HudDestinationInput {
  turnNodeId: string | undefined;
  plateNodeId: string | undefined;
  destinationCityId: string;
  realmOf: (nodeId: string | undefined) => RealmView;
  cityNodeOf: (cityId: string) => string | null;
  cityNameOf: (cityId: string) => string | undefined;
  /** Portal (exit) node of a realm; real board data has one, space has two. */
  exitOf: (realm: RealmId) => string | null;
  distance: (fromNodeId: string, toNodeId: string) => number;
}

function targetFor(
  nodeId: string | undefined,
  input: HudDestinationInput,
): DestTarget | null {
  if (!nodeId) return null;
  const realm = input.realmOf(nodeId);
  const label = realm === 'world' ? input.cityNameOf(input.destinationCityId) ?? input.destinationCityId : '出口';
  const targetNodeId = realm === 'world' ? input.cityNodeOf(input.destinationCityId) : input.exitOf(realm);
  const steps = targetNodeId ? input.distance(nodeId, targetNodeId) : Infinity;
  const stepsLabel = Number.isFinite(steps) ? `あと${Math.max(0, steps)}マス` : '距離不明';
  return { realm, isRealm: realm !== 'world', label, targetNodeId, steps, stepsLabel };
}

export function hudDestinations(input: HudDestinationInput): HudDestinations {
  const board = targetFor(input.turnNodeId, input);
  const plate = targetFor(input.plateNodeId, input);
  // A finished hand-off can briefly have no acting seat; keep the plate useful rather than blank.
  return { board, plate: plate ?? board };
}

// ---------------------------------------------------------------- realm chip

export type RealmChipSubject = 'turn' | 'mine' | 'view';

export interface RealmChipModel {
  realm: RealmId;
  subject: RealmChipSubject;
  nameJa: string;
  /** 青×0.5 赤×3 — built from REALMS via REALM_MULTIPLIER_ROWS, never hand-typed. */
  feature: string;
  /** Rule text shared with the square legend: 止まるか通過すると地上へ帰還. */
  stopRule: string;
  /** Compact chip form of the same rule; full text stays in the title / map screen. */
  stopRuleShort: string;
  /** 天国の門の隣 / 蜘蛛の糸の隣 / 出口2か所（…） — derived from board edges. */
  exitWhere: string;
  /** Another player group (mine) is in a different realm while the chip shows the turn realm. */
  alsoMine: RealmId | null;
}

export interface RealmChipInput {
  turnRealm: RealmView;
  myRealm: RealmView;
  viewRealm: RealmView;
}

export function realmChipModel(input: RealmChipInput): RealmChipModel | null {
  let realm: RealmId | null = null;
  let subject: RealmChipSubject = 'view';
  if (input.turnRealm !== 'world') {
    realm = input.turnRealm;
    subject = 'turn';
  } else if (input.myRealm !== 'world') {
    realm = input.myRealm;
    subject = 'mine';
  } else if (input.viewRealm !== 'world') {
    realm = input.viewRealm;
    subject = 'view';
  }
  if (realm === null) return null;
  const guide = realmGuide(realm);
  const alsoMine = input.myRealm !== 'world' && input.myRealm !== realm ? input.myRealm : null;
  return {
    realm,
    subject,
    nameJa: guide.nameJa,
    feature: guide.feature,
    stopRule: guide.stopRule,
    stopRuleShort: guide.stopRuleShort,
    exitWhere: guide.exitWhere,
    alsoMine,
  };
}

// ---------------------------------------------------------------- realm guide

export interface RealmGuide {
  realm: RealmId;
  nameJa: string;
  feature: string;
  stopRule: string;
  stopRuleShort: string;
  exitWhere: string;
}

/** Board nodes whose city sits next to a realm exit, named in visit order. */
function exitNeighbourNames(realm: RealmId): string[] {
  const graph = getGraph(GAME_DATA);
  const names: string[] = [];
  for (const [id, node] of graph.nodes) {
    if (node.kind !== 'portal' || node.realm !== realm) continue;
    for (const neighbour of graph.adj.get(id) ?? []) {
      const adjacent = graph.nodes.get(neighbour.id);
      if (adjacent?.kind !== 'city' || !adjacent.cityId) continue;
      const city = GAME_DATA.cities.find((entry) => entry.id === adjacent.cityId);
      if (city && !names.includes(city.nameJa)) names.push(city.nameJa);
    }
  }
  return names;
}

export function realmGuide(realm: RealmId): RealmGuide {
  const row = REALM_MULTIPLIER_ROWS.find((entry) => entry.id === realm);
  const nameJa = row?.name ?? realm;
  const exits = exitNeighbourNames(realm);
  const stopRule = squareInfoOf('portal').summary;
  const exitWhere =
    exits.length === 0
      ? '不明'
      : exits.length === 1
        ? `${exits[0]}の隣`
        : `${exits.length}か所（${exits.join('・')}の隣）`;
  return {
    realm,
    nameJa,
    feature: `青${row?.blueMult ?? '—'} 赤${row?.redMult ?? '—'}`,
    // The legend and the exit stop rule are the user-facing statement of graph.ts's
    // stop-on-portal behaviour; realmHud.test.ts checks it against reachableInExactly.
    stopRule,
    // Same rule, short enough for the always-on HUD chip. The full sentence stays in
    // aria-label/title and on the world-map realm tab.
    stopRuleShort: stopRule.includes('止まるか通過') ? '止まるか通過で帰還' : stopRule,
    exitWhere,
  };
}
