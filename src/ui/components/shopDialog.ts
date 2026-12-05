import type { PublicState } from '../../core/engine';
import { yearScale } from '../../core/economy';
import type {CardDef} from '../../core/types';
import { h, uiIcon, type ModalHandle, type ModalHost } from '../dom';
import {
  assetUrl,
  cardArtUrl,
  cardsById,
  charsById,
  displayPlayerName,
  formatOku,
  npcsById,
} from '../format';
import { GAME_DATA } from '../../data/index';
import { shopCardPreviewRows } from '../moveChipInfo';
import { prefetchCardArt } from '../assetPreload';

export interface ShopDialogOptions {
  modal: ModalHost;
  state: PublicState;
  canAct: boolean;
  onBuy: (cardId: string) => void;
  onSell: (cardId: string) => void;
  onEnd: () => void;
}

export interface ShopHandle {
  update(state: PublicState, canAct: boolean): void;
  close(): void;
}

export function openShopDialog(options: ShopDialogOptions): ShopHandle {
  let state = options.state;
  let canAct = options.canAct;
  let modalHandle: ModalHandle | null = null;
  let renderedOnce = false;
  const scroll = h('div', { class: 'shop-scroll scroll-y' });
  const footer = h('footer', { class: 'shop-footer' });
  // 手札欄は棚の下にあり、PC でもスクロールしないと見えない。下に続きがあることを
  // 常に一目で分かるように、スクロール枠の外に細い案内を出す（報告173 G7）。
  const moreText = h('span', { class: 'shop-more-text' });
  const more = h('div', { class: 'shop-more', attrs: { role: 'status', hidden: 'hidden' } }, moreText);
  const body = h('div', { class: 'shop-dialog' }, scroll, more, footer);

  const updateMore = (): void => {
    const overflow = scroll.scrollHeight - scroll.clientHeight > 4;
    const atEnd = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 8;
    more.hidden = !overflow || atEnd;
  };
  scroll.addEventListener('scroll', updateMore, { passive: true });

  const render = (): void => {
    const player = state.players[state.current];
    if (!player) return;
    // The shelf and the sell list are on screen together: decode exactly those, never all 23.
    for (const id of new Set([...(state.phase.t === 'shop' ? state.phase.stock : []), ...player.cards])) {
      prefetchCardArt(id);
    }
    const savedScrollTop = scroll.scrollTop;
    const savedScrollLeft = scroll.scrollLeft;
    if (renderedOnce) body.classList.add('is-updated');
    const character = charsById.get(player.characterId);
    const shopkeeper = npcsById.get('midas');
    const shopkeeperSprite = shopkeeper?.sprite ? assetUrl(shopkeeper.sprite) : '';
    const scale = yearScale(state);
    const handLimit = character?.perk === 'card_shark' ? 10 : 8;
    const exactPrice = (card: CardDef): number => (card.price || 30) * scale;
    // Display rounds, but the purchase gate and the minimum use the unrounded amount the engine
    // charges (report 156 §2: 端数を含む購入可能境界).
    const sellPrice = (card: CardDef): number => Math.round(exactPrice(card) * 0.5);

    const stockHost = h('div', { class: 'shop-stock' });
    const stock = state.phase.t === 'shop' ? state.phase.stock : [];
    const stockCount = stock.length;
    const stockPrices: number[] = [];
    stock.forEach((cardId, index) => {
      const card = cardsById.get(cardId);
      if (!card) return;
      const exact = exactPrice(card);
      const price = Math.round(exact);
      stockPrices.push(exact);
      const canBuy = canAct && player.cash >= exact;
      stockHost.append(
        h(
          'article',
          { class: `shop-card ${canBuy ? '' : 'is-unaffordable'}`.trim(), attrs: { style: `--i:${index}` } },
          h('span', { class: 'shop-card-art' }, cardArtThumb(card, 'shop-card-art-img')),
          h(
            'span',
            { class: 'shop-card-main' },
            h('span', { class: 'shop-card-name', text: card.name }),
            h('span', { class: 'shop-card-desc', text: card.desc }),
          ),
          h('span', { class: 'shop-price-tag', text: formatOku(price) }),
          h('button', {
            class: 'btn btn-gold btn-small shop-buy',
            text: canBuy ? '買う' : player.cash >= exact ? '手番待ち' : '資金不足',
            attrs: { type: 'button', disabled: !canBuy },
            on: {
              click: (event) => {
                (event.currentTarget as HTMLButtonElement).disabled = true;
                options.onBuy(cardId);
              },
            },
          }),
        ),
      );
    });
    if (stockCount === 0) {
      stockHost.append(h('p', { class: 'shop-empty', text: '棚は空っぽだ。また来たまえ。' }));
    } else if (stockPrices.length > 0 && !stockPrices.some((price) => player.cash >= price)) {
      // Sol: 「13億円で最安17億円にも届かず、店を閉じるだけの一手」になった。
      const cheapest = Math.min(...stockPrices);
      stockHost.append(
        h(
          'p',
          { class: 'shop-none-affordable', attrs: { role: 'status' } },
          h('strong', { class: 'shop-none-affordable-title', text: '買えるカードなし' }),
          h('span', {
            class: 'shop-none-affordable-detail',
            text: `最安 ${formatOku(cheapest)} ・ 所持金 ${formatOku(player.cash)}（カードを売ると現金にできる）`,
          }),
        ),
      );
    }

    const handCounts = new Map<string, number>();
    for (const id of player.cards) handCounts.set(id, (handCounts.get(id) ?? 0) + 1);
    const handHost = h('div', { class: 'shop-hand' });
    if (player.cards.length === 0) {
      handHost.append(h('p', { class: 'shop-empty', text: '手持ちのカードはない。' }));
    } else {
      for (const [cardId, count] of handCounts) {
        const card = cardsById.get(cardId);
        if (!card) continue;
        handHost.append(
          h(
            'div',
            { class: 'shop-hand-card' },
            cardArtThumb(card, 'shop-hand-art'),
            h(
              'span',
              { class: 'shop-hand-main' },
              h('span', { class: 'shop-hand-name', text: card.name }),
              h('span', { class: 'shop-hand-desc', text: card.desc }),
              h('span', { class: 'shop-hand-meta muted', text: `売値 ${formatOku(sellPrice(card))} ×${count}` }),
            ),
            h('button', {
              class: 'btn btn-ghost btn-small',
              text: '売る',
              attrs: { type: 'button', disabled: !canAct },
              on: {
                click: (event) => {
                  (event.currentTarget as HTMLButtonElement).disabled = true;
                  options.onSell(cardId);
                },
              },
            }),
          ),
        );
      }
    }

    const cheapestStock = stockPrices.length > 0 ? Math.min(...stockPrices) : null;
    const canAffordAny = cheapestStock !== null && player.cash >= cheapestStock;
    const speech = canAct
      ? stockCount === 0
        ? '棚は売り切れだ。手持ちカードを売るか、また来たまえ。'
        : canAffordAny
          ? `残り${stockCount}枚の在庫だ。買うも売るも、金次第。気に入ったら札束を置いていきな。`
          : `買えるカードなし。最安は ${formatOku(cheapestStock ?? 0)} だ。手持ちを売るか、金をためて来たまえ。`
      : `${displayPlayerName(player)} が品定め中だ。ゆっくり待とう。`;

    scroll.replaceChildren(
      h(
        'header',
        { class: 'shop-head' },
        h(
          'span',
          { class: 'shopkeeper' },
          shopkeeperSprite
            ? h('img', { attrs: { src: shopkeeperSprite, alt: 'ミダス商会の店主', draggable: 'false' } })
            : h('span', { class: 'shopkeeper-fallback', text: '👑' }),
        ),
        h(
          'div',
          { class: 'shop-head-text' },
          h('span', { class: 'shop-name', text: 'ミダス商会 カード売り場' }),
          h('p', { class: 'shop-speech', text: speech }),
        ),
        h(
          'div',
          { class: 'shop-cash' },
          h('span', { class: 'muted', text: '所持金' }),
          h('strong', { class: player.cash < 0 ? 'money-negative' : '', text: formatOku(player.cash) }),
        ),
      ),
      h(
        'section',
        { class: 'shop-section' },
        h(
          'div',
          { class: 'shop-section-head' },
          h('h3', { class: 'shop-section-title' }, uiIcon('cards', '🃏', 'shop-section-icon'), `棚のカード（残り ${stockCount}枚）`),
          h('span', { class: 'muted', text: '価格は年数で変動' }),
        ),
        stockHost,
      ),
      h(
        'section',
        { class: 'shop-section' },
        h(
          'div',
          { class: 'shop-section-head' },
          h('h3', { class: 'shop-section-title' }, uiIcon('cards', '🃏', 'shop-section-icon'), '手持ちのカード'),
          h('span', { class: 'badge', text: `手札 ${player.cards.length} / ${handLimit}` }),
        ),
        handHost,
      ),
    );
    footer.replaceChildren(
      h('span', { class: 'muted shop-footer-note', text: '売却は半額。買い物のあと「店を出る」で手番を続けます。' }),
      h(
        'span',
        { class: 'shop-footer-cash' },
        h('span', { class: 'muted', text: '所持金 ' }),
        h('strong', { class: player.cash < 0 ? 'money-negative' : '', text: formatOku(player.cash) }),
      ),
      canAct
        ? h('button', {
            class: 'btn btn-ghost shop-leave',
            text: '店を出る',
            attrs: { type: 'button' },
            on: {
              click: (event) => {
                (event.currentTarget as HTMLButtonElement).disabled = true;
                options.onEnd();
              },
            },
          })
        : h('span', { class: 'muted', text: '手番の人が買い物中…' }),
    );
    if (renderedOnce) {
      scroll.scrollTop = savedScrollTop;
      scroll.scrollLeft = savedScrollLeft;
    }
    renderedOnce = true;
    moreText.textContent = player.cards.length > 0 ? '▼ 下に続き（手持ちのカード）' : '▼ 下に続き';
    requestAnimationFrame(updateMore);
  };

  render();
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => updateMore());
    observer.observe(scroll);
  }
  modalHandle = options.modal.open(body, {
    title: 'カード売り場',
    subtitle: '買うも売るも、所持金しだい。',
    className: 'modal-wide shop-modal',
    dismissible: !canAct,
  });

  return {
    update(nextState: PublicState, nextCanAct: boolean) {
      state = nextState;
      canAct = nextCanAct;
      render();
    },
    close() {
      modalHandle?.close();
    },
  };
}

