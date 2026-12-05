import { Audio } from '../../audio/audio';
import { NARRATION } from '../../audio/narration';
import {  annualIncome, netWorth, type PublicState } from '../../core/engine';
import type {} from '../../core/types';
import { plannedFinalYear, yearsLabel } from '../../core/years';
import { GAME_DATA } from '../../data/index';
import { avatar, h, uiIcon, type ModalHost } from '../dom';
import {
  characterSprite,
  charsById,
  displayPlayerName,
  formatCompletedTurns,
  formatOku,
  playerColor,
} from '../format';
import {
  createAssetHistoryPanel,
  type AssetHistoryLog,
  type AssetHistoryPanelHandle,
} from '../components/assetHistory';
import type { BestComparison, ResultAddendum } from '../../editorial/types';

export interface ResultScreenOptions {
  state: PublicState;
  mode: 'local' | 'online';
  /** 編集部の「今号の追記」。保存が確定した内容だけが後から届く。 */
  editorial?: Promise<ResultAddendum | null>;
  /** 新着が多くて畳んだときの「編集部で見る」。 */
  onEditorial?: () => void;
  onTitle: () => void;
  onRematch: () => void;
  /** 特別号の再挑戦など、結果画面の再戦ボタンの文言。 */
  rematchLabel?: string;
  /** この端末の記録（資産推移の年表）。 */
  log?: AssetHistoryLog | null;
  localSeats?: readonly number[];
  /** 「全画面で開く」の入れ物。 */
  modal?: ModalHost;
}

export class ResultScreen {
  readonly el: HTMLElement;
  private readonly historyPanel: AssetHistoryPanelHandle;
  private destroyed = false;

