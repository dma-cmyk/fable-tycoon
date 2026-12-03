// Critical-path asset preloading for the first screens.
//
// Tiers run in the order the player meets them:
//   title  -> blocks the title screen (UI icons, logo, key art)
//   picker -> the 60 base portraits used by the character picker and the setup seats
//   map    -> everything the first board frame needs (map JSON, terrain, square/city tiles)
//   idle   -> the rest (emotion variants, events, realms, npcs, landmarks, stamps, city tiles)
//
// The title tier is small on purpose: the title stays interactive at most ~1 s after the
// bundle runs. Everything else keeps loading behind a small progress strip. The tier
// promises are shared with the screens that need them, so a screen can await its own tier
// instead of showing broken images.

import { GAME_DATA } from '../data/index';
import { REALMS } from '../core/realm';
import type { RealmId } from '../core/types';
import { EVENT_IMAGE_IDS } from './assetManifest';
import { withDeployVersion } from './assetVersion';
import { rememberWarmedUrl } from './serviceWorker';
import { PIPER_SCENE_IMAGE } from './piperArt';
import {
  CITY_TILE_IDS,
  COMMON_CITY_TILE_KINDS,
  SQUARE_TILE_KINDS,
  squareTileAssetPath,
} from './squareInfo';

export type AssetTier = 'title' | 'picker' | 'map' | 'idle';

export interface PreloadProgress {
  loaded: number;
  total: number;
  tier: AssetTier;
}

const POOL_LIMIT = 6;
const IDLE_POOL_LIMIT = 4;
/** 細い回線では idle の同時接続を半分にして、前景の画像・音声に帯域を譲る。 */
const IDLE_POOL_LIMIT_CONSTRAINED = 2;
const RETRIES = 2;
const RETRY_DELAYS_MS = [320, 900];

/** Network Information API の一部（Chromium / Android Chrome のみ）。 */
interface ConnectionLike {
  saveData?: boolean;
  effectiveType?: string;
}

const METERED_EFFECTIVE_TYPES: Record<string, true> = { 'slow-2g': true, '2g': true, '3g': true };

/**
 * 節約モード、または実効速度が 3G 以下のときは、idle 段のイベント絵（147 枚・約 20 MB）
 * をまとめて取りに行かない。必要になった絵は `prefetchEventArt` と通常の `<img>` が
 * そのとき取りに行き、既に暖まっていればキャッシュから使う（報告172f F4 追加）。
 */
export function constrainedNetwork(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: ConnectionLike }).connection;
  if (!connection) return false;
  if (connection.saveData === true) return true;
  return connection.effectiveType !== undefined && METERED_EFFECTIVE_TYPES[connection.effectiveType] === true;
}

/** Shared image cache. `assets.ts` reads it so the map never re-fetches a preloaded file. */
const images = new Map<string, HTMLImageElement>();
const pending = new Map<string, Promise<HTMLImageElement | null>>();
const failed = new Set<string>();
const jsonCache = new Map<string, Promise<unknown>>();

export function assetUrl(path: string): string {
  const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost/';
  return withDeployVersion(new URL(path, base).href);
}

/** 800×450 event art: 147 of them decoded is ~200 MB of bitmaps on a 4 GB phone. */
const BIG_ART_PREFIX = '/assets/events/';

function loadOne(url: string, attempt = 0): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    const warmOnly = url.includes(BIG_ART_PREFIX);
    img.onload = () => {
      // Event art is fetched to warm the HTTP / service-worker cache, but the decoded bitmap is
      // not retained: the stage has its own <img> and 147 decoded 800×450 frames make a
      // low-memory phone evict everything, which showed up as blank event art.
      if (!warmOnly) images.set(url, img);
      rememberWarmedUrl(url);
      // A warm-only frame is never shown by this element, so decoding it here would only add
      // ~1.4 MB of bitmap churn per event to the main thread and be dropped at once.
      if (warmOnly) {
        resolve(img);
        return;
      }
      // Decode before the screen uses it so the first paint is never blank.
      img.decode().catch(() => undefined).then(() => resolve(img));
    };
    img.onerror = () => {
      if (attempt < RETRIES) {
        window.setTimeout(() => resolve(loadOne(url, attempt + 1)), RETRY_DELAYS_MS[attempt] ?? 900);
        return;
      }
      failed.add(url);
      resolve(null);
    };
    img.src = url;
  });
}