function cardArtThumb(card: CardDef, className: string): HTMLElement {
  return h(
    'span',
    { class: className },
    h('img', { attrs: { src: cardArtUrl(card.id), alt: '', draggable: 'false', decoding: 'async' } }),
  );
}

export interface ShopPreviewOptions {
  modal: ModalHost;
  state: PublicState;
  onClose?: () => void;
}

/**
 * Read-only "what may be on the shelf" list for the destination picker. The real shelf is
 * drawn on landing (`shopCardPriceInfo`), so this shows every card at this year's price with
 * the actor's current cash and says plainly that the stock is not decided yet.
 */
export function openShopPreview(options: ShopPreviewOptions): ModalHandle {
  const player = options.state.players[options.state.current];
  const rows = shopCardPreviewRows(GAME_DATA, options.state, options.state.current);
  const affordableCount = rows.filter((row) => row.affordable).length;
  const overCount = rows.length - affordableCount;
  for (const row of rows) prefetchCardArt(row.card.id);
  const list = h('div', { class: 'shop-preview-list' });
  for (const row of rows) {
    list.append(
      h(
        'div',
        { class: `shop-hand-card shop-preview-row ${row.affordable ? '' : 'is-unaffordable'}`.trim() },
        cardArtThumb(row.card, 'shop-hand-art'),
        h(
          'span',
          { class: 'shop-hand-main' },
          h('span', { class: 'shop-hand-name', text: row.card.name }),
          h('span', { class: 'shop-hand-desc', text: row.card.desc }),
        ),
        h(
          'span',
          { class: 'shop-preview-side' },
          h('span', { class: 'shop-price-tag', text: formatOku(row.price) }),
          h('span', {
            class: `shop-preview-state ${row.affordable ? 'is-ok' : 'is-over'}`,
            text: row.affordable ? '買える' : '予算外',
          }),
        ),
      ),
    );
  }
  let modalHandle: ModalHandle | null = null;
  const scroll = h(
    'div',
    { class: 'shop-preview-scroll' },
    h('p', {
      class: 'shop-preview-note',
      text: '棚に並ぶカードは着いてから決まります。ここでは、今年の値段と、いまの所持金で買えるかを見られます。',
    }),
    h(
      'div',
      { class: 'shop-preview-head' },
      h(
        'span',
        { class: 'shop-preview-cash' },
        h('span', { class: 'muted', text: '所持金 ' }),
        h('strong', { class: (player?.cash ?? 0) < 0 ? 'money-negative' : '', text: formatOku(player?.cash ?? 0) }),
      ),
      h(
        'span',
        { class: 'shop-preview-counts' },
        h('span', { class: 'shop-preview-state is-ok', text: `買える ${affordableCount}枚` }),
        h('span', { class: 'shop-preview-state is-over', text: `予算外 ${overCount}枚` }),
      ),
    ),
    list,
  );
  const footer = h(
    'footer',
    { class: 'shop-footer' },
    h('span', { class: 'muted shop-footer-note', text: '見るだけ。買うのは着いてから。' }),
    h('button', {
      class: 'btn btn-gold shop-leave',
      text: 'とじる',
      attrs: { type: 'button' },
      on: { click: () => modalHandle?.close() },
    }),
  );
  const body = h('div', { class: 'shop-dialog shop-preview' }, scroll, footer);
  modalHandle = options.modal.open(body, {
    title: 'カード売り場',
    subtitle: '並ぶかもしれないカード・棚は着いてから決まる',
    className: 'modal-wide shop-modal shop-preview-modal',
    onClose: options.onClose,
  });
  return modalHandle;
}

