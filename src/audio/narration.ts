// Fixed narrator lines. Everything here is voiced ahead of time, so every string must be a
// constant (no player names, no numbers that depend on the game state). The voice generator calls
// the same functions to enumerate all texts, which keeps audio and subtitles from drifting apart.

import type { City } from '../core/types';

/** Generic narrator lines that do not depend on a city. */
export const NARRATION = {
  gameStart: '世界を巡って、一番儲けた者の勝ちです。ゲーム開始！',
  yearEnd: '決算の時間です！',
  lastYear: '最終年度です。最後の決算まで気を抜かないでください！',
  piperAppear: 'ハーメルンの取り立て屋が現れました！',
  piperLevelUp: '取り立て屋がレベルアップしました！',
  piperMove: '取り立て屋が、別のプレイヤーに憑きました！',
  monopoly: '都市を独占しました。収益が二倍です！',
  blue: '青マスです。臨時収入がありました！',
  red: '赤マスです。想定外の出費です！',
  yellow: '黄色のマスです。カードを引きます！',
  news: '世界ニュースイベントです！',
  gameOver: 'ゲーム終了！',
  winner: '世界一の大富豪が決まりました！',
  // --- fun overhaul 2026-11-26 (Showdown) ---
  finalYear: '最終年です。目的地ボーナスは二倍。ここからが本番です！',
  finalStretch: '最終盤です。目的地ボーナスは二倍。逆転はここからです！',
  underdogGrant: '最下位に、下剋上の豆を授けます。形勢逆転なるか。',
  underdog: '下剋上の豆が爆ぜました。最下位が首位から搾り取ります！',
  buyout: '買収成立。持ち主の悲鳴が世界に響きます。',
  monopolyBreak: '独占が、買収によって崩れました！',
  // --- 2026-11-30: 23-card expansion (report 156 §5) ---
  /** 敵対的買収が鏡・弁護士で止められたときだけ。成功時は buyout を使う。 */
  takeoverBlocked: '敵対的買収は阻止されました！',
  // --- fun overhaul 2026-11-26 第2弾 (寄り道依頼) ---
  errandDone: '寄り道の依頼を果たしました。報酬をどうぞ。',
} as const;

/**
 * カード別の使用アナウンス（report 156 §5）。確定した `card_use` 1 回につき 1 本。
 * `takeover` は判定後の `NARRATION.buyout` / `NARRATION.takeoverBlocked`、
 * `underdog` は処理後の `NARRATION.underdog` が担当するので、ここでは engine が選ばない
 * （game.ts も二重再生しない）。
 */
export const CARD_NARRATION: Readonly<Record<string, string>> = {
  express2: '急行列車、発車！',
  express3: '超特急、発車！',
  pegasus: '飛行機チケット、出発！',
  carpet: '魔法のじゅうたん、浮上！',
  rocket: 'ロケット便、発射！',
  tariff: '関税カード、徴収開始！',
  subsidy: '謎の補助金、支給！',
  bailout: '借金、みんなで肩代わり！',
  stop: '牛歩法案、発動！',
  takeover: '買収成立。持ち主の悲鳴が世界に響きます。',
  piper_pass: '笛の押し付け、発動！',
  golden_egg: '金の卵、臨時配当！',
  insider: '噂話カード、目的地を変更！',
  shield: '弁護士軍団、出動！',
  underdog: '下剋上の豆が爆ぜました。最下位が首位から搾り取ります！',
  red_hood_insurance: '赤ずきんの赤字保険、適用！',
  mirror_objection: '魔法の鏡、異議あり！',
  pumpkin_relief: 'かぼちゃの生活給付、支給！',
  straw_liquidation: 'わらしべ換金所、現金払い！',
  wolf_monopoly_levy: 'オオカミの独占追徴、発動！',
  dwarf_branch_tour: '小人の支店視察へ出発！',
  rabbit_deadline: '白ウサギ、締切延長！',
  piper_settlement: '笛吹きに、手切れ金！',
};

export type NarrationKey = keyof typeof NARRATION;

/**
 * 寄り道依頼の依頼主ごとの固定ナレーション。1 人 1 件。
 * キャラクター本人の声は `lines` に新しいキーを足さずに済ませるため、ナレーターが読み上げる。
 * 45 文字以内・英字と数字なし（`tools/gen-voice.mjs` がそのまま音声化する）。
 */
