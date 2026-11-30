// 年度決算の号外見出し（YearReport.headline）と、その読み上げ文。
//
// 見出しは優勝者のキャラクター名を差し込むテンプレートなので、そのままでは音声を事前生成できない
// （プレイヤー名は自由入力）。そこで報告書 155 の方針 (a) を採る:
//   - 画面の見出しは名前入りのまま（新聞の見出しとして読める）。
//   - 声は名前を落とした固定文。数値・名前は画面だけが担当する（既存の「数値は画面に任せ、
//     声は種類だけ」に合わせる）。
// 表示テンプレートと読み上げ文を同じ表に置くので、見出しを足しても声の出典が 1 か所で済む。

interface HeadlineLine {
  /** 画面の見出し（`who` は勝者のキャラクター名）。 */
  display: (who: string) => string;
  /** ナレーターが読む固定文（名前・数字を含めない）。 */
  speech: string;
  /** 表示文から読み上げ文を引くための目印（表示テンプレートに必ず含まれる語）。 */
  marker: string;
}

/** 勝者のキャラクターを引けないときの受け皿（表示用）。 */
export const HEADLINE_UNKNOWN_WHO = '謎の投資家';

const HEADLINE_LINES: readonly HeadlineLine[] = [
  {
    marker: '世界の駅を買い占め',
    display: (who) => `${who}氏、世界の駅を買い占め「交通は私のもの」と会見`,
    speech: '今年の主役が世界の駅を買い占め、交通は私のものと会見しました。',
  },
  {
    marker: '今年の好景気はたまたまです',
    display: () => '専門家「今年の好景気はたまたまです」と断言、根拠は不明',
    speech: '専門家は、今年の好景気はたまたまですと断言しました。根拠は不明です。',
  },
  {
    marker: '資産が増加',
    display: (who) => `${who}氏の資産が増加、財務省「税制の勝利」と自画自賛`,
    speech: '今年の勝者の資産が増加し、財務省は税制の勝利と自画自賛しています。',
  },
  {
    marker: '物件投機で過去最高を更新',
    display: () => '世界経済、童話キャラの物件投機で過去最高を更新',
    speech: '世界経済は、おとぎ話の住人たちの物件投機で過去最高を更新しました。',
  },
  {
    marker: '富の再分配は済んだ',
    display: () => '「富の再分配は済んだ」と誰かが言った気がする',
    speech: '富の再分配は済んだと、誰かが言った気がします。',
  },
];

/** 勝者（席番号）から見出しを1本選ぶ。rng は使わない。 */
export function headlineFor(winnerId: number, who: string): string {
  const line = HEADLINE_LINES[Math.abs(winnerId) % HEADLINE_LINES.length];
  return line.display(who);
}

/** 画面の見出し → ナレーターの読み上げ文。未知の見出し（旧セーブ等）は null。 */
export function headlineSpeechOf(headline: string): string | null {
  const line = HEADLINE_LINES.find((entry) => headline.includes(entry.marker));
  return line ? line.speech : null;
}

/** gen-voice / 声の網羅テスト用: 読み上げ文の全種。 */
export function allHeadlineSpeeches(): string[] {
  return HEADLINE_LINES.map((line) => line.speech);
}