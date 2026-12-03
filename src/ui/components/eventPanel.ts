import type { PublicState } from '../../core/engine';
import type { Effect, EventChoice, GameEventDef } from '../../core/types';
import { peekCityTarget } from '../../core/cityMods';
import { piperSpecialChoiceDetails } from '../../core/piperSpecials';
import { GAME_DATA } from '../../data/index';
import { h } from '../dom';
import { displayNumerals } from '../displayNumerals';
import { describeEffect } from '../eventEffects';
import { eventFootnoteText, splitChoiceDetail } from '../eventPanelNote';
import { EVENT_IMAGE_IDS } from '../assetManifest';
import { assetUrl, citiesById, KIND_ICON, KIND_JA } from '../format';
import { eventMetaBlocks } from './eventMeta';
import { eventPaperVariant, type EventPaperVariant } from '../eventPaper';
import { rubyName } from '../ruby';
import { effectiveUiSettings } from '../settings';

export interface EventPanelOptions {
  /**
   * The host takes the choice. Returning `false` means it was *not* accepted (stale stage, not
   * actionable…): the panel then stays pressable instead of locking itself with
   * 「選択を送信しました…」 and no action ever leaving (報告 172).
   */
  onChoose: (index: number) => boolean | void;
  onSkipFx?: () => void;
  /** ステージが閉じたとき（イベント終了）。演出の出し遅れを拾うための通知。 */
  onHide?: () => void;
  /** 元ネタを開いている間は次へ進めない（ソロ/ローカル）。オンラインは呼ばれても無視する。 */
  onMetaHoldChange?: (open: boolean) => void;
}

export interface EventPanelStateMeta {
  /** True while introductory narration/voice fx are still playing before choices unlock. */
  fxPlaying?: boolean;
  /** True when the current event belongs to a human seat controlled by this client. */
  isMine?: boolean;
  /**
   * Local/solo: choices stay clickable while the intro lines play; clicking skips the rest and
   * sends the choice. Online keeps the host-timed intro lock.
   */
  earlyChoice?: boolean;
}

export class EventPanel {
  readonly el: HTMLElement;
  readonly commHost: HTMLElement;
  private readonly ribbonTitle: HTMLElement;
  private readonly kindBadge: HTMLElement;
  private readonly image: HTMLImageElement;
  private readonly hero: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly byline: HTMLElement;
  private readonly choicesHost: HTMLElement;
  /** 選択肢シートのうち、実際に指でスクロールする内側（報告 174d 差し戻し）。 */
  private readonly choiceScroll: HTMLElement;
  /** 選択肢シートの下に続きがあることの案内（報告 174d）。 */
  private readonly choiceNext: HTMLElement;
  private choiceNextRaf = 0;
  private readonly choicesNote: HTMLElement;
  private readonly metaBody: HTMLElement;
  private readonly effectSummary: HTMLElement;
  private readonly footnote: HTMLElement;
  private readonly choiceArea: HTMLElement;
  /** 右カラム: 選択肢と元ネタを縦に積む（重ねない）。 */
  private readonly rail: HTMLElement;
  private readonly paperFlagTitle: HTMLElement;
  private readonly paperFlagDate: HTMLElement;
  private readonly metaToggle: HTMLButtonElement;
  private readonly seasonBadge: HTMLElement;
  private event: GameEventDef | null = null;
  get eventId(): string | null { return this.event?.id ?? null; }
  private state: PublicState | null = null;
  private canAct = false;
  private fxPlaying = false;
  private isMine = false;
  private earlyChoice = false;
  private chosen = false;
  private open = false;
  private readonly choicesSkipBtn: HTMLButtonElement;
  private readonly choicesBanner: HTMLElement;
  private readonly prompt: HTMLElement;
  private readonly heroKind: HTMLElement;
  /** 絵をタップで全画面にする（報告 174d）。 */
  private readonly zoomOpenBtn: HTMLButtonElement;
  private readonly zoomOverlay: HTMLElement;
  private readonly zoomImage: HTMLImageElement;
  private readonly zoomCloseBtn: HTMLButtonElement;
  /**
   * 「🤖 ○○ が考えています…」: a CPU's event is not the local player's turn, so the stage must
   * say who is deciding instead of looking frozen on the art alone.
   */
  private readonly cpuCue: HTMLElement;
  /** Name of the CPU whose event this is, or null for a human's event (drives the thinking cue). */
  private cpuActorName: string | null = null;
  /**
   * True from `show()` until `hide()`: the stage is presenting an event that still has to be
   * resolved. The screen's adopted state lags a whole fx batch behind while the intro narration
   * plays, so it must never decide whether this event is still live (報告 172).
   */
  private stageLive = false;
  /** No message-window line on screen while the stage is open. */
  private waiting = false;
  private readonly card: HTMLElement;
  /** 選択肢リストを作り直すかどうかの判定用（詳細の開閉状態を保つ）。 */
  private choiceKey = '';
  /** いま選択肢を押せるか（作り直さず disabled だけ切り替える）。 */
  private choicesEnabled = false;
  /** 直前の pointerdown が選択肢シートの中で起きたか（タップ復旧の条件）。 */
  private pressStartedOnSheet = false;
  /** 直前の pointerdown が乗っていた選択肢の番号（動いても同じ選択肢を選ぶ）。 */
  private pressedChoiceIndex: number | null = null;

