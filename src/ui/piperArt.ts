// 取り立て屋の場面 ↔ 舞台絵（報告 168）。
//
// 取り立て屋の場面は 2 つの表示で出る。どちらも同じ 800×450 の舞台絵を使う:
//   - イベント舞台 (EventPanel): 示談 `piper-deal` / 物件没収 `piper-seize`
//   - 舞台風の全画面カード (PiperShow): 変身ルーレット (Lv1/Lv2/キング) /
//     キングの大災害 (地獄送り・物件没収・王税) / 気まぐれな善行 / 笛の押し付け
//
// 絵の id はファイル名と一致する。追加したら
//   `node tools/art/sync_asset_manifest.mjs`
// で EVENT_IMAGE_IDS を取り直し、`src/ui/piperArt.test.ts` が実在・16:9・100 KB 以下を固定する。

export type PiperSceneKey =
  | 'piper-lv1'
  | 'piper-lv2'
  | 'piper-lv3'
  | 'piper-deal'
  | 'piper-seize'
  | 'piper-hell'
  | 'piper-pass'
  | 'piper-gift';

/** 場面 → 舞台絵。すべての場面に絵があることがテストで固定される。 */
export const PIPER_SCENE_IMAGE: Readonly<Record<PiperSceneKey, string>> = {
  'piper-lv1': 'assets/events/piper-lv1.webp',
  'piper-lv2': 'assets/events/piper-lv2.webp',
  'piper-lv3': 'assets/events/piper-lv3.webp',
  'piper-deal': 'assets/events/piper-deal.webp',
  'piper-seize': 'assets/events/piper-seize.webp',
  'piper-hell': 'assets/events/piper-hell.webp',
  'piper-pass': 'assets/events/piper-pass.webp',
  'piper-gift': 'assets/events/piper-gift.webp',
};

export const PIPER_SCENE_KEYS = Object.keys(PIPER_SCENE_IMAGE) as PiperSceneKey[];

export function piperScenePath(scene: PiperSceneKey): string {
  return PIPER_SCENE_IMAGE[scene];
}

/** 取り立て屋の姿 (1 笛吹き / 2 ブラック / 3 キング)。 */
export function piperFormScene(level: number): PiperSceneKey {
  if (level >= 3) return 'piper-lv3';
  if (level === 2) return 'piper-lv2';
  return 'piper-lv1';
}

/**
 * キングの大災害 → 舞台絵。地獄送りだけ専用の絵、物件が消える災害は没収の絵、
 * 金と拉致の災害はキングの絵（王税・寄付・バカンスは王の気まぐれで片付ける）。
 */
export function piperDisasterScene(kind: string): PiperSceneKey {
  switch (kind) {
    case 'hell_ride':
      return 'piper-hell';
    case 'city_fire_sale':
    case 'trophy_sale':
    case 'card_confiscation':
      return 'piper-seize';
    default:
      return 'piper-lv3';
  }
}

/** 笛の押し付け・手切れ金（取り立て屋が持ち主を変える場面）。 */
export function piperHandoverScene(): PiperSceneKey {
  return 'piper-pass';
}

/** 気まぐれな善行。 */
export function piperGiftScene(): PiperSceneKey {
  return 'piper-gift';
}