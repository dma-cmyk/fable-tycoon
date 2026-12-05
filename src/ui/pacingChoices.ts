/** テンポの選択肢。設定画面と準備画面で同じ配列・文言を使う。 */

import type { FxTempoLevel } from '../core/fxPacing';

export interface PacingChoice {
  value: FxTempoLevel;
  label: string;
  /** 選択中のテンポを 1 行で説明する文。設定画面では吹き出しにも使う。 */
  note: string;
}

export const PACING_CHOICES: readonly PacingChoice[] = [
  { value: 'calm', label: 'じっくり', note: 'CPU の手番もゆっくり・自動 2 倍速なし' },
  { value: 'step', label: '一歩ずつ', note: '他の人の行動ごとに止め、「次へ」で確認' },
  { value: 'standard', label: '標準', note: '標準の速さで進む' },
  { value: 'brisk', label: 'さくさく', note: 'CPU だけの演出をさらに短く' },
];

/** 選択中のテンポの短い説明。 */
export function pacingNote(value: FxTempoLevel): string {
  return PACING_CHOICES.find((choice) => choice.value === value)?.note ?? '';
}