  constructor(private readonly options: EventPanelOptions) {
    this.ribbonTitle = h('span', { class: 'event-ribbon-title', text: '世界ニュースイベント！' });
    this.kindBadge = h('span', { class: 'event-kind-badge' });
    this.commHost = h('div', { class: 'event-comm' });
    this.seasonBadge = h('span', { class: 'event-season-badge', attrs: { hidden: 'hidden' } });
    this.image = h('img', {
      class: 'event-image',
      attrs: { alt: '', draggable: 'false', loading: 'eager', decoding: 'async', fetchpriority: 'high' },
      on: {
        // 失敗してもカードは畳まない: imageFallback が 2 回やり直し、最後は共通の
        // プレースホルダに差し替える。ここで高さを変えると読み込みのたびに画面が跳ねる。
        // 失敗した瞬間に絵を消すと「暗い空箱」になるので、読み込み中と同じプレースホルダを
        // 出したまま再試行させる（is-loading は load でだけ外す）。
        error: () => {
          // 遅れて届いた前のイベントのエラーは、いま出ている絵の失敗ではない。
          if (!this.imageIsCurrent()) return;
          this.image.classList.add('is-error');
          this.hero.classList.add('is-loading');
        },
        load: () => {
          // 前のイベントの読み込みが遅れて完了しても、いまの絵を差し替えたりはしない。
          if (!this.imageIsCurrent()) return;
          this.image.classList.remove('is-error');
          this.image.hidden = false;
          this.hero.classList.remove('no-image', 'is-loading');
        },
      },
    });
    this.titleEl = h('h2', { class: 'event-title' });
    this.byline = h('p', { class: 'event-byline' });
    // ステージでは絵の下にタイトルを置く（絵に重ねない）。絵が無いイベントは
    // 代わりに種別アイコンを大きく出す。
    this.heroKind = h('div', { class: 'event-hero-kind', attrs: { 'aria-hidden': 'true' } });
    this.cpuCue = h('div', { class: 'event-cpu-cue', attrs: { hidden: 'hidden', role: 'status', 'aria-live': 'polite' } });
    // 絵の上を覆う透明なボタン。押すと全画面で見られる（PC では札を出さない）。
    this.zoomOpenBtn = h('button', {
      class: 'event-zoom-open',
      attrs: {
        type: 'button',
        'aria-label': '絵を拡大して見る',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
      },
      on: {
        click: (event) => {
          event.stopPropagation();
          this.openZoom();
        },
        pointerdown: (event) => event.stopPropagation(),
      },
    });
    this.hero = h(
      'div',
      { class: 'event-hero no-image' },
      this.image,
      this.heroKind,
      h('div', { class: 'event-hero-shade' }),
      this.cpuCue,
      this.zoomOpenBtn,
    );
    this.choicesHost = h('div', { class: 'event-choices' });
    this.choiceNext = h(
      'div',
      { class: 'event-choice-next', attrs: { role: 'status', hidden: 'hidden' } },
      h('span', { text: '▼ 下に続き' }),
    );
    this.choicesNote = h('p', { class: 'event-choices-note' });
    this.choicesSkipBtn = h('button', {
      class: 'btn btn-ghost btn-small event-skip-btn',
      text: '演出をスキップして選ぶ ▶▶',
      attrs: { type: 'button', hidden: 'hidden' },
      on: {
        click: (event) => {
          event.stopPropagation();
          this.options.onSkipFx?.();
        },
      },
    });
    this.choicesBanner = h(
      'div',
      { class: 'event-choices-banner', attrs: { hidden: 'hidden', role: 'status', 'aria-live': 'polite' } },
      this.choicesNote,
      this.choicesSkipBtn,
    );
    this.metaBody = h('div', {
      class: 'event-meta-body',
      attrs: { id: 'event-meta-body', hidden: 'hidden', role: 'region', 'aria-label': '元ネタと出典' },
    });
    this.effectSummary = h('section', { class: 'event-effect-summary', attrs: { hidden: 'hidden' } });
    this.footnote = h('p', { class: 'event-footnote' });
    this.prompt = h('p', { class: 'event-choose-prompt', text: 'どうする？' });
    this.choiceScroll = h(
      'div',
      { class: 'event-choice-scroll scroll-y' },
      this.prompt,
      this.choicesBanner,
      this.choicesHost,
    );
    this.choiceArea = h('div', { class: 'event-choice-area' }, this.choiceScroll, this.choiceNext);
    // 内側のスクロール枠が動いたら「下に続き」を出し入れする。指でなぞってスクロールした
    // ときに、押し始めの選択肢をタップとして拾わないよう押下情報も捨てる。
    this.choiceScroll.addEventListener(
      'scroll',
      () => {
        this.pressedChoiceIndex = null;
        this.pressStartedOnSheet = false;
        this.updateChoiceMore();
      },
      { passive: true },
    );
    // 選択肢と元ネタは同じ右カラムに「流れ」で積む。absolute で重ねない。
    this.rail = h('div', { class: 'event-rail' }, this.choiceArea, this.metaBody);
    this.paperFlagTitle = h('span', { class: 'event-paper-flag-title' });
    this.paperFlagDate = h('span', { class: 'event-paper-flag-date' });
    this.metaToggle = h('button', {
      class: 'event-meta-toggle',
      text: '📚 元ネタ',
      attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'event-meta-body' },
      on: {
        click: () => this.setMetaOpen(Boolean(this.metaBody.hidden)),
      },
    });

