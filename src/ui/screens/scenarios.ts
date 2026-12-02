// 編集部「特別号」面。CPU専用の3本を、開始前に所要・初期条件・4等級・途中保存なしを
// 見せてから始める。入口は最初から3本とも開き、過去の勝利やLvを要求しない。
// ネットワークにも通常のセーブにも触れない。ここは表示とモーダルだけ。

import { h, uiIcon, type ModalHandle, type ModalHost } from '../dom';
import type { EditorialSnapshot, ScenarioResultRecord } from '../../editorial/types';
import { MEDAL_RANK } from '../../editorial/types';
import { SCENARIOS, START_CASH_NOTE, type ScenarioDefinition } from '../../scenario/definitions';
import { MEDAL_LABEL, formatEvidence, isBetterMedal } from '../../scenario/result';

interface ScenarioPaneOptions {
  snapshot: EditorialSnapshot;
  modal: ModalHost;
  onStart: (id: string) => void;
}

function bestOf(snapshot: EditorialSnapshot, scenario: ScenarioDefinition): ScenarioResultRecord | null {
  return (
    snapshot.scenarioResults.find(
      (record) => record.scenarioId === scenario.id && record.revision === scenario.revision,
    ) ?? null
  );
}

function olderOf(snapshot: EditorialSnapshot, scenario: ScenarioDefinition): ScenarioResultRecord | null {
  let best: ScenarioResultRecord | null = null;
  for (const record of snapshot.scenarioResults) {
    if (record.scenarioId !== scenario.id || record.revision === scenario.revision) continue;
    if (!best || MEDAL_RANK[record.medal] > MEDAL_RANK[best.medal]) best = record;
  }
  return best;
}

function medalBadge(medal: ScenarioResultRecord['medal'] | null): HTMLElement {
  return h('span', {
    class: `scenario-medal ${medal ? `is-${medal}` : 'is-none'}`,
    text: medal ? `${MEDAL_LABEL[medal]}メダル` : '未挑戦',
  });
}

export function buildScenarioPane(options: ScenarioPaneOptions): HTMLElement {
  const root = h('div', { class: 'scenario-pane' });
  root.append(
    h(
      'header',
      { class: 'scenario-head panel' },
      h('h2', { class: 'section-title' }, uiIcon('star', '', 'section-icon'), '特別号'),
      h('p', {
        class: 'muted',
        text: 'CPU専用の3本。初期条件と期限だけが通常と違い、ルール・価格・CPUの強さはそのままです。記録は過去最高の等級と根拠だけを残します。',
      }),
      h('p', {
        class: 'scenario-warning',
        text: '特別号は途中保存がありません。閉じると最初からやり直しです。通常の戦績・自己ベスト・名鑑・一局三地域には入りません。',
      }),
    ),
  );
  const grid = h('div', { class: 'scenario-grid' });
  for (const scenario of SCENARIOS) {
    const best = bestOf(options.snapshot, scenario);
    const older = olderOf(options.snapshot, scenario);
    grid.append(
      h(
        'article',
        { class: `scenario-card panel ${best ? `is-${best.medal}` : 'is-unplayed'}` },
        h('p', { class: 'scenario-kicker', text: `${scenario.years}年 ・ CPU Lv2 2人` }),
        h('h3', { class: 'scenario-name', text: scenario.name }),
        h('p', { class: 'scenario-objective', text: scenario.objectiveLabel }),
        h('p', { class: 'scenario-brief muted', text: scenario.objectiveBrief }),
        h(
          'div',
          { class: 'scenario-card-foot' },
          medalBadge(best?.medal ?? null),
          best
            ? h('span', {
                class: 'muted',
                text: scenario.evidenceFields
                  .filter((field) => best.evidence[field.key] !== undefined)
                  .map((field) => `${field.label} ${formatEvidence(field, best.evidence[field.key])}`)
                  .join(' ・ '),
              })
            : null,
        ),
        older ? h('p', { class: 'muted scenario-old', text: `旧版（第${older.revision}版）の最高：${MEDAL_LABEL[older.medal]}` }) : null,
        h(
          'button',
          {
            class: 'btn btn-gold scenario-open',
            attrs: { type: 'button' },
            on: { click: () => openScenarioDialog(options, scenario, best) },
          },
          '挑む',
        ),
      ),
    );
  }
  root.append(grid);
  return root;
}

function openScenarioDialog(
  options: ScenarioPaneOptions,
  scenario: ScenarioDefinition,
  best: ScenarioResultRecord | null,
): void {
  let handle: ModalHandle | null = null;
  const rows = h('dl', { class: 'scenario-setup' });
  rows.append(
    h('dt', { text: '所要' }),
    h('dd', { text: `${scenario.years}年 ・ 人間1人＋CPU Lv2 2人` }),
    h('dt', { text: '開始' }),
    h('dd', { text: scenario.setupNotes[0] ?? scenario.startCityId }),
    ...scenario.setupNotes.slice(1).flatMap((note) => [h('dt', { text: '初期条件' }), h('dd', { text: note })]),
    h('dt', { text: '目標' }),
    h('dd', { text: scenario.objectiveLabel }),
  );

  const grades = h('ol', { class: 'scenario-grades' });
  for (const grade of scenario.grades) {
    grades.append(
      h(
        'li',
        { class: `scenario-grade is-${grade.medal}` },
        h('span', { class: 'scenario-grade-name', text: MEDAL_LABEL[grade.medal] }),
        h('span', { text: grade.condition }),
        best && !isBetterMedal(best.medal, grade.medal) && best.medal === grade.medal
          ? h('span', { class: 'scenario-grade-mark', text: '到達済み' })
          : null,
      ),
    );
  }

  const body = h(
    'div',
    { class: 'scenario-dialog modal-copy' },
    h('p', { class: 'scenario-dialog-brief', text: scenario.objectiveBrief }),
    h('p', { class: 'muted scenario-start-cash', text: START_CASH_NOTE }),
    rows,
    h('h3', { class: 'scenario-dialog-title', text: '4等級（下の条件も満たす）' }),
    grades,
    h('p', { class: 'scenario-caution', text: scenario.caution }),
    h('p', {
      class: 'scenario-caution is-strict',
      text: 'この号は途中保存がありません。画面を閉じると挑戦は消え、最初からやり直しになります。',
    }),
    best ? h('p', { class: 'muted', text: `この版の自己最高：${MEDAL_LABEL[best.medal]}メダル` }) : h('p', { class: 'muted', text: 'この版はまだ挑戦していません。' }),
    h(
      'div',
      { class: 'scenario-dialog-actions' },
      h('button', {
        class: 'btn btn-ghost',
        attrs: { type: 'button' },
        text: 'やめる',
        on: { click: () => handle?.close() },
      }),
      h('button', {
        class: 'btn btn-gold',
        attrs: { type: 'button' },
        text: '同じ条件で挑戦する',
        on: {
          click: () => {
            handle?.close();
            options.onStart(scenario.id);
          },
        },
      }),
    ),
  );
  handle = options.modal.open(body, { title: scenario.name, subtitle: 'CPU専用 ・ 特別号' });
}
