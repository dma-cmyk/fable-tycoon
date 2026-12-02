// タイトル → 編集部。新聞／都市／決算・称号の3面を、既存の紙面（theme-paper）と
// モーダル・タブ・ボタンの部品だけで組む。常設HUDは増やさない。
//
// PC は一覧と詳細の2列、スマホは1列。詳細から戻ると絞り込みとスクロール位置を復元する。
// 一覧では画像URLを組み立てず、詳細を開いた時だけ loading="lazy" で取る。

import { Audio } from '../../audio/audio';
import type { City, GameEventDef } from '../../core/types';
import type { ModalHost, ToastHost } from '../dom';
import { h, uiIcon } from '../dom';
import {
  ARTICLES,
  ARTICLES_BY_ID,
  ARTICLE_COUNTS,
  CITIES_SORTED,
  CITIES_BY_ID,
  CITY_COUNTS,
  CITY_REGIONS,
  articleHint,
  articleKindLabel,
  cityPoint,
  cityRealm,
  realmLabelOf,
  regionLabel,
  type ArticleKind,
  type CityRealmFilter,
} from '../../editorial/catalog';
import { bestsByCondition, characterWins, conditionLabel, finishedEditions, recentEditions, titleStates } from '../../editorial/records';
import { masteryRoster, masteryRosterGroups, MASTERY_THRESHOLDS } from '../../editorial/mastery';
import { passportState, type PassportStamp } from '../../editorial/passport';
import { BACKUP_MAX_BYTES } from '../../editorial/backup';
import { THEMES } from '../../editorial/themes';
import type { EditorialSnapshot } from '../../editorial/types';
import type { EditorialService } from '../../editorial/recorder';
import type { ScreenHandle } from './types';
import { assetUrl, characterSprite, charsById, formatOku } from '../format';
import { buildScenarioPane } from './scenarios';

type Tab = 'news' | 'cities' | 'finance' | 'mastery' | 'passport' | 'scenario';
const TABS: Tab[] = ['news', 'cities', 'finance', 'mastery', 'passport', 'scenario'];

interface TabView {
  selectedId: string | null;
  scrollTop: number;
  detailOpen: boolean;
}

interface NewsFilter {
  kind: ArticleKind | 'all';
  status: 'all' | 'found' | 'missing';
}

interface CityFilter {
  realm: CityRealmFilter | 'all';
  region: string;
  status: 'all' | 'visited' | 'unvisited' | 'crown';
}

interface FinanceFilter {
  characterId: string;
}

interface MasteryFilter {
  status: 'all' | 'trained';
}

export interface EditorialScreenOptions {
  modal: ModalHost;
  toasts: ToastHost;
  service: EditorialService;
  onBack: () => void;
  /** 特別号を開始する（ローカルの別ファクトリだけが起動できる）。 */
  onScenarioStart?: (id: string) => void;
}

const TAB_LABEL: Record<Tab, string> = {
  news: '新聞',
  cities: '都市',
  finance: '決算',
  mastery: '名鑑',
  passport: '旅券',
  scenario: '特別号',
};
const TAB_ICON: Record<Tab, string> = {
  news: 'newspaper',
  cities: 'city',
  finance: 'chart',
  mastery: 'book',
  passport: 'ticket',
  scenario: 'star',
};

function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  const date = new Date(ms);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function formatYearMonth(value: { year: number; month: number } | undefined): string {
  return value ? `第${value.year}年 ${value.month}月` : '—';
}

export class EditorialScreen implements ScreenHandle {
  readonly el: HTMLElement;
  private readonly modal: ModalHost;
  private readonly toasts: ToastHost;
  private readonly service: EditorialService;
  private readonly onBack: () => void;
  private readonly onScenarioStart?: (id: string) => void;
  private readonly body: HTMLElement;
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>();
  private readonly views: Record<Tab, TabView> = {
    news: { selectedId: null, scrollTop: 0, detailOpen: false },
    cities: { selectedId: null, scrollTop: 0, detailOpen: false },
    finance: { selectedId: null, scrollTop: 0, detailOpen: false },
    mastery: { selectedId: null, scrollTop: 0, detailOpen: false },
    passport: { selectedId: null, scrollTop: 0, detailOpen: false },
    scenario: { selectedId: null, scrollTop: 0, detailOpen: false },
  };
  private readonly newsFilter: NewsFilter = { kind: 'all', status: 'all' };
  private readonly cityFilter: CityFilter = { realm: 'all', region: 'all', status: 'all' };
  private readonly financeFilter: FinanceFilter = { characterId: 'all' };
  private readonly masteryFilter: MasteryFilter = { status: 'all' };
  private tab: Tab = 'news';
  /** スマホで一覧の代わりに地域ミニ地図を出す（PCでも同じ切替）。 */
  private cityMapOpen = false;
  private snapshot: EditorialSnapshot | null = null;
  private failure: string | null = null;
  private listPane: HTMLElement | null = null;
  private detailPane: HTMLElement | null = null;
  private destroyed = false;

  constructor(options: EditorialScreenOptions) {
    this.modal = options.modal;
    this.toasts = options.toasts;
    this.service = options.service;
    this.onBack = options.onBack;
    this.onScenarioStart = options.onScenarioStart;

    const tabs = h('div', { class: 'editorial-tabs', attrs: { role: 'tablist', 'aria-label': '編集部の面' } });
    for (const tab of TABS) {
      const button = h(
        'button',
        {
          class: 'editorial-tab',
          attrs: { type: 'button', role: 'tab', 'data-tab': tab, 'aria-selected': String(this.tab === tab) },
          on: { click: () => this.switchTab(tab) },
        },
        uiIcon(TAB_ICON[tab], '', 'editorial-tab-icon'),
        h('span', { text: TAB_LABEL[tab] }),
      );
      this.tabButtons.set(tab, button);
      tabs.append(button);
    }

    this.body = h('div', { class: 'editorial-body' });
    this.el = h(
      'div',
      { class: 'screen editorial-screen', dataset: { tab: this.tab } },
      h(
        'header',
        { class: 'editorial-masthead' },
        h(
          'button',
          {
            class: 'btn btn-ghost editorial-back',
            attrs: { type: 'button' },
            on: { click: () => this.onBack() },
          },
          '‹ タイトル',
        ),
        h(
          'div',
          { class: 'editorial-masthead-title' },
          h('p', { class: 'editorial-kicker', text: 'FABLE ECONOMIC TIMES' }),
          h('h1', { text: '編集部' }),
          h('p', { class: 'editorial-sub', text: '対局が終わっても残る、あなたの寓話経済新聞。' }),
        ),
        h(
          'button',
          {
            class: 'btn btn-ghost editorial-backup-btn',
            attrs: { type: 'button' },
            on: { click: () => this.openBackup() },
          },
          uiIcon('treasure', '', 'btn-icon'),
          '記録のバックアップ',
        ),
      ),
      tabs,
      this.body,
    );

    void this.load();
  }