export const ERRAND_NARRATION: Readonly<Record<string, string>> = {
  momotaro: '桃太郎から頼みがある。鬼ヶ島の下見をしてほしいそうだ。',
  momo_dog: '犬がお使いを頼みたいそうだ。きびだんごを届けてあげて。',
  momo_monkey: '猿の頼みだ。桃の数をかぞえてきてほしい。',
  momo_pheasant: 'キジが鬼の偵察を頼んでいる。そっと見てきてあげて。',
  aka_oni: '赤鬼が泣き虫をなぐさめてほしいと頼んでいる。',
  kintaro: '金太郎が熊の背中を洗ってほしいと頼んでいる。',
  urashima: '浦島太郎が玉手箱を届けてほしいと頼んでいる。',
  kaguya: 'かぐや姫が月への手紙を託したいそうだ。',
  issun: '一寸法師が針の刀を研いでほしいと頼んでいる。',
  bunbuku: 'たぬきが茶釜を返してほしいと頼んでいる。',
  wukong: '孫悟空が仙桃を届けてほしいと頼んでいる。',
  sinbad: 'シンドバッドが七つ目の港へ行ってほしいそうだ。',
  aladdin: 'アラジンがランプを磨いてほしいと頼んでいる。',
  lamp_genie: '魔人が願い事を集めている。聞いてきてあげて。',
  ali_baba: 'アリババが合言葉を届けてほしいと頼んでいる。',
  anansi: 'アナンシが知恵の壺を探してほしいと頼んでいる。',
  alice: 'アリスが白ウサギを追ってほしいと頼んでいる。',
  white_rabbit: '白ウサギが懐中時計を直してほしいと頼んでいる。',
  cheshire: 'チェシャ猫が笑い方を教えてほしいと頼んでいる。',
  heart_queen: 'ハートの女王がタルトを焼いてほしいと命じている。',
  mad_hatter: '帽子屋がお茶会の席を確保してほしいと頼んでいる。',
  naked_emperor: '王様が見えない服を仕立ててほしいと頼んでいる。',
  pinocchio: 'ピノキオが鼻を短くしてほしいと頼んでいる。',
  puss: '長靴をはいた猫が王様への贈り物を頼んでいる。',
  red_hood: '赤ずきんからお使いの頼み。ワインを届けてあげて。',
  wolf: 'オオカミが森の道を案内してほしいと頼んでいる。',
  granny: 'おばあさんが毛糸を買ってきてほしいと頼んでいる。',
  gretel: 'グレーテルがお菓子を届けてほしいと頼んでいる。',
  candy_witch: 'お菓子の家の魔女が砂糖の買い出しを頼んでいる。',
  rumpel: 'ルンペルが自分の名前を当ててほしいと頼んでいる。',
  jack: 'ジャックが豆の種を届けてほしいと頼んでいる。',
  giant: '豆の木の巨人が金の卵を探してほしいと頼んでいる。',
  cinderella: 'シンデレラがガラスの靴を探してほしいと頼んでいる。',
  stepmother: '継母が舞踏会の招待状を届けてほしいと頼んでいる。',
  stepsister: '義姉がドレスを借りてきてほしいと頼んでいる。',
  snow_white: '白雪姫が毒りんごを捨ててほしいと頼んでいる。',
  evil_queen: '魔女のお妃が鏡を磨いてほしいと頼んでいる。',
  dwarf: '小人が鉱石を届けてほしいと頼んでいる。',
  mermaid: '人魚姫が声を届けてほしいと頼んでいる。',
  ugly_duckling: 'みにくいアヒルの子が白鳥を探してほしいそうだ。',
  ant: 'アリが砂糖を運んでほしいと頼んでいる。',
  grasshopper: 'キリギリスが冬支度を手伝ってほしいと頼んでいる。',
  golden_goose: '金の卵のガチョウが卵を届けてほしいと頼んでいる。',
  baba_yaga: 'バーバ・ヤーガが臼を返してほしいと頼んでいる。',
  tortoise: 'カメがウサギに手紙を届けてほしいと頼んでいる。',
  thumbelina: 'おやゆび姫が花の露を集めてほしいと頼んでいる。',
  robin_hood: 'ロビン・フッドが貧しい家への配達を頼んでいる。',
  kappa: '河童がきゅうりを届けてほしいと頼んでいる。',
  panchatantra_croc: 'ワニから、完熟マンゴーの差し入れのお願いです！',
  troll: '橋の下のトロルから、橋桁の請求書を届けるお願いです！',
  north_wind: '北風から、厚手のコートの回収のお願いです！',
  domovoi: 'ドモヴォイから、暖炉のミルク配達のお願いです！',
  firebird: '火の鳥から、黄金の羽根の鑑定のお願いです！',
  tiger_fox: '虎の威を借る狐から、大御所の推薦状を届けるお願いです！',
  scheherazade: 'シャハラザードから、続編の原稿を届けるお願いです！',
  saci: 'サシ・ペレレから、赤い帽子の捜索のお願いです！',
  condor: 'アンデスのコンドルから、銀山の双眼鏡を届けるお願いです！',
  kalulu: 'カルルから、太鼓の伝令を届けるお願いです！',
  leprechaun: 'レプラコーンから、片方の革靴を届けるお願いです！',
  kancil: 'カンチルから、森の地図を渡すお願いです！',
  otohime: '乙姫から、竜宮の船便を確かめるお願いです！',
  bamboo_cutter: '竹取の翁から、光る竹を探すお願いです！',
  tang_sanzang: '三蔵法師から、経巻を届けるお願いです！',
  morgiana: 'モルジアナから、玄関の印を見るお願いです！',
  geppetto: 'ゼペットから、人形の名前を届けるお願いです！',
  race_hare: '競走のウサギから、昼寝の場所の確保のお願いです！',
  andean_fox: 'アンデスのキツネから、帰りの便を探すお願いです！',
  kalulu_lion: '井戸番のライオンから、蜂蜜の壺を届けるお願いです！',
  kintaro_bear: '金太郎のクマから、米俵を届けるお願いです！',
  issun_princess: '一寸法師の姫から、針箱を届けるお願いです！',
  bunbuku_showman: '茶釜の興行師から、小屋の札を貼るお願いです！',
  kappa_horsekeeper: '馬方から、馬の水を汲むお願いです！',
  panchatantra_monkey: 'ジャンブーの猿から、岸の木を確かめるお願いです！',
  tiger_fox_tiger: '威を借りられた虎から、足跡を数えるお願いです！',
  kancil_croc: 'カンチルのワニから、渡しの頭数を数えるお願いです！',
  nyame: '天の神ニャメから、語りの代価を届けるお願いです！',
  pedrinho: 'ペドリーニョから、袋の口を縫うお願いです！',
  sun: '太陽から、商店の軒先を回るお願いです！',
  goose_keeper: 'ガチョウの飼い主から、卵の前売りを配るお願いです！',
  little_john: 'リトル・ジョンから、橋の寄付を集めるお願いです！',
  emperor_child: '真実を言う子から、空欄の帳面を届けるお願いです！',
  carabas: 'カラバ侯爵から、名刺を届けるお願いです！',
  miller_daughter: '粉ひきの娘から、契約書を届けるお願いです！',
  sea_witch: '海の魔女から、薬の瓶を届けるお願いです！',
  duck_mother: 'アヒルのお母さんから、餌を届けるお願いです！',
  vasilisa: 'ワシリーサから、灯りの油を届けるお願いです！',
  thumbelina_swallow: 'おやゆび姫のツバメから、春の手紙を届けるお願いです！',
  billy_goat_big: 'いちばん大きなヤギから、橋板を届けるお願いです！',
  domovoi_hostess: '家の女主人から、暖炉の薪を届けるお願いです！',
  ivan_firebird: 'イワン王子から、黄金の林檎を届けるお願いです！',
  boliauns_tom: 'トム・フィッツパトリックから、ひもを届けるお願いです！',
};

