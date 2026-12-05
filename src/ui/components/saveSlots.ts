// Save-slot UI: the in-game 「セーブ」 picker and the title 「セーブデータ」 list.
//
// Cards are sized for a 360 px phone (two-line header, wrap-safe player chips, >=44 px actions)
// and stay a single readable column on PC. Storage decisions live in src/net/saveStore.ts.

import { formatOkuShort } from '../../core/formatMoney';
import { yearsLabel } from '../../core/years';
import { tapWord } from '../pointer';
import {
  AUTO_SLOT_COUNT,
  MANUAL_SLOT_COUNT,
  SAVE_IMPORT_MAX_BYTES,
  SAVE_LABEL_MAX,
  buildSummary,
  compatibilityError,
  deleteSave,
  exportSaves,
  formatImportOutcome,
  formatSavedAt,
  groupImportIssues,
  importIssueReason,
  importSaves,
  listBrokenSaves,
  previewImport,
  listSaves,
  renameSave,
  type SaveSummary,
} from '../../net/saveStore';
import type { Session } from '../../net/session-types';
import { avatar, h, type ModalHandle, type ModalHost, type ToastHost } from '../dom';
import { characterSprite, charsById, displayPlayerName, playerColor } from '../format';

const MODE_LABEL: Record<SaveSummary['mode'], string> = {
  solo: 'ひとりで',
  hotseat: 'みんなで',
};

const PHASE_LABEL: Record<string, string> = {
  game_over: '終了',
  year_end: '決算',
  lobby: '開始前',
};

export interface SaveSlotsHost {
  modal: ModalHost;
  toasts: ToastHost;
}

function formatDate(savedAt: number): string {
  const text = formatSavedAt(savedAt);
  return text === '—' ? '日時不明' : text;
}

function slotTitle(summary: SaveSummary): string {
  return summary.kind === 'manual' && summary.slot ? `スロット ${summary.slot}` : '自動セーブ';
}

/** One row of portraits; the leader carries a crown and their net worth. */
function playersRow(summary: SaveSummary): HTMLElement {
  const row = h('div', { class: 'save-card-players' });
  for (let id = 0; id < summary.players.length; id += 1) {
    const player = summary.players[id];
    const isLeader = id === summary.leaderId;
    row.append(
      h(
        'span',
        { class: `save-player ${isLeader ? 'is-leader' : ''}`.trim() },
        avatar(characterSprite(charsById.get(player.characterId)), playerColor(player), 30),
        h('span', { class: 'save-player-text' },
          h('span', { class: 'save-player-name' },
            isLeader ? h('span', { class: 'save-crown', text: '👑', attrs: { 'aria-hidden': 'true' } }) : null,
            displayPlayerName(player),
            player.isCpu ? h('span', { class: 'save-player-cpu', text: 'CPU' }) : null,
          ),
          h('span', { class: 'save-player-worth', text: formatOkuShort(player.worth) }),
        ),
      ),
    );
  }
  return row;
}

function metaRow(summary: SaveSummary): HTMLElement {
  const phase = PHASE_LABEL[summary.phase];
  return h(
    'div',
    { class: 'save-card-meta' },
    h('span', { class: 'save-chip', text: MODE_LABEL[summary.mode] }),
    h('span', {
      class: 'save-chip',
      text:
        summary.unlimited && summary.finalYear !== null
          ? `無制限・${summary.finalYear}年目が最終年`
          : yearsLabel(summary.years),
    }),
    summary.year > 0
      ? h('span', { class: 'save-chip', text: `${summary.year}年目 ${summary.month}月` })
      : null,
    phase ? h('span', { class: 'save-chip is-phase', text: phase }) : null,
    summary.label ? h('span', { class: 'save-card-label', text: summary.label }) : null,
  );
}

function leaderLine(summary: SaveSummary): HTMLElement | null {
  const leader = summary.leaderId !== null ? summary.players[summary.leaderId] : undefined;
  if (!leader) return null;
  return h(
    'p',
    { class: 'save-card-leader' },
    h('span', { class: 'save-crown', text: '👑', attrs: { 'aria-hidden': 'true' } }),
    h('span', { text: 'リーダー ' }),
    h('strong', { text: leader.name }),
    h('span', { class: 'save-card-leader-worth', text: ` ・ 総資産 ${formatOkuShort(leader.worth)}` }),
  );
}

interface CardOptions {
  title: string;
  summary: SaveSummary;
  actions: HTMLElement[];
  problem?: string | null;
}