    // スマホでは「絵カード（上）」「選択肢シート（下）」の 2 枚に分ける。PC では
    // カードを display: contents にして従来どおり 1 枚のパネルとして並べる。
    this.card = h(
      'div',
      { class: 'event-card' },
      h(
        'header',
        { class: 'event-ribbon' },
        h('span', { class: 'event-ribbon-icon', text: '🎙️', attrs: { 'aria-hidden': 'true' } }),
        this.ribbonTitle,
        this.seasonBadge,
        this.kindBadge,
        this.commHost,
      ),
      h(
        'div',
        { class: 'event-panel-scroll scroll-y' },
        this.hero,
        this.titleEl,
        this.byline,
        h('div', { class: 'event-meta' }, this.metaToggle),
      ),
    );

    // 全画面の拡大表示。`.event-panel` の z-index（55）より手前に出す必要があるので、
    // 開いたときだけ body 直下へ移す（横の台詞ウィンドウは z-index 60 のため）。
    this.zoomImage = h('img', {
      class: 'event-zoom-image',
      attrs: { alt: '', draggable: 'false', decoding: 'async' },
    });
    this.zoomCloseBtn = h('button', {
      class: 'event-zoom-close',
      text: '✕',
      attrs: { type: 'button', 'aria-label': '拡大を閉じる' },
      on: {
        click: (event) => {
          event.stopPropagation();
          this.closeZoom();
        },
      },
    });
    this.zoomOverlay = h(
      'div',
      {
        class: 'event-zoom',
        attrs: { hidden: 'hidden', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'イベントの絵' },
        on: {
          click: (event) => {
            event.stopPropagation();
            if (event.target === this.zoomOverlay || event.target === this.zoomImage) this.closeZoom();
          },
          pointerdown: (event) => event.stopPropagation(),
          // ✕ にフォーカスがある状態で Esc でも閉じる（フォーカスは中に閉じ込める）。
          keydown: (event) => {
            if ((event as KeyboardEvent).key !== 'Escape') return;
            event.preventDefault();
            this.closeZoom();
          },
        },
      },
      this.zoomImage,
      this.zoomCloseBtn,
    );

    this.el = h(
      'aside',
      {
        class: 'event-panel',
        attrs: { 'aria-label': '世界ニュースイベント', hidden: 'hidden' },
        on: {
          click: (event) => this.recoverChoiceTap(event),
          // 復旧は「押し始めが選択肢シートの中」のときだけ（幕タップの誤確定を防ぐ）。
          pointerdown: (event) => {
            if (!event.isPrimary) return;
            const target = event.target instanceof Element ? event.target : null;
            this.pressStartedOnSheet = Boolean(target?.closest('.event-choice-area'));
            // 押し始めた選択肢（番号）を覚えておく。指を離すまでにレイアウトが変わって
            // ボタンが動いても、同じ選択肢として確定できる。
            const choice = target?.closest<HTMLElement>('.event-choice');
            const index = Number(choice?.dataset.choiceIndex ?? Number.NaN);
            this.pressedChoiceIndex = Number.isFinite(index) ? index : null;
          },
          pointercancel: () => {
            this.pressedChoiceIndex = null;
            this.pressStartedOnSheet = false;
          },
        },
      },
      // 舞台の背景: 古い新聞の紙面。カードの後ろに敷き、文字はすべて抽象的な棒。
      newspaperPage(this.paperFlagTitle, this.paperFlagDate),
      this.card,
      // 右カラム: 選択肢と元ネタを縦に積む。元ネタが長いときは中でスクロールする。
      this.rail,
      // 自動適用イベントの効果は、絵の縦幅を削らないようカードの外に出す
      // （横長では余白のサイドシート、縦長ではカードの下）。
      this.effectSummary,
      this.footnote,
    );