// ---------------------------------------------------------------- event art ahead of the stage

/**
 * Decoded event frames kept for the stage that is about to open. The host draws the event when
 * the dice land, but the stage only opens after the movement fx, so there is a real window to
 * fetch and decode the picture. Two frames is ~3 MB of bitmap and covers the current event plus
 * one late update; anything more reintroduces the memory problem the bulk warm avoids.
 */
const EVENT_ART_KEEP = 2;
const eventArt = new Map<string, HTMLImageElement>();
const eventArtOrder: string[] = [];
const eventArtPending = new Set<string>();

function keepEventArt(url: string, img: HTMLImageElement): void {
  if (eventArt.has(url)) return;
  eventArt.set(url, img);
  eventArtOrder.push(url);
  while (eventArtOrder.length > EVENT_ART_KEEP) {
    const drop = eventArtOrder.shift();
    if (drop) eventArt.delete(drop);
  }
}

/**
 * Starts fetching and decoding one event picture. Call as soon as the host state names the
 * event (`activeEventId`): the stage then finds the bytes in the HTTP / service-worker cache and,
 * usually, the decoded frame in the browser's image cache, so it opens on the art instead of a
 * shimmer. Safe to call repeatedly; the in-flight request is shared.
 */
export function prefetchEventArt(path: string): void {
  const url = assetUrl(path);
  if (eventArt.has(url) || eventArtPending.has(url)) return;
  eventArtPending.add(url);
  const img = new Image();
  img.decoding = 'async';
  // The stage's own <img> is a high-priority request; an unmarked prefetch is low priority and
  // can end up queued behind the idle warm-up's hundreds of images. Ask for the same priority
  // the picture will have when the stage asks for it.
  img.fetchPriority = 'high';
  img.onload = () => {
    img.decode()
      .catch(() => undefined)
      .then(() => {
        keepEventArt(url, img);
        eventArtPending.delete(url);
      });
  };
  img.onerror = () => {
    eventArtPending.delete(url);
  };
  img.src = url;
}

/** Decoded event frame for `path`, when `prefetchEventArt` has already finished it. */
export function preloadedEventArt(path: string): HTMLImageElement | undefined {
  return eventArt.get(assetUrl(path));
}

/** Loads (or reuses) one image. Reads the shared cache that the screens use. */
export function loadImageShared(url: string): Promise<HTMLImageElement | null> {
  // Normalise first: call sites pass both `assets/x.webp` and absolute URLs.
  const absolute = url.startsWith('data:') ? url : new URL(url, document.baseURI).href;
  const hit = images.get(absolute);
  if (hit) return Promise.resolve(hit);
  if (failed.has(absolute)) return Promise.resolve(null);
  const existing = pending.get(absolute);
  if (existing) return existing;
  const promise = loadOne(absolute).finally(() => pending.delete(absolute));
  pending.set(absolute, promise);
  return promise;
}

/** Already-decoded image for `url`, if the preloader has it. Accepts relative or absolute. */
export function preloadedImage(url: string): HTMLImageElement | undefined {
  const hit = images.get(url);
  if (hit) return hit;
  return images.get(assetUrl(url));
}

/**
 * Card art is loaded on demand, never in the first-load tiers: 23 square frames would add
 * ~24 MB of decoded bitmaps to a phone that may only ever see eight. Call when a card is held
 * (card_get / HUD update), when the hand opens or when the shop shelf renders; the shared
 * loader dedupes, so calling it repeatedly is free. The F13 card then finds a decoded image.
 */
export function prefetchCardArt(cardId: string): void {
  if (!cardId) return;
  // Node unit tests import the dialogs without a DOM; there is nothing to decode there.
  if (typeof Image === 'undefined') return;
  void loadImageShared(assetUrl(`assets/cards/${cardId}.webp`));
}

export function imageFailed(url: string): boolean {
  return failed.has(url) || failed.has(assetUrl(url));
}

/** Fetch a JSON asset once and share it (the map loader reuses the same promise). */
export function fetchJsonShared<T>(url: string): Promise<T> {
  const hit = jsonCache.get(url);
  if (hit) return hit as Promise<T>;
  const promise = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json() as Promise<T>;
    })
    .catch((error: unknown) => {
      // A failed fetch must be retryable next time (e.g. after the retry button).
      jsonCache.delete(url);
      throw error;
    });
  jsonCache.set(url, promise);
  return promise;
}

