import type { GameEventDef } from '../core/types';

/**
 * ニュース舞台の紙面バリアント（報告 152）。
 *
 * 背景の紙面はイベントの内容で色と飾りを変える。判定は既存データだけで決める
 * （追加のタグは持たない）。優先順:
 *   1. 月替わり（monthly）        → season（月の季節で色を変える）
 *   2. kind === 'fable'          → fable（寓話・童話の絵本ブロードシート）
 *   3. kind === 'history'        → default（歴史のセピア紙面）
 *   4. kind === 'news'の見出し:
 *        号外（災害・不況・事件） → extra
 *        市場・経済              → market
 *        好況・祭り              → festive
 *        それ以外                → default
 * 同じイベントは常に同じバリアントになる（タイトルの語だけを見る）。
 */
export type EventPaperVariant = 'default' | 'market' | 'extra' | 'festive' | 'fable' | 'season';

/** 号外: 災害・不況・事件の語。見出しだけを見る（fact は説明文なので使わない）。 */
const EXTRA_RE =
  /閉鎖|破綻|停止|混乱|急落|下落|暴落|危機|騒ぎ|不足|干ばつ|渇水|ストライキ|港湾スト|工場スト|同時スト|大規模スト|落下|脱落|停滞|逼迫|高騰|値上げ|急反落|過剰|不履行|制限|禁止|全廃|災害|台風|事故|座礁|感染|暴動|断念|撤退|失速|流出|遅延|解除|目減り|重荷|徴収|倒産|焦げ付き|格下げ|制裁|封鎖|炎上|中止|廃止|削減|減少|悪化|不安|懸念/;

/** 市場・経済の語。 */
const MARKET_RE =
  /株|相場|先物|価格|為替|金利|融資|投資|資産|取引所|関税|物価|決済|市場|時価総額|空売り|預金|地価|収益|供給|貿易|運賃|賃貸|値下げ|需要|原油|銅|ウラン|ニッケル|カカオ|コーヒー|鶏卵|コメ|半導体|電池|EV|金|銀|株主|配当|債務|国債|通貨|銀行|保険|税|予算|賃金|雇用|景気|販売|小売|決算|予約|抽選|分譲|事業/;

/** 好況・祭りの語。 */
const FESTIVE_RE =
  /祭|特需|商戦|観光収入|世界流行|急拡大|好調|賑わ|花見|福袋|バレンタイン|カーニバル|クリスマス|ハロウィン|オクトーバーフェスト|ディワリ|ソンクラン|トマティーナ|シングルデー|スーパーボウル|感謝祭|行楽|観光|記録的|最高値/;

/** 見出しに高騰などの語が混ざる祝祭イベント（見た目を「明るい紙面」に固定する）。 */
const FESTIVE_IDS: Record<string, true> = {
  'season-hanami': true,
  'season-songkran': true,
  'season-tomatina': true,
  'season-diwali-gold': true,
  'season-singles-day': true,
  'season-super-bowl-ads': true,
};

/** イベントから紙面バリアントを決める（全イベントがどれか 1 つに決まる）。 */
export function eventPaperVariant(event: Pick<GameEventDef, 'id' | 'kind' | 'monthly' | 'title'>): EventPaperVariant {
  if (event.monthly === true) return 'season';
  if (event.kind === 'fable') return 'fable';
  if (event.kind === 'history') return 'default';
  if (FESTIVE_IDS[event.id] === true) return 'festive';
  const title = event.title;
  if (EXTRA_RE.test(title)) return 'extra';
  if (MARKET_RE.test(title)) return 'market';
  if (FESTIVE_RE.test(title)) return 'festive';
  return 'default';
}
