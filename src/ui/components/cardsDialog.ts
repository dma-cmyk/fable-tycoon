import type { PublicState } from '../../core/engine';
import { shortestDistance } from '../../core/graph';
import type {} from '../../core/types';
import { GAME_DATA } from '../../data/index';
import { h, type ModalHandle, type ModalHost } from '../dom';
import { cardArtUrl, cardsById, cityNodeId, displayPlayerName } from '../format';
import { prefetchCardArt } from '../assetPreload';
import { insiderNotice } from '../warpInfo';

export interface CardsDialogOptions {
  modal: ModalHost;
  state: PublicState;
  seat: number;
  canAct: boolean;
  /** 手札のうち、いま使えるカードか（下剋上の豆は最下位のみ）。未指定ならすべて可。 */
  canUseCard?: (cardId: string) => boolean;
  /** Per-card reason / 自動発動 label (report 156 §3 note 4). */
  cardUseNote?: (cardId: string) => { text: string; warn: boolean };
  onUse: (cardId: string) => void;
}

const KIND_LABEL = {
  move: '移動',
  money: 'お金',
  attack: '攻撃',
  defense: '防御',
  special: '特殊',
} as const;

export function openCardsDialog(options: CardsDialogOptions): ModalHandle | null {
  const player = options.state.players[options.seat];
  if (!player) return null;
  // One shared loader for the whole hand; the F13 card later finds these decoded.
  for (const id of new Set(player.cards)) prefetchCardArt(id);
  const handLimit = player.characterId === 'momo_monkey' ? 10 : 8;
  const destinationSteps = shortestDistance(
    GAME_DATA,
    player.nodeId,
    cityNodeId(options.state.destination),
  );
  const insider = insiderNotice(Number.isFinite(destinationSteps) ? destinationSteps : null);
  const body = h('div', { class: 'cards-dialog' });

  body.append(
    h(
      'div',
      { class: 'cards-summary' },
      h('span', { class: 'badge badge-gold', text: `手札 ${player.cards.length} / ${handLimit}` }),
      h('span', {
        class: 'muted',
        text:
          options.state.phase.t === 'turn_start'
            ? '手番開始時のみ使えます。1 手番に 1 枚。'
            : 'カードは自分の手番開始時に使えます。',
      }),
    ),
  );

  if (player.cards.length === 0) {
    body.append(
      h(
        'div',
        { class: 'empty-state' },
        h('span', { class: 'empty-state-icon', text: '🃏' }),
        h('p', { text: '手札はありません。黄マスに止まるとカードがもらえます。' }),
      ),
    );
  } else {
    const list = h('div', { class: 'cards-list' });
    const counts = new Map<string, number>();
    for (const id of player.cards) counts.set(id, (counts.get(id) ?? 0) + 1);
    const sorted = [...counts.entries()].sort((a, b) => {
      const ca = cardsById.get(a[0]);
      const cb = cardsById.get(b[0]);
      return (ca?.kind ?? '').localeCompare(cb?.kind ?? '') || (ca?.name ?? '').localeCompare(cb?.name ?? '');
    });
    for (const [cardId, count] of sorted) {
      const def = cardsById.get(cardId);
      if (!def) continue;
      const usable =
        options.canAct &&
        options.state.phase.t === 'turn_start' &&
        (options.canUseCard?.(cardId) ?? true);
      const note = options.cardUseNote?.(cardId);
      const noteWarn = note?.warn ?? (cardId === 'insider' && insider.warn);
      list.append(
        h(
          'div',
          { class: `card-item card-kind-${def.kind}` },
          h(
            'span',
            { class: 'card-item-art' },
            h('img', {
              attrs: { src: cardArtUrl(def.id), alt: '', draggable: 'false', decoding: 'async' },
            }),
          ),
          h(
            'div',
            { class: 'card-item-main' },
            h(
              'div',
              { class: 'card-item-top' },
              h('span', { class: 'card-item-name', text: def.name }),
              count > 1 ? h('span', { class: 'badge', text: `×${count}` }) : null,
              h('span', { class: 'badge badge-kind', text: KIND_LABEL[def.kind] }),
            ),
            h('p', { class: 'card-item-desc', text: def.desc }),
            cardId === 'insider'
              ? h(
                  'div',
                  { class: `card-item-insight${insider.warn ? ' is-warn' : ''}` },
                  h('span', { class: 'insight-distance', text: insider.distanceText }),
                  h('span', { class: 'insight-rule', text: insider.ruleText }),
                  insider.warnText
                    ? h('strong', { class: 'insight-warn', text: `⚠ ${insider.warnText}` })
                    : null,
                )
              : null,
            h(
              'div',
              { class: 'card-item-actions' },
              h('span', {
                class: `card-item-note${noteWarn ? ' is-warn' : ''}`,
                text:
                  note?.text ??
                  (cardId === 'insider'
                    ? insider.steps === null
                      ? insider.distanceText
                      : insider.warn
                        ? `⚠ ${insider.warnText}（あと ${insider.steps} マス）`
                        : `あと ${insider.steps} マスで目的地`
                    : def.needsTarget
                      ? '使用後に対象を選びます'
                      : ''),
              }),
              h('button', {
                class: 'btn btn-gold btn-small',
                text: usable ? 'このカードを使う' : 'いまは使えない',
                attrs: { type: 'button', disabled: !usable },
                on: {
                  click: (event) => {
                    const btn = event.currentTarget as HTMLButtonElement;
                    btn.disabled = true;
                    btn.textContent = '使用中…';
                    options.onUse(cardId);
                  },
                },
              }),
            ),
          ),
        ),
      );
    }
    body.append(list);
  }

  return options.modal.open(body, {
    title: `🃏 カード（${displayPlayerName(player)}）`,
    subtitle: 'カードは演出ではなく、ゲームを動かす。',
    className: 'cards-modal',
  });
}
