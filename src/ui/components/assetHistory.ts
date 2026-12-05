/**
 * 資産推移のパネル — チャート・選択した時点の読み出し・年表を 1 つにまとめる。
 *
 * 結果画面と年度決算の両方が同じ部品を使う。決算では `compact` でチャートだけを出し、
 * 「大きく開く」でこのパネルの全画面版（年表つき）を開く。
 *
 * 通信は増やさない: 入力は state と、その端末が既に持っている GameLog の行だけ。
 */

import type { PublicState } from '../../core/engine';
import { h, uiIcon, type ModalHandle, type ModalHost } from '../dom';
import {
  CHRONICLE_KIND_COLORS,
  CHRONICLE_KIND_GLYPHS,
  CHRONICLE_KIND_LABELS,
  CHRONICLE_KINDS,
  buildChronicle,
  filterChronicleItems,
  rankingOf,
  selectChartMarkers,
  yearMonthOfRound,
  type ChronicleCoverageInput,
  type ChronicleItem,
  type ChronicleKind,
} from '../assetChronicle';
import type { GameLogEntry } from '../gameLog';
import { displayPlayerName, formatOku, formatOkuCompactShort } from '../format';
import { resolvePlayerChartColors } from '../playerChartColors';
import {
  assetBreakdownLegend,
  assetLegend,
  createAssetChart,
  hasAssetBreakdown,
  type AssetChartHandle,
  type AssetChartPoint,
} from './assetChart';

export interface AssetHistoryLog {
  entries: readonly GameLogEntry[];
  truncated?: boolean;
  /** `ChronicleLog` の記録範囲（400行のログ上限とは別）。 */
  coverage?: ChronicleCoverageInput;
}

export interface AssetHistoryPanelOptions {
  state: PublicState;
  /** この端末の記録。null なら出来事なし（履歴の変化だけ）。 */
  log?: AssetHistoryLog | null;
  /** ローカルの席。年表の「自分」絞り込みに使う。 */
  localSeats?: readonly number[];
  finalAssets?: number[];
  /** 決算用の簡易表示: チャートと「大きく開く」だけ。 */
  compact?: boolean;
  /** 最初に出す表示。内訳が無い記録では総資産に戻す。 */
  initialMode?: 'total' | 'breakdown';
  /** 内訳表示の最初の席。省略時はローカルの席。 */
  initialBreakdownPlayerId?: number;
  modal?: ModalHost;
  /** 全画面版の中では「全画面で開く」を出さない。 */
  openFullscreen?: boolean;
  className?: string;
  /** 結果画面の既存プローブが使う `.result-chart` などを足す。 */
  canvasClass?: string;
}

export interface AssetHistoryPanelHandle {
  readonly el: HTMLElement;
  destroy(): void;
}

