import type { PublicState } from '../../core/engine';
import type {YearReport} from '../../core/types';
import type { FxRoomBudget, FxTempoLevel } from '../../core/fxPacing';
import { avatar, h, uiIcon, type ModalHandle, type ModalHost } from '../dom';
import { Audio } from '../../audio/audio';
import { displayNumerals } from '../displayNumerals';
import { NARRATION } from '../../audio/narration';
import { confettiBurst } from '../motion';
import { revealYearEnd, type YearEndRevealHandle } from '../fx/fxYearEnd';
import { characterSprite, charsById, displayPlayerName, formatDelta, formatOku, playerColor } from '../format';
import { resolvePlayerChartColors } from '../playerChartColors';
import { plannedFinalYear, yearsLabel } from '../../core/years';
import { headlineSpeechOf } from '../../core/headlineSpeech';
import { createAssetHistoryPanel, type AssetHistoryLog, type AssetHistoryPanelHandle } from './assetHistory';
import {
  buildYearEndInterviews,
  featuredInterviewCount,
  InterviewVoiceRun,
  type InterviewEntry,
} from '../../core/yearEndInterview';
import { effectiveFxSpeed, effectiveTempoLevel } from '../settings';

export interface YearEndOptions {
  modal: ModalHost;
  state: PublicState;
  canAct: boolean;
  actorName: string;
  onAck: () => void;
  /** この端末の記録（年表つきの全画面を開くため）。 */
  log?: AssetHistoryLog | null;
  localSeats?: readonly number[];
  /**
   * 年末取材を自動で朗読するか。復元・再接続の決算では false（字幕のみ）。
   * 省略時は true。
   */
  interviewVoice?: boolean;
  /** 端末のテンポ。じっくりは強い候補が別席にいるときだけ2人まで朗読する。 */
  interviewTempo?: FxTempoLevel | FxRoomBudget;
}

export interface YearEndHandle {
  readonly root: HTMLElement;
  update(state: PublicState, canAct: boolean): void;
  close(): void;
}

