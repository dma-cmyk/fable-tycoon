// 取り立て屋の固定台詞と災害・善行の定義 (2026-11 fun overhaul).
//
// このファイルは純粋なデータだけを持つ。`tools/gen-voice.mjs` は Node から直接このモジュールを
// import して音声の登録漏れを検出するため、実行時 import（他モジュールへの依存）を置かない。
// 台詞は固定文字列のみ（プレイヤー名・数値を含めない）。音声化できるよう 45 文字以内・
// 英字と数字なしで書く。

import type { GameEventDef, SpeakerRef } from './types';

export interface PiperFormDef {
  level: 1 | 2 | 3;
  npcId: 'piper1' | 'piper2' | 'piper3';
  nameJa: string;
  shortJa: string;
}

/** 3 段階の姿。level は PiperState.level と一致する。 */
export const PIPER_FORMS: readonly PiperFormDef[] = [
  { level: 1, npcId: 'piper1', nameJa: 'ハーメルンの取り立て屋', shortJa: '笛吹き' },
  { level: 2, npcId: 'piper2', nameJa: 'ブラック取り立て屋', shortJa: 'ブラック' },
  { level: 3, npcId: 'piper3', nameJa: 'キング取り立て屋', shortJa: 'キング' },
];

export type PiperDisasterKind =
  | 'city_fire_sale'
  | 'charity_gala'
  | 'trophy_sale'
  | 'abduction'
  | 'card_confiscation'
  | 'king_tax'
  | 'hell_ride';

export interface PiperDisasterDef {
  kind: PiperDisasterKind;
  /** 画面に大きく出す風刺タイトル（音声化しない） */
  title: string;
  /** ナレーターの固定ナレーション（音声化する） */
  narration: string;
}

/** キングの災害ルーレット。5〜7 種類。 */
export const PIPER_DISASTERS: readonly PiperDisasterDef[] = [
  {
    kind: 'city_fire_sale',
    title: '一等地、二束三文セール',
    narration: '取り立て屋が街の物件を二束三文で売り払った！',
  },
  {
    kind: 'charity_gala',
    title: 'チャリティーガラで全額寄付',
    narration: '所持金の半分が謎のチャリティーに消えた！',
  },
  {
    kind: 'trophy_sale',
    title: '自慢の物件、叩き売り',
    narration: '一番高い物件が二割の値段で売られた！',
  },
  {
    kind: 'abduction',
    title: '強制バカンスで地球の裏側へ',
    narration: '取り立て屋に拉致され、遠い街へ飛ばされた！',
  },
  {
    kind: 'card_confiscation',
    title: 'カード目録、全部押収',
    narration: '手札が全部押収され、保管料まで取られた！',
  },
  {
    kind: 'king_tax',
    title: '全物件にキング税',
    narration: '持っている物件すべてに王様の税金がかかった！',
  },
];

/** キングの 10% 悪夢。災害ルーレットとは別枠で、いきなり地獄へ送る。 */
export const PIPER_HELL_DISASTER: PiperDisasterDef = {
  kind: 'hell_ride',
  title: '借金地獄へご招待',
  narration: 'キングの招待で、借金地獄へ落とされた！',
};

export type PiperGiftKind = 'debt_payoff' | 'free_property' | 'cash_gift';

export interface PiperGiftDef {
  kind: PiperGiftKind;
  /** 画面に出す風刺タイトル */
  title: string;
  /** ナレーターの固定ナレーション */
  narration: string;
}

/** 気まぐれな善行。借金返済 → 物件購入 → 現金の順に優先する。 */
export const PIPER_GIFTS: readonly PiperGiftDef[] = [
  {
    kind: 'debt_payoff',
    title: '借金、まさかの全額チャラ',
    narration: '取り立て屋が気まぐれに借金を払ってくれた！',
  },
  {
    kind: 'free_property',
    title: '身代わり投資、勝手に購入',
    narration: '取り立て屋が勝手に物件を買ってくれた！',
  },
  {
    kind: 'cash_gift',
    title: '路地裏で現金を拾った',
    narration: '取り立て屋が謎の現金を置いていった！',
  },
];