    // シートの高さ・中身が変わったら「下に続き」を出し入れする。
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.updateChoiceMore());
      observer.observe(this.choiceScroll);
      observer.observe(this.choicesHost);
    }
  }

  /** 絵を全画面で開く。声・進行には触らない（CSS の重ね表示だけ）。 */
  private openZoom(): void {
    if (!this.open) return;
    const src = this.image.currentSrc || this.image.src;
    if (!src || this.image.hidden || this.hero.classList.contains('no-image')) return;
    // パネルの z-index の外（body 直下）に出す。横画面の台詞ウィンドウ（z-index 60）より手前。
    document.body.appendChild(this.zoomOverlay);
    this.zoomImage.src = src;
    this.zoomImage.alt = this.titleEl.textContent ?? '';
    this.zoomOverlay.hidden = false;
    this.zoomOpenBtn.setAttribute('aria-expanded', 'true');
    if (typeof this.zoomCloseBtn.focus === 'function') this.zoomCloseBtn.focus();
  }

  /** 拡大を閉じる。`restoreFocus` はユーザー操作で閉じたときだけ true。 */
  private closeZoom(restoreFocus = true): void {
    if (this.zoomOverlay.hidden) return;
    this.zoomOverlay.hidden = true;
    this.zoomOpenBtn.setAttribute('aria-expanded', 'false');
    this.zoomImage.removeAttribute('src');
    if (restoreFocus && typeof this.zoomOpenBtn.focus === 'function') this.zoomOpenBtn.focus();
  }

  /**
   * 選択肢シートに下へ続きがあるときだけ「▼ 下に続き」を出す（ショップの `.shop-more` と
   * 同じ考え方）。シート自体がスクロール枠なので、案内は中に sticky で重ねる。
   */
  private updateChoiceMore(): void {
    if (!this.open || !this.el.classList.contains('is-choosing')) {
      this.choiceNext.hidden = true;
      return;
    }
    const overflow = this.choiceScroll.scrollHeight - this.choiceScroll.clientHeight > 4;
    const atEnd =
      this.choiceScroll.scrollTop + this.choiceScroll.clientHeight >= this.choiceScroll.scrollHeight - 6;
    this.choiceNext.hidden = !overflow || atEnd;
  }

  /** レイアウトが落ち着いてから 1 回だけ測る（毎 state 更新で reflow しない）。 */
  private queueChoiceMore(): void {
    if (this.choiceNextRaf) return;
    this.choiceNextRaf = requestAnimationFrame(() => {
      this.choiceNextRaf = 0;
      this.updateChoiceMore();
    });
  }

  get isOpen(): boolean {
    return this.open;
  }

  /**
   * True while the stage is presenting an unresolved event. The screen's adopted state can lag a
   * whole fx batch behind (the intro narration), so the host must ask the stage rather than
   * `GameScreen.state` whether a press is still valid.
   */
  get choiceLive(): boolean {
    return this.open && this.stageLive && this.event !== null;
  }

  show(event: GameEventDef, state: PublicState, playerName: string): void {
    this.event = event;
    this.state = state;
    this.chosen = false;
    this.open = true;
    this.stageLive = true;
    this.closeZoom(false);
    // 前のイベントの紙面を引き継がない（表示前に切り替えるので白飛びしない）。
    const paperVariant = eventPaperVariant(event);
    this.el.dataset.paper = paperVariant;
    this.paperFlagTitle.textContent = PAPER_FLAG_TITLES[paperVariant];
    this.paperFlagDate.textContent = `寓話暦 ${state.year}年 ${state.month}月 第1面`;
    this.el.hidden = false;
    this.el.classList.add('is-open');
    this.el.closest('.game-screen')?.classList.add('event-open');
    this.titleEl.textContent = displayNumerals(event.title);
    this.heroKind.textContent = KIND_ICON[event.kind];
    // さくさく（fxSpeed >= 2）ではステージの開閉を短くする。設定が読めない環境
    // （単体テストの偽 DOM など）では既定の 250ms にしておく。
    let stageMs = '250ms';
    try {
      if (effectiveUiSettings().fxSpeed >= 2) stageMs = '120ms';
    } catch {
      stageMs = '250ms';
    }
    this.el.style.setProperty('--stage-ms', stageMs);
    const monthly = event.monthly === true;
    const special = event.weight === 0;
    const season = seasonOf(state.month);
    this.kindBadge.textContent = monthly
      ? `${season.emoji} ${state.month}月の季節イベント`
      : special
        ? '特報'
        : `${KIND_ICON[event.kind]} ${KIND_JA[event.kind]}`;
    this.kindBadge.dataset.kind = event.kind;
    this.seasonBadge.hidden = !monthly;
    this.seasonBadge.textContent = monthly ? `${season.emoji} ${season.label}` : '';
    this.ribbonTitle.textContent = monthly
      ? '月替わりイベント！'
      : special
        ? '取り立て屋の号外'
        : '世界ニュースイベント！';
    this.el.dataset.season = season.key;
    this.byline.textContent = monthly
      ? `${state.month}月の季節イベント ・ 全員に影響`
      : special
        ? `${playerName} に届いた 特報`
        : `${playerName} が引いた ${KIND_JA[event.kind]}`;
    this.setMetaOpen(false);
    this.renderImage(event);
    this.renderMeta(event);
    this.renderEffectSummary(event);
    this.renderFootnote(event);
    this.setState(state, false);
  }

  hide(): void {
    const wasOpen = this.open;
    this.open = false;
    this.stageLive = false;
    this.chosen = false;
    this.cpuActorName = null;
    this.waiting = false;
    this.cpuCue.hidden = true;
    this.choiceNext.hidden = true;
    this.closeZoom(false);
    this.setMetaOpen(false);
    for (const button of this.choicesHost.querySelectorAll<HTMLElement>('.event-choice')) {
      button.classList.remove('is-picked');
    }
    this.el.classList.remove('is-open');
    this.el.hidden = true;
    this.el.closest('.game-screen')?.classList.remove('event-open');
    // ステージ中に遅らせたカットイン（寄り道の依頼など）をここで流す。
    if (wasOpen) this.options.onHide?.();
  }

  /** 元ネタ（出典・創作注記）の開閉。カードの高さに影響しない別レイヤで出す。 */
  private setMetaOpen(open: boolean): void {
    const changed = this.metaBody.hidden === open;
    this.metaBody.hidden = !open;
    this.el.classList.toggle('is-meta-open', open);
    this.metaToggle.setAttribute('aria-expanded', String(open));
    this.metaToggle.textContent = open ? '📚 元ネタをとじる' : '📚 元ネタ';
    if (changed) this.options.onMetaHoldChange?.(open);
  }

  setState(state: PublicState, canAct: boolean, meta?: EventPanelStateMeta): void {
    this.state = state;
    this.canAct = canAct;
    if (meta) {
      if (meta.fxPlaying !== undefined) this.fxPlaying = meta.fxPlaying;
      if (meta.isMine !== undefined) this.isMine = meta.isMine;
      if (meta.earlyChoice !== undefined) this.earlyChoice = meta.earlyChoice;
    }
    this.refreshChoices();
  }

  /**
   * True while the stage is open but the message window has nothing to show (between beats).
   * The cue then keeps a breathing indicator on the art so the stage never looks frozen.
   */
  setWaiting(waiting: boolean): void {
    if (this.waiting === waiting) return;
    this.waiting = waiting;
    this.refreshCue();
  }

  private refreshCue(): void {
    const cpu = this.cpuActorName;
    const show = this.open && (cpu !== null || this.waiting);
    this.cpuCue.hidden = !show;
    if (!show) return;
    this.cpuCue.textContent = cpu !== null ? `🤖 ${cpu} が考えています…` : '進行中…';
  }

  /** Sets the CPU whose event is on screen (`null` for a human's). Drives the thinking cue. */
  setCpuActor(name: string | null): void {
    this.cpuActorName = name;
    this.refreshChoices();
  }

  /** Marks the choice a CPU picked (called when its reply line arrives, ~1 s before the result). */
  highlightChoice(index: number): void {
    for (const button of this.choicesHost.querySelectorAll<HTMLElement>('.event-choice')) {
      button.classList.toggle('is-picked', Number(button.dataset.choiceIndex) === index);
    }
  }

  /** Toggle disabled state without rebuilding while a choice is being sent. */
  markChosen(): void {
    this.chosen = true;
    this.refreshChoices();
  }

  resetChosen(): void {
    this.chosen = false;
    this.refreshChoices();
  }

  private refreshChoices(): void {
    const event = this.event;
    const state = this.state;
    if (!event || !state) return;
    // CPU の手番: 誰が考えているかをステージ上に出す（絵だけの静止画にしない）。
    // `state.current` は自動適用イベントでは既に次の手番へ進んでいるので、開いた本人
    // （`setCpuActor`）で判定する。
    this.refreshCue();
    const choices = event.choices ?? [];
    if (choices.length === 0) {
      // The effect summary card + footnote already explain auto-application; a third
      // line here only padded the panel.
      this.choiceArea.classList.remove('is-fx-waiting');
      this.choiceArea.classList.remove('is-waiting');
      this.el.classList.remove('is-choosing', 'is-intro');
      this.choicesHost.replaceChildren();
      this.choiceKey = '';
      this.choicesBanner.hidden = true;
      this.choicesNote.hidden = true;
      this.choicesNote.textContent = '';
      this.choicesSkipBtn.hidden = true;
      this.queueChoiceMore();
      return;
    }
    // Liveness comes from the stage (`show` → `hide`), never from the adopted screen state:
    // during the intro that state is still the phase before the event.
    const phaseActive = this.stageLive;
    const waitingFx = this.fxPlaying && !this.chosen;
    const enabled = phaseActive && this.canAct && !this.chosen && (!waitingFx || this.earlyChoice);
    const actor = state.players[state.current];
    const cpu = actor?.isCpu === true;
    this.choiceArea.classList.toggle('is-waiting', !enabled);
    // Solo/local early pick keeps the choices bright while the intro plays.
    this.choiceArea.classList.toggle('is-fx-waiting', (waitingFx && !this.earlyChoice) || !phaseActive);
    // Phase A/B。ソロ/ローカル（earlyChoice）は導入の台詞中から選択肢を出す。
    // 台詞が終わった瞬間に指の下でシートが現れると、そのタップが失われるため
    // （報告 102 差し戻し 1）、押せる状態＝`enabled` と同じ条件で表示する。
    const choosing = phaseActive && this.isMine && this.canAct && !this.chosen && (!waitingFx || this.earlyChoice);
    this.el.classList.toggle('is-choosing', choosing);
    // 導入中（台詞が流れている間）はシートを圧縮して絵の高さを守る。
    this.el.classList.toggle('is-intro', waitingFx);
    // ボタンを作り直すのは「別のイベントになったとき」だけ。enabled の反転で
    // replaceChildren すると、押し始めた指の下のボタンが差し替わって click が消える
    // （オンラインで演出が終わる瞬間に特に起きやすい）。
    this.choicesEnabled = enabled;
    // 取り立て屋の号外は、開いた時点の eventFlags から実額・失う枚数を出す。
    const richDetails = piperSpecialChoiceDetails(GAME_DATA, event.id, state);
    const choiceKey = `${choices.length}|${event.id}|${richDetails?.join('\u0001') ?? ''}`;
    if (choiceKey !== this.choiceKey) {
      this.choiceKey = choiceKey;
      this.choicesHost.replaceChildren();
      for (let index = 0; index < choices.length; index++) {
        this.choicesHost.append(this.choiceButton(choices[index], index, richDetails?.[index]));
      }
    }
    for (const button of this.choicesHost.querySelectorAll<HTMLButtonElement>('.event-choice')) {
      button.disabled = !enabled;
    }
    if (waitingFx && this.earlyChoice && this.canAct) {
      this.choicesBanner.hidden = false;
      this.choicesNote.hidden = false;
      this.choicesNote.textContent = '台詞の途中でも選べます（選ぶと残りを飛ばす）';
      // ローカル/ソロの「台詞を早送り」: 残りの導入を読み飛ばして選択肢の前へ。
      this.choicesSkipBtn.hidden = !this.options.onSkipFx;
      this.choicesSkipBtn.textContent = '⏩ 台詞を早送り';
    } else if (waitingFx && (this.isMine || !phaseActive)) {
      this.choicesBanner.hidden = false;
      this.choicesNote.hidden = false;
      this.choicesNote.textContent = '演出のあとで選べます';
      this.choicesSkipBtn.hidden = !this.options.onSkipFx;
      this.choicesSkipBtn.textContent = '演出をスキップして選ぶ ▶▶';
    } else if (!phaseActive) {
      this.choicesBanner.hidden = false;
      this.choicesNote.hidden = false;
      this.choicesNote.textContent = '演出のあとで選べます';
      this.choicesSkipBtn.hidden = true;
    } else if (this.chosen) {
      this.choicesBanner.hidden = false;
      this.choicesNote.hidden = false;
      this.choicesNote.textContent = '選択を送信しました…';
      this.choicesSkipBtn.hidden = true;
    } else if (!this.canAct) {
      this.choicesBanner.hidden = false;
      this.choicesNote.hidden = false;
      this.choicesNote.textContent = `${cpu ? '🤖' : '⏳'} ${actor?.name ?? '手番のプレイヤー'} が選択中…`;
      this.choicesSkipBtn.hidden = true;
    } else {
      // Ready to pick: hide the waiting banner so choices stand out cleanly.
      this.choicesBanner.hidden = true;
      this.choicesNote.hidden = true;
      this.choicesNote.textContent = '';
      this.choicesSkipBtn.hidden = true;
    }
    this.queueChoiceMore();
  }

  /**
   * 1 択ぶんの行。効果テキストは途中で切らず、`choiceDetailParts` の全行
   * （効果・リスク）と都市チップをそのまま出す。行は伸び、右カラムがスクロールする。
   */
  private choiceButton(choice: EventChoice, index: number, detailOverride?: string): HTMLElement {
    const detail = detailOverride ?? choice.detail;
    const button = h(
      'button',
      {
        class: 'event-choice',
        attrs: {
          type: 'button',
          disabled: true,
          'data-choice-index': String(index),
          'aria-label': `${index + 1}: ${choice.label} ${detail}`,
          style: `--i:${index}`,
        },
        on: {
          click: () => this.pickChoice(index),
        },
      },
      h('span', { class: 'event-choice-num', text: String(index + 1) }),
      h(
        'span',
        { class: 'event-choice-main' },
        h('span', { class: 'event-choice-label', text: displayNumerals(choice.label) }),
        h('span', { class: 'event-choice-detail' }, ...choiceDetailParts(detail)),
        ...this.cityTargetChips(choice.effects),
      ),
    );
    return h('div', { class: 'event-choice-item' }, button);
  }

  /** 選択肢を確定する（クリックとタップ復旧の両方から呼ぶ）。 */
  private pickChoice(index: number): void {
    if (this.chosen || !this.choicesEnabled) return;
    // Lock first so a second click in the same gesture cannot slip through, then unlock again if
    // the host did not take it. Staying locked on a refused press used to make the stage
    // permanently unpressable (the event never finished; 報告 172).
    this.chosen = true;
    this.refreshChoices();
    if (this.options.onChoose(index) !== false) return;
    this.chosen = false;
    this.refreshChoices();
  }

  /**
   * タップ取りこぼしの復旧。押し始めは選択肢シートの中だったのに、指を離すまでの
   * 間にレイアウトが変わって click がパネルへ落ちた場合に、その位置の選択肢として扱う。
   * 押し始めがシートの外（幕）なら何もしない（演出スキップの誤確定を防ぐ）。
   */
  private recoverChoiceTap(event: MouseEvent): void {
    // この click で押下情報は使い切る（次のジェスチャへ持ち越さない）。
    const pressedIndex = this.pressedChoiceIndex;
    const startedOnSheet = this.pressStartedOnSheet;
    this.pressedChoiceIndex = null;
    this.pressStartedOnSheet = false;
    if (!this.el.classList.contains('is-choosing') || this.chosen || !this.choicesEnabled) return;
    // 幕（シートの外）で押し始めたタップは「演出を飛ばす」意図なので確定しない。
    if (!startedOnSheet) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.event-choice, .event-choice-more')) return;
    // 押し始めた選択肢が分かっているなら、離した位置がずれていてもその選択肢を選ぶ。
    if (pressedIndex !== null) {
      this.pickChoice(pressedIndex);
      return;
    }
    if (event.clientX === 0 && event.clientY === 0) return;
    const hit = document
      .elementsFromPoint(event.clientX, event.clientY)
      .find((el) => el.classList.contains('event-choice'));
    if (!(hit instanceof HTMLButtonElement) || hit.disabled) return;
    const index = Number(hit.dataset.choiceIndex ?? Number.NaN);
    if (!Number.isFinite(index)) return;
    this.pickChoice(index);
  }

  /**
   * 「どの街の話か」をルビ付きで示すチップ。対象がランダムなときは出さない
   * （イベント詳細文には「ランダムな都市」と書いてある）。
   */
  private cityTargetChips(effects: Effect[] | undefined): HTMLElement[] {
    const state = this.state;
    if (!state) return [];
    const ids: string[] = [];
    const collect = (list: Effect[]): void => {
      for (const effect of list) {
        if (effect.op === 'city_mod') {
          const cityId = peekCityTarget(GAME_DATA, state, effect.city, state.current);
          if (cityId && !ids.includes(cityId)) ids.push(cityId);
        } else if (effect.op === 'gamble') {
          collect(effect.win);
          collect(effect.lose);
        }
      }
    };
    collect(effects ?? []);
    const chips: HTMLElement[] = [];
    for (const cityId of ids) {
      const city = citiesById.get(cityId);
      if (!city) continue;
      chips.push(
        h(
          'span',
          { class: 'event-city-chip' },
          h('span', { class: 'event-city-chip-icon', text: '📍', attrs: { 'aria-hidden': 'true' } }),
          rubyName(city.nameJa, city.nameKana),
        ),
      );
    }
    return chips;
  }

  /**
   * True when the element's current URL belongs to the event that is on screen now. A retry adds
   * `?retry=N`, and a late event's load/error must never touch the current picture.
   */
  private imageIsCurrent(): boolean {
    // The shared silhouette (imageFallback's last resort) is the current picture too.
    if (this.image.dataset.imgFallback === '1') return true;
    const want = this.image.dataset.imgWant;
    if (!want) return true;
    const same = (a: string, b: string): boolean => {
      try {
        return new URL(a, location.href).pathname === new URL(b, location.href).pathname;
      } catch {
        return a === b;
      }
    };
    return same(want, this.image.currentSrc || this.image.src);
  }

  private renderImage(event: GameEventDef): void {
    const path = event.image;
    const stem = path ? path.split('/').pop()?.replace(/\.[a-z]+$/i, '') : event.id;
    if (!path || !stem || !EVENT_IMAGE_IDS.has(stem)) {
      this.image.hidden = true;
      this.image.removeAttribute('src');
      delete this.image.dataset.imgWant;
      delete this.image.dataset.imgPending;
      this.hero.classList.add('no-image');
      this.hero.classList.remove('is-loading');
      return;
    }
    // 前のイベントで失敗した印が残っていると imageFallback の再試行が効かなくなる。
    delete this.image.dataset.imgRetry;
    delete this.image.dataset.imgFallback;
    this.image.classList.remove('is-error');
    this.image.hidden = false;
    this.hero.classList.remove('no-image');
    const url = assetUrl(path);
    // Which URL this element is waiting for. imageFallback compares it before retrying, so an
    // aborted load from the previous event can never be counted against this one.
    this.image.dataset.imgWant = url;
    // 「暗い空箱」を出さない: 読み込み中は種別アイコンのプレースホルダとシマーを出す。
    this.hero.classList.add('is-loading');
    this.image.dataset.imgPending = '';
    this.image.src = url;
    this.kindBadge.dataset.kind = event.kind;
  }

  /**
   * Choice events advertise the 1–3 keys; auto-applied events only advance when the player
   * taps to skip, so the selection hint must not appear there.
   */
  private renderFootnote(event: GameEventDef): void {
    this.footnote.textContent = eventFootnoteText(event);
  }

  /** Effect summary card for auto-applied (choice-less) events. */
  private renderEffectSummary(event: GameEventDef): void {
    const hasChoices = (event.choices?.length ?? 0) > 0;
    const effects = event.effects ?? [];
    this.el.classList.toggle('is-compact', !hasChoices);
    // An empty choice strip (border + padding, no buttons) read as a dead band at the
    // bottom of auto-applied events.
    this.choiceArea.hidden = !hasChoices;
    if (hasChoices || effects.length === 0) {
      this.effectSummary.hidden = true;
      this.effectSummary.replaceChildren();
      return;
    }
    this.effectSummary.hidden = false;
    const chips = this.cityTargetChips(effects);
    this.effectSummary.replaceChildren(
      h('h4', { class: 'event-effect-title', text: '自動で適用される効果' }),
      h('ul', { class: 'event-effect-list' }, ...effects.map((effect) => h('li', { text: displayNumerals(describeEffect(effect)) }))),
      ...chips,
    );
  }

  private renderMeta(event: GameEventDef): void {
    this.metaBody.replaceChildren(
      h(
        'div',
        { class: 'event-meta-head' },
        h('span', { class: 'event-meta-kicker', text: '📚 元ネタ・出典' }),
        h('button', {
          class: 'event-meta-close',
          text: 'とじる ✕',
          attrs: { type: 'button', 'aria-label': '元ネタをとじる' },
          on: { click: () => this.setMetaOpen(false) },
        }),
      ),
      ...eventMetaBlocks(event),
    );
  }
}