function saveCard(options: CardOptions): HTMLElement {
  const { summary } = options;
  const head = h(
    'div',
    { class: 'save-card-head' },
    h('span', { class: 'save-card-slot', text: options.title }),
    h('span', { class: 'save-card-date', text: formatDate(summary.savedAt) }),
  );
  const inner = [
    head,
    metaRow(summary),
    playersRow(summary),
    leaderLine(summary),
    options.problem ? h('p', { class: 'save-warning', text: options.problem }) : null,
    h('div', { class: 'save-card-actions' }, ...options.actions),
  ];
  return h('article', { class: 'save-card' }, ...inner);
}

function emptySlot(slot: number): HTMLElement {
  return h('div', { class: 'save-empty', text: `スロット ${slot} ・ 空き` });
}

// ---------------------------------------------------------------- in-game picker

export interface SavePickerOptions extends SaveSlotsHost {
  session: Session;
}

/** In-game 「セーブ」: click a manual slot, optionally type a memo, confirm an overwrite. */
export function openSavePicker(options: SavePickerOptions): void {
  const { modal, toasts, session } = options;
  const capture = session.captureLocal?.();
  if (!capture || !capture.state) {
    toasts.show('ゲームが始まってからセーブできます。', 'warn', 4000);
    return;
  }
  const current = buildSummary({
    id: 'current',
    kind: 'manual',
    slot: null,
    gameId: capture.gameId,
    label: '',
    createdAt: capture.createdAt,
    state: capture.state,
    mode: capture.mode,
    years: capture.years,
  });

  const list = h('div', { class: 'save-list' });

  const render = (): void => {
    const saved = new Map(listSaves().filter((save) => save.kind === 'manual').map((save) => [save.slot, save]));
    list.replaceChildren(
      h('div', { class: 'save-now' },
        h('p', { class: 'save-now-title', text: 'いまのゲーム' }),
        h('p', {
          class: 'save-now-detail',
          text: `${MODE_LABEL[current.mode]} ・ ${yearsLabel(current.years)} ・ ${current.year}年目 ${current.month}月`,
        }),
      ),
      h('p', { class: 'save-note', text: '保存先のスロットを選んでください。自動セーブは別に残ります。' }),
    );
    for (let slot = 1; slot <= MANUAL_SLOT_COUNT; slot += 1) {
      const summary = saved.get(slot);
      if (!summary) {
        list.append(
          h(
            'button',
            {
              class: 'save-empty is-tappable',
              attrs: { type: 'button' },
              on: { click: () => openSlotDialog(slot, null) },
            },
            h('span', { text: `スロット ${slot}` }),
            h('span', { class: 'save-empty-note', text: `空き ・ ${tapWord()}してセーブ` }),
          ),
        );
        continue;
      }
      list.append(
        saveCard({
          title: slotTitle(summary),
          summary,
          actions: [
            h('button', {
              class: 'btn btn-gold save-action save-action-wide',
              text: 'ここにセーブ（上書き）',
              attrs: { type: 'button' },
              on: { click: () => openSlotDialog(slot, summary) },
            }),
          ],
        }),
      );
    }
    list.append(
      h('p', {
        class: 'save-note',
        text: `自動セーブは新しい順に ${AUTO_SLOT_COUNT} 件まで残ります。`,
      }),
    );
  };

  const openSlotDialog = (slot: number, existing: SaveSummary | null): void => {
    let dialog: ModalHandle | null = null;
    const input = h('input', {
      class: 'input save-label-input',
      attrs: {
        type: 'text',
        maxlength: String(SAVE_LABEL_MAX),
        placeholder: 'メモ（任意）例: 20年 最終盤',
        value: existing?.label ?? '',
        'aria-label': 'セーブのメモ',
      },
    });
    const message = h('p', { class: 'save-feedback' });
    const save = async (): Promise<void> => {
      if (!session.saveToSlot) {
        message.textContent = 'このモードではセーブできません。';
        return;
      }
      const result = session.saveToSlot(slot, input.value);
      if (!result.ok) {
        message.textContent = result.error ?? 'セーブに失敗しました。';
        return;
      }
      dialog?.close();
      toasts.show(`スロット ${slot} にセーブしました`, 'good', 3000);
      render();
    };
    dialog = modal.open(
      h('div', { class: 'modal-copy save-confirm' },
        existing
          ? h('div', { class: 'save-warning-box' },
              h('p', { text: `スロット ${slot} のセーブを上書きします。` }),
              h('p', { class: 'save-feedback', text: `${formatDate(existing.savedAt)} ・ ${MODE_LABEL[existing.mode]} ・ ${yearsLabel(existing.years)}` }),
            )
          : h('p', { text: `スロット ${slot} にセーブします。` }),
        h('label', { class: 'save-field' },
          h('span', { class: 'save-field-label', text: 'メモ（任意）' }),
          input,
        ),
        h('p', { class: 'save-note', text: 'メモはスロットの一覧に表示されます。' }),
        message,
        h('div', { class: 'confirm-actions' },
          h('button', {
            class: 'btn btn-ghost',
            text: 'やめる',
            attrs: { type: 'button' },
            on: { click: () => dialog?.close() },
          }),
          h('button', {
            class: `btn ${existing ? 'btn-red' : 'btn-gold'}`,
            text: existing ? '上書きしてセーブ' : 'セーブ',
            attrs: { type: 'button' },
            on: { click: () => void save() },
          }),
        ),
      ),
      { title: 'セーブ', subtitle: `スロット ${slot}` },
    );
    input.focus({ preventScroll: true });
  };

  render();
  modal.open(h('div', { class: 'save-picker' }, list), {
    title: 'セーブ',
    subtitle: '手動スロットに保存します',
  });
}