  constructor(options: ResultScreenOptions) {
    const { state } = options;
    const ranking =
      state.phase.t === 'game_over'
        ? [...state.phase.ranking]
        : state.players
            .slice()
            .sort((a, b) => netWorth(GAME_DATA, state, b.id) - netWorth(GAME_DATA, state, a.id))
            .map((player) => player.id);
    const winner = state.players[ranking[0]];
    const winnerCharacter = winner ? charsById.get(winner.characterId) : undefined;
    const winnerDisplayName = winner ? displayPlayerName(winner) : '—';
    const winnerNet = winner ? netWorth(GAME_DATA, state, winner.id) : 0;
    const finalYear = plannedFinalYear(state);
    const lengthLabel =
      state.config.years > 0
        ? yearsLabel(state.config.years)
        : finalYear !== null
          ? `無制限（第 ${state.year} 年で終了）`
          : '無制限';

    const podium = h('div', { class: 'result-podium' });
    ranking.forEach((playerId, index) => {
      const player = state.players[playerId];
      if (!player) return;
      const character = charsById.get(player.characterId);
      const displayName = displayPlayerName(player);
      const net = netWorth(GAME_DATA, state, playerId);
      const income = annualIncome(GAME_DATA, state, playerId);
      podium.append(
        h(
          'div',
          { class: `result-row result-rank-${index + 1}` },
          h('span', { class: `result-rank-badge rank-${index + 1}` }, h('span', { text: `${index + 1}` })),
          avatar(characterSprite(character), character?.color ?? playerColor(player), index === 0 ? 62 : 48),
          h(
            'div',
            { class: 'result-row-main' },
            h(
              'div',
              { class: 'result-row-name' },
              index === 0 ? h('span', { class: 'result-crown', text: '👑', attrs: { 'aria-hidden': 'true' } }) : null,
              h('strong', { text: displayName }),
              h('span', {
                class: 'muted',
                text: player.isCpu
                  ? `CPU ・ ${character?.originRegion ?? ''}`
                  : character
                    ? character.nameJa === character.origin
                      ? character.originRegion
                      : character.nameJa
                    : '',
              }),
            ),
            h(
              'div',
              { class: 'result-row-stats' },
              h(
                'span',
                { class: 'result-stat-pair' },
                h('span', { class: 'muted', text: '総資産 ' }),
                h('strong', { class: index === 0 ? 'gold' : '', text: formatOku(net) }),
              ),
              h(
                'span',
                { class: 'result-stat-pair' },
                h('span', { class: 'muted', text: ' ・ 年間収益 ' }),
                h('strong', { text: formatOku(income) }),
              ),
            ),
          ),
        ),
      );
    });

    const finalAssets = state.players.map((player) => netWorth(GAME_DATA, state, player.id));
    this.historyPanel = createAssetHistoryPanel({
      state,
      log: options.log ?? null,
      localSeats: options.localSeats ?? [],
      finalAssets,
      initialMode: 'breakdown',
      modal: options.modal,
      className: 'result-chart-card',
      canvasClass: 'result-chart',
    });
    const chart = this.historyPanel.el;

    const titleButton = h(
      'button',
      {
        class: 'btn btn-ghost result-btn',
        attrs: { type: 'button' },
        on: { click: () => options.onTitle() },
      },
      uiIcon('logo', '🏠', 'btn-icon'),
      'タイトルへ',
    );
    const rematchButton = h(
      'button',
      {
        class: 'btn btn-gold result-btn',
        attrs: { type: 'button' },
        on: { click: () => options.onRematch() },
      },
      options.mode === 'online' ? uiIcon('globe', '🌐', 'btn-icon') : null,
      options.rematchLabel ?? (options.mode === 'online' ? '別のルームへ' : 'もう一度'),
    );

    const addendumBody = h('div', {
      class: 'result-addendum-body',
      attrs: { 'aria-live': 'polite' },
    }, h('p', { class: 'muted', text: '記録を集計しています…' }));
    const addendumSection = h(
      'section',
      { class: 'result-panel panel result-addendum' },
      h('h2', { class: 'section-title', text: '今号の追記' }),
      addendumBody,
    );

    const confetti = h('div', { class: 'result-confetti', attrs: { 'aria-hidden': 'true' } });
    for (let i = 0; i < 18; i++) {
      confetti.append(
        h('span', {
          attrs: {
            style: `--x:${(i * 37) % 100}%;--delay:${(i % 9) * 0.35}s;--hue:${(i * 47) % 360};--dur:${2.4 + (i % 5) * 0.4}s`,
          },
        }),
      );
    }

    this.el = h(
      'div',
      { class: 'result-screen', attrs: { role: 'main', 'aria-label': 'ゲーム結果' } },
      confetti,
      h(
        'div',
        { class: 'result-scroll scroll-y' },
        h(
          'header',
          { class: 'result-hero' },
          h('p', { class: 'result-kicker', text: 'FINAL RESULT' }),
          h('h1', { class: 'result-title', text: '世界を買い占めたのは…' }),
          h(
            'div',
            { class: 'result-winner' },
            avatar(characterSprite(winnerCharacter), winnerCharacter?.color ?? '#ffd23f', 132, 'result-winner-avatar'),
            h(
              'div',
              { class: 'result-winner-text' },
              h('span', { class: 'result-crown-big', text: '👑', attrs: { 'aria-hidden': 'true' } }),
              h('h2', { class: 'result-winner-name', text: winnerDisplayName }),
              h('p', { class: 'result-winner-char', text: winnerCharacter ? (winner?.isCpu ? `CPU ・ ${winnerCharacter.originRegion}` : (winnerCharacter.nameJa === winnerCharacter.origin ? winnerCharacter.originRegion : `${winnerCharacter.nameJa}（${winnerCharacter.origin}）`)) : '' }),
              h('p', { class: 'result-winner-net', text: `総資産 ${formatOku(winnerNet)}` }),
            ),
          ),
          h('p', {
            class: 'result-badge-line',
            text: `${lengthLabel} ・ ${state.players.length} 人 ・ 全 ${formatCompletedTurns(state.round, state.config.years, state.phase.t, finalYear)} ターン`,
          }),
        ),
        h('section', { class: 'result-panel panel' }, h('h2', { class: 'section-title', text: '最終順位' }), podium),
        h('section', { class: 'result-panel panel' }, chart),
        addendumSection,
        h('p', {
          class: 'result-disclaimer',
          text: 'この物語はフィクションです。実在の人物・団体・国家を名指しで評価するものではありません。',
        }),
      ),
      h(
        'div',
        { class: 'result-actions', attrs: { role: 'navigation', 'aria-label': '結果の操作' } },
        rematchButton,
        titleButton,
        h('p', {
          class: 'result-note',
          text:
            options.mode === 'online'
              ? 'おつかれさまでした。別のルームを作るか、招待URLで友だちを誘えます。'
              : '同じ設定でもう一度遊べます。キャラクターを変えるならタイトルへ。',
        }),
      ),
    );

    if (options.editorial) {
      options.editorial
        .then((data) => {
          if (this.destroyed) return;
          if (!data) {
            addendumSection.remove();
            return;
          }
          renderResultAddendum(addendumBody, data, options.onEditorial);
        })
        .catch(() => {
          if (this.destroyed) return;
          addendumBody.replaceChildren(
            h('p', {
              class: 'muted',
              text: '記録を読み込めませんでした。対局の結果そのものは変わりません。',
            }),
          );
        });
    } else {
      addendumSection.remove();
    }

    // 結果ボードの声（報告書 155）。ここへ来る前に決算パーティーが優勝者を読み上げているが、
    // 会話をスキップした場合と、会話のあとの「結果画面」そのものに声が無かった。
    // 名前・金額は画面だけが担当する（既存の「数値は画面に任せ、声は種類だけ」に合わせる）。
    void Audio.playVoice('narrator', NARRATION.winner);
  }