function choiceDetailParts(detail: string): HTMLElement[] {
  return splitChoiceDetail(detail).map((part) => {
    const cls =
      part.kind === 'risk-title'
        ? 'event-choice-risk event-choice-risk-title'
        : part.kind === 'risk-loss'
          ? 'event-choice-risk event-choice-risk-loss'
          : part.kind === 'risk'
            ? 'event-choice-risk'
            : 'event-choice-effect';
    return h('span', { class: cls, text: displayNumerals(part.text) });
  });
}

function seasonOf(month: number): { key: string; label: string; emoji: string } {
  if (month >= 4 && month <= 5) return { key: 'spring', label: '春', emoji: '🌸' };
  if (month >= 6 && month <= 8) return { key: 'summer', label: '夏', emoji: '🌻' };
  if (month >= 9 && month <= 11) return { key: 'autumn', label: '秋', emoji: '🍁' };
  return { key: 'winter', label: '冬', emoji: '⛄' };
}

/**
 * ステージの背景に敷く「古い新聞の一面」。
 * 文字はすべて抽象的な棒（実在の文章は無い）。紙面の本体は eventArt.css の
 * event-newsprint.svg（タイル）で、ここでは見出し帯と紙面の枠だけを組む。
 * イベントを開くたびではなくパネル生成時に一度だけ作る（開閉のコストを増やさない）。
 */
