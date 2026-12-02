import { distance, type PublicState } from '../../core/engine';
import { INDUSTRIES, type Industry } from '../../core/types';
import { GAME_DATA } from '../../data/index';
import { h, type ModalHost } from '../dom';
import {
  citiesById,
  cityNodeId,
  displayPlayerName,
  eventsById,
  formatOku,
  INDUSTRY_ICON,
  INDUSTRY_JA,
  KIND_ICON,
  KIND_JA,
  playerColor,
} from '../format';
import {
  LOG_FILTERS,
  type GameLog,
  type GameLogEntry,
  type LogCategory,
  type LogFilter,
} from '../gameLog';

export interface NewsLogEntry {
  eventId: string;
  year: number;
  month: number;
}

export interface InfoDialogOptions {
  modal: ModalHost;
  state: PublicState;
  newsLog: NewsLogEntry[];
  log: GameLog;
  /** 真なら開いた直後にログ節まで送る（☰ → ログ の入口）。 */
  focusLog?: boolean;
  /** ログのイベント行から、そのイベントの元ネタ・出典を開く（報告 174d）。 */
  onOpenEventMeta?: (eventId: string) => void;
}

/** 同時に DOM に置く行の上限。スクロールで古い行を差し替える。 */
const LOG_PAGE = 60;
/** 最後に選んだ絞り込み。ダイアログを閉じても同じ画面では覚えておく。 */
let lastFilter: LogFilter = 'events';
/** この距離まで末尾へ近づいたら次の 1 ページを足す。 */
const LOG_LOAD_MORE_PX = 240;

const CATEGORY_TONE: Record<LogCategory, string> = {
  money: 'money',
  property: 'property',
  card: 'card',
  event: 'event',
  talk: 'talk',
};

const FILTER_CATEGORY: Record<Exclude<LogFilter, 'all' | 'events'>, LogCategory> = {
  money: 'money',
  property: 'property',
  card: 'card',
  event: 'event',
  talk: 'talk',
};

export function openInfoDialog(options: InfoDialogOptions): void {
  const state = options.state;
  const multipliers = new Map<Industry, { mult: number; labels: string[] }>();
  for (const mod of state.industryMods) {
    if (mod.yearsLeft <= 0) continue;
    const entry = multipliers.get(mod.industry) ?? { mult: 1, labels: [] };
    entry.mult *= mod.mult;
    entry.labels.push(`${mod.label}（残${mod.yearsLeft}年）`);
    multipliers.set(mod.industry, entry);
  }

  const industryRows = h('div', { class: 'info-industries' });
  for (const industry of INDUSTRIES) {
    const entry = multipliers.get(industry);
    const priceMod = state.priceMod[industry];
    industryRows.append(
      h(
        'div',
        { class: 'info-industry' },
        h('span', { class: 'info-industry-icon', text: INDUSTRY_ICON[industry], attrs: { 'aria-hidden': 'true' } }),
        h(
          'span',
          { class: 'info-industry-main' },
          h('span', { class: 'info-industry-name', text: INDUSTRY_JA[industry] }),
          entry
            ? h('span', { class: 'info-industry-note', text: entry.labels.join(' / ') })
            : h('span', { class: 'info-industry-note muted', text: '変動なし' }),
        ),
        h(
          'span',
          { class: `info-industry-mult ${entry ? 'is-boosted' : ''}`.trim() },
          h('span', { text: `収益 ×${(entry?.mult ?? 1).toFixed(2)}` }),
          priceMod !== undefined && priceMod !== 1
            ? h('span', { class: 'muted', text: ` 価格 ${priceMod > 1 ? '+' : ''}${((priceMod - 1) * 100).toFixed(0)}%` })
            : null,
        ),
      ),
    );
  }

  const destCity = citiesById.get(state.destination);
  const destRows = h('div', { class: 'info-destination-rows' });
  for (const player of state.players) {
    const steps = distance(GAME_DATA, player.nodeId, cityNodeId(state.destination));
    destRows.append(
      h(
        'div',
        { class: 'info-destination-row' },
        h('span', { class: 'info-dest-dot', attrs: { style: `background:${playerColor(player)}` } }),
        h('span', { text: displayPlayerName(player) }),
        h('span', { class: 'muted', text: `${player.isCpu ? 'CPU' : '人間'}` }),
        h('span', { class: 'info-dest-steps', text: `あと ${steps} マス` }),
      ),
    );
  }

  const piperHolder = state.piper.holder !== null ? state.players[state.piper.holder] : null;
  const piperLine = h('p', {
    class: 'info-piper-line',
    text: piperHolder
      ? `🎺 ${piperHolder.name} に取り立て屋 Lv${state.piper.level} が憑いています（${state.piper.heldTurns} 手番）。`
      : '取り立て屋はいま誰にも憑いていません。目的地一番乗りで、一番遠い人に憑きます。',
  });

  const news = h('div', { class: 'info-news' });
  if (options.newsLog.length === 0) {
    news.append(h('p', { class: 'muted', text: 'まだ世界ニュースは起きていません。ニュースマスに止まると発生します。' }));
  } else {
    for (const entry of [...options.newsLog].reverse().slice(0, 20)) {
      const event = eventsById.get(entry.eventId);
      if (!event) continue;
      news.append(
        h(
          'div',
          { class: 'info-news-item' },
          h('span', { class: 'info-news-icon', text: KIND_ICON[event.kind], attrs: { 'aria-hidden': 'true' } }),
          h(
            'span',
            { class: 'info-news-main' },
            h('span', { class: 'info-news-title', text: event.title }),
            h('span', { class: 'info-news-meta muted', text: `${KIND_JA[event.kind]} ・ ${entry.year}年目${entry.month}月` }),
          ),
        ),
      );
    }
  }

  const logSection = buildLogSection(options.log, options.onOpenEventMeta);

  const body = h(
    'div',
    { class: 'info-dialog' },
    h(
      'section',
      { class: 'info-section' },
      h('h3', { class: 'section-title', text: '📈 業種倍率' }),
      industryRows,
    ),
    h(
      'section',
      { class: 'info-section' },
      h('h3', { class: 'section-title', text: '🎯 目的地と取り立て屋' }),
      h(
        'div',
        { class: 'info-destination' },
        h('strong', { class: 'info-destination-name', text: destCity?.nameJa ?? state.destination }),
        h('span', { class: 'muted', text: destCity ? `${destCity.countryJa} ・ 一番乗りボーナスあり` : '' }),
      ),
      destRows,
      piperLine,
    ),
    h(
      'section',
      { class: 'info-section' },
      h('h3', { class: 'section-title', text: '📰 経済ニュース' }),
      news,
    ),
    logSection,
    h(
      'p',
      { class: 'info-footnote muted' },
      `所持金 ${formatOku(state.players[state.current]?.cash ?? 0)} ・ 手番 ${state.players[state.current]?.name ?? '—'}`,
    ),
  );

  options.modal.open(body, {
    title: '📊 情報',
    subtitle: '業種倍率・目的地・経済ニュース・ログ',
    className: 'info-modal',
  });
  if (options.focusLog) {
    // 業種倍率・目的地・ニュースを飛ばして、ログの先頭（最新）を見せる。
    logSection.scrollIntoView({ block: 'start' });
  }
}

/**
 * ログ本体。新しい行を上に置き、**開いた時点で最新が見える**（スクロール位置の初期値が 0、
 * 自動スクロールの追従が要らない）。会話（🗣️/💬）は 会話 フィルタに分け、既定の「全部」でも
 * ゲームの出来事が埋もれないよう、行の高さと色で区別する。
 *
 * 400 行あっても DOM に置くのは最初の 1 ページだけ。末尾付近までスクロールすると次の
 * ページを足す（`LOG_PAGE`）、という単純な追記式にして、行の再構築を避ける。
 */
function buildLogSection(log: GameLog, onOpenEventMeta?: (eventId: string) => void): HTMLElement {
  const all = log.entries;
  const counts = new Map<LogFilter, number>();
  counts.set('all', all.length);
  for (const entry of all) {
    for (const category of entry.cats) counts.set(category, (counts.get(category) ?? 0) + 1);
    if (entry.category !== 'talk') counts.set('events', (counts.get('events') ?? 0) + 1);
  }

  const list = h('div', { class: 'log-list', attrs: { role: 'log', 'aria-live': 'off' } });
  const summary = h('p', { class: 'log-summary muted' });
  const empty = h('p', { class: 'muted log-empty', text: 'ログはまだありません。' });

  let filter: LogFilter = lastFilter;
  /** 表示中の行（新しい順）。ページを足すときはここへ追記する。 */
  let shown = 0;

  const filtered = (): GameLogEntry[] => {
    const rows: GameLogEntry[] = [];
    // 新しい順。配列は古い順なので末尾から読む。
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const entry = all[i];
      if (filter === 'events') {
        // 「出来事」は会話以外すべて。既定表示で台詞に埋もれないようにする。
        if (entry.category === 'talk') continue;
      } else if (filter !== 'all' && !entry.cats.includes(FILTER_CATEGORY[filter])) continue;
      rows.push(entry);
    }
    return rows;
  };

  let current: GameLogEntry[] = [];

  const renderRow = (entry: GameLogEntry): HTMLElement => {
    const classes = ['log-row', `log-${CATEGORY_TONE[entry.category]}`];
    if (entry.mine) classes.push('is-mine');
    if (entry.category === 'talk') classes.push('is-talk');
    const row = h('li', { class: classes.join(' '), dataset: { id: String(entry.id) } });
    row.append(h('span', { class: 'log-row-band', attrs: { 'aria-hidden': 'true' } }));
    const main = h('div', { class: 'log-row-main' });
    main.append(h('p', { class: 'log-row-text', text: entry.text }));
    for (const line of entry.detail) main.append(h('p', { class: 'log-row-detail', text: line }));
    if (entry.amounts.length > 0) {
      const amounts = h('p', { class: 'log-row-amounts' });
      for (const amount of entry.amounts) {
        const sign = amount.delta > 0 ? 'plus' : amount.delta < 0 ? 'minus' : 'zero';
        amounts.append(
          h('span', {
            class: `log-amount is-${sign}${isLocalName(amount.label) ? ' is-mine' : ''}`,
            text: `${amount.label} ${formatLogAmount(amount.delta)}`,
          }),
        );
      }
      main.append(amounts);
    }
    if (entry.eventId && onOpenEventMeta) {
      const eventId = entry.eventId;
      row.classList.add('has-meta');
      main.append(
        h('button', {
          class: 'log-row-meta',
          text: '📚 元ネタ',
          attrs: { type: 'button', 'aria-label': 'このイベントの元ネタと出典を開く' },
          on: {
            click: () => onOpenEventMeta(eventId),
          },
        }),
      );
    }
    row.append(main);
    return row;
  };

  const appendPage = (): void => {
    const slice = current.slice(shown, shown + LOG_PAGE);
    if (slice.length === 0) return;
    const fragment = document.createDocumentFragment();
    let lastKey = '';
    for (const entry of slice) {
      const key = `${entry.year}-${entry.month}-${entry.actorId ?? 'none'}`;
      if (key !== lastKey) {
        fragment.append(turnHeader(entry));
        lastKey = key;
      }
      fragment.append(renderRow(entry));
    }
    list.append(fragment);
    shown += slice.length;
  };

  const paint = (): void => {
    current = filtered();
    shown = 0;
    list.replaceChildren();
    const hasRows = current.length > 0;
    empty.hidden = hasRows;
    list.hidden = !hasRows;
    if (hasRows) appendPage();
    summary.textContent = hasRows
      ? `${current.length} 件（${filterLabel(filter)}）${current.length > shown ? ` ・ さらに ${current.length - shown} 件` : ''}`
      : filter === 'all'
        ? ''
        : `${filterLabel(filter)}の記録はまだありません。`;
  };

  list.addEventListener('scroll', () => {
    if (shown >= current.length) return;
    const remaining = list.scrollHeight - list.scrollTop - list.clientHeight;
    if (remaining > LOG_LOAD_MORE_PX) return;
    appendPage();
    summary.textContent = `${current.length} 件（${filterLabel(filter)}）${current.length > shown ? ` ・ さらに ${current.length - shown} 件` : ''}`;
  });

  const chips = h('div', { class: 'log-filters', attrs: { role: 'group', 'aria-label': 'ログの絞り込み' } });
  const buttons: HTMLButtonElement[] = [];
  for (const item of LOG_FILTERS) {
    const button = h('button', {
      class: 'log-filter',
      attrs: { type: 'button', 'aria-pressed': item.id === filter, 'data-filter': item.id },
      text: `${item.icon} ${item.label}`,
      on: {
        click: () => {
          filter = item.id;
          lastFilter = item.id;
          for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
          paint();
          list.scrollTop = 0;
        },
      },
    });
    buttons.push(button);
    chips.append(button);
  }

  paint();
  const section = h(
    'section',
    { class: 'info-section info-log-section' },
    h('h3', { class: 'section-title', text: '📜 ログ' }),
    chips,
    summary,
    empty,
    list,
  );
  return section;
}