  destroy(): void {
    this.destroyed = true;
  }

  private async load(keepPosition = false): Promise<void> {
    try {
      const snapshot = await this.service.loadSnapshot();
      if (this.destroyed) return;
      this.snapshot = snapshot;
      this.failure = null;
      this.render(keepPosition);
    } catch (error) {
      if (this.destroyed) return;
      this.failure = error instanceof Error ? error.message : '記録を読み込めませんでした。';
      this.snapshot = null;
      this.render(false);
    }
  }

  private switchTab(tab: Tab): void {
    if (this.tab === tab) return;
    this.saveScroll();
    this.tab = tab;
    this.el.dataset.tab = tab;
    for (const [key, button] of this.tabButtons) button.setAttribute('aria-selected', String(key === tab));
    // スマホでは面を切り替えたら一覧から始める（PCで開いた詳細を引きずらない）。
    if (this.isNarrow()) this.view().detailOpen = false;
    this.render(false);
  }

  private view(): TabView {
    return this.views[this.tab];
  }

  private saveScroll(): void {
    if (this.listPane) this.view().scrollTop = this.listPane.scrollTop;
  }

  private render(keepPosition: boolean): void {
    this.listPane = null;
    this.detailPane = null;
    this.body.replaceChildren();
    if (this.failure) {
      this.body.append(
        h(
          'section',
          { class: 'panel editorial-error' },
          h('h2', { class: 'section-title', text: '記録を開けませんでした' }),
          h('p', { text: this.failure }),
          h('p', { class: 'muted', text: '記録の読み書きができない間も、対局とセーブはそのまま遊べます。' }),
          h('button', {
            class: 'btn btn-ghost',
            text: 'もう一度読み込む',
            attrs: { type: 'button' },
            on: { click: () => void this.load(false) },
          }),
        ),
      );
      return;
    }
    if (!this.snapshot) {
      this.body.append(h('p', { class: 'editorial-loading', text: '記録を読み込んでいます…' }));
      return;
    }
    if (this.tab === 'news') this.renderNews(keepPosition);
    else if (this.tab === 'cities') this.renderCities(keepPosition);
    else if (this.tab === 'finance') this.renderFinance();
    else if (this.tab === 'mastery') this.renderMastery(keepPosition);
    else if (this.tab === 'passport') this.renderPassport();
    else this.renderScenario();
  }

  private layout(sideTitle: string): { root: HTMLElement; list: HTMLElement; detail: HTMLElement } {
    const list = h('section', {
      class: 'panel editorial-list-pane',
      attrs: { 'aria-label': sideTitle, tabindex: '0' },
    });
    const detail = h('aside', {
      class: 'panel editorial-detail-pane',
      attrs: { 'aria-label': '詳細' },
    });
    list.addEventListener('scroll', () => {
      this.view().scrollTop = list.scrollTop;
    }, { passive: true });
    this.listPane = list;
    this.detailPane = detail;
    const root = h('div', { class: 'editorial-layout' }, list, detail);
    return { root, list, detail };
  }

  private afterRender(keepPosition: boolean): void {
    const view = this.view();
    const shouldOpen = view.detailOpen && view.selectedId !== null;
    this.el.classList.toggle('editorial-detail-open', shouldOpen);
    if (keepPosition) {
      this.restoreScroll();
    } else if (shouldOpen) {
      this.el.classList.add('editorial-detail-open');
    }
    this.refreshDetail();
  }

  private restoreScroll(): void {
    const top = this.view().scrollTop;
    requestAnimationFrame(() => {
      if (!this.destroyed && this.listPane) this.listPane.scrollTop = top;
    });
  }

  // ---------------------------------------------------------------- news

  private renderNews(keepPosition: boolean): void {
    const found = this.foundArticles();
    const { root, list, detail } = this.layout('記事の一覧');
    list.append(
      this.progressBlock(
        '収録した記事',
        found.size,
        ARTICLE_COUNTS.total,
        `抽選記事 ${ARTICLE_COUNTS.draw}本＋特報 ${ARTICLE_COUNTS.special}本`,
      ),
      h(
        'div',
        { class: 'editorial-filters' },
        this.select('種類', this.newsFilter.kind, [
          ['all', 'すべて'],
          ['news', 'ニュース'],
          ['history', '歴史'],
          ['fable', '寓話'],
          ['special', '特報'],
        ], (value) => {
          this.newsFilter.kind = value as NewsFilter['kind'];
          this.view().selectedId = null;
          this.view().detailOpen = false;
          this.render(true);
        }),
        this.select('収録', this.newsFilter.status, [
          ['all', 'すべて'],
          ['found', '収録済み'],
          ['missing', '未収録'],
        ], (value) => {
          this.newsFilter.status = value as NewsFilter['status'];
          this.view().selectedId = null;
          this.view().detailOpen = false;
          this.render(true);
        }),
      ),
    );
    const listHost = h('div', { class: 'editorial-rows' });
    for (const entry of ARTICLES) {
      if (this.newsFilter.kind !== 'all' && entry.kind !== this.newsFilter.kind) continue;
      const isFound = found.has(entry.id);
      if (this.newsFilter.status === 'found' && !isFound) continue;
      if (this.newsFilter.status === 'missing' && isFound) continue;
      const clipping = this.snapshot?.clippings.find((record) => record.eventId === entry.id);
      const button = h(
        'button',
        {
          class: `editorial-row editorial-news-row ${isFound ? 'is-found' : 'is-missing'}`,
          attrs: { type: 'button', 'data-id': entry.id },
          on: { click: () => this.openDetail(entry.id) },
        },
        h('span', { class: `editorial-kind kind-${entry.kind}`, text: articleKindLabel(entry.kind) }),
        h(
          'span',
          { class: 'editorial-row-main' },
          h('span', {
            class: 'editorial-row-title',
            text: isFound ? entry.event.title : '未収録の記事',
          }),
          h('span', {
            class: 'editorial-row-sub',
            text: isFound
              ? `初収録 ${clipping ? `第${clipping.firstYear}年 ${clipping.firstMonth}月` : ''}`
              : articleHint(entry.event),
          }),
        ),
        h('span', { class: 'editorial-row-mark', text: isFound ? '収録' : '？', attrs: { 'aria-hidden': 'true' } }),
      );
      if (this.view().selectedId === entry.id) button.classList.add('is-selected');
      listHost.append(button);
    }
    if (listHost.childElementCount === 0) {
      listHost.append(h('p', { class: 'editorial-empty muted', text: '条件に合う記事がありません。' }));
    }
    list.append(listHost);
    detail.append(this.buildDetail());
    this.body.append(root);
    this.afterRender(keepPosition);
  }