/** 変身ルーレットが止まったときに、その姿の声で喋る固定台詞。 */
export const PIPER_VOICE_LINES: Readonly<Record<1 | 2 | 3, readonly string[]>> = {
  1: ['笛の音色で、お金をいただきます。', '取り立てです。笑顔でお願いします。'],
  2: ['黒い笛ほど、よく響くのです。', 'ブラックです。分割払いは認めません。'],
  3: ['王の笛です。財布ごと持っていきます。', 'ひれ伏しなさい。王税の時間です。'],
};

// ---------------------------------------------------------------- 示談イベント

/** 「1回休み」の代わりに示談金を払う 2 択。engine の event フェーズをそのまま流用する。 */
export const PIPER_DEAL_EVENT_ID = 'piper_deal';

/**
 * 示談イベントの開幕ナレーション。パネルに出す題と 2 つの選択肢を、そのまま声でも読む
 * （このイベントは engine の特別分岐で開くため、通常の eventOpeningSpeech / choiceMadeSpeech を
 * 通らない。題と選択肢をここで読まないと、画面上の文字が声にならない）。
 */
export const PIPER_DEAL_NARRATION =
  '取り立て屋の示談。休むか、示談金を払って動くか、選んでください。';

export const PIPER_DEAL_EVENT: GameEventDef = {
  id: PIPER_DEAL_EVENT_ID,
  title: '取り立て屋の示談',
  kind: 'fable',
  // 舞台絵（報告168）。`src/ui/piperArt.ts` の場面表と同じファイル。
  image: 'assets/events/piper-deal.webp',
  satireNote:
    '取り立て屋が「1回休み」の代わりに示談金を要求する、という完全創作のやり取りです。',
  weight: 0, // ニュースマス抽選には出ない（取り立て屋のいたずらからのみ開く）
  lines: [],
  choices: [
    {
      label: '休む（1回休み）',
      detail: '財布は守れるが、この手番は終わり。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '示談金を払って動く',
      detail: '純資産の約5%（ブラック取り立て屋は10%）を払って、そのまま手番を続ける。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

// ---------------------------------------------------------------- 物件没収の示談

/**
 * Lv1 / Lv2 の物件没収を「差し出す / 示談金」で選ぶイベント。
 * 上限内の物件があるときだけ開く（エンジンの onEventChoice が id で解決する）。
 */
export const PIPER_CONFISCATE_EVENT_ID = 'piper_confiscate';

/**
 * 物件没収イベントの開幕ナレーション。パネルに出す題と 2 つの選択肢を、そのまま声でも読む
 * （示談と同じく engine の特別分岐で開くため、題・選択肢・結果の通常の say 経路を通らない）。
 */
export const PIPER_CONFISCATE_NARRATION =
  '取り立て屋の物件没収。物件を差し出すか、示談金を払うか、選んでください。';

export const PIPER_CONFISCATE_EVENT: GameEventDef = {
  id: PIPER_CONFISCATE_EVENT_ID,
  title: '取り立て屋の物件没収',
  kind: 'fable',
  // 舞台絵（報告168）。`src/ui/piperArt.ts` の場面表と同じファイル。
  image: 'assets/events/piper-seize.webp',
  satireNote:
    '取り立て屋が物件を差し出すか示談金を払うかを迫る、という完全創作のやり取りです。',
  weight: 0, // ニュースマス抽選には出ない（取り立て屋のいたずらからのみ開く）
  lines: [],
  choices: [
    {
      label: '物件を差し出す',
      detail: '狙われた物件を失う。二束三文の手取りだけが残る。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '示談金を払う',
      detail: '物件の現在価格の約6割を払って守る。現金が足りなければ他の物件を売る。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

// ---------------------------------------------------------------- 号外（取り立て屋の特報 8 本）
//
// 通常抽選には出さないコード定義の記事。既存のいたずら・災害・善行の抽選結果が条件に
// 合ったときだけ、その処理を号外の二択に差し替える（同じいたずらを二重に起こさない）。
// 数値は `piperSpecials.ts` が状態から決定的に計算し、開いた時点で eventFlags に固定する。
// 台詞の下書き（offerLine / reactionLine / replies）は Hydrogen の書き直し後に音声化する。
// この時点では narrator の開幕ナレーションだけを voice 対象にする（掛け合いの声は作らない）。

export const PIPER_WRISTBAND_RETURN_EVENT_ID = 'piper_wristband_return_fee';
export const PIPER_ARCHIVE_FEE_EVENT_ID = 'piper_archive_fee';
export const PIPER_GALA_PRESS_BUDGET_EVENT_ID = 'piper_gala_press_budget';
export const PIPER_KING_TAX_HEARING_EVENT_ID = 'piper_king_tax_hearing';
export const PIPER_COMPULSORY_HOLIDAY_EVENT_ID = 'piper_compulsory_holiday';
export const PIPER_GIFT_NAMING_RIGHTS_EVENT_ID = 'piper_gift_naming_rights';
export const PIPER_CITY_LIQUIDATION_STAY_EVENT_ID = 'piper_city_liquidation_stay';
export const PIPER_RECEIPT_ASSET_OPTION_EVENT_ID = 'piper_receipt_asset_option';

export interface PiperSpecialDef {
  event: GameEventDef;
  /** 記事の事実欄に当たる紹介。開幕ナレーションにも含める。 */
  intro: string;
  /** 開幕ナレーション（音声化する。題と 2 つの選択肢の文を含める）。 */
  narration: string;
  /** 編集部の未取得ヒント。 */
  hint: string;
  /** この特報を出せる取り立て屋のレベル（口上・返しの声を割り当てる）。 */
  forms: readonly (1 | 2 | 3)[];
  /** 取り立て屋の口上（音声化する）。 */
  offerLine: string;
  /** 相手役の返し（音声化する）。 */
  reactionSpeaker: `char:${string}`;
  reactionLine: string;
  /** 選択肢 0 / 1 を選んだ後の返し（音声化する）。 */
  replies: readonly [string, string];
}

const PIPER_SPECIAL_NOTE =
  '対局の取り立て屋を題材にした完全創作。実在の会社・人物・商品・事件ではありません。';

export const PIPER_WRISTBAND_RETURN_EVENT: GameEventDef = {
  id: PIPER_WRISTBAND_RETURN_EVENT_ID,
  title: '金運商材に返品窓口、返ってくるのは請求書',
  kind: 'fable',
  image: 'assets/events/piper-wristband-return.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}「金運」を売る商材と返品手数料の構図を誇張しています。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: 'そのまま引き取る',
      detail: '現金で正規代金を払う。足りなければ借金になり、物件を売って工面する。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '急行券を渡して返品する',
      detail: '「急行ゴブリン便」を1枚と返品手数料を渡す。残りの札とこの手番はそのまま。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_ARCHIVE_FEE_EVENT: GameEventDef = {
  id: PIPER_ARCHIVE_FEE_EVENT_ID,
  title: '手札の保管料、札を捨てるほど稼げると発表',
  kind: 'fable',
  image: 'assets/events/piper-archive-fee.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}手札の保管サービスという建前と、実際に焼かれる札の対比です。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '保管を任せる',
      detail: '手札から無作為に1〜2枚を失う（戻らない）。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '保管料を払う',
      detail: '保管料を払って、失うはずの札を守る。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_GALA_PRESS_BUDGET_EVENT: GameEventDef = {
  id: PIPER_GALA_PRESS_BUDGET_EVENT_ID,
  title: '王室の慈善晩餐会、招待客の財布だけ出席',
  kind: 'fable',
  image: 'assets/events/piper-gala.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}王室の慈善晩餐会と寄付の領収書を誇張した構図です。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '寄付の領収書を取る',
      detail: '現金の半分を寄付する（キングの既存ルール）。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '看板の卵で代納',
      detail: '「金の卵」を1枚差し出し、寄付額の6割を現金で払う。卵の効果は起きない。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_KING_TAX_HEARING_EVENT: GameEventDef = {
  id: PIPER_KING_TAX_HEARING_EVENT_ID,
  title: '王税の減額窓口、代金はきょう一日',
  kind: 'fable',
  image: 'assets/events/piper-lv3.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}王税の減額申請と、待ち時間を費用として数えない窓口の構図です。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '王税を払って出発',
      detail: '王税を払って出発する。現金が足りなければ物件が安く売られる。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '異議申立てに並ぶ',
      detail: '減免額を払い、物件を売らずにこの手番を終える。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_COMPULSORY_HOLIDAY_EVENT: GameEventDef = {
  id: PIPER_COMPULSORY_HOLIDAY_EVENT_ID,
  title: '強制保養便を就航、帰りの便は経費削減',
  kind: 'fable',
  image: 'assets/events/piper-compulsory-holiday.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}王室航空の強制保養便と、帰りの便の経費削減を誇張しています。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '保養便に乗る',
      detail: '最遠の街へ飛ばされ、保養費を取られる。そのまま手番を続ける。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '乗らずに待機する',
      detail: '移動せず保養費を払い、この手番を終える。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_GIFT_NAMING_RIGHTS_EVENT: GameEventDef = {
  id: PIPER_GIFT_NAMING_RIGHTS_EVENT_ID,
  title: '善行の看板、店より先に寄贈者の名前',
  kind: 'fable',
  image: 'assets/events/piper-gift.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}寄贈と看板の命名権を誇張した構図です。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '看板付きの店を受け取る',
      detail: '空き店舗を看板付きで受け取る。独占が完成すれば成立する。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '看板は断り現金を受け取る',
      detail: '店は受け取らず、代わりに現金を受け取る。独占は成立しない。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_CITY_LIQUIDATION_STAY_EVENT: GameEventDef = {
  id: PIPER_CITY_LIQUIDATION_STAY_EVENT_ID,
  title: '街を救う緊急買い上げ、店は消えるが名目は残る',
  kind: 'fable',
  image: 'assets/events/piper-seize.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}街の緊急買い上げと、統計の分母を減らす名目を誇張しています。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '買い上げに応じる',
      detail: '対象の店を二束三文で処分する。手取りは手元現金に残る（キングの既存ルール）。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '同額を払い店舗を守る',
      detail: '対象の時価相当を払って店と独占を守る。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_RECEIPT_ASSET_OPTION_EVENT: GameEventDef = {
  id: PIPER_RECEIPT_ASSET_OPTION_EVENT_ID,
  title: '現金払いと書いて物件払い、換金の差額は別紙',
  kind: 'fable',
  image: 'assets/events/piper-deal.webp',
  satireNote: `${PIPER_SPECIAL_NOTE}現金請求と物件換金の差額表示を誇張した構図です。`,
  weight: 0,
  lines: [],
  choices: [
    {
      label: '現金で済ませる',
      detail: '請求額を現金で払う。物件は残る。この手番は続く。',
      effects: [],
      cpuWeight: 1,
    },
    {
      label: '指定の一店を換金して払う',
      detail: '指定の一店を通常売価で換金して払う。現金は多く残るが、純資産は減る。',
      effects: [],
      cpuWeight: 1,
    },
  ],
};

export const PIPER_WRISTBAND_RETURN_SPECIAL: PiperSpecialDef = {
  event: PIPER_WRISTBAND_RETURN_EVENT,
  intro: '金運ブレスレットの返品窓口が開設された。返ってくるのは、返品手数料の請求書だけだ。',
  narration:
    '特報。金運商材に返品窓口、返ってくるのは請求書。金運ブレスレットの返品窓口が開設された。返ってくるのは、返品手数料の請求書だけだ。そのまま引き取るか、急行券を渡して返品するか、選んでください。',
  forms: [2],
  hint: 'ブラック取り立て屋の押し売りが、返品手数料の二択になった特報。急行ゴブリン便を持っていると、手数料で済みます。',
  offerLine: 'ご安心を。金運は保証しませんが、買っても返しても請求できる親切設計です。',
  reactionSpeaker: 'char:issun',
  reactionLine: 'なるほど、品物じゃなく返品窓口を売るのかい。僕の針よりよく刺さる商売だね。',
  replies: [
    'お買い上げありがとうございます。ちなみに、苦情の窓口も別料金です。',
    'ご返品ありがとうございます。切符と手数料で、私の金運は上がりました。',
  ],
};

export const PIPER_ARCHIVE_FEE_SPECIAL: PiperSpecialDef = {
  event: PIPER_ARCHIVE_FEE_EVENT,
  intro: '取り立て屋が手札の保管サービスを始めた。保管料を払わなければ、札は無作為に焼かれる。',
  narration:
    '特報。手札の保管料、札を捨てるほど稼げると発表。取り立て屋が手札の保管サービスを始めた。保管料を払わなければ、札は無作為に焼かれる。保管を任せるか、保管料を払うか、選んでください。',
  forms: [1, 2],
  hint: '通常・ブラックのカード破棄が、保管料の二択になった特報。高価な札ほど、払って守る価値があります。',
  offerLine: '手札の保管はお任せください。料金がなければ、灰にして大切に保管いたします。',
  reactionSpeaker: 'char:morgiana',
  reactionLine: 'あら、保管庫と書いて焼却炉なのね。守りたいのは手数料のほうでしょう。',
  replies: [
    '承りました。灰にして保管しましたので、もう誰にも奪われませんよ。',
    'お支払いありがとうございます。今回は、焼却炉に入れずにお返ししますね。',
  ],
};

export const PIPER_GALA_PRESS_BUDGET_SPECIAL: PiperSpecialDef = {
  event: PIPER_GALA_PRESS_BUDGET_EVENT,
  intro: '王室の慈善晩餐会が開かれた。招待客の財布だけが出席し、拍手は王室のものになった。',
  narration:
    '特報。王室の慈善晩餐会、招待客の財布だけ出席。王室の慈善晩餐会が開かれた。招待客の財布だけが出席し、拍手は王室のものになった。寄付の領収書を取るか、看板の卵で代納するか、選んでください。',
  forms: [3],
  hint: 'キングの慈善ガラが、金の卵で代納できる特報。寄付額の6割と卵1枚で済みます。',
  offerLine: '王室の慈善晩餐会です。ご出席は財布だけで結構、名誉と拍手は王室が頂きます。',
  reactionSpeaker: 'char:golden_goose',
  reactionLine: '財布だけが並ぶ晩餐会ですね。王室の名声まで、私たちの懐から出すのですか。',
  replies: [
    '尊いご寄付を確かに。王室の美談として、今夜の号外に大きく載せますよ。',
    '見事な金の卵とご寄付です。王室の看板に飾れば、こちらの名声が輝きますね。',
  ],
};

export const PIPER_KING_TAX_HEARING_SPECIAL: PiperSpecialDef = {
  event: PIPER_KING_TAX_HEARING_EVENT,
  intro: '王税の減額窓口が開いた。減免を選ぶと、審査の列に並ぶ代わりに、きょう一日を失う。',
  narration:
    '特報。王税の減額窓口、代金はきょう一日。王税の減額窓口が開いた。減免を選ぶと、審査の列に並ぶ代わりに、きょう一日を失う。王税を払って出発するか、異議申立てに並ぶか、選んでください。',
  forms: [3],
  hint: 'キングの王税が、現金か時間かの二択になった特報。現金を残すと、この手番を失います。',
  offerLine: 'お慈悲で減税しましょう。窓口の列で過ごす時間なら、王室には無料ですから。',
  reactionSpeaker: 'char:white_rabbit',
  reactionLine: '時計を見てください！ 王室の窓口だけは、人の時間を無料だと思ってるんですか！',
  replies: [
    '満額のお納めを確かに。お金さえ払えば、行列など最初から存在しないのです。',
    '減額を承りました。整理券をどうぞ。順番が来るころには、きょうは終わりです。',
  ],
};

export const PIPER_COMPULSORY_HOLIDAY_SPECIAL: PiperSpecialDef = {
  event: PIPER_COMPULSORY_HOLIDAY_EVENT,
  intro: '王室航空が強制保養便を就航させた。行き先は最遠の街、帰りの便は経費削減で未定だ。',
  narration:
    '特報。強制保養便を就航、帰りの便は経費削減。王室航空が強制保養便を就航させた。行き先は最遠の街、帰りの便は経費削減で未定だ。保養便に乗るか、乗らずに待機するか、選んでください。',
  forms: [3],
  hint: 'キングの強制バカンスが、乗るか待つかの二択になった特報。目的地が遠くなるなら待つ方が得です。',
  offerLine: '強制保養へどうぞ。片道切符で経費を削りましたが、満足度は王室が満点にします。',
  reactionSpeaker: 'char:sinbad',
  reactionLine: '片道切符で強制保養とは、海賊よりえげつないな。ついでに運賃も経費で削れよ。',
  replies: [
    'ご搭乗ありがとうございます。保養費は頂き、遠い街へご招待です。帰りは歩きで。',
    'キャンセルですね。乗らなくても保養費は満額、きょうの予定はこれで終わりです。',
  ],
};

export const PIPER_GIFT_NAMING_RIGHTS_SPECIAL: PiperSpecialDef = {
  event: PIPER_GIFT_NAMING_RIGHTS_EVENT,
  intro: '取り立て屋が空き店舗を寄贈すると申し出た。看板には店名より先に、寄贈者の名前が入る。',
  narration:
    '特報。善行の看板、店より先に寄贈者の名前。取り立て屋が空き店舗を寄贈すると申し出た。看板には店名より先に、寄贈者の名前が入る。看板付きの店を受け取るか、看板は断り現金を受け取るか、選んでください。',
  forms: [1, 2, 3],
  hint: '気まぐれな善行が、看板付きの店か現金かの二択になった特報。独占が狙えるなら店が得です。',
  offerLine: '気まぐれな善行ですよ。私の名前の大きな看板に、おまけでお店を差し上げます。',
  reactionSpeaker: 'char:red_hood',
  reactionLine: 'おまけがお店とは立派ね。看板の隅くらい、私の店の名前に分けてくれるかしら。',
  replies: [
    'お受け取り感謝します。これからはお店の評判も、すべて私の名前で広まりますね。',
    '現金をご希望ですか。看板は諦めますが、善行をした噂だけは広めておきますね。',
  ],
};

export const PIPER_CITY_LIQUIDATION_STAY_SPECIAL: PiperSpecialDef = {
  event: PIPER_CITY_LIQUIDATION_STAY_EVENT,
  intro: '王室が街の店を緊急買い上げすると発表した。店は消えるが、買い上げの名目は残る。',
  narration:
    '特報。街を救う緊急買い上げ、店は消えるが名目は残る。王室が街の店を緊急買い上げすると発表した。店は消えるが、買い上げの名目は残る。買い上げに応じるか、同額を払い店舗を守るか、選んでください。',
  forms: [3],
  hint: 'キングの街の緊急買い上げが、店を守る二択になった特報。現金で払えば独占も残ります。',
  offerLine: '街を救う緊急買い上げです。店を減らせば、不振の店など最初からなかったことになります。',
  reactionSpeaker: 'char:dwarf',
  reactionLine: 'お店ごと、統計の分母までつるはしで叩き割るつもりかい。乱暴な救済だな！',
  replies: [
    'ご協力に感謝します。お店は跡形もありませんが、街の成績は急上昇しましたよ。',
    'お支払いを確認しました。お店は残しますが、買い上げ用の予算だけは頂戴します。',
  ],
};

export const PIPER_RECEIPT_ASSET_OPTION_SPECIAL: PiperSpecialDef = {
  event: PIPER_RECEIPT_ASSET_OPTION_EVENT,
  intro: '現金で払えという請求書に、物件で払う欄があった。換金の差額は、別紙に回された。',
  narration:
    '特報。現金払いと書いて物件払い、換金の差額は別紙。現金で払えという請求書に、物件で払う欄があった。換金の差額は、別紙に回された。現金で済ませるか、指定の一店を換金して払うか、選んでください。',
  forms: [1, 2],
  hint: '通常・ブラックの現金取り立てが、物件換金の二択になった特報。手元現金を残したいときに有効です。',
  offerLine: 'お代は現金で結構です。お店を崩して現金に換える親切設計、目減り分は別紙にて。',
  reactionSpeaker: 'char:miller_daughter',
  reactionLine: '都合のいい別紙ね。消えるのは店の名前で、損の差し引きは裏へ隠すつもりなの？',
  replies: [
    '現金で確かに頂戴しました。せっかく用意した別紙の出番は、また次回ですね。',
    '換金を承りました。現金払いの領収書と、目減り分の別紙をどうぞお納めください。',
  ],
};

export const PIPER_SPECIALS: readonly PiperSpecialDef[] = [
  PIPER_WRISTBAND_RETURN_SPECIAL,
  PIPER_ARCHIVE_FEE_SPECIAL,
  PIPER_GALA_PRESS_BUDGET_SPECIAL,
  PIPER_KING_TAX_HEARING_SPECIAL,
  PIPER_COMPULSORY_HOLIDAY_SPECIAL,
  PIPER_GIFT_NAMING_RIGHTS_SPECIAL,
  PIPER_CITY_LIQUIDATION_STAY_SPECIAL,
  PIPER_RECEIPT_ASSET_OPTION_SPECIAL,
];

export const PIPER_SPECIAL_EVENTS: readonly GameEventDef[] = PIPER_SPECIALS.map(
  (special) => special.event,
);

export const PIPER_SPECIAL_IDS: ReadonlySet<string> = new Set(
  PIPER_SPECIALS.map((special) => special.event.id),
);

/** 編集部の未取得ヒント（示談・没収も含む）。 */
export const PIPER_ARTICLE_HINTS: Readonly<Record<string, string>> = {
  [PIPER_DEAL_EVENT_ID]: '取り立て屋の示談。休むか、示談金を払って動くかの二択です。',
  [PIPER_CONFISCATE_EVENT_ID]:
    '取り立て屋の物件没収。物件を差し出すか、示談金を払って守るかの二択です。',
  ...Object.fromEntries(PIPER_SPECIALS.map((special) => [special.event.id, special.hint])),
};

export function piperSpecialDef(eventId: string): PiperSpecialDef | undefined {
  return PIPER_SPECIALS.find((special) => special.event.id === eventId);
}

export interface PiperVoiceLine {
  speaker: SpeakerRef;
  text: string;
}

/** gen-voice 用: 取り立て屋 NPC の全固定台詞。 */
export function piperVoiceLines(): PiperVoiceLine[] {
  const out: PiperVoiceLine[] = [];
  for (const form of PIPER_FORMS) {
    for (const text of PIPER_VOICE_LINES[form.level]) {
      out.push({ speaker: `npc:${form.npcId}`, text });
    }
  }
  // 号外の口上と選択後の返しは、その特報を出せる取り立て屋の姿の声で読む。
  // 相手役の返しは reactionSpeaker の声。掛け合いの声もここで登録する。
  for (const special of PIPER_SPECIALS) {
    for (const level of special.forms) {
      const form = PIPER_FORMS[level - 1];
      out.push({ speaker: `npc:${form.npcId}`, text: special.offerLine });
      for (const reply of special.replies) out.push({ speaker: `npc:${form.npcId}`, text: reply });
    }
    out.push({ speaker: special.reactionSpeaker, text: special.reactionLine });
  }
  return out;
}

/** gen-voice 用: 災害と善行のナレーション（narrator ボイスで生成する）。 */
export function piperNarrationTexts(): string[] {
  return [
    ...PIPER_DISASTERS.map((disaster) => disaster.narration),
    PIPER_HELL_DISASTER.narration,
    PIPER_DEAL_NARRATION,
    PIPER_CONFISCATE_NARRATION,
    ...PIPER_GIFTS.map((gift) => gift.narration),
    ...PIPER_SPECIALS.map((special) => special.narration),
  ];
}

/** kind から災害定義を引く（hell_ride も含む）。 */
export function piperDisasterDef(kind: PiperDisasterKind): PiperDisasterDef {
  if (kind === 'hell_ride') return PIPER_HELL_DISASTER;
  return PIPER_DISASTERS.find((disaster) => disaster.kind === kind) ?? PIPER_DISASTERS[0];
}

/** kind から善行定義を引く。 */
export function piperGiftDef(kind: PiperGiftKind): PiperGiftDef {
  return PIPER_GIFTS.find((gift) => gift.kind === kind) ?? PIPER_GIFTS[0];
}