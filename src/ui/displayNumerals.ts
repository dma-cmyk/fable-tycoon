// 画面表示用の数字変換（報告書 169）。
//
// 字幕・イベント・決算会話の文字列は、VOICEVOX が正しく読めるように漢数字で書かれている
// （「一位」「二〇二二年」「四マス」「一万ビットコイン」）。音声はそのままに、**画面に出すときだけ**
// アラビア数字へ直す（「1位」「2022年」「4マス」「1万ビットコイン」）。
//
// 音声のキーは (voiceKey, 表示文) のハッシュなので、表示文を書き換えるとクリップが引けなくなる。
// そのため変換は「描画の直前」だけで行い、`say` の text・`gen-voice`・manifest には触れない。
//
// 変換は数の直後が**単位のホワイトリスト**に一致するときだけ行う。数字に見える語
// （一時的・一気・唯一・十分・一緒・万一…）は単位が続かないので、そのまま残る。
// `番` は「一番乗り」「一番下（＝最も）」のような慣用が多いため `番目` のときだけ直す。
// 単位は実コーパス（events / endingTalk / characters / turnLines / narration / eventSpeech /
// piperLines）で数を伴って現れたものだけを入れている。数を伴わない単位は入れない
// （変換対象が 0 件のまま表だけ増えるのを避ける）。

/** 数の直後に来たら「数量」とみなす単位。長いものから照合する（年目 / 年度 が 年 より先）。 */
const UNITS: readonly string[] = [
  'パーセント',
  '週間',
  'か国',
  '年分',
  '半期',
  '年代',
  '世紀',
  '度目',
  '番目',
  '番手',
  '人回',
  'メートル',
  'センチ',
  'オンス',
  'ルピー',
  'ビット',
  '時間',
  'バーツ',
  'ポンド',
  'ユーロ',
  'ペソ',
  '年',
  '月',
  '日',
  '晩',
  '泊',
  '位',
  '人',
  '倍',
  '割引',
  '割',
  '回',
  '個',
  'マス',
  'つ',
  '歩',
  '軒',
  '社',
  '杯',
  '本',
  '匹',
  '羽',
  '隻',
  '台',
  '冊',
  '通',
  '席',
  '戦',
  '勝',
  '敗',
  '点',
  '粒',
  '枚',
  '頭',
  '階',
  '国',
  '株',
  '戸',
  '機',
  '章',
  '袋',
  '以上',
  '以下',
  '未満',
  '近い',
  '余り',
  '強',
  '弱',
  '分',
  '秒',
  '時',
  '度',
  'トン',
  '億',
  '万',
  '円',
  '元',
  'ドル',
];

/** 長い単位を先に照合するための並び（モジュール読み込み時に 1 回だけ作る）。 */
const UNITS_BY_LENGTH: readonly string[] = [...UNITS].sort((a, b) => b.length - a.length);

/** 分数の分母になる単位（三分の一・一割の一）。直後が「の」なら分数として残す。 */
const FRACTION_UNITS: readonly string[] = ['分', '割'];

/** 数字の直後がこれなら単位ではなく「割合の分母」なので、分数のまま残す。 */
const FRACTION_FOLLOWERS: Readonly<Record<string, true>> = { の: true };

/** 語全体が慣用で、数量ではないもの。ランの前後を含めた表層で判定する。 */
const IDIOMS: readonly string[] = [
  '一番',
  '万全',
  '万能',
  '万歳',
  '万一',
  '千載',
  '千差万別',
  '千軍万馬',
  '八百長',
  '百聞',
  '百発百中',
  '一石二鳥',
  '百年戦争',
  '三十年戦争',
  '七転八倒',
  '四天王',
  '十中八九',
  '二束三文',
  '一姫二太郎',
  '一人前',
  '二度と',
  '三日坊主',
  '一体',
  '一時',
  '一気',
  '一面',
  '唯一',
  '十分',
  '一緒',
  '一生',
  '一部',
  '一流',
  '一応',
  '一切',
  '一律',
  '一斉',
  '一方',
  '一般',
  '統一',
];

const KANJI_DIGITS: Readonly<Record<string, number>> = {
  〇: 0,
  零: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const SMALL_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };
const LARGE_UNITS: Readonly<Record<string, number>> = { 万: 10_000, 億: 100_000_000, 兆: 1_000_000_000_000 };
const ARABIC_DIGIT = /^[0-9０-９]$/;

function isNumeral(char: string): boolean {
  return KANJI_DIGITS[char] !== undefined || SMALL_UNITS[char] !== undefined || LARGE_UNITS[char] !== undefined;
}

/** ランの直前がこれなら数量ではない（数百年・何年・幾つ）。 */
function isApproximatePrefix(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 1), start);
  return before === '数' || before === '何' || before === '幾';
}

/** ランの直後が単位か。長い単位を優先して返す。分数（三分の一）は対象外。 */
function unitAfter(text: string, end: number, run: string): string | null {
  const after = text.slice(end, end + 10);
  // 「三分の一」「二割の値段」の分母・割合は分数の言い方なので残す（ただし 30% のような
  // アラビア数字＋割 は元から数字）。
  for (const fractionUnit of FRACTION_UNITS) {
    if (after.startsWith(fractionUnit) && after.slice(fractionUnit.length, fractionUnit.length + 1) === 'の') return null;
  }
  if (FRACTION_FOLLOWERS[after.slice(0, 1)] === true) return null;
  for (const unit of UNITS_BY_LENGTH) {
    if (after.startsWith(unit)) return unit;
  }
  // 「一万BTC」のように、万・億・兆で終わる数が英字トークンへ直接続く場合も数量。
  if (/[億万兆]$/.test(run) && /^[A-Za-z]/.test(after)) return after.slice(0, 1);
  // 「七〜六世紀」のような範囲の両端は数量（単位は範囲の後ろ側に付く）。
  if (/^[〜～~\-−–—]/.test(after)) return after.slice(0, 1);
  return null;
}

