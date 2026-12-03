// 実コーパスに対する分類テスト（報告書 169）。
//
// 出典は実際のゲームデータ・音声台本（events / endingTalk / characters / turnLines / cards /
// emotes / cities / realms / narration / eventSpeech / piperLines / headlineSpeech）。
// このファイルは「どの表記を数字にして、どれを漢字のまま残すか」の決定表でもある。
//
// 1) 変換する例（画面で読みやすい方に直す）
// 2) 残す例（慣用・概数・分数）
// 3) コーパス全体の不変条件: 変換した数字は必ず単位が続く／慣用語の内側ではない
// 4) 数字の直後に単位が来るのに残す文字列の全リスト（＝曖昧ケースの決定記録）
import { describe, expect, it } from 'vitest';
import { displayNumerals } from './displayNumerals';
import { charsPerPage, paginateText } from './messagePages';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

const SOURCES = [
  'src/data/characters.json',
  'src/data/turnLines.json',
  'src/data/events.json',
  'src/data/endingTalk.json',
  'src/data/cards.json',
  'src/data/emotes.json',
  'src/data/cities.json',
  'src/data/realms.json',
  'src/audio/narration.ts',
  'src/core/eventSpeech.ts',
  'src/core/piperLines.ts',
  'src/core/headlineSpeech.ts',
] as const;

/** コーパスの全文（ゲームが画面に出しうる文字列だけ）。 */
function corpusTexts(): string[] {
  const out: string[] = [];
  for (const rel of SOURCES) {
    const raw = readFileSync(path.join(ROOT, rel), 'utf8');
    if (rel.endsWith('.json')) {
      const walk = (value: unknown): void => {
        if (typeof value === 'string') out.push(value);
        else if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') Object.values(value as Record<string, unknown>).forEach(walk);
      };
      walk(JSON.parse(raw));
    } else {
      for (const match of raw.matchAll(/'([^'\\]*)'|`([^`\\]*)`/g)) out.push(match[1] ?? match[2] ?? '');
    }
  }
  return out;
}

/** 変換してよい単位（displayNumerals.ts と同じ並び。テスト側で独立に持つ）。 */
const UNITS = [
  'パーセント', '週間', 'か国', '年分', '半期', '年代', '世紀', '度目', '番目', '人回', 'メートル',
  'センチ', 'オンス', 'ルピー', 'ビット', '時間', 'バーツ', 'ポンド', 'ユーロ', 'ペソ', '年', '月',
  '日', '晩', '泊', '位', '番手', '番目', '人', '倍', '割引', '割', '回', '個', 'マス', 'つ', '歩', '軒', '社', '杯',
  '本', '匹', '羽', '隻', '台', '冊', '通', '席', '戦', '勝', '敗', '点', '粒', '枚', '頭', '階', '国',
  '株', '戸', '機', '章', '袋', '以上', '以下', '未満', '近い', '分', '秒', '時', '度', 'トン', '億',
  '万', '円', '元', 'ドル', '兆',
] as const;

describe('displayNumerals over the real corpus: converted', () => {
  it.each([
    // 順位・年・月・日
    ['一位', '1位'],
    ['二位だな', '2位だな'],
    ['三番手', '3番手'],
    ['二番目に返します', '2番目に返します'],
    ['二〇二二年十一月', '2022年11月'],
    ['一八九〇年代', '1890年代'],
    ['二千二十四年三月', '2024年3月'],
    ['十二時に逃げる', '12時に逃げる'],
    ['午前零時に失効', '午前0時に失効'],
    // 金額・規模（万・億は単位として残す）
    ['百五十億', '150億'],
    ['三百五十億ドル', '350億ドル'],
    ['一億七千万回', '1億7000万回'],
    ['三千万人', '3000万人'],
    ['六十三億円', '63億円'],
    ['一万ビットコイン', '1万ビットコイン'],
    ['ピザ二枚に一万BTC', 'ピザ2枚に1万BTC'],
    ['七千八百万袋', '7800万袋'],
    // 数えられるもの
    ['四マス進む', '4マス進む'],
    ['五つの難題', '5つの難題'],
    ['七つの海', '7つの海'],
    ['四十人の盗賊', '40人の盗賊'],
    ['分身が百人', '分身が100人'],
    ['百倍だ', '100倍だ'],
    ['二枚で', '2枚で'],
    ['八度目の挑戦', '8度目の挑戦'],
    ['三十秒広告枠', '30秒広告枠'],
    ['六十以上の国', '60以上の国'],
    ['百七十近い産業', '170近い産業'],
    // 小数・割合
    ['九十九点九パーセント', '99.9パーセント'],
    ['零点一パーセント', '0.1パーセント'],
  ])('%s → %s', (input, expected) => {
    expect(displayNumerals(input)).toBe(expected);
  });

  it('keeps 万・億・兆 as scale words instead of expanding them', () => {
    expect(displayNumerals('一万円')).toBe('1万円');
    expect(displayNumerals('三千万円')).toBe('3000万円');
    expect(displayNumerals('一億二千万人')).toBe('1億2000万人');
    expect(displayNumerals('五兆ドル')).toBe('5兆ドル');
  });
});