// ---------------------------------------------------------------- tier registry

interface TierState {
  total: number;
  loaded: number;
  started: boolean;
  finished: boolean;
  resolve: () => void;
  promise: Promise<void>;
  progress: Array<(p: PreloadProgress) => void>;
}

const tiers = new Map<AssetTier, TierState>();

function tierState(tier: AssetTier): TierState {
  let state = tiers.get(tier);
  if (!state) {
    const { promise, resolve } = Promise.withResolvers<void>();
    state = { total: 0, loaded: 0, started: false, finished: false, resolve, promise, progress: [] };
    tiers.set(tier, state);
  }
  return state;
}

/** Resolves when every image in `tier` has loaded, decoded or failed. */
export function ensureTier(tier: AssetTier): Promise<void> {
  const state = tierState(tier);
  if (!state.finished) startTier(tier);
  return state.promise;
}

export function tierProgress(tier: AssetTier): PreloadProgress {
  const state = tierState(tier);
  return { loaded: state.loaded, total: state.total, tier };
}

export function onTierProgress(tier: AssetTier, cb: (p: PreloadProgress) => void): void {
  const state = tierState(tier);
  state.progress.push(cb);
  cb({ loaded: state.loaded, total: state.total, tier });
}

// ---------------------------------------------------------------- job queues

interface Job {
  url: string;
  tier: AssetTier;
}

interface Queue {
  jobs: Job[];
  active: number;
  limit: number;
}

const criticalQueue: Queue = { jobs: [], active: 0, limit: POOL_LIMIT };
const idleQueue: Queue = { jobs: [], active: 0, limit: IDLE_POOL_LIMIT };
const schedulers: Partial<Record<AssetTier, boolean>> = {};

function queueFor(tier: AssetTier): Queue {
  return tier === 'idle' ? idleQueue : criticalQueue;
}

function pump(queue: Queue): void {
  while (queue.active < queue.limit && queue.jobs.length > 0) {
    const job = queue.jobs.shift();
    if (!job) break;
    queue.active += 1;
    void loadImageShared(job.url).then((img) => {
      queue.active -= 1;
      const state = tierState(job.tier);
      state.loaded += 1;
      if (!img) failed.add(job.url);
      for (const cb of state.progress) cb({ loaded: state.loaded, total: state.total, tier: job.tier });
      maybeFinish(state);
      pump(queue);
    });
  }
}

function maybeFinish(state: TierState): void {
  if (state.finished || state.loaded < state.total) return;
  state.finished = true;
  state.resolve();
}

function startTier(tier: AssetTier): void {
  if (schedulers[tier]) return;
  schedulers[tier] = true;
  const state = tierState(tier);
  state.started = true;
  if (tier === 'map') fetchMapJson(state);
  if (tier === 'idle') idleQueue.limit = constrainedNetwork() ? IDLE_POOL_LIMIT_CONSTRAINED : IDLE_POOL_LIMIT;
  pump(queueFor(tier));
}

/** The map's topology JSON; counted into the map tier so its bar includes them. */
function fetchMapJson(state: TierState): void {
  state.total += MAP_JSON.length;
  for (const path of MAP_JSON) {
    const url = assetUrl(path);
    void fetchJsonShared(url).then(
      () => settleMapJson(state),
      () => settleMapJson(state),
    );
  }
}

function enqueue(tier: AssetTier, paths: readonly string[]): void {
  const state = tierState(tier);
  const queue = queueFor(tier);
  const seen = new Set<string>();
  for (const path of paths) {
    const url = path.startsWith('data:') || path.startsWith('http') ? path : assetUrl(path);
    if (seen.has(url)) continue;
    seen.add(url);
    if (images.has(url)) {
      state.total += 1;
      state.loaded += 1;
      continue;
    }
    if (failed.has(url)) {
      state.total += 1;
      state.loaded += 1;
      continue;
    }
    state.total += 1;
    queue.jobs.push({ url, tier });
  }
  maybeFinish(state);
  if (state.started) pump(queue);
}

// ---------------------------------------------------------------- asset lists

/**
 * The title paints only its key art now: menu and HUD icons are inline ink SVGs
 * (src/ui/inkIcons.ts), so the 18 glossy webp icons are no longer fetched at all.
 */