  destroy(): void {
    this.destroyed = true;
    this.el.remove();
    this.historyPanel.destroy();
    Audio.stopVoice('leave');
  }
}

/** 保存が確定した取材・自己ベスト・新着・次の目標だけを並べる。 */
function renderResultAddendum(
  host: HTMLElement,
  data: ResultAddendum,
  onEditorial?: () => void,
): void {
  host.replaceChildren();
  if (data.unavailable) {
    const text = data.note ?? '記録を保存できませんでした。対局の結果そのものは変わりません。';
    host.append(
      h('p', {
        class: 'result-addendum-alert',
        text: text.startsWith('記録未保存') ? text : `記録未保存：${text}`,
      }),
    );
    return;
  }
  if (data.note) host.append(h('p', { class: 'muted', text: data.note }));

  if (data.scenario) {
    const scenario = data.scenario;
    const medalText =
      scenario.medal === 'none'
        ? '未達'
        : scenario.medal === 'bronze'
          ? '銅メダル'
          : scenario.medal === 'silver'
            ? '銀メダル'
            : scenario.medal === 'gold'
              ? '金メダル'
              : 'プラチナメダル';
    const bestText =
      scenario.best === null
        ? '初挑戦'
        : scenario.updated
          ? '自己最高を更新！'
          : scenario.best === scenario.medal
            ? '自己最高と同値'
            : `自己最高は${scenario.best === 'bronze' ? '銅' : scenario.best === 'silver' ? '銀' : scenario.best === 'gold' ? '金' : 'プラチナ'}`;
    host.append(
      h(
        'div',
        { class: `result-addendum-row result-addendum-scenario is-${scenario.medal}` },
        h('span', { class: 'result-addendum-label', text: `特別号「${scenario.name}」` }),
        h('strong', { class: 'result-addendum-medal', text: medalText }),
        h('span', { class: scenario.updated ? 'result-addendum-badge' : 'muted', text: bestText }),
        h(
          'span',
          { class: 'result-addendum-evidence' },
          ...scenario.evidence.map((entry) => h('span', { text: `${entry.label} ${entry.value}` })),
        ),
        h('span', {
          class: 'muted result-addendum-scenario-note',
          text: '通常の順位と特別号の等級は別ものです。',
        }),
        scenario.next ? h('span', { class: 'muted', text: `次は ${scenario.next}` }) : null,
      ),
    );
  }

  if (data.mastery) {
    const mastery = data.mastery;
    const levelUp =
      mastery.level > mastery.previousLevel ? `（Lv.${mastery.previousLevel} から昇格）` : '';
    host.append(
      h(
        'div',
        { class: 'result-addendum-row result-addendum-mastery' },
        h('span', { class: 'result-addendum-label', text: `名鑑 ${mastery.name}` }),
        h('strong', { text: `Lv.${mastery.level}${levelUp}` }),
        h('span', { class: mastery.gained > 0 ? 'result-addendum-badge' : 'muted', text: `+${mastery.gained}点（累計${mastery.points}点）` }),
        mastery.newMarks.length > 0
          ? h('span', { class: 'result-addendum-marks', text: `新しい印：${mastery.newMarks.join('・')}` })
          : null,
        h('span', {
          class: 'muted',
          text: mastery.voiceUnlocked ? '名鑑で勝利ボイスを聴けます。' : 'Lv.3 で勝利ボイスが開きます。',
        }),
      ),
    );
  }

  if (data.passport) {
    const passport = data.passport;
    const gained = [...passport.newStamps];
    if (passport.journeyNew) gained.push('一局三地域');
    host.append(
      h(
        'div',
        { class: 'result-addendum-row result-addendum-passport' },
        h('span', { class: 'result-addendum-label', text: '旅券' }),
        h('strong', { text: `${passport.stamps} / ${passport.total} 印` }),
        gained.length > 0
          ? h('span', { class: 'result-addendum-badge', text: `新しい印：${gained.join('・')}` })
          : h('span', { class: 'muted', text: '新しい印はありません。' }),
      ),
    );
  }

  if (data.theme) {
    host.append(
      h(
        'div',
        { class: `result-addendum-row ${data.theme.met ? 'is-achieved' : 'is-missed'}` },
        h('span', { class: 'result-addendum-label', text: `取材「${data.theme.name}」` }),
        h('strong', { text: data.theme.title }),
        h('span', {
          class: data.theme.met ? 'result-addendum-badge' : 'result-addendum-badge is-missed',
          text: data.theme.met ? '達成' : '未達',
        }),
        h('span', { class: 'muted', text: data.theme.condition }),
      ),
    );
  }

  if (data.best) {
    const row = h('div', { class: 'result-addendum-row' }, h('span', { class: 'result-addendum-label', text: '自己ベスト' }));
    row.append(bestLine('総資産', data.best.netWorth, 'money'));
    row.append(bestLine('目的地到着', data.best.goals, 'count'));
    host.append(row);
  }

  const newCount = data.newArticles.length + data.newCities.length;
  const newRow = h(
    'div',
    { class: 'result-addendum-row' },
    h('span', { class: 'result-addendum-label', text: `新着 ${newCount} 件` }),
  );
  if (newCount === 0) {
    newRow.append(h('span', { class: 'muted', text: '新しく保存された記録はありません。' }));
  } else {
    const chips = h('span', { class: 'result-addendum-chips' });
    const items = [
      ...data.newArticles.map((article) => ({ icon: 'newspaper', text: article.title })),
      ...data.newCities.map((city) => {
        const marks = [city.visit ? '訪問' : '', city.monopoly ? '独占' : ''].filter(Boolean).join('・');
        return { icon: 'city', text: `${city.nameJa}（${marks}）` };
      }),
    ];
    for (const item of items.slice(0, 5)) {
      chips.append(
        h(
          'span',
          { class: 'result-addendum-chip' },
          uiIcon(item.icon, '', 'result-addendum-chip-icon'),
          item.text,
        ),
      );
    }
    newRow.append(chips);
    const hidden = items.length - 5;
    if (hidden > 0) {
      if (onEditorial) {
        newRow.append(
          h('button', {
            class: 'btn btn-ghost result-addendum-more',
            text: `残り${hidden}件を編集部で見る`,
            attrs: { type: 'button' },
            on: { click: () => onEditorial() },
          }),
        );
      } else {
        newRow.append(h('span', { class: 'muted', text: `ほか${hidden}件（編集部で確認できます）` }));
      }
    }
  }
  host.append(newRow);

  if (data.nextGoal) {
    host.append(
      h(
        'div',
        { class: 'result-addendum-row result-addendum-goal' },
        h('span', { class: 'result-addendum-label', text: '次の目標' }),
        h('span', { text: data.nextGoal.text }),
      ),
    );
  }
}

function bestLine(label: string, value: BestComparison, format: 'money' | 'count'): HTMLElement {
  const status = value.first ? '初記録' : value.updated ? '更新！' : '更新なし';
  return h(
    'span',
    { class: 'result-addendum-best' },
    h('span', { class: 'muted', text: `${label} ` }),
    h('strong', { text: format === 'money' ? formatOku(value.value) : `${value.value}回` }),
    h('span', {
      class: value.updated || value.first ? 'result-addendum-badge' : 'muted',
      text: status,
    }),
  );
}