// ---------------------------------------------------------------- title list

export interface SaveManagerOptions extends SaveSlotsHost {
  /** Load a save; return false to keep the list open (the app explains the failure). */
  onLoad: (id: string) => boolean;
  /** Called after delete/rename/import so the title can refresh its resume button. */
  onChanged?: () => void;
  onClose?: () => void;
}

/** Title 「セーブデータ」: load, rename, delete, and move saves through a JSON file. */
export function openSaveManager(options: SaveManagerOptions): void {
  const { modal, toasts } = options;
  const list = h('div', { class: 'save-list' });
  const feedback = h('p', { class: 'save-feedback' });
  let handle: ModalHandle | null = null;

  const markChanged = (): void => {
    options.onChanged?.();
  };

  const confirmDelete = (summary: SaveSummary): void => {
    let dialog: ModalHandle | null = null;
    dialog = modal.open(
      h('div', { class: 'modal-copy confirm-dialog' },
        h('p', { text: `${slotTitle(summary)} を削除します。この操作は取り消せません。` }),
        h('p', { class: 'save-feedback', text: `${formatDate(summary.savedAt)} ・ ${MODE_LABEL[summary.mode]} ・ ${yearsLabel(summary.years)}` }),
        h('div', { class: 'confirm-actions' },
          h('button', { class: 'btn btn-ghost', text: 'やめる', attrs: { type: 'button' }, on: { click: () => dialog?.close() } }),
          h('button', {
            class: 'btn btn-red',
            text: '削除する',
            attrs: { type: 'button' },
            on: {
              click: () => {
                dialog?.close();
                deleteSave(summary.id);
                markChanged();
                toasts.show('セーブを削除しました', 'info', 2500);
                render();
              },
            },
          }),
        ),
      ),
      { title: 'セーブを削除' },
    );
  };

  const openRename = (summary: SaveSummary): void => {
    let dialog: ModalHandle | null = null;
    const input = h('input', {
      class: 'input save-label-input',
      attrs: {
        type: 'text',
        maxlength: String(SAVE_LABEL_MAX),
        value: summary.label,
        placeholder: 'メモ（任意）',
        'aria-label': 'セーブのメモ',
      },
    });
    const message = h('p', { class: 'save-feedback' });
    dialog = modal.open(
      h('div', { class: 'modal-copy save-confirm' },
        h('label', { class: 'save-field' }, h('span', { class: 'save-field-label', text: 'メモ' }), input),
        message,
        h('div', { class: 'confirm-actions' },
          h('button', { class: 'btn btn-ghost', text: 'やめる', attrs: { type: 'button' }, on: { click: () => dialog?.close() } }),
          h('button', {
            class: 'btn btn-gold',
            text: '保存',
            attrs: { type: 'button' },
            on: {
              click: () => {
                const error = renameSave(summary.id, input.value);
                if (error) {
                  message.textContent = error.message;
                  return;
                }
                dialog?.close();
                markChanged();
                toasts.show('メモを変更しました', 'good', 2500);
                render();
              },
            },
          }),
        ),
      ),
      { title: '名前を変える', subtitle: slotTitle(summary) },
    );
    input.focus({ preventScroll: true });
    input.select();
  };

  const render = (): void => {
    const saves = listSaves();
    const manual = new Map(saves.filter((save) => save.kind === 'manual').map((save) => [save.slot, save]));
    const autos = saves.filter((save) => save.kind === 'auto');
    list.replaceChildren();
    list.append(h('h3', { class: 'save-section-title', text: '手動セーブ' }));
    for (let slot = 1; slot <= MANUAL_SLOT_COUNT; slot += 1) {
      const summary = manual.get(slot);
      if (!summary) {
        list.append(emptySlot(slot));
        continue;
      }
      list.append(
        saveCard({
          title: slotTitle(summary),
          summary,
          problem: compatibilityError(summary)?.message ?? null,
          actions: [
            h('button', {
              class: 'btn btn-gold save-action',
              text: '読み込む',
              attrs: { type: 'button', disabled: compatibilityError(summary) ? 'disabled' : null },
              on: { click: () => load(summary) },
            }),
            h('button', {
              class: 'btn btn-ghost save-action',
              text: '名前',
              attrs: { type: 'button' },
              on: { click: () => openRename(summary) },
            }),
            h('button', {
              class: 'btn btn-ghost save-action',
              text: '削除',
              attrs: { type: 'button' },
              on: { click: () => confirmDelete(summary) },
            }),
          ],
        }),
      );
    }
    list.append(
      h('h3', { class: 'save-section-title', text: `自動セーブ（新しい順・最大 ${AUTO_SLOT_COUNT} 件）` }),
    );
    if (autos.length === 0) {
      list.append(h('p', { class: 'save-note', text: '自動セーブはまだありません。' }));
    }
    for (const summary of autos) {
      list.append(
        saveCard({
          title: slotTitle(summary),
          summary,
          problem: compatibilityError(summary)?.message ?? null,
          actions: [
            h('button', {
              class: 'btn btn-gold save-action',
              text: '読み込む',
              attrs: { type: 'button', disabled: compatibilityError(summary) ? 'disabled' : null },
              on: { click: () => load(summary) },
            }),
            h('button', {
              class: 'btn btn-ghost save-action',
              text: '名前',
              attrs: { type: 'button' },
              on: { click: () => openRename(summary) },
            }),
            h('button', {
              class: 'btn btn-ghost save-action',
              text: '削除',
              attrs: { type: 'button' },
              on: { click: () => confirmDelete(summary) },
            }),
          ],
        }),
      );
    }
    const broken = listBrokenSaves();
    if (broken.length > 0) {
      list.append(h('h3', { class: 'save-section-title', text: '読み込めないセーブ' }));
      for (const entry of broken) {
        list.append(
          h(
            'article',
            { class: 'save-card save-card-broken' },
            h(
              'div',
              { class: 'save-card-head' },
              h('span', { class: 'save-card-slot', text: '壊れたセーブ' }),
              h('span', { class: 'save-card-date', text: '読み込み不可' }),
            ),
            h('p', { class: 'save-warning', text: entry.reason }),
            h(
              'div',
              { class: 'save-card-actions' },
              h('button', {
                class: 'btn btn-red save-action',
                text: '削除',
                attrs: { type: 'button' },
                on: {
                  click: () => {
                    deleteSave(entry.id);
                    markChanged();
                    toasts.show('壊れたセーブを削除しました', 'info', 2500);
                    render();
                  },
                },
              }),
            ),
          ),
        );
      }
    }
  };

  const load = (summary: SaveSummary): void => {
    const problem = compatibilityError(summary);
    if (problem) {
      feedback.textContent = problem.message;
      toasts.show(problem.message, 'bad', 6000);
      return;
    }
    if (options.onLoad(summary.id)) handle?.close();
  };

  const exportFile = (): void => {
    const result = exportSaves();
    if (!result.ok) {
      feedback.textContent = result.error.message;
      toasts.show(result.error.message, 'bad', 5000);
      return;
    }
    const blob = new Blob([result.text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = h('a', {
      attrs: { href: url, download: `fable-saves-${new Date().toISOString().slice(0, 10)}.json` },
    });
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    feedback.textContent = `${result.count} 件のセーブを書き出しました。`;
    toasts.show(`${result.count} 件のセーブを書き出しました`, 'good', 3000);
  };

  /** Applies an already-reviewed file and reports imported / skipped / duplicate counts. */
  const applyImport = (text: string): void => {
    const result = importSaves(text);
    fileInput.value = '';
    if (!result.ok) {
      const why = result.error?.message ?? formatImportOutcome(0, result.problems);
      feedback.textContent = `${why}何も変更していません。`;
      toasts.show(why, 'bad', 6000);
      return;
    }
    markChanged();
    const cardOnly =
      (result.migratedFrom?.length ?? 0) > 0 && (result.migratedFrom ?? []).every((key) => !key.includes('-c'));
    const migrated = result.migrated
      ? cardOnly
        ? `（${result.migrated} 件は旧カードルールから移行。以後は23枚の新ルールで進みます）`
        : `（${result.migrated} 件は以前の版から引きつぎました）`
      : '';
    const outcome = formatImportOutcome(result.imported.length, result.problems, migrated);
    feedback.textContent = result.imported.length === 0 ? `${outcome}何も変更していません。` : outcome;
    if (result.imported.length === 0) {
      const duplicatesOnly = result.problems.length > 0 && result.problems.every((issue) => issue.code === 'duplicate');
      toasts.show(
        duplicatesOnly ? '同じセーブが既にあるため、取り込みませんでした' : '読み込めるセーブがありませんでした',
        'info',
        4500,
      );
      render();
      return;
    }
    toasts.show(
      result.migrated
        ? cardOnly
          ? `${result.imported.length} 件を読み込み、${result.migrated} 件を新しいカードルールへ移行しました`
          : `${result.imported.length} 件を読み込み、${result.migrated} 件を以前の版から引きつぎました`
        : `${result.imported.length} 件のセーブを読み込みました`,
      'good',
      4000,
    );
    render();
  };

  /** Shows the counts (import / duplicate / invalid) before anything is written. */
  const confirmImport = (text: string): void => {
    const preview = previewImport(text);
    fileInput.value = '';
    if (!preview.ok) {
      const why = preview.error?.message ?? '読み込めませんでした。';
      feedback.textContent = `${why}何も変更していません。`;
      toasts.show(why, 'bad', 6000);
      return;
    }
    if (preview.importable === 0) {
      const why = formatImportOutcome(0, preview.issues);
      feedback.textContent = `${why}何も変更していません。`;
      toasts.show(why, 'info', 5000);
      return;
    }
    const invalidIssues = preview.issues.filter((issue) => issue.code !== 'duplicate');
    const invalidNote = groupImportIssues(invalidIssues)
      .map((group) => `${group.count} 件は${importIssueReason(group.code)}`)
      .join('、');
    let dialog: ModalHandle | null = null;
    dialog = modal.open(
      h(
        'div',
        { class: 'modal-copy confirm-dialog save-import-confirm' },
        h('p', { text: `ファイル内の ${preview.total} 件のセーブを確認しました。` }),
        h('p', { text: `${preview.importable} 件を取り込みます。` }),
        preview.duplicates > 0
          ? h('p', { class: 'save-import-note', text: `${preview.duplicates} 件は同じセーブが既にあるため飛ばします。` })
          : null,
        preview.invalid > 0
          ? h('p', { class: 'save-import-note', text: `${invalidNote}のため読み込まずに飛ばします。` })
          : null,
        h(
          'div',
          { class: 'confirm-actions' },
          h('button', { class: 'btn btn-ghost', text: 'やめる', attrs: { type: 'button' }, on: { click: () => dialog?.close() } }),
          h('button', {
            class: 'btn btn-gold',
            text: '取り込む',
            attrs: { type: 'button' },
            on: {
              click: () => {
                dialog?.close();
                applyImport(text);
              },
            },
          }),
        ),
      ),
      { title: 'セーブを取り込む', subtitle: '内容を確認してから取り込みます' },
    );
  };

  const fileInput = h('input', {
    class: 'save-file-input',
    attrs: { type: 'file', accept: 'application/json,.json' },
    on: {
      change: () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        if (file.size > SAVE_IMPORT_MAX_BYTES) {
          fileInput.value = '';
          const why = `ファイルが大きすぎます（上限 ${Math.round(SAVE_IMPORT_MAX_BYTES / 1024 / 1024)}MB）。何も変更していません。`;
          feedback.textContent = why;
          toasts.show(why, 'bad', 6000);
          return;
        }
        void file.text().then((text) => {
          confirmImport(text);
        }).catch(() => {
          feedback.textContent = 'ファイルを読めませんでした。何も変更していません。';
        });
      },
    },
  });

  const footer = h('div', { class: 'save-footer' },
    h('button', {
      class: 'btn btn-ghost',
      text: 'ファイルに書き出す',
      attrs: { type: 'button' },
      on: { click: exportFile },
    }),
    h('button', {
      class: 'btn btn-ghost',
      text: 'ファイルから読み込む',
      attrs: { type: 'button' },
      on: { click: () => fileInput.click() },
    }),
    fileInput,
    feedback,
  );

  render();
  handle = modal.open(h('div', { class: 'save-manager' }, list, footer), {
    title: 'セーブデータ',
    subtitle: '読み込み・名前の変更・削除・ファイル入出力',
    onClose: () => options.onClose?.(),
  });
}