function titlePaths(): string[] {
  return ['assets/ui/keyart.webp'];
}

/**
 * The base portraits the picker and the setup seat cards draw. Warm only the first screenful
 * eagerly; the rest of the roster is queued for idle (fast links only) so a 91-character picker
 * does not block the first card paint. Slow links keep the eager window smaller and never warm
 * the whole roster.
 */
const PICKER_EAGER = 24;
const PICKER_EAGER_CONSTRAINED = 12;
const EXPRESSION_EAGER = 24;

function pickerPaths(): string[] {
  const limit = constrainedNetwork() ? PICKER_EAGER_CONSTRAINED : PICKER_EAGER;
  return GAME_DATA.characters.slice(0, limit).map((character) => character.sprite);
}

const MAP_JSON = [
  'assets/map/land.json',
  'assets/map/rivers.json',
  'assets/map/lakes.json',
  'assets/map/borders.json',
  'assets/map/labels.json',
];

/** Everything `loadMapAssets` needs for the first board frame. */
function mapImagePaths(): string[] {
  const urls = ['assets/map/terrain.webp', 'assets/map/terrain_lo.webp'];
  for (const kind of SQUARE_TILE_KINDS) {
    urls.push(`assets/${squareTileAssetPath(kind, false)}`);
    urls.push(`assets/${squareTileAssetPath(kind, true)}`);
  }
  for (const kind of COMMON_CITY_TILE_KINDS) {
    urls.push(`assets/tiles/city/${kind}.webp`);
    urls.push(`assets/tiles/city/small/${kind}.webp`);
  }
  return urls;
}

/**
 * City tiles that can be the start city: the engine picks the start from the tier-1
 * world cities, so warming those makes the first board frame's own station art instant.
 */
function startCityTilePaths(): string[] {
  const urls: string[] = [];
  const startCandidates = GAME_DATA.cities.filter((city) => city.realm === undefined && city.tier === 1);
  for (const city of startCandidates) {
    if (!CITY_TILE_IDS.has(city.id)) continue;
    urls.push(`assets/tiles/cities/${city.id}.webp`);
    urls.push(`assets/tiles/cities/small/${city.id}.webp`);
  }
  return urls;
}

function idlePaths(): string[] {
  const urls: string[] = [];
  const constrained = constrainedNetwork();
  // Portraits beyond the eager window arrive after the board, not before the first picker paint.
  // Expressions are only warmed for a small leading set; every other face loads on demand when
  // the message window actually shows that mood.
  if (!constrained) {
    for (const character of GAME_DATA.characters.slice(PICKER_EAGER)) urls.push(character.sprite);
  }
  const expressionLimit = constrained ? 0 : EXPRESSION_EAGER;
  for (const character of GAME_DATA.characters.slice(0, expressionLimit)) {
    urls.push(`assets/chars/${character.id}_joy.webp`);
    urls.push(`assets/chars/${character.id}_sad.webp`);
  }
  // `enqueue` resolves every path with `assetUrl`, so these keep their `assets/` prefix.
  // Stripping it (the old bug) asked for `/realms/heaven.webp` instead of
  // `/assets/realms/heaven.webp`: 40+ 404s a session, two retries each, and the decoded
  // event art no longer matched `BIG_ART_PREFIX`, so 147 full bitmaps were kept in memory.
  for (const id of Object.keys(REALMS) as RealmId[]) {
    urls.push(REALMS[id].background);
  }
  // 節約モード / 3G 以下ではイベント絵 147 枚（約 20 MB）をまとめて取らない。
  // 実際にそのイベントが起きたときは prefetchEventArt / <img> が取りに行く。
  const skipEventArt = constrainedNetwork();
  for (const event of GAME_DATA.events) {
    if (!event.image) continue;
    // 絵がまだ生成されていない記事（EVENT_IMAGE_IDS 未登録）は、画面も描かないので先読みしない。
    // 登録前に URL を積むと、起動のたびに存在しないファイルへ 404 を出してしまう。
    const stem = event.image.split('/').pop()?.replace(/\.[a-z]+$/i, '');
    if (!stem || !EVENT_IMAGE_IDS.has(stem)) continue;
    if (skipEventArt && event.image.startsWith('assets/events/')) continue;
    urls.push(event.image);
  }
  // 取り立て屋の場面絵（報告168）。示談・没収の 2 枚は上のイベント表で入るので、
  // ここではルーレット・災害・善行・憑依のぶんだけを足す。
  for (const path of Object.values(PIPER_SCENE_IMAGE)) {
    if (skipEventArt && path.startsWith('assets/events/')) continue;
    if (!urls.includes(path)) urls.push(path);
  }
  for (const npc of GAME_DATA.npcs) {
    if (npc.sprite) urls.push(npc.sprite);
  }
  for (const id of new Set(GAME_DATA.cities.map((city) => city.landmark).filter(Boolean) as string[])) {
    urls.push(`assets/landmarks/${id}.webp`);
  }
  for (const name of [
    'mountains', 'snow_mountain', 'volcano', 'conifer_forest', 'forest', 'palms', 'desert',
    'fields', 'town', 'metropolis', 'port_town', 'station', 'iceberg', 'ranch', 'oil_rig', 'factory',
  ]) {
    urls.push(`assets/stamps/${name}.webp`);
  }
  for (const id of ['bullet_train', 'carpet', 'express', 'ferry', 'plane', 'rocket', 'sailboat', 'train']) {
    urls.push(`assets/vehicles/${id}.webp`);
  }
  urls.push(...startCityTilePaths());
  return urls;
}