export function openYearEndDialog(options: YearEndOptions): YearEndHandle {
  let state = options.state;
  let canAct = options.canAct;
  let acked = false;
  let revealedOnce = false;
  let reveal: YearEndRevealHandle | null = null;
  const body = h('div', { class: 'yearend' });
  let modalHandle: ModalHandle | null = null;
  let chartPanel: AssetHistoryPanelHandle | null = null;
  let showAllInterviews = false;
  let interviewVoice: InterviewVoiceRun | null = null;

  const reportOf = (): YearReport | null => (state.phase.t === 'year_end' ? state.phase.report : null);

  const playInterview = (entry: InterviewEntry, withQuestion: boolean): void => {
    if (withQuestion) void Audio.playVoice('narrator', entry.question);
    void Audio.playVoice(entry.answerVoiceKey, entry.answer);
  };

  const interviewBlock = (entry: InterviewEntry, second: boolean): HTMLElement => {
    const player = state.players[entry.playerId];
    const character = charsById.get(entry.characterId);
    const color = player ? playerColor(player) : '#8a7b5e';
    return h(
      'article',
      { class: `yearend-interview-item${second ? ' is-second' : ''}` },
      h(
        'p',
        { class: 'yearend-interview-question' },
        h('span', { class: 'yearend-interview-press', text: '記者' }),
        h('span', { text: entry.question }),
      ),
      h(
        'div',
        { class: 'yearend-interview-answer' },
        avatar(characterSprite(character), color, 34),
        h(
          'div',
          { class: 'yearend-interview-copy' },
          h(
            'div',
            { class: 'yearend-interview-who' },
            h('strong', { text: player ? displayPlayerName(player) : 'プレイヤー' }),
            character ? h('span', { class: 'yearend-interview-char', text: character.nameJa }) : null,
          ),
          h('p', { class: 'yearend-interview-text', text: entry.answer }),
        ),
        h(
          'button',
          {
            class: 'btn btn-ghost yearend-interview-play',
            attrs: { type: 'button', 'aria-label': `${character?.nameJa ?? 'この席'}の取材を聞く` },
            on: { click: () => playInterview(entry, true) },
          },
          '再生',
        ),
      ),
    );
  };

  const render = (): void => {
    const report = reportOf();
    if (!report) return;
    const rows = [...report.assets].sort((a, b) => b.total - a.total);
    const incomeById = new Map(report.income.map((entry) => [entry.playerId, entry.amount]));
    const finalYearValue = plannedFinalYear(state);
    const finalYear = finalYearValue !== null && report.year >= finalYearValue;
    const interviewEntries = buildYearEndInterviews(state, report);
    const interviewTempo = options.interviewTempo ?? effectiveTempoLevel();
    const autoVoiceCount =
      options.interviewVoice === false || effectiveFxSpeed() >= 4
        ? 0
        : featuredInterviewCount(interviewEntries, interviewTempo);

    const maxAssets = Math.max(1, ...report.assets.map((asset) => asset.total));
    const chartColors = resolvePlayerChartColors(state.players);
    const raceHost = h('div', { class: 'yearend-bars' });
    // F12: the reveal animates the same nodes afterwards (bottom rank → 1位, 0.12 s apart).
    const revealNodes = new Map<number, { fill: HTMLElement; value: HTMLElement; row: HTMLElement }>();
    rows.forEach((asset, index) => {
      const player = state.players[asset.playerId];
      if (!player) return;
      const barColor = chartColors[asset.playerId] ?? playerColor(player);
      const character = charsById.get(player.characterId);
      const fill = h('span');
      const valueEl = h('strong', { class: 'yearend-bar-value', text: '' });
      const width = Math.max(2, Math.round((asset.total / maxAssets) * 100));
      // The track fill keeps its final width; F12 scales it from 0 (composited, no layout).
      fill.style.width = `${width}%`;
      fill.style.transformOrigin = '0 50%';
      const row = h(
        'div',
        {
          class: `yearend-bar-row ${index === 0 ? 'is-top' : ''}`.trim(),
          attrs: { style: `--bar-color:${barColor}`, 'data-fx-d': 'yearend-row' },
        },
        h('span', { class: 'yearend-bar-rank', text: String(index + 1), attrs: { 'aria-label': `${index + 1}位` } }),
        h('span', { class: 'yearend-bar-avatar' }, avatar(characterSprite(character), barColor, 30)),
        h('span', { class: 'yearend-bar-name', text: displayPlayerName(player) }),
        h('span', { class: 'yearend-bar-track' }, fill),
        h(
          'span',
          { class: 'yearend-bar-values' },
          valueEl,
          h('span', { class: 'yearend-bar-meta', text: `収益 ${formatDelta(incomeById.get(asset.playerId) ?? 0)}` }),
        ),
      );
      revealNodes.set(asset.playerId, { fill, value: valueEl, row });
      raceHost.append(row);
    });

    const confettiHost = h('div', { class: 'yearend-confetti', attrs: { 'aria-hidden': 'true' } });

    chartPanel?.destroy();
    chartPanel = createAssetHistoryPanel({
      state,
      log: options.log ?? null,
      localSeats: options.localSeats ?? [],
      finalAssets: report.assets.map((entry) => entry.total),
      compact: true,
      modal: options.modal,
      className: 'yearend-chart-card',
    });

    const ackButton = h(
      'button',
      {
        class: 'btn btn-gold yearend-ack',
        attrs: { type: 'button', disabled: !canAct || acked },
        on: {
          click: (event) => {
            if (!canAct || acked) return;
            acked = true;
            const btn = event.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            btn.textContent = '確認しています…';
            options.onAck();
          },
        },
      },
      uiIcon(finalYear ? 'trophy' : 'chart', finalYear ? '🏆' : '▶', 'btn-icon'),
      finalYear ? '最終結果を見る' : '次の年へ',
    );

    const scroll = h(
      'div',
      { class: 'yearend-scroll scroll-y' },
      h(
        'header',
        { class: 'yearend-head' },
        h('div', { class: 'yearend-year', text: `第 ${report.year} 年` }),
        h('div', { class: 'yearend-year-label', text: '決 算' }),
        h('span', { class: 'badge badge-gold', text: finalYear ? '最終決算' : `全 ${yearsLabel(state.config.years)}` }),
      ),
      h('p', { class: 'yearend-headline', text: displayNumerals(report.headline) }),
      h(
        'section',
        { class: 'yearend-race-card' },
        h('div', { class: 'yearend-race-head' }, h('h3', { text: '資産レース' }), h('span', { class: 'badge badge-gold', text: '1位に王冠' })),
        raceHost,
        confettiHost,
      ),
      h(
        'section',
        { class: 'yearend-interview-card', attrs: { 'data-interview-year': String(report.year) } },
        h(
          'header',
          { class: 'yearend-interview-head' },
          h(
            'div',
            { class: 'yearend-interview-title' },
            h('span', { class: 'yearend-interview-masthead', text: '寓話経済新聞' }),
            h('h3', { text: '決算取材' }),
          ),
          h('span', { class: 'badge badge-gold', text: `第 ${report.year} 年` }),
        ),
        ...interviewEntries
          .slice(0, Math.max(1, autoVoiceCount))
          .map((entry, index) => interviewBlock(entry, index > 0)),
        (() => {
          const rest = interviewEntries.slice(Math.max(1, autoVoiceCount));
          if (rest.length === 0) return null;
          const list = h(
            'div',
            { class: 'yearend-interview-list', attrs: { hidden: !showAllInterviews } },
            ...rest.map((entry) => interviewBlock(entry, false)),
          );
          const allButton = h(
            'button',
            {
              class: 'btn btn-ghost yearend-interview-all',
              attrs: { type: 'button', 'aria-expanded': String(showAllInterviews) },
              on: {
                click: () => {
                  showAllInterviews = !showAllInterviews;
                  list.hidden = !showAllInterviews;
                  allButton.setAttribute('aria-expanded', String(showAllInterviews));
                  allButton.textContent = showAllInterviews ? '取材一覧を閉じる' : 'ほかの取材を見る';
                },
              },
            },
            showAllInterviews ? '取材一覧を閉じる' : 'ほかの取材を見る',
          );
          return h('div', { class: 'yearend-interview-actions' }, allButton, list);
        })(),
        interviewEntries.length === 0
          ? h('p', { class: 'yearend-note muted', text: '今年の取材はありません。' })
          : null,
      ),
      chartPanel.el,
      h('p', {
        class: 'yearend-note muted',
        text: '物件収益と独占ボーナスを精算し、全員の総資産が確定しました。',
      }),
    );
    body.replaceChildren(
      scroll,
      h(
        'div',
        { class: 'yearend-footer' },
        canAct
          ? ackButton
          : h('span', { class: 'muted', text: `${options.actorName} の確認を待っています…` }),
        h(
          'span',
          { class: 'yearend-footer-note muted' },
          finalYear ? '次は最終結果です。' : `次の年（第 ${report.year + 1} 年）へ進みます。`,
        ),
      ),
    );

    // F12: bars from last place to 1位, 0.12 s apart. Re-renders from a peer's ack settle
    // instantly (`revealedOnce`), and the ack button stays live from the first frame.
    reveal?.finish();
    reveal = revealYearEnd({
      report,
      instant: revealedOnce,
      speed: 1,
      previousTotals: state.assetHistory.length > 1 ? state.assetHistory[state.assetHistory.length - 2] : null,
      fillOf: (playerId) => revealNodes.get(playerId)?.fill ?? null,
      valueOf: (playerId) => revealNodes.get(playerId)?.value ?? null,
      rowOf: (playerId) => revealNodes.get(playerId)?.row ?? null,
      sfx: (name) => Audio.sfx(name),
      format: formatOku,
      onDone: () => {
        revealedOnce = true;
        confettiBurst(confettiHost, 22);
      },
    });
  };

  render();
  modalHandle = options.modal.open(body, {
    title: '年度決算',
    subtitle: '収益・総資産ランキングと資産推移',
    className: 'yearend-modal modal-wide',
    // The actor must acknowledge before the game continues; do not let a stray Esc skip it.
    dismissible: false,
  });

  // 年度決算の声（報告書 155）: 「決算の時間です！」→ 号外の見出し。どちらも事前生成済みの
  // narrator 音声。見出しの声は名前を落とした固定文（画面は名前入りのまま）。
  void Audio.playVoice('narrator', NARRATION.yearEnd);
  const headline = reportOf()?.headline;
  const headlineSpeech = headline ? headlineSpeechOf(headline) : null;
  if (headlineSpeech) void Audio.playVoice('narrator', headlineSpeech);

  // 年末取材の朗読（企画 §6）。見出しの声の後ろに並ぶだけで、「次の年へ」は待たない。
  // 標準は先頭1人、じっくりは強い候補が別席にいる年だけ2人目。2人目の質問は紙面のみ。
  const report = reportOf();
  if (report) {
    const entries = buildYearEndInterviews(state, report);
    const tempo = options.interviewTempo ?? effectiveTempoLevel();
    const count =
      options.interviewVoice === false || effectiveFxSpeed() >= 4
        ? 0
        : featuredInterviewCount(entries, tempo);
    interviewVoice = new InterviewVoiceRun(
      (cue) => {
        void Audio.playVoice(cue.voiceKey, cue.text);
      },
      () => Audio.stopVoice('skip'),
    );
    interviewVoice.start(entries, count);
  }

  return {
    get root() {
      return modalHandle?.root ?? document.createElement('div');
    },
    update(nextState: PublicState, nextCanAct: boolean) {
      state = nextState;
      canAct = nextCanAct;
      if (state.phase.t === 'year_end') render();
      else modalHandle?.close();
    },
    close() {
      reveal?.finish();
      reveal = null;
      chartPanel?.destroy();
      chartPanel = null;
      modalHandle?.close();
      // 決算の声はこの画面のもの。閉じたら未再生分も破棄し、次の年の取材へ持ち越さない。
      const voice = interviewVoice;
      interviewVoice = null;
      if (voice) voice.dispose();
      else Audio.stopVoice('skip');
    },
  };
}