export function createAssetHistoryPanel(options: AssetHistoryPanelOptions): AssetHistoryPanelHandle {
  const { state } = options;
  const localSeats = options.localSeats ?? [];
  const nameOf = (playerId: number): string => {
    const player = state.players[playerId];
    return player ? displayPlayerName(player) : `プレイヤー${playerId + 1}`;
  };
  const chronicle = buildChronicle(state, options.log?.entries ?? [], localSeats, {
    logTruncated: options.log?.truncated === true,
    coverage: options.log?.coverage,
    nameOf,
  });
  const colors = resolvePlayerChartColors(state.players);
  const itemsById = new Map(chronicle.items.map((item) => [item.id, item]));
  const breakdownAvailable = hasAssetBreakdown(state);
  const defaultBreakdownPlayer =
    state.players.find((player) => player.id === options.initialBreakdownPlayerId) ??
    state.players.find((player) => localSeats.includes(player.id)) ??
    state.players[0];

  let audience: 'all' | 'mine' = 'all';
  let kindFilter: ChronicleKind | 'all' = 'all';
  let viewMode: 'total' | 'breakdown' =
    !options.compact && options.initialMode === 'breakdown' && breakdownAvailable ? 'breakdown' : 'total';
  let breakdownPlayerId = defaultBreakdownPlayer?.id ?? 0;
  let activeItem: ChronicleItem | null = null;
  let activePoint: AssetChartPoint | null = null;
  /** クリックで固定した選択だけ詳細を開く（ホバーで高さが跳ねないように）。 */
  let readoutPinned = false;
  let visibleItems: ChronicleItem[] = [];
  const rowById = new Map<string, HTMLElement>();
  let lastWidth = -1;

  const canvas = h('canvas', {
    class: `asset-chart ${options.canvasClass ?? ''}`.trim(),
    attrs: {
      'aria-label': '資産推移グラフ。線をタップするか、左右キーで月を選べます。',
      tabindex: '0',
      role: 'img',
    },
  });
  const readout = h('div', { class: 'asset-chart-readout', attrs: { 'aria-live': 'polite' } });
  const timeline = h('ol', { class: 'asset-timeline-list' });
  const timelineHint = h('p', { class: 'asset-timeline-hint muted' });
  const timelineFade = h('span', { class: 'asset-timeline-fade', attrs: { 'aria-hidden': 'true' } });
  const timelineScroll = h('div', {
    class: 'asset-timeline-scroll',
    attrs: { tabindex: '0', role: 'group', 'aria-label': '年表。枠の中をスクロールできます' },
  }, timeline);
  const timelineFrame = h('div', { class: 'asset-timeline-frame' }, timelineScroll, timelineFade);
  const syncTimelineFrame = (): void => {
    const overflow = timeline.scrollHeight > timelineScroll.clientHeight + 1;
    const atEnd = timelineScroll.scrollTop + timelineScroll.clientHeight >= timeline.scrollHeight - 2;
    timelineFrame.classList.toggle('is-scrollable', overflow);
    timelineFrame.classList.toggle('is-end', !overflow || atEnd);
  };
  timelineScroll.addEventListener('scroll', syncTimelineFrame, { passive: true });
  const timelineEmpty = h('p', { class: 'asset-timeline-empty muted', text: 'この絞り込みに合う大きな出来事はありません。' });

  const markActiveRow = (): void => {
    for (const [id, row] of rowById) row.classList.toggle('is-active', id === activeItem?.id);
  };

  const scrollRow = (item: ChronicleItem | null): void => {
    if (!item) return;
    rowById.get(item.id)?.scrollIntoView({ block: 'nearest' });
  };

  const scrollChartIntoView = (): void => {
    if (options.compact) return;
    canvas.scrollIntoView({ block: 'nearest' });
  };

  const renderReadout = (): void => {
    if (!activeItem && !activePoint) {
      readout.replaceChildren(
        h('p', {
          class: 'asset-chart-hint muted',
          text: breakdownAvailable
            ? '線をタップ（PC はマウスを乗せる）するとその月の順位と現金・物件の内訳、印をタップすると出来事が出ます。'
            : '線をタップ（PC はマウスを乗せる）するとその月の順位、印をタップすると出来事が出ます。',
        }),
      );
      return;
    }
    const point = activePoint;
    const stamp = activeItem
      ? { year: activeItem.year, month: activeItem.month }
      : point
        ? yearMonthOfRound(point.round)
        : null;
    const head = stamp ? `${stamp.year}年目 ${stamp.month}月` : '';
    const ranking = point ? rankingOf(point.totals) : [];
    const rows = point
      ? ranking.map((playerId, rank) => {
          const total = point.totals[playerId] ?? 0;
          const cash = point.cash?.[playerId];
          const split =
            typeof cash === 'number'
              ? cash >= 0
                ? `現金 ${formatOkuCompactShort(cash)} ・ 物件 ${formatOkuCompactShort(total - cash)}`
                : `借金 ${formatOkuCompactShort(-cash)} ・ 物件 ${formatOkuCompactShort(total - cash)}`
              : null;
          return h(
            'li',
            { class: `asset-readout-row ${rank === 0 ? 'is-top' : ''}`.trim() },
            h('span', { class: 'asset-readout-rank', text: `${rank + 1}` }),
            h('span', { class: 'asset-readout-dot', attrs: { style: `background:${colors[playerId] ?? '#888'}` } }),
            h('span', { class: 'asset-readout-name', text: nameOf(playerId) }),
            h('strong', { class: 'asset-readout-total', text: formatOku(total) }),
            split
              ? h('span', {
                  class: `asset-readout-split ${typeof cash === 'number' && cash < 0 ? 'is-debt' : ''}`.trim(),
                  text: split,
                })
              : null,
          );
        })
      : [];
    const children: Node[] = [
      h(
        'div',
        { class: 'asset-readout-head' },
        h('span', { class: 'asset-readout-month', text: head }),
        activeItem
          ? h(
              'span',
              { class: 'asset-kind-chip', attrs: { style: `--kind-color:${CHRONICLE_KIND_COLORS[activeItem.kind]}` } },
              h('span', { class: 'asset-kind-glyph', text: CHRONICLE_KIND_GLYPHS[activeItem.kind] }),
              CHRONICLE_KIND_LABELS[activeItem.kind],
            )
          : null,
      ),
    ];
    if (rows.length > 0) children.push(h('ul', { class: 'asset-readout-rows' }, ...rows));
    if (activeItem) {
      children.push(h('p', { class: 'asset-readout-title', text: activeItem.title }));
      if (readoutPinned && activeItem.detail.length > 0) {
        children.push(
          h(
            'ul',
            { class: 'asset-readout-detail' },
            ...activeItem.detail.map((line) => h('li', { text: line })),
          ),
        );
      }
    }
    readout.replaceChildren(...children);
  };

  const rebuild = (widthOnly = false): void => {
    const filtered = filterChronicleItems(chronicle.items, audience, kindFilter);
    const width = canvas.getBoundingClientRect().width || 560;
    if (widthOnly && Math.abs(width - lastWidth) < 2) return;
    lastWidth = width;
    visibleItems = selectChartMarkers(filtered, width);
    const scrollTop = timelineScroll.scrollTop;
    rowById.clear();
    timeline.replaceChildren(
      ...visibleItems.map((item) => {
        const row = h(
          'button',
          {
            class: 'asset-timeline-row',
            attrs: {
              type: 'button',
              'data-item-id': item.id,
              'aria-label': `${item.year}年目${item.month}月、${CHRONICLE_KIND_LABELS[item.kind]}、${item.title}`,
            },
            on: {
              click: () => {
                activeItem = item;
                activePoint = null;
                chart?.setSelection(item.pointIndex, item.id);
                scrollChartIntoView();
              },
            },
          },
          h('span', { class: 'asset-timeline-month', text: `${item.year}年目 ${item.month}月` }),
          h(
            'span',
            { class: 'asset-timeline-mark', attrs: { style: `--kind-color:${CHRONICLE_KIND_COLORS[item.kind]}` } },
            CHRONICLE_KIND_GLYPHS[item.kind],
          ),
          h('span', { class: 'asset-timeline-body' }, h('strong', { text: item.title })),
        );
        rowById.set(item.id, row);
        return h('li', { class: 'asset-timeline-item' }, row);
      }),
    );
    timelineEmpty.hidden = visibleItems.length > 0;
    timelineFrame.hidden = visibleItems.length === 0;
    timelineHint.hidden = visibleItems.length === 0;
    timelineHint.textContent =
      visibleItems.length > 0 ? `全 ${visibleItems.length} 件。枠の中をスクロールすると続きが見られます。` : '';
    chart?.setMarkers(
      visibleItems.map((item) => ({
        id: item.id,
        pointIndex: item.pointIndex,
        kind: item.kind,
        playerIds: item.playerIds,
        round: item.round,
      })),
    );
    if (activeItem !== null && !visibleItems.some((item) => item.id === activeItem?.id)) {
      activeItem = null;
      chart?.setSelection(activePoint?.index ?? null);
    }
    timelineScroll.scrollTop = scrollTop;
    markActiveRow();
    syncTimelineFrame();
  };

  const chipRow = <T extends string>(
    entries: ReadonlyArray<{ value: T; label: string }>,
    initial: T,
    onChange: (value: T) => void,
  ): HTMLElement => {
    const buttons = entries.map((entry) =>
      h(
        'button',
        {
          class: `asset-chip ${entry.value === initial ? 'is-on' : ''}`.trim(),
          attrs: { type: 'button', 'aria-pressed': entry.value === initial },
          on: {
            click: () => {
              for (const button of buttons) {
                const on = button.dataset.chipValue === entry.value;
                button.classList.toggle('is-on', on);
                button.setAttribute('aria-pressed', String(on));
              }
              onChange(entry.value);
            },
          },
        },
        entry.label,
      ),
    );
    buttons.forEach((button, index) => {
      button.dataset.chipValue = entries[index].value;
    });
    return h('div', { class: 'asset-chips' }, ...buttons);
  };

  const audienceRow = chipRow(
    [
      { value: 'all', label: '全員' },
      { value: 'mine', label: '自分' },
    ],
    'all',
    (value) => {
      audience = value === 'mine' ? 'mine' : 'all';
      rebuild();
    },
  );

  const kindRow = chipRow(
    [
      { value: 'all', label: 'すべて' },
      ...CHRONICLE_KINDS.map((kind) => ({ value: kind, label: CHRONICLE_KIND_LABELS[kind] })),
    ],
    'all',
    (value) => {
      kindFilter = value;
      rebuild();
    },
  );

  const modeRow = chipRow(
    [
      { value: 'total', label: '総資産' },
      { value: 'breakdown', label: '現金と物件' },
    ],
    viewMode,
    (value) => {
      viewMode = value === 'breakdown' && breakdownAvailable ? 'breakdown' : 'total';
      applyView();
    },
  );
  const playerRow = chipRow(
    state.players.map((player) => ({ value: String(player.id), label: nameOf(player.id) })),
    String(breakdownPlayerId),
    (value) => {
      breakdownPlayerId = Number(value);
      chart?.setBreakdown(viewMode === 'breakdown' ? breakdownPlayerId : null);
      renderReadout();
    },
  );
  const playerRowWrap = h(
    'div',
    { class: 'asset-control-line' },
    h('span', { class: 'asset-control-label', text: '内訳' }),
    playerRow,
  );
  const breakdownLegend = assetBreakdownLegend();
  const firstCashIndex =
    state.cashHistory?.findIndex((row) => row.some((value) => typeof value === 'number')) ?? -1;
  const partialBreakdown = breakdownAvailable && firstCashIndex > 0;
  const breakdownNote = h('p', {
    class: 'asset-history-note muted',
    text: breakdownAvailable
      ? '現金と物件の内訳は、再開後の月（記録がある月）から表示します。'
      : 'この記録には現金と物件の内訳がありません（旧版のセーブ）。総資産だけを表示します。',
  });

  const applyView = (): void => {
    const on = viewMode === 'breakdown';
    playerRowWrap.hidden = !on;
    breakdownLegend.hidden = !on;
    canvas.setAttribute(
      'aria-label',
      on
        ? '資産推移グラフ。選んだ人の現金と物件の積み上げと、全員の総資産。線をタップするか、左右キーで月を選べます。'
        : '資産推移グラフ。線をタップするか、左右キーで月を選べます。',
    );
    chart?.setBreakdown(on ? breakdownPlayerId : null);
    renderReadout();
  };

  const viewControls =
    !options.compact && breakdownAvailable
      ? h(
          'div',
          { class: 'asset-view-controls' },
          h('div', { class: 'asset-control-line' }, h('span', { class: 'asset-control-label', text: '表示' }), modeRow),
          playerRowWrap,
        )
      : null;

  const root = h(
    'div',
    { class: `asset-history ${options.compact ? 'is-compact' : ''} ${options.className ?? ''}`.trim() },
    h('div', { class: 'asset-history-head' }, h('h3', { class: 'asset-history-title', text: '資産推移' }), assetLegend(state)),
    viewControls,
    h('div', { class: 'asset-chart-wrap' }, canvas, breakdownLegend, readout),
    breakdownAvailable && !partialBreakdown ? null : breakdownNote,
    chronicle.coverage.note
      ? h('p', { class: 'asset-history-note muted', text: chronicle.coverage.note })
      : null,
  );

  const modal = options.modal;
  if (modal && options.openFullscreen !== false) {
    const open = (): void => {
      openAssetHistory({
        state,
        log: options.log ?? null,
        localSeats,
        finalAssets: options.finalAssets,
        initialMode: viewMode,
        initialBreakdownPlayerId: breakdownPlayerId,
        modal,
      });
    };
    root.append(
      h(
        'button',
        {
          class: 'btn btn-ghost asset-history-open',
          attrs: { type: 'button' },
          on: { click: open },
        },
        uiIcon('expand', '⤢', 'btn-icon'),
        options.compact ? '大きく開く' : '全画面で開く',
      ),
    );
  }

  if (!options.compact) {
    root.append(
      h(
        'section',
        { class: 'asset-timeline' },
        h(
          'div',
          { class: 'asset-timeline-head' },
          h('h4', { class: 'asset-timeline-title', text: 'この対局の年表' }),
          h('div', { class: 'asset-timeline-filters' }, audienceRow, kindRow),
        ),
        h('p', {
          class: 'asset-timeline-hint muted',
          text: '大きな出来事だけを並べています。年表の行を押すとチャートのその時点、チャートの印を押すとこの行を示します。',
        }),
        timelineHint,
        timelineFrame,
        timelineEmpty,
      ),
    );
  }

  let chart: AssetChartHandle | null = null;
  chart = createAssetChart({
    canvas,
    state,
    finalAssets: options.finalAssets,
    breakdownPlayerId: viewMode === 'breakdown' ? breakdownPlayerId : null,
    recordedFromRound: chronicle.coverage.missingBefore ? chronicle.coverage.fromRound : null,
    onResize: () => rebuild(true),
    onSelect: (selection) => {
      if (!selection) {
        activeItem = null;
        activePoint = null;
        readoutPinned = false;
        renderReadout();
        markActiveRow();
        return;
      }
      activePoint = selection.point;
      activeItem = selection.markerId ? itemsById.get(selection.markerId) ?? null : null;
      readoutPinned = selection.pinned;
      renderReadout();
      markActiveRow();
      if (selection.pinned && selection.source === 'pick') scrollRow(activeItem);
    },
  });

  rebuild();
  applyView();
  // The panel is appended after this returns; measure the scroll frame once it is in the DOM so
  // the continuation fade appears even when the first chart resize is a no-op.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncTimelineFrame);

  return {
    el: root,
    destroy() {
      chart?.destroy();
    },
  };
}

export interface OpenAssetHistoryOptions {
  state: PublicState;
  log?: AssetHistoryLog | null;
  localSeats?: readonly number[];
  finalAssets?: number[];
  initialMode?: 'total' | 'breakdown';
  initialBreakdownPlayerId?: number;
  modal: ModalHost;
  title?: string;
  subtitle?: string;
  note?: string;
  /** 対局中の「手番です」案内など、本文の前に置く帯。 */
  banner?: (close: () => void) => HTMLElement | null;
  onClose?: () => void;
}

/** 全画面（スマホではほぼ全画面）で資産推移と年表を開く。 */
export function openAssetHistory(options: OpenAssetHistoryOptions): ModalHandle {
  const panel = createAssetHistoryPanel({
    state: options.state,
    log: options.log ?? null,
    localSeats: options.localSeats ?? [],
    finalAssets: options.finalAssets,
    initialMode: options.initialMode,
    initialBreakdownPlayerId: options.initialBreakdownPlayerId,
    className: 'asset-history-full',
    modal: options.modal,
    openFullscreen: false,
  });
  let close = (): void => undefined;
  const handle = options.modal.open(
    h(
      'div',
      { class: 'asset-fullscreen-body' },
      options.banner?.(() => close()) ?? null,
      panel.el,
      h('p', {
        class: 'asset-fullscreen-note muted',
        text: options.note ?? '印と年表は、この端末が受け取った記録から作っています。',
      }),
    ),
    {
      title: options.title ?? '資産推移と年表',
      subtitle: options.subtitle ?? '線をタップすると、その月の順位と出来事が出ます。',
      className: 'asset-history-modal',
      onClose: () => {
        panel.destroy();
        options.onClose?.();
      },
    },
  );
  close = () => handle.close();
  return handle;
}