/** 依頼主が未知でも音声が欠けないようにする固定の受け皿。 */
export const ERRAND_NARRATION_FALLBACK = '寄り道の依頼が届きました。受けてみてはどうでしょう。';

export function errandNarration(requesterId: string): string {
  return ERRAND_NARRATION[requesterId] ?? ERRAND_NARRATION_FALLBACK;
}

/**
 * The one narrator line for a confirmed `card_use`. `takeover` and `underdog` are resolved by the
 * engine after the outcome is known, so the generic cue must not start them early.
 */
export function cardNarrationFor(cardId: string): string | null {
  if (cardId === 'takeover' || cardId === 'underdog') return null;
  return CARD_NARRATION[cardId] ?? null;
}

/** 「〇〇に到着！」 */
export function arrive(cityNameJa: string): string {
  return `${cityNameJa}に到着！`;
}

/** 「次の目的地は〇〇！」 */
export function destination(cityNameJa: string): string {
  return `次の目的地は${cityNameJa}！`;
}

/** 「〇〇に一番乗り！」 */
export function goal(cityNameJa: string): string {
  return `${cityNameJa}に一番乗り！`;
}

/**
 * Every narrator text the game can play: the generic table plus arrival / destination / first-goal
 * lines for each city. Used by tools/gen-voice.mjs to generate the full narrator voice set.
 */
export function allNarrationTexts(cities: readonly Pick<City, 'nameJa'>[]): string[] {
  const texts = new Set<string>(Object.values(NARRATION));
  for (const text of Object.values(ERRAND_NARRATION)) texts.add(text);
  for (const text of Object.values(CARD_NARRATION)) texts.add(text);
  texts.add(ERRAND_NARRATION_FALLBACK);
  for (const city of cities) {
    texts.add(arrive(city.nameJa));
    texts.add(destination(city.nameJa));
    texts.add(goal(city.nameJa));
  }
  return [...texts];
}