  private foundArticles(): Set<string> {
    return new Set((this.snapshot?.clippings ?? []).map((record) => record.eventId));
  }

  // ---------------------------------------------------------------- cities

  private renderCities(keepPosition: boolean): void {
    const visited = new Set((this.snapshot?.cities ?? []).filter((city) => city.firstVisit).map((city) => city.cityId));
    const crowned = new Set(
      (this.snapshot?.cities ?? []).filter((city) => city.firstMonopoly).map((city) => city.cityId),
    );
    const filtered = CITIES_SORTED.filter((city) => {
      const realm = cityRealm(city);
      if (this.cityFilter.realm !== 'all' && realm !== this.cityFilter.realm) return false;
      if (this.cityFilter.region !== 'all' && city.region !== this.cityFilter.region) return false;
      const isVisited = visited.has(city.id);
      const isCrowned = crowned.has(city.id);
      if (this.cityFilter.status === 'visited' && !isVisited) return false;
      if (this.cityFilter.status === 'unvisited' && isVisited) return false;
      if (this.cityFilter.status === 'crown' && !isCrowned) return false;
      return true;
    });
    const { root, list, detail } = this.layout('都市の一覧');
    list.append(
      this.progressBlock(
        '発見した都市',
        visited.size,
        CITY_COUNTS.total,
        `地上 ${CITY_COUNTS.world}・天国 ${CITY_COUNTS.heaven}・地獄 ${CITY_COUNTS.hell}・宇宙 ${CITY_COUNTS.space}`,
      ),
      h(
        'p',
        { class: 'editorial-crown-line' },
        h('span', { class: 'editorial-crown', text: '♛', attrs: { 'aria-hidden': 'true' } }),
        ` 独占した都市 ${crowned.size}`,
      ),
      h(
        'div',
        { class: 'editorial-filters' },
        this.select('世界', this.cityFilter.realm, [
          ['all', 'すべて'],
          ['world', '地上'],
          ['heaven', '天国'],
          ['hell', '地獄'],
          ['space', '宇宙'],
        ], (value) => {
          this.cityFilter.realm = value as CityFilter['realm'];
          this.view().selectedId = null;
          this.view().detailOpen = false;
          this.render(true);
        }),
        this.select(
          '地域',
          this.cityFilter.region,
          [['all', 'すべて'], ...CITY_REGIONS.map((region) => [region, regionLabel(region)] as [string, string])],
          (value) => {
            this.cityFilter.region = value;
            this.view().selectedId = null;
            this.view().detailOpen = false;
            this.render(true);
          },
        ),
        this.select('状態', this.cityFilter.status, [
          ['all', 'すべて'],
          ['visited', '訪問済み'],
          ['unvisited', '未訪問'],
          ['crown', '独占'],
        ], (value) => {
          this.cityFilter.status = value as CityFilter['status'];
          this.view().selectedId = null;
          this.view().detailOpen = false;
          this.render(true);
        }),
      ),
      h(
        'div',
        { class: 'editorial-map-toggle-row' },
        h(
          'button',
          {
            class: 'btn btn-ghost editorial-map-toggle',
            text: this.cityMapOpen ? '一覧で見る' : '地図で見る',
            attrs: { type: 'button', 'aria-pressed': String(this.cityMapOpen) },
            on: {
              click: () => {
                this.cityMapOpen = !this.cityMapOpen;
                this.render(true);
              },
            },
          },
        ),
        h('span', { class: 'muted', text: `${filtered.length}都市を表示` }),
      ),
    );
    if (this.cityMapOpen) {
      list.append(this.cityMap(filtered, visited, crowned));
    } else {
      const listHost = h('div', { class: 'editorial-rows' });
      for (const city of filtered) {
        const isVisited = visited.has(city.id);
        const isCrowned = crowned.has(city.id);
        const button = h(
          'button',
          {
            class: `editorial-row editorial-city-row ${isVisited ? 'is-visited' : 'is-unvisited'}`,
            attrs: { type: 'button', 'data-id': city.id },
            on: { click: () => this.openDetail(city.id) },
          },
          h(
            'span',
            { class: 'editorial-row-main' },
            h('span', { class: 'editorial-row-title', text: city.nameJa }),
            h('span', {
              class: 'editorial-row-sub',
              text: [realmLabelOf(city.realm), regionLabel(city.region), city.countryJa].filter(Boolean).join(' ・ '),
            }),
          ),
          h(
            'span',
            { class: 'editorial-city-marks' },
            h('span', { class: isVisited ? 'mark-visited' : 'mark-unvisited', text: isVisited ? '✓ 訪問' : '未訪問' }),
            isCrowned ? h('span', { class: 'mark-crown', text: '♛ 独占' }) : null,
          ),
        );
        if (this.view().selectedId === city.id) button.classList.add('is-selected');
        listHost.append(button);
      }
      if (listHost.childElementCount === 0) {
        listHost.append(h('p', { class: 'editorial-empty muted', text: '条件に合う都市がありません。' }));
      }
      list.append(listHost);
    }
    detail.append(this.buildDetail());
    this.body.append(root);
    this.afterRender(keepPosition);
  }