// ---------------------------------------------------------------- public entry

const TIER_PATHS: Record<AssetTier, () => string[]> = {
  title: titlePaths,
  picker: pickerPaths,
  map: mapImagePaths,
  idle: idlePaths,
};

/**
 * Public-relative asset paths the boot warmer queues for `tier`, before `assetUrl` resolves
 * them. Exported for the regression test that every path names a file in `public/` (the idle
 * tier once stripped `assets/` and asked for 40+ missing files on every session).
 */
export function assetPathsForTier(tier: AssetTier): string[] {
  return TIER_PATHS[tier]();
}

let prepared = false;

/** Queues every tier (without starting anything) so `ensureTier` can pull them in order. */
function prepareTiers(): void {
  if (prepared) return;
  prepared = true;
  // Queue order is the order the player meets the screens: the picker is two taps away,
  // the board is reachable only after the picker is dismissed.
  for (const tier of ['title', 'picker', 'map', 'idle'] as AssetTier[]) {
    enqueue(tier, TIER_PATHS[tier]());
  }
}

function settleMapJson(state: TierState): void {
  state.loaded += 1;
  for (const cb of state.progress) cb({ loaded: state.loaded, total: state.total, tier: 'map' });
  if (state.loaded >= state.total && !state.finished) {
    state.finished = true;
    state.resolve();
  }
}

/** Starts the blocking title tier. Call once from `main.ts` before `app.boot()`. */
export function startCriticalAssets(onProgress?: (p: PreloadProgress) => void): Promise<void> {
  prepareTiers();
  if (onProgress) onTierProgress('title', onProgress);
  return ensureTier('title');
}

/**
 * After the title is up: pull the remaining tiers in the background, in screen order.
 * Picker and map start together (the player may jump straight into a game), with the shared
 * critical pool keeping the request count sane. Idle-tier work waits for a real idle frame.
 */
export function continueAssetWarmup(): void {
  const pickerDone = ensureTier('picker');
  const mapDone = ensureTier('map');
  void Promise.all([pickerDone, mapDone]).then(() => new Promise<void>((resolve) => {
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    if (idle) idle(() => resolve(), { timeout: 2500 });
    else window.setTimeout(resolve, 1200);
  })).then(() => {
    startTier('idle');
  });
}

/** Comedic loading lines. `ratio` is 0..1. */
export function loadingLine(ratio: number, tier: AssetTier): string {
  const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  const stage = (tier === 'title' ? [
    '地図係が倉庫から地球を出しています',
    '国境線に定規を当てています',
    '王冠を磨いています',
  ] : tier === 'picker' ? [
    `${GAME_DATA.characters.length} 人分の顔写真を並べています`,
    '桃太郎にきびだんごを渡しています',
    'キャラの名札を書き直しています',
  ] : tier === 'map' ? [
    '大陸を一枚ずつ貼っています',
    '海に青を塗っています',
    '駅の看板を立てています',
  ] : [
    '天国と地獄の背景を干しています',
    '感情の差分をこっそり描き足しています',
    '新聞の見出しを考えています',
  ])[Math.min(2, Math.floor(ratio * 3))];
  return `${stage}… ${pct}%`;
}