/** 手番の区切り。誰の番だったかが分からないと、後の行の主語が読めない。 */
function turnHeader(entry: GameLogEntry): HTMLElement {
  const who = entry.actorLabel === null ? '' : ` — ${entry.actorLabel}の番`;
  return h('li', {
    class: 'log-turn',
    text: `${entry.year}年目 ${entry.month}月${who}`,
  });
}

function filterLabel(filter: LogFilter): string {
  return LOG_FILTERS.find((item) => item.id === filter)?.label ?? '全部';
}

/** 「あなた」は自分の行として強調する。 */
function isLocalName(label: string): boolean {
  return label === 'あなた';
}

/** Information-log amount chip formatting; the step slip reuses it verbatim. */
export function formatLogAmount(delta: number): string {
  if (delta > 0) return `+${formatOkuShortLocal(delta)}`;
  if (delta < 0) return `▲${formatOkuShortLocal(-delta)}`;
  return '±0';
}

function formatOkuShortLocal(value: number): string {
  const total = Math.round(value);
  if (total >= 10000) {
    const cho = Math.floor(total / 10000);
    const rest = total % 10000;
    return rest > 0 ? `${cho}兆${rest.toLocaleString('ja-JP')}億` : `${cho}兆`;
  }
  return `${total.toLocaleString('ja-JP')}億`;
}