describe('displayNumerals over the real corpus: kept as kanji', () => {
  it.each([
    // 慣用（数量ではない）
    '一時的な調整です。',
    '一時停止した',
    '一気に吹くぞ。',
    '唯一の黒字化計画です。',
    '隠居には十分だ。',
    '熊と一緒に稼ぐ。',
    'これだけ物件があれば一生安泰だね。',
    '一部の証券会社が買い注文を制限し',
    '一切含まない。',
    '一律給付金の支給を可決。',
    '一斉に止まった',
    '競売では人形一体の飾りだ。',
    '一方、海運各社は運賃を改定する。',
    '一般商店が閉店する。',
    '億万長者になったぜ！',
    '兆しはありません。',
    // 順位の 番 は 番目 以外は慣用
    '一番乗りだ。',
    '一番下だ。',
    // 概数
    '数十年ぶり',
    '数百年眠るより',
    '何年かかるか',
    // 分数（分母）
    '三分の一は建設されず',
    '一割の客だけが',
    // 数えていない名詞
    '一寸法師',
    '千一夜物語',
    '三びきのやぎ',
  ])('%s', (text) => {
    expect(displayNumerals(text)).toBe(text);
  });

  it('leaves text that already uses Arabic numerals untouched', () => {
    expect(displayNumerals('15億円を得る')).toBe('15億円を得る');
    expect(displayNumerals('100万人超の利用')).toBe('100万人超の利用');
    expect(displayNumerals('2021年半ばから2022年')).toBe('2021年半ばから2022年');
  });

  it('returns empty and numeral-free strings unchanged', () => {
    expect(displayNumerals('')).toBe('');
    expect(displayNumerals('到着！')).toBe('到着！');
  });
});

describe('displayNumerals: corpus-wide invariants', () => {
  const texts = corpusTexts();

  it('reads a corpus of the expected size', () => {
    expect(texts.length).toBeGreaterThan(15_000);
  });

  it('leaves no kanji numeral before a unit except the documented exceptions', () => {
    // 変換漏れの検出。残ってよいのは「慣用・概数・分数」だけで、その表層を下に列挙する
    // （規則を変えたらこの一覧が変わるので、分類の決定がここに固定される）。
    const documented = new Set([
      '十分', // 十分だ ＝ 足りる
      '一時', // 一時的・一時停止
      '数十年', // 概数
      '数百年', // 概数
      '三分の一', // 分数
      '一割の', // 分数（割合の分母）
      '一番乗り', // 慣用
      '一番下', // ＝ 最も
      '一番より',
      '一番おい',
      '一番ちょ',
      '一番格好',
      '一番の物',
      '一番目立', // 「一番＋目立つ」＝最も
      '百年戦争', // 固有名詞
      '百分の', // 分数
      '四分の', // 分数
      '三割の', // 割合
      '二割の', // 割合
      '一割の', // 分数（割合の分母）
      '一体', // 人形一体
      '億万', // 億万長者
      '一泊', // 泊は単位だが「一泊」は慣用的なまとまり
      '千一夜', // 作品名
      '統一通貨', // 複合語（統一＋通貨）で、数字の一ではない
    ]);
    const leftovers: string[] = [];
    for (const text of texts) {
      const converted = displayNumerals(text);
      for (const match of converted.matchAll(/[〇零一二三四五六七八九十百千万億兆]+/g)) {
        const run = match[0];
        const start = match.index ?? 0;
        // 直前がアラビア数字なら、その数はもう数字で書かれている（15億円 の 億円）。
        if (/[0-9０-９]/.test(converted.slice(Math.max(0, start - 1), start))) continue;
        const tail = converted.slice(start + run.length, start + run.length + 4);
        if (!UNITS.some((unit) => tail.startsWith(unit))) continue;
        const context = converted.slice(Math.max(0, start - 6), start + run.length + 4);
        if ([...documented].some((word) => context.includes(word))) continue;
        leftovers.push(`${run}${tail.slice(0, 2)} in ${JSON.stringify(context)}`);
      }
    }
    expect(leftovers).toEqual([]);
  });

  it('is idempotent on every corpus string', () => {
    for (const text of texts) {
      const once = displayNumerals(text);
      expect(displayNumerals(once)).toBe(once);
    }
  });
});

describe('displayNumerals: the message window and event stage render the converted text', () => {
  it('keeps page count driven by the converted text, not the speech text', () => {
    // ページ分割は MessageWindow が displayNumerals を通した後に走る（報告書 169）。
    // 漢数字の 3 文字が数字 1 文字になると、同じ幅でより多くの文字が入る。
    const speech = '二千二十四年三月、上位三位の都市を四つ買い占めた。';
    const shown = displayNumerals(speech);
    expect(shown).toBe('2024年3月、上位3位の都市を4つ買い占めた。');
    // 冠する 二 や 三 が数字に縮むので、表示は必ず短くなる。
    expect([...shown].length).toBeLessThan([...speech].length);
    expect(paginateText(shown, charsPerPage({ width: 320, lines: 3, fontSize: 17 })).join('')).toBe(shown);
  });
});