function newspaperPage(flagTitle: HTMLElement, flagDate: HTMLElement): HTMLElement {
  return h(
    'div',
    { class: 'event-stage-paper', attrs: { 'aria-hidden': 'true' } },
    h(
      'div',
      { class: 'event-paper-sheet' },
      h(
        'div',
        { class: 'event-paper-masthead' },
        h('span', { class: 'event-paper-masthead-rule' }),
        h('span', { class: 'event-paper-masthead-date' }),
      ),
      h('div', { class: 'event-paper-columns' }),
      h('div', { class: 'event-paper-footer' }, h('span', {}), h('span', {})),
    ),
    // 飾りは紙面の上・ビネットの上に重ねる（色と枠が暗く沈まないように）。
    h('div', { class: 'event-paper-motif' }),
    // 題字は実際の文字。号外は赤帯の中、それ以外は紙面の上に出す。
    h('div', { class: 'event-paper-flag' }, flagTitle, flagDate),
  );
}

/** 題字の見出し（variant ごと）。 */
const PAPER_FLAG_TITLES: Record<EventPaperVariant, string> = {
  default: '寓話経済新聞',
  market: '寓話経済新聞　市場面',
  extra: '寓話経済新聞　号外',
  festive: '寓話経済新聞　祝祭面',
  fable: '寓話物語新聞',
  season: '寓話経済新聞　季節面',
};
