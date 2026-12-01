import { Audio } from '../../audio/audio';
import { NARRATION } from '../../audio/narration';
import {  annualIncome, netWorth, type PublicState } from '../../core/engine';
import type {} from '../../core/types';
import { plannedFinalYear, yearsLabel } from '../../core/years';
import { GAME_DATA } from '../../data/index';
import { avatar, h, uiIcon } from '../dom';
import {
  characterSprite,
  charsById,
  displayPlayerName,
  formatCompletedTurns,
  formatOku,
  playerColor,
} from '../format';
import { assetLegend, drawAssetChart } from '../components/assetChart';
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
}

export class ResultScreen {
  readonly el: HTMLElement;
  private resizeObserver: ResizeObserver | null = null;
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

    const canvas = h('canvas', { class: 'asset-chart result-chart', attrs: { 'aria-label': '最終資産推移' } });
    const chart = h(
      'div',
      { class: 'result-chart-card' },
      h('div', { class: 'result-chart-head' }, h('h3', { text: '資産推移' }), assetLegend(state)),
      canvas,
    );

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
      options.mode === 'online' ? '別のルームへ' : 'もう一度',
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

    requestAnimationFrame(() => {
      drawAssetChart({
        canvas,
        state,
        finalAssets: state.players.map((player) => netWorth(GAME_DATA, state, player.id)),
      });
      this.resizeObserver = new ResizeObserver(() => {
        drawAssetChart({
          canvas,
          state,
          finalAssets: state.players.map((player) => netWorth(GAME_DATA, state, player.id)),
        });
      });
      this.resizeObserver.observe(canvas);
    });

    // 結果ボードの声（報告書 155）。ここへ来る前に決算パーティーが優勝者を読み上げているが、
    // 会話をスキップした場合と、会話のあとの「結果画面」そのものに声が無かった。
    // 名前・金額は画面だけが担当する（既存の「数値は画面に任せ、声は種類だけ」に合わせる）。
    void Audio.playVoice('narrator', NARRATION.winner);
  }

  destroy(): void {
    this.destroyed = true;
    this.el.remove();
    this.resizeObserver?.disconnect();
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