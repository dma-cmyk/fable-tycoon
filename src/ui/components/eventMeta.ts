// イベントの「元ネタ・出典」— ステージ内の紙片と、ログから開くダイアログで同じ中身を使う。
//
// 出典リンクは新しいタブで開く（ゲームの画面と進行を閉じない）。関連動画はクリックするまで
// iframe を作らない（`eventVideoBlock`）。

import type { GameEventDef } from '../../core/types';
import { h, type ModalHost } from '../dom';
import { displayNumerals } from '../displayNumerals';
import { eventsById } from '../format';
import { eventVideoBlock } from './eventVideo';

/** 元ネタの本体（事実・出典・創作注記・関連動画）。見出しや「とじる」は呼び出し側が付ける。 */
export function eventMetaBlocks(event: GameEventDef): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (event.fact) {
    parts.push(
      h('div', { class: 'event-meta-block' },
        h('h4', { text: '事実（風刺を含まない要約）' }),
        h('p', { text: displayNumerals(event.fact) }),
      ),
    );
  }
  if (event.sources && event.sources.length > 0) {
    const list = h('ul', { class: 'event-sources' });
    for (const source of event.sources) {
      list.append(
        h(
          'li',
          {},
          h('a', {
            text: displayNumerals(source.title),
            attrs: { href: source.url, target: '_blank', rel: 'noopener noreferrer' },
          }),
          source.date ? h('span', { class: 'muted', text: `（${source.date}）` }) : null,
        ),
      );
    }
    parts.push(h('div', { class: 'event-meta-block' }, h('h4', { text: '出典' }), list));
  }
  parts.push(
    h(
      'div',
      { class: 'event-meta-block' },
      h('h4', { text: 'どこが創作・誇張か' }),
      h('p', { class: 'event-satire', text: displayNumerals(event.satireNote) }),
    ),
  );
  parts.push(
    h('p', {
      class: 'event-disclaimer',
      text: '実在の存命人物を名指しする意図はありません。風刺の対象は制度・政策・金銭欲です。',
    }),
  );
  if (event.video) parts.push(eventVideoBlock(event.video));
  return parts;
}

/**
 * ログのイベント行から、閉じたあとも同じ元ネタを読めるようにする（報告 174d）。
 * 情報ダイアログの上に重ねて開くので、閉じればログへ戻る。
 */
export function openEventMetaDialog(modal: ModalHost, eventId: string): void {
  const event = eventsById.get(eventId);
  if (!event) return;
  const body = h('div', { class: 'event-meta-dialog' }, ...eventMetaBlocks(event));
  const handle = modal.open(body, {
    title: '📚 元ネタ・出典',
    subtitle: `イベント「${displayNumerals(event.title)}」`,
    className: 'event-meta-modal modal-wide',
  });
  // 情報ダイアログの上に確実に重ねる。ログの絞り込みは sticky で z-index を持つため、
  // 同じ z-index の backdrop では下のダイアログのボタンが透けて重なる（報告 174d 差し戻し）。
  handle.root.style.zIndex = '91';
  handle.root.classList.add('event-meta-backdrop');
}