/** 慣用の一部か（一番乗り・十分・一緒…）。 */
function insideIdiom(text: string, start: number, end: number): boolean {
  const windowStart = Math.max(0, start - 1);
  const windowText = text.slice(windowStart, end + 3);
  const offset = start - windowStart;
  return IDIOMS.some((idiom) => {
    const index = windowText.indexOf(idiom);
    return index >= 0 && index <= offset && index + idiom.length > offset;
  });
}

/** 1 つのランを表示用の数字にする（変換しないときは null）。 */
function convertRun(text: string, start: number, end: number, run: string): string | null {
  // 直前がアラビア数字なら、その数はすでに数字で書かれている（15億円・100万人）。
  if (start > 0 && ARABIC_DIGIT.test(text[start - 1])) return null;
  if (isApproximatePrefix(text, start)) return null;
  if (insideIdiom(text, start, end)) return null;
  // 万・億・兆で終わる数は、それ自体が単位（百五十億・三千万）。後ろに単位が無くても数量。
  const scaleOnly = /[億万兆]$/.test(run) && /[〇零一二三四五六七八九十百千]/.test(run);
  const unit = unitAfter(text, end, run);
  if (unit === null && !scaleOnly) return null;
  const formatted = formatKanjiNumber(run);
  if (formatted === null) return null;
  return formatted;
}



/**
 * 漢数字のランを表示用の文字列にする。**万・億・兆は単位として残す**（一万 → 1万、
 * 三百五十億 → 350億、一億七千万 → 1億7000万）。画面では「1万ビットコイン」「350億ドル」の
 * ように読めればよく、10000 へ展開すると桁が読みにくくなるため。
 * 解釈できない並びは null（＝変換しない）。
 */
function formatKanjiNumber(run: string): string | null {
  const chars = [...run];
  // 裸の大字（億・万・兆）だけのランは数ではない（「兆し」「億万長者」など）。
  if (chars.every((char) => LARGE_UNITS[char] !== undefined)) return null;
  // 位取り表記: すべて 0..9 の漢数字（二〇二四・一八九〇）はそのまま桁を並べる。
  if (chars.every((char) => KANJI_DIGITS[char] !== undefined)) {
    return chars.map((char) => String(KANJI_DIGITS[char])).join('');
  }
  // 大きな位（兆・億・万）で区切り、各区間を 1..9999 の数にする。
  const parts: { value: number; unit: string | null }[] = [];
  let section = 0;
  let digit: number | null = null;
  for (const char of chars) {
    const small = SMALL_UNITS[char];
    if (small !== undefined) {
      // 「十」単独は 10、「二十」は 20、「三百」は 300。
      section += (digit ?? 1) * small;
      digit = null;
      continue;
    }
    const large = LARGE_UNITS[char];
    if (large !== undefined) {
      // 「一万」のように数字が省かれた形は 1 を補う。
      section += digit ?? 0;
      if (section === 0) section = 1;
      parts.push({ value: section, unit: char });
      section = 0;
      digit = null;
      continue;
    }
    const value = KANJI_DIGITS[char];
    if (value === undefined) return null;
    digit = value;
  }
  const rest = section + (digit ?? 0);
  // 最後の区間が 0 でないときだけ末尾の数として残す（一億七千万 → 1億7000万 + 0）。
  let out = '';
  for (const part of parts) {
    // 兆・億の後ろに 0 が続く場合でも「1億0万」にしない（一億二千万 は 1億2000万）。
    out += `${part.value}${part.unit}`;
  }
  if (rest > 0) out += String(rest);
  return out === '' ? null : out;
}

/** 小数（零 点 一 → 0.1）をまとめて読む。小数でなければ null。 */
function convertDecimal(text: string, start: number): { text: string; end: number } | null {
  if (start > 0 && ARABIC_DIGIT.test(text[start - 1])) return null;
  let firstEnd = start + 1;
  while (firstEnd < text.length && isNumeral(text[firstEnd])) firstEnd += 1;
  if (text[firstEnd] !== '点') return null;
  const left = formatKanjiNumber(text.slice(start, firstEnd));
  if (left === null) return null;
  let rightEnd = firstEnd + 1;
  while (rightEnd < text.length && isNumeral(text[rightEnd])) rightEnd += 1;
  const right = formatKanjiNumber(text.slice(firstEnd + 1, rightEnd));
  if (right === null) return null;
  return { text: `${left}.${right}`, end: rightEnd };
}

/**
 * 画面表示用の数字へ変換する。音声・キー・生成には使わないこと。
 * 変換するのは「単位が続く数量」だけで、それ以外の文字はそのまま返す。
 */
export function displayNumerals(text: string): string {
  if (!text) return text;
  let out = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (!isNumeral(char)) {
      out += char;
      index += 1;
      continue;
    }
    const decimal = convertDecimal(text, index);
    if (decimal) {
      // 小数は「一点五度」のように単位が続くときだけ数字にする。
      const unit = unitAfter(text, decimal.end, text.slice(index, decimal.end));
      if (unit !== null && !insideIdiom(text, index, decimal.end)) {
        out += decimal.text;
        index = decimal.end;
        continue;
      }
    }
    let end = index + 1;
    while (end < text.length && isNumeral(text[end])) end += 1;
    const run = text.slice(index, end);
    const converted = convertRun(text, index, end, run);
    out += converted ?? run;
    index = end;
  }
  return out;
}
