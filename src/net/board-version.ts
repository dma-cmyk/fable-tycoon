// Compatibility key for saves and peers (report 156 §3 note 5).
//
// The world board hash alone is not enough: the card pool changed from 15 to 23 ids, so a build
// with the old rules would show unknown cards and run different effects on the same state. The
// key therefore mixes the board hash with a card-rules revision. Saves written by the previous
// card revision are listed with a reason; `migratableBoardVersion` is the explicit, same-board
// allowance the save store uses to upgrade them (never a different board).
import { GAME_DATA } from '../data/index';

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const payload = {
  nodes: GAME_DATA.board.nodes.map((node) => ({
    id: node.id,
    kind: node.kind,
    cityId: node.cityId ?? null,
    realm: node.realm ?? null,
    x: node.x,
    y: node.y,
  })),
  edges: GAME_DATA.board.edges.map((edge) => ({
    a: edge.a,
    b: edge.b,
    mode: edge.mode,
  })),
  cities: GAME_DATA.cities.map((city) => ({
    id: city.id,
    properties: city.properties.map((property) => ({
      id: property.id,
      price: property.price,
      yieldPct: property.yieldPct,
      industry: property.industry,
    })),
  })),
};

const BOARD_HASH = `b${fnv1a(JSON.stringify(payload))}`;

/**
 * Card-rule revision: bump whenever the engine's card set or card rules change in a way an older
 * build cannot honour. 1 = the 23-card pool (report 156); the pre-revision key was the bare hash.
 */
export const CARD_RULES_REVISION = 1;

/**
 * Year-fact revision: 1 = the year-end interview tracks the year's baseline total, newly
 * established monopolies and realm returns inside the authoritative state. A build without these
 * facts cannot produce the same interview script, so it must not share a room or a save key.
 */
export const YEAR_FACTS_REVISION = 1;

/**
 * Character-roster revision: bump whenever a new playable batch is published. The board hash covers
 * nodes, cities, properties and cards but not character ids, perks, skills or voices; without this
 * revision an old host could accept a new character it cannot draw or voice (report 175 §4).
 * 1 = the first 8 new characters (2026-12-02, 60 → 68).
 * 2 = the remaining 23 new characters (2026-12-02, 68 → 91).
 */
export const CHARACTER_ROSTER_REVISION = 2;

/**
 * Event-pool revision: bump whenever the drawable event set changes in a way an older build
 * cannot reproduce. Event ids are drawn from the seeded RNG and their effects move money, so an
 * old host and a new client with different `events.json` pools would diverge inside one room.
 * 1 = 16 news/history articles added (2026-12-03, 200 → 216; reports 177a/177f).
 * 2 = the remaining 35 news/history articles (2026-12-03, 216 → 251; report 177k).
 */
export const EVENT_POOL_REVISION = 2;

/**
 * Skill-rules revision: bump whenever a character skill's effects change in a way an older build
 * cannot reproduce. The board hash and the roster revision cover ids, perks and voices but not
 * skill effects, which move money and properties inside a seeded game.
 * 1 = 乙姫の「竜宮の船便」を作り直した (2026-12-04, report 180a).
 */
export const SKILL_RULES_REVISION = 1;

export const BOARD_VERSION = `${BOARD_HASH}-c${CARD_RULES_REVISION}-y${YEAR_FACTS_REVISION}-r${CHARACTER_ROSTER_REVISION}-e${EVENT_POOL_REVISION}-s${SKILL_RULES_REVISION}`;

// 181a: `cashHistory` (現金の推移) is display-only and deliberately has no suffix. An older build
// ignores the extra state field and still plays the same game; a newer build shows totals only
// when an old host/save has no field. Bumping would split rooms and saves for a chart breakdown,
// not for a rule change.

/**
 * Same-board keys whose rules we can explicitly upgrade on load, newest last. Only the revisions
 * of THIS board that were actually published: the bare hash is the 15-card build, `-c1` is the
 * 23-card build without year facts, `-c1-y1` is the 60-character build, `-c1-y1-r1` is the
 * 68-character build before the remaining 23, `-c1-y1-r2` is the 91-character build before the
 * 16 new articles, `-c1-y1-r2-e1` is the same roster with the first 16 articles, and
 * `-c1-y1-r2-e2` is the same roster with the full event pool before the skill rework. After the
 * skill-rules suffix `-s1`, saves from all of these are upgraded.
 */
const MIGRATABLE_BOARD_VERSIONS: readonly string[] = [
  BOARD_HASH,
  `${BOARD_HASH}-c${CARD_RULES_REVISION}`,
  `${BOARD_HASH}-c${CARD_RULES_REVISION}-y${YEAR_FACTS_REVISION}`,
  `${BOARD_HASH}-c${CARD_RULES_REVISION}-y${YEAR_FACTS_REVISION}-r1`,
  `${BOARD_HASH}-c${CARD_RULES_REVISION}-y${YEAR_FACTS_REVISION}-r${CHARACTER_ROSTER_REVISION}`,
  `${BOARD_HASH}-c${CARD_RULES_REVISION}-y${YEAR_FACTS_REVISION}-r${CHARACTER_ROSTER_REVISION}-e1`,
  `${BOARD_HASH}-c${CARD_RULES_REVISION}-y${YEAR_FACTS_REVISION}-r${CHARACTER_ROSTER_REVISION}-e${EVENT_POOL_REVISION}`,
];

export function isMigratableBoardVersion(version: string): boolean {
  return MIGRATABLE_BOARD_VERSIONS.includes(version);
}