  /** 既存の盤面座標だけで描く地域ミニ地図。画像は取らない。 */
  private cityMap(cities: City[], visited: Set<string>, crowned: Set<string>): HTMLElement {
    const wrap = h('div', { class: 'editorial-map-wrap' });
    wrap.append(
      h(
        'div',
        { class: 'editorial-map-legend' },
        h('span', { class: 'editorial-map-legend-item' }, h('span', { class: 'editorial-map-key is-visited' }), '訪問済み'),
        h('span', { class: 'editorial-map-legend-item' }, h('span', { class: 'editorial-map-key is-unvisited' }), '未訪問'),
        h('span', { class: 'editorial-map-legend-item' }, h('span', { class: 'editorial-map-key is-crown' }), '♛ 独占'),
      ),
    );
    const points = cities
      .map((city) => ({ city, point: cityPoint(city.id) }))
      .filter((entry): entry is { city: City; point: { x: number; y: number } } => entry.point !== null);
    if (points.length === 0) {
      wrap.append(h('p', { class: 'editorial-empty muted', text: '地図に置ける都市がありません。' }));
      return wrap;
    }
    const xs = points.map((entry) => entry.point.x);
    const ys = points.map((entry) => entry.point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const padX = Math.max(1, (maxX - minX) * 0.08);
    const padY = Math.max(1, (maxY - minY) * 0.08);
    const label = `${this.cityFilter.realm === 'all' ? '全地域' : realmLabelOf(this.cityFilter.realm === 'world' ? undefined : this.cityFilter.realm)} ・ ${
      this.cityFilter.region === 'all' ? 'すべての地域' : regionLabel(this.cityFilter.region)
    }`;
    const map = h('div', {
      class: `editorial-map ${points.length > 140 ? 'is-dense' : ''}`.trim(),
      attrs: { role: 'img', 'aria-label': `${label}の訪問地図` },
    });
    for (const { city, point } of points) {
      const x = ((point.x - minX + padX) / (maxX - minX + padX * 2)) * 100;
      const y = ((point.y - minY + padY) / (maxY - minY + padY * 2)) * 100;
      const isVisited = visited.has(city.id);
      const isCrowned = crowned.has(city.id);
      const status = isCrowned ? '独占' : isVisited ? '訪問済み' : '未訪問';
      const dot = h('span', {
        class: `editorial-map-dot ${isVisited ? 'is-visited' : 'is-unvisited'} ${isCrowned ? 'is-crown' : ''}`.trim(),
        attrs: {
          style: `left:${x.toFixed(2)}%;top:${y.toFixed(2)}%`,
          title: `${city.nameJa}（${status}）`,
          'aria-label': `${city.nameJa} ${status}`,
        },
      });
      if (isCrowned) dot.append(h('span', { class: 'editorial-map-crown', text: '♛', attrs: { 'aria-hidden': 'true' } }));
      map.append(dot);
    }
    wrap.append(map, h('p', { class: 'muted editorial-map-note', text: '既存の盤面座標を使った目安。文字の色や形でも訪問・独占を区別します。' }));
    return wrap;
  }

  // ---------------------------------------------------------------- finance

  private renderFinance(): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const editions = finishedEditions(snapshot);
    const filtered =
      this.financeFilter.characterId === 'all'
        ? editions
        : editions.filter((edition) => edition.final?.characterId === this.financeFilter.characterId);
    const bests = bestsByCondition({ editions: filtered });
    const recent = recentEditions({ editions: filtered }, 20);
    const titles = titleStates(snapshot);
    const wins = characterWins(snapshot);
    const characters = [...new Set(editions.map((edition) => edition.final?.characterId).filter((id): id is string => !!id))];

    const root = h('div', { class: 'editorial-finance' });
    root.append(
      h(
        'div',
        { class: 'editorial-finance-head panel' },
        h('h2', { class: 'section-title', text: '決算・称号' }),
        h('p', {
          class: 'muted',
          text: '同じ条件（年数・CPUのLv別人数・記録のルール版）の中で、未丸めの自己ベストを比べます。キャラクターが違うと数字も変わります。',
        }),
        h(
          'div',
          { class: 'editorial-filters' },
          this.select(
            'キャラクター',
            this.financeFilter.characterId,
            [['all', 'すべて'], ...characters.map((id) => [id, charsById.get(id)?.nameJa ?? id] as [string, string])],
            (value) => {
              this.financeFilter.characterId = value;
              this.render(true);
            },
          ),
        ),
      ),
    );

    const bestSection = h('section', { class: 'panel editorial-section' });
    bestSection.append(h('h3', { class: 'section-title', text: '条件別の自己ベスト' }));
    if (bests.length === 0) {
      bestSection.append(
        h('p', {
          class: 'muted',
          text: 'まだ確定した決算がありません。ひとりで遊ぶ →「今号の取材」を選んで最後まで遊ぶと、ここに残ります。',
        }),
      );
    } else {
      const grid = h('div', { class: 'editorial-best-grid' });
      for (const best of bests) {
        grid.append(
          h(
            'article',
            { class: 'editorial-best-card' },
            h('p', { class: 'editorial-best-label', text: best.label }),
            h('p', { class: 'editorial-best-value', text: `最高総資産 ${formatOku(best.bestNetWorth)}` }),
            h('p', { class: 'editorial-best-value', text: `最多到着 ${best.bestGoals}回` }),
            h('p', { class: 'muted', text: `${best.plays}局 ・ 優勝${best.wins}回 ・ 完走${best.completions}回` }),
          ),
        );
      }
      bestSection.append(grid);
    }
    root.append(bestSection);

    const recentSection = h('section', { class: 'panel editorial-section' });
    recentSection.append(h('h3', { class: 'section-title', text: '直近20局' }));
    if (recent.length === 0) {
      recentSection.append(h('p', { class: 'muted', text: '対象の対局がありません。' }));
    } else {
      const rows = h('div', { class: 'editorial-recent' });
      for (const edition of recent) {
        const final = edition.final;
        if (!final) continue;
        const character = charsById.get(final.characterId);
        const theme = THEMES.find((entry) => entry.id === edition.themeId);
        rows.append(
          h(
            'div',
            { class: 'editorial-recent-row' },
            h('span', { class: 'editorial-recent-date', text: formatDateTime(edition.finishedAt) }),
            h('span', { class: 'editorial-recent-char', text: character?.nameJa ?? final.characterId }),
            h(
              'span',
              { class: 'editorial-recent-main' },
              h('span', {
                text: conditionLabel({
                  rules: edition.rules,
                  years: edition.years,
                  cpuLv1: edition.cpuLv1,
                  cpuLv2: edition.cpuLv2,
                  cpuLv3: edition.cpuLv3,
                }),
              }),
              theme ? h('span', { class: 'muted', text: `取材「${theme.name}」${final.themeMet ? '達成' : '未達'}` }) : null,
            ),
            h('span', { class: 'editorial-recent-rank', text: `${final.rank}位` }),
            h('span', { class: 'editorial-recent-net', text: formatOku(final.netWorth) }),
          ),
        );
      }
      recentSection.append(rows);
    }
    root.append(recentSection);

    const winsSection = h('section', { class: 'panel editorial-section' });
    winsSection.append(h('h3', { class: 'section-title', text: 'キャラ別優勝' }));
    if (wins.length === 0) {
      winsSection.append(h('p', { class: 'muted', text: '優勝したキャラクターはまだいません。' }));
    } else {
      const row = h('div', { class: 'editorial-wins' });
      for (const win of wins) {
        const name = charsById.get(win.characterId)?.nameJa ?? win.characterId;
        row.append(
          h(
            'button',
            {
              class: `editorial-win-chip ${this.financeFilter.characterId === win.characterId ? 'is-selected' : ''}`,
              attrs: { type: 'button' },
              on: {
                click: () => {
                  this.financeFilter.characterId =
                    this.financeFilter.characterId === win.characterId ? 'all' : win.characterId;
                  this.render(true);
                },
              },
            },
            h('span', { text: name }),
            h('strong', { text: `${win.wins}勝` }),
            h('span', { class: 'muted', text: `${win.plays}局` }),
          ),
        );
      }
      winsSection.append(row);
    }
    root.append(winsSection);

    const titleSection = h('section', { class: 'panel editorial-section' });
    titleSection.append(h('h3', { class: 'section-title', text: '称号' }));
    const titleGrid = h('div', { class: 'editorial-titles' });
    for (const title of titles) {
      const titleDate = title.at ? formatDateTime(title.at) : title.atLabel;
      titleGrid.append(
        h(
          'article',
          { class: `editorial-title-card ${title.achieved ? 'is-achieved' : 'is-locked'}` },
          h(
            'div',
            { class: 'editorial-title-head' },
            h('strong', { text: title.name }),
            h('span', {
              class: title.achieved ? 'editorial-title-badge' : 'editorial-title-badge is-locked',
              text: title.achieved ? '獲得' : '未取得',
            }),
          ),
          h('p', { class: 'muted', text: title.condition }),
          title.achieved
            ? h('p', {
                class: 'editorial-title-evidence',
                text: titleDate ? `${titleDate} ・ ${title.evidence}` : title.evidence,
              })
            : null,
        ),
      );
    }
    titleSection.append(titleGrid);
    titleSection.append(
      h('p', {
        class: 'muted editorial-title-note',
        text: '称号は文字だけの飾りです。能力・資金・抽選には影響しません。自分の編集部と結果の追記にだけ表示します。',
      }),
    );
    root.append(titleSection);

    this.body.append(root);
  }

  // ---------------------------------------------------------------- mastery

  private renderMastery(keepPosition: boolean): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const roster = masteryRoster(finishedEditions(snapshot));
    const filtered = this.masteryFilter.status === 'trained' ? roster.filter((entry) => entry.points > 0) : roster;
    const groups = masteryRosterGroups(roster);
    const initial3 = groups.initial.filter((entry) => entry.level >= 3).length;
    const initial5 = groups.initial.filter((entry) => entry.level >= 5).length;
    const added3 = groups.added.filter((entry) => entry.level >= 3).length;
    const added5 = groups.added.filter((entry) => entry.level >= 5).length;
    const { root, list, detail } = this.layout('名鑑の一覧');
    list.append(
      this.progressBlock(
        `初期${groups.initial.length}人`,
        groups.initial.filter((entry) => entry.points > 0).length,
        groups.initial.length,
        `Lv3以上 ${initial3}人 ・ Lv5 ${initial5}人。通常CPU戦の完走だけで加点します。`,
      ),
      this.progressBlock(
        `追加${groups.added.length}人`,
        groups.added.filter((entry) => entry.points > 0).length,
        groups.added.length,
        `Lv3以上 ${added3}人 ・ Lv5 ${added5}人。`,
      ),
      h(
        'div',
        { class: 'editorial-filters' },
        this.select('状態', this.masteryFilter.status, [
          ['all', `全${roster.length}人`],
          ['trained', '記録あり'],
        ], (value) => {
          this.masteryFilter.status = value as MasteryFilter['status'];
          this.view().selectedId = null;
          this.view().detailOpen = false;
          this.render(true);
        }),
      ),
    );
    const listHost = h('div', { class: 'editorial-rows' });
    for (const entry of filtered) {
      const character = charsById.get(entry.characterId);
      const button = h(
        'button',
        {
          class: `editorial-row editorial-mastery-row ${entry.points > 0 ? 'is-trained' : 'is-untrained'}`,
          attrs: { type: 'button', 'data-id': entry.characterId },
          on: { click: () => this.openDetail(entry.characterId) },
        },
        h(
          'span',
          { class: 'editorial-row-main' },
          h('span', { class: 'editorial-row-title', text: entry.name }),
          h('span', {
            class: 'editorial-row-sub',
            text: `${character?.originRegion ?? ''} ・ ${entry.completions}完走 ・ ${entry.skillRuns}回 技成功 ・ ${entry.strongWins}勝（全員Lv2以上）`,
          }),
        ),
        h(
          'span',
          { class: 'editorial-mastery-marks' },
          h('strong', { class: `mastery-level lv-${entry.level}`, text: `Lv${entry.level}` }),
          entry.marks.length > 0 ? h('span', { class: 'muted', text: entry.marks.join('・') }) : h('span', { class: 'muted', text: '未挑戦' }),
        ),
      );
      if (this.view().selectedId === entry.characterId) button.classList.add('is-selected');
      listHost.append(button);
    }
    if (listHost.childElementCount === 0) {
      listHost.append(h('p', { class: 'editorial-empty muted', text: '記録のあるキャラクターがまだいません。' }));
    }
    list.append(listHost);
    detail.append(this.buildDetail());
    this.body.append(root);
    this.afterRender(keepPosition);
  }

  private masteryDetail(characterId: string): HTMLElement {
    const snapshot = this.snapshot;
    if (!snapshot) return h('p', { class: 'muted', text: '記録を読み込んでいません。' });
    const entry = masteryRoster(finishedEditions(snapshot)).find((row) => row.characterId === characterId);
    const character = charsById.get(characterId);
    const wrap = h('article', { class: 'editorial-mastery-detail' });
    if (!entry) return h('p', { class: 'muted', text: 'キャラクターの記録がありません。' });
    wrap.append(
      h(
        'div',
        { class: 'editorial-mastery-head' },
        character
          ? h('img', {
              class: 'editorial-mastery-portrait',
              attrs: { src: characterSprite(character), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' },
            })
          : null,
        h(
          'div',
          {},
          h('p', { class: 'editorial-kicker', text: `${character?.originRegion ?? ''} ・ ${character?.origin ?? ''}` }),
          h('h2', { class: 'editorial-detail-title', text: entry.name }),
          h('p', { class: `mastery-level lv-${entry.level}`, text: `Lv.${entry.level} ・ 累計${entry.points}点` }),
          entry.title ? h('p', { class: 'editorial-mastery-title', text: entry.title }) : null,
        ),
      ),
    );

    const nextAt = entry.nextAt;
    const threshold = MASTERY_THRESHOLDS[Math.max(0, entry.level - 1)] ?? 0;
    const ratio = nextAt === null ? 1 : Math.max(0, Math.min(1, (entry.points - threshold) / (nextAt - threshold)));
    wrap.append(
      h(
        'div',
        { class: 'editorial-progress editorial-mastery-progress' },
        h(
          'div',
          { class: 'editorial-progress-head' },
          h('strong', { text: nextAt === null ? '最高位' : '次のLvまで' }),
          h('span', { text: nextAt === null ? `${entry.points}点` : `${entry.points} / ${nextAt}点` }),
        ),
        h(
          'div',
          { class: 'editorial-progress-bar', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(nextAt ?? entry.points), 'aria-valuenow': String(entry.points) } },
          h('span', { attrs: { style: `width:${(ratio * 100).toFixed(1)}%` } }),
        ),
      ),
    );

    const marks = h('div', { class: 'editorial-mastery-badges' });
    for (const mark of ['初主演', '得意演目', '看板役'] as const) {
      const has = entry.marks.includes(mark);
      marks.append(
        h('span', {
          class: has ? 'editorial-mastery-badge is-earned' : 'editorial-mastery-badge is-locked',
          text: `${has ? '✓' : '−'} ${mark}`,
        }),
      );
    }
    wrap.append(marks);

    wrap.append(
      h(
        'div',
        { class: 'editorial-mastery-stats' },
        h('p', {}, h('span', { class: 'muted', text: '完走 ' }), h('strong', { text: `${entry.completions}局` })),
        h('p', {}, h('span', { class: 'muted', text: '固有技の成功 ' }), h('strong', { text: `${entry.skillRuns}回` })),
        h('p', {}, h('span', { class: 'muted', text: '全員Lv2以上の優勝 ' }), h('strong', { text: `${entry.strongWins}回` })),
      ),
    );

    const voiceButton = h(
      'button',
      {
        class: 'btn btn-ghost editorial-mastery-voice',
        attrs: { type: 'button', disabled: entry.voiceUnlocked ? undefined : 'disabled' },
        on: {
          click: () => {
            if (character && entry.voiceUnlocked) void Audio.playVoice(`char:${character.id}`, character.lines.win);
          },
        },
      },
      uiIcon('speaker', '', 'btn-icon'),
      entry.voiceUnlocked ? '勝利ボイスを聴く' : 'Lv.3 で勝利ボイスが開く',
    );
    wrap.append(voiceButton);
    wrap.append(
      h('p', {
        class: 'muted editorial-mastery-note',
        text: '名鑑印は飾りです。能力・資金・抽選・CPUの判断は一切変わりません。ボイスは既存の勝利ボイスを、この画面で押したときだけ再生します。',
      }),
    );
    return wrap;
  }

  // ---------------------------------------------------------------- passport

  private renderPassport(): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const state = passportState(snapshot);
    const root = h('div', { class: 'passport-pane' });
    root.append(
      h(
        'div',
        { class: 'passport-head panel' },
        h('h2', { class: 'section-title' }, uiIcon('ticket', '', 'section-icon'), '世界支局の旅券'),
        h('p', { class: 'passport-progress', text: `${state.achieved} / ${state.total} 印` }),
        h('p', {
          class: 'muted',
          text: '地上11地域と異世界3世界は、それぞれ1駅に到着すると1印。同じ地域の別都市では増えません。到着の記録は第1段階の都市図鑑と同じです。',
        }),
      ),
    );
    const book = h('div', { class: 'passport-book' });
    const worldPage = h('section', { class: 'passport-page panel' });
    worldPage.append(
      h('h3', { class: 'passport-page-title', text: `地上 11地域 ・ ${state.worldAchieved} / 11` }),
      h(
        'div',
        { class: 'passport-stamps' },
        ...state.stamps
          .filter((stamp) => stamp.kind === 'region')
          .map((stamp) => this.passportStamp(stamp, 'region')),
      ),
    );
    const realmPage = h('section', { class: 'passport-page panel' });
    realmPage.append(
      h('h3', { class: 'passport-page-title', text: `異世界 3世界 ・ ${state.realmAchieved} / 3` }),
      h(
        'div',
        { class: 'passport-stamps' },
        ...state.stamps
          .filter((stamp) => stamp.kind === 'realm')
          .map((stamp) => this.passportStamp(stamp, 'realm')),
      ),
      h('h3', { class: 'passport-page-title', text: '一筆書き遠征' }),
      h(
        'div',
        { class: `passport-stamp passport-journey ${state.journey ? 'is-earned' : 'is-locked'}` },
        h('span', { class: 'passport-stamp-mark', text: state.journey ? '✓' : '−' }),
        h('span', { class: 'passport-stamp-main' },
          h('strong', { text: '一局三地域' }),
          h('span', { class: 'passport-stamp-sub', text: '同じ通常CPU戦の連続プレイ区間で地上3地域に到着' }),
        ),
        h('span', { class: 'passport-stamp-state', text: state.journey ? '到達' : '未到達' }),
      ),
      h('p', {
        class: 'muted passport-note',
        text: '「一局三地域」は1局の連続プレイ区間だけを数えます。セーブ再開・巻戻し・別タブ・オンライン・特別号は合算しません。',
      }),
    );
    book.append(worldPage, realmPage);
    root.append(book);
    this.body.append(root);
  }

  private passportStamp(stamp: PassportStamp, kind: 'region' | 'realm'): HTMLElement {
    const button = h(
      'button',
      {
        class: `passport-stamp ${stamp.achieved ? 'is-earned' : 'is-locked'}`,
        attrs: {
          type: 'button',
          disabled: stamp.achieved ? undefined : 'disabled',
          'aria-label': `${stamp.label} ${stamp.achieved ? '到達済み' : '未到達'}。都市の記録を見る`,
        },
        on: {
          click: () => {
            if (kind === 'region') {
              this.cityFilter.realm = 'world';
              this.cityFilter.region = stamp.id.slice('region:'.length);
            } else {
              this.cityFilter.realm = stamp.id.slice('realm:'.length) as CityRealmFilter;
              this.cityFilter.region = 'all';
            }
            this.cityFilter.status = 'visited';
            this.view().selectedId = null;
            this.view().detailOpen = false;
            this.switchTab('cities');
          },
        },
      },
      h('span', { class: 'passport-stamp-mark', text: stamp.achieved ? '✓' : '−' }),
      h(
        'span',
        { class: 'passport-stamp-main' },
        h('strong', { text: stamp.label }),
        h('span', {
          class: 'passport-stamp-sub',
          text: stamp.achieved ? `${stamp.cities}都市 ・ ${formatYearMonth(stamp.firstAt ?? undefined)}` : '未踏',
        }),
      ),
      h('span', { class: 'passport-stamp-state', text: stamp.achieved ? '到達' : '未踏' }),
    );
    return button;
  }

  // ---------------------------------------------------------------- scenario

  private renderScenario(): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    this.body.append(
      buildScenarioPane({
        snapshot,
        modal: this.modal,
        onStart: (id) => this.onScenarioStart?.(id),
      }),
    );
  }

  // ---------------------------------------------------------------- detail

  private openDetail(id: string): void {
    const view = this.view();
    view.selectedId = id;
    view.detailOpen = true;
    this.el.classList.add('editorial-detail-open');
    for (const row of this.listPane?.querySelectorAll<HTMLElement>('.editorial-row') ?? []) {
      row.classList.toggle('is-selected', row.dataset.id === id);
    }
    this.refreshDetail();
    if (this.isNarrow() && this.detailPane) {
      this.detailPane.scrollTop = 0;
      this.detailPane.focus?.();
    }
  }

  private closeDetail(): void {
    const view = this.view();
    view.detailOpen = false;
    this.el.classList.remove('editorial-detail-open');
    this.restoreScroll();
    this.listPane?.focus?.();
  }

  private refreshDetail(): void {
    if (!this.detailPane) return;
    this.detailPane.replaceChildren();
    this.detailPane.append(this.buildDetail());
  }

  private buildDetail(): HTMLElement {
    const id = this.view().selectedId;
    const wrap = h('div', { class: 'editorial-detail' });
    wrap.append(
      h(
        'button',
        {
          class: 'btn btn-ghost editorial-detail-back',
          attrs: { type: 'button' },
          on: { click: () => this.closeDetail() },
        },
        '‹ 一覧へ',
      ),
    );
    if (!id || !this.snapshot) {
      wrap.append(
        h('p', {
          class: 'editorial-empty muted',
          text:
            this.tab === 'mastery'
              ? '一覧からキャラクターを選ぶと、名鑑の詳細が出ます。'
              : '一覧から記事・都市を選ぶと、ここに詳細が出ます。',
        }),
      );
      return wrap;
    }
    if (this.tab === 'news') {
      const entry = ARTICLES_BY_ID.get(id);
      if (!entry) return wrap;
      wrap.append(this.articleDetail(entry.event));
    } else if (this.tab === 'cities') {
      wrap.append(this.cityDetail(id));
    } else if (this.tab === 'mastery') {
      wrap.append(this.masteryDetail(id));
    } else {
      wrap.append(h('p', { class: 'editorial-empty muted', text: '一覧から選べます。' }));
    }
    return wrap;
  }

  private articleDetail(event: GameEventDef): HTMLElement {
    const clipping = this.snapshot?.clippings.find((record) => record.eventId === event.id);
    const found = clipping !== undefined;
    const wrap = h('article', { class: 'editorial-article' });
    const kind = ARTICLES_BY_ID.get(event.id)?.kind ?? 'news';
    if (!found) {
      wrap.append(
        h('span', { class: `editorial-kind kind-${kind}`, text: articleKindLabel(kind) }),
        h('h2', { class: 'editorial-detail-title', text: '未収録の記事' }),
        h('p', { class: 'editorial-hint', text: articleHint(event) }),
        h('p', { class: 'muted', text: 'この記事はまだ受け取っていません。ニュースマスや異世界・イベントで出会うと収録されます。' }),
      );
      return wrap;
    }
    wrap.append(
      h('span', { class: `editorial-kind kind-${kind}`, text: articleKindLabel(kind) }),
      h('h2', { class: 'editorial-detail-title', text: event.title }),
      h('p', {
        class: 'editorial-detail-date muted',
        text: `初収録 ${clipping.firstYear}年 ${clipping.firstMonth}月`,
      }),
    );
    if (event.image) {
      wrap.append(
        h('div', { class: 'editorial-article-art' }, h('img', {
          attrs: {
            src: assetUrl(event.image),
            alt: '',
            loading: 'lazy',
            decoding: 'async',
            draggable: 'false',
          },
        })),
      );
    }
    const intro = event.lines.filter((line) => line.text.trim().length > 0);
    if (intro.length > 0) {
      const introBlock = h('section', { class: 'editorial-article-section' }, h('h3', { text: '導入' }));
      for (const line of intro) {
        introBlock.append(h('p', { class: 'editorial-quote', text: line.text }));
      }
      wrap.append(introBlock);
    }
    if (event.fact) {
      wrap.append(
        h(
          'section',
          { class: 'editorial-article-section' },
          h('h3', { text: '事実' }),
          h('p', { text: event.fact }),
        ),
      );
    }
    wrap.append(
      h(
        'section',
        { class: 'editorial-article-section' },
        h('h3', { text: '創作の注記' }),
        h('p', { text: event.satireNote }),
      ),
    );
    if (event.sources?.length) {
      const sources = h('section', { class: 'editorial-article-section' }, h('h3', { text: '出典' }));
      const list = h('ul', { class: 'editorial-sources' });
      for (const source of event.sources) {
        list.append(
          h(
            'li',
            {},
            h('a', {
              text: source.title,
              attrs: { href: source.url, target: '_blank', rel: 'noreferrer noopener' },
            }),
            source.date ? h('span', { class: 'muted', text: `（${source.date}）` }) : null,
          ),
        );
      }
      sources.append(list);
      wrap.append(sources);
    }
    return wrap;
  }

  private cityDetail(cityId: string): HTMLElement {
    const city = CITIES_BY_ID.get(cityId);
    if (!city) return h('p', { text: cityId });
    const record = this.snapshot?.cities.find((entry) => entry.cityId === cityId);
    const wrap = h('article', { class: 'editorial-city-detail' });
    wrap.append(
      h('p', { class: 'editorial-kicker', text: `${realmLabelOf(city.realm)} ・ ${regionLabel(city.region)}` }),
      h('h2', { class: 'editorial-detail-title', text: city.nameJa }),
      h('p', { class: 'muted', text: `${city.nameKana ?? ''} ${city.nameEn} ・ ${city.countryJa}` }),
      h('p', { class: 'editorial-city-blurb', text: city.blurb }),
      h(
        'div',
        { class: 'editorial-city-stamps' },
        h('span', {
          class: record?.firstVisit ? 'mark-visited' : 'mark-unvisited',
          text: record?.firstVisit ? `✓ 訪問 ${formatYearMonth(record.firstVisit)}` : '未訪問',
        }),
        h('span', {
          class: record?.firstMonopoly ? 'mark-crown' : 'mark-unvisited',
          text: record?.firstMonopoly ? `♛ 独占 ${formatYearMonth(record.firstMonopoly)}` : '独占なし',
        }),
      ),
    );
    const propertyList = h('div', { class: 'editorial-city-properties' });
    propertyList.append(h('h3', { text: '物件' }));
    for (const property of city.properties) {
      propertyList.append(
        h(
          'div',
          { class: 'editorial-property-row' },
          h('span', { text: property.name }),
          h('span', { class: 'muted', text: `${property.industry} ・ ${formatOku(property.price)}` }),
        ),
      );
    }
    wrap.append(propertyList);
    return wrap;
  }

  // ---------------------------------------------------------------- helpers

  private select(
    label: string,
    value: string,
    options: [string, string][],
    onChange: (value: string) => void,
  ): HTMLElement {
    const select = h('select', {
      class: 'input editorial-select',
      attrs: { 'aria-label': label },
      on: { change: (event) => onChange((event.target as HTMLSelectElement).value) },
    });
    for (const [optionValue, optionLabel] of options) {
      select.append(
        h('option', { text: optionLabel, attrs: { value: optionValue, ...(optionValue === value ? { selected: 'selected' } : {}) } }),
      );
    }
    return h('label', { class: 'editorial-filter' }, h('span', { class: 'editorial-filter-label', text: label }), select);
  }

  private progressBlock(title: string, value: number, total: number, note: string): HTMLElement {
    const ratio = total > 0 ? Math.min(1, value / total) : 0;
    return h(
      'div',
      { class: 'editorial-progress' },
      h(
        'div',
        { class: 'editorial-progress-head' },
        h('strong', { text: title }),
        h('span', { text: `${value} / ${total}` }),
      ),
      h('div', { class: 'editorial-progress-bar', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(value) } },
        h('span', { attrs: { style: `width:${(ratio * 100).toFixed(1)}%` } }),
      ),
      h('p', { class: 'muted', text: note }),
    );
  }

  private isNarrow(): boolean {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 899px)').matches;
  }

  // ---------------------------------------------------------------- backup

  private openBackup(): void {
    const snapshot = this.snapshot;
    const completed = snapshot ? finishedEditions(snapshot).length : 0;
    const status = h('p', { class: 'editorial-backup-status muted', attrs: { 'aria-live': 'polite' } });
    const exportButton = h(
      'button',
      { class: 'btn btn-gold editorial-backup-export', attrs: { type: 'button' } },
      '書き出す',
    );
    exportButton.addEventListener('click', () => {
      exportButton.disabled = true;
      status.textContent = '書き出しています…';
      void this.service
        .exportText()
        .then((text) => {
          const date = new Date();
          const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}-${String(date.getHours()).padStart(2, '0')}${String(date.getMinutes()).padStart(2, '0')}`;
          const blob = new Blob([text], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const anchor = h('a', { attrs: { href: url, download: `fable-tycoon-editorial-${stamp}.json` } });
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
          URL.revokeObjectURL(url);
          const rows = JSON.parse(text) as {
            clippings?: unknown[];
            cities?: unknown[];
            editions?: unknown[];
            journeyBadges?: unknown[];
            scenarioResults?: unknown[];
          };
          status.textContent = `書き出しました（記事 ${rows.clippings?.length ?? 0}・都市 ${rows.cities?.length ?? 0}・決算 ${rows.editions?.length ?? 0}・旅券印 ${rows.journeyBadges?.length ?? 0}・特別号 ${rows.scenarioResults?.length ?? 0}）。`;
          exportButton.disabled = false;
        })
        .catch((error: unknown) => {
          status.textContent = error instanceof Error ? error.message : '書き出せませんでした。';
          exportButton.disabled = false;
        });
    });

    const fileInput = h('input', {
      class: 'editorial-backup-file',
      attrs: { type: 'file', accept: 'application/json,.json', 'aria-label': '記録ファイルを選ぶ' },
    });
    const importButton = h(
      'button',
      { class: 'btn btn-ghost editorial-backup-import', attrs: { type: 'button' } },
      uiIcon('inbox', '', 'btn-icon'),
      '取り込む',
    );
    importButton.addEventListener('click', () => fileInput.click());

    let pending: { text: string; size: number } | null = null;
    const confirmButton = h('button', {
      class: 'btn btn-gold editorial-backup-confirm',
      text: 'この内容で取り込む',
      attrs: { type: 'button', disabled: true },
    });
    confirmButton.addEventListener('click', () => {
      if (!pending) return;
      confirmButton.disabled = true;
      status.textContent = '取り込んでいます…';
      void this.service.importText(pending.text, pending.size).then((result) => {
        if (!result.ok) {
          status.textContent = result.error;
          confirmButton.disabled = false;
          return;
        }
        const report = result.report;
        status.textContent = `取り込みました（追加 記事${report.addedArticles}・都市${report.addedCities}・決算${report.addedEditions}）。`;
        pending = null;
        confirmButton.hidden = true;
        this.toasts.show('編集部の記録を取り込みました。', 'good', 3200);
        void this.load(true);
      });
    });

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > BACKUP_MAX_BYTES) {
        status.textContent = 'ファイルが大きすぎます（10 MiB まで）。何も変更していません。';
        confirmButton.disabled = true;
        return;
      }
      status.textContent = '検証しています…';
      void file
        .text()
        .then((text) =>
          this.service.previewImport(text, file.size).then((result) => ({ text, result })),
        )
        .then(({ text, result }) => {
          if (!result.ok) {
            status.textContent = `${result.error} 何も変更していません。`;
            confirmButton.disabled = true;
            pending = null;
            return;
          }
          const report = result.preview;
          pending = { text, size: file.size };
          status.textContent =
            `追加：記事 ${report.addedArticles}件・都市 ${report.addedCities}件（訪問 ${report.addedVisits}・王冠 ${report.addedMonopolies}）・決算 ${report.addedEditions}局・旅券印 ${report.addedJourneyBadges}件・特別号 ${report.addedScenarioResults}件。` +
            ` 重複：記事 ${report.sharedArticles}件・決算 ${report.keptEditions}局・特別号 ${report.keptScenarioResults}件は既存を優先します。`;
          confirmButton.hidden = false;
          confirmButton.disabled = false;
        })
        .catch((error: unknown) => {
          status.textContent = error instanceof Error ? error.message : 'ファイルを読めませんでした。';
          confirmButton.disabled = true;
        });
    });

    const body = h(
      'div',
      { class: 'editorial-backup modal-copy' },
      h('p', {
        text: `今の記録：記事 ${snapshot?.clippings.length ?? 0}件・都市 ${snapshot?.cities.length ?? 0}件・完了した決算 ${completed}局・旅券印 ${snapshot?.journeyBadges.length ?? 0}件・特別号 ${snapshot?.scenarioResults.length ?? 0}件。`,
      }),
      h('p', {
        class: 'muted',
        text: 'このファイルは対局のセーブデータとは別です。完了した決算・収録した記事・都市の印・旅券の記念印・特別号の最高等級だけを運びます。進行中の対局は入りません。',
      }),
      h('div', { class: 'editorial-backup-actions' }, exportButton, importButton, fileInput),
      status,
      confirmButton,
      h('p', {
        class: 'muted editorial-backup-note',
        text: '取り込みは検証済みの記録だけを一括で反映します。既にある確定決算は上書きしません。',
      }),
    );
    this.modal.open(body, { title: '記録のバックアップ', subtitle: '編集部の記録を別の端末へ' });
  }
}