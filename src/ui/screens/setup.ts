import { Audio } from '../../audio/audio';
import { ALLOWED_YEARS } from '../../core/engine';
import { yearsLabel } from '../../core/years';
import type { PlayerSetup } from '../../core/types';
import type { LocalSetup } from '../../net/local-session';
import { GAME_DATA } from '../../data/index';
import { clear, h, iconButton, type ModalHost } from '../dom';
import { characterSprite, charsById } from '../format';
import { perkInfo } from '../perks';
import { effectiveTempoLevel, readSavedName, saveName, saveUiSettings } from '../settings';
import { PACING_CHOICES, pacingNote } from '../pacingChoices';
import { openCharacterPicker } from '../components/charPicker';
import { assignDistinctChangedIds, assignDistinctIds, pickRandom } from '../randomPick';
import { readSetupPrefs, saveSetupPrefs, type StartRandomMode } from '../setupPrefs';
import { THEMES } from '../../editorial/themes';
import type { ScreenHandle, SetupMode } from './types';

type SeatKind = 'human' | 'cpu' | 'none';

interface SeatDraft {
  kind: SeatKind;
  name: string;
  cpuLevel: 1 | 2 | 3;
  characterId: string;
}

const DEFAULT_CHARS = ['momotaro', 'red_hood', 'aladdin', 'kaguya'];
const YEAR_CHOICES = ALLOWED_YEARS;

export interface SetupMasteryMark {
  level: number;
  marks: string[];
}

export interface SetupScreenOptions {
  mode: SetupMode;
  modal: ModalHost;
  onBack: () => void;
  onStart: (setup: LocalSetup) => void;
  /** 編集部の名鑑。設定のキャラ詳細に小さな印を出す（読めなくても設定は使える）。 */
  mastery?: () => Promise<Map<string, SetupMasteryMark>>;
}

export class SetupScreen implements ScreenHandle {
  readonly el: HTMLElement;
  private readonly modal: ModalHost;
  private readonly onStart: (setup: LocalSetup) => void;
  private readonly mode: SetupMode;
  private readonly seats: SeatDraft[] = [];
  private years = 3;
  private startRandom: StartRandomMode = 'none';
  /** テンポ: 設定画面と同じ保存先（settings.pacing）。最初は保存済みの値を出す。 */
  private pacing = effectiveTempoLevel();
  /** 今号の取材。'' = 指定なし。ブラウザ内の起動オプションで、セーブには入れない。 */
  private themeId = '';
  private readonly seatsHost: HTMLElement;
  private readonly footerHint: HTMLElement;
  private readonly startButton: HTMLButtonElement;
  private mastery = new Map<string, SetupMasteryMark>();

  constructor(options: SetupScreenOptions) {
    this.modal = options.modal;
    this.onStart = options.onStart;
    this.mode = options.mode;
    const savedName = readSavedName();
    this.startRandom = readSetupPrefs().startRandom;

    const seatIndexes = [0, 1, 2, 3];
    for (const index of seatIndexes) {
      const character = charsById.get(DEFAULT_CHARS[index]) ?? GAME_DATA.characters[index];
      const kind: SeatKind =
        options.mode === 'solo'
          ? index === 0
            ? 'human'
            : 'cpu'
          : index < 2
            ? 'human'
            : 'none';
      const name =
        kind === 'human'
          ? index === 0 && savedName
            ? savedName
            : options.mode === 'hotseat'
              ? `プレイヤー${index + 1}`
              : 'あなた'
          : '';
      this.seats.push({
        kind,
        name,
        cpuLevel: index === 0 ? 2 : (((index - 1) % 3) + 1) as 1 | 2 | 3,
        characterId: character?.id ?? GAME_DATA.characters[0].id,
      });
    }

    this.seatsHost = h('div', { class: 'setup-seats' });
    this.footerHint = h('p', { class: 'setup-hint muted' });
    this.startButton = h('button', {
      class: 'btn btn-gold setup-start',
      attrs: { type: 'button' },
      on: { click: () => this.startGame() },
    });
    this.mobileStart = h('button', {
      class: 'btn btn-gold setup-mobile-start',
      attrs: { type: 'button' },
      on: { click: () => this.startGame() },
    });

    const yearsHost = h('div', {
      class: 'seg setup-years-seg',
      attrs: { role: 'group', 'aria-label': 'ゲーム年数' },
    });
    const yearButtons: HTMLButtonElement[] = [];
    for (const years of YEAR_CHOICES) {
      const label = yearsLabel(years);
      const btn = h('button', {
        class: 'seg-btn',
        text: label,
        attrs: {
          type: 'button',
          'aria-pressed': String(this.years === years),
          'data-years': String(years),
          ...(years === 0 ? { title: '終わりを決めずに遊ぶ。メニューの「ゲームを終える」で決着をつける' } : {}),
        },
        on: {
          click: () => {
            this.years = years;
            yearButtons.forEach((node) =>
              node.setAttribute('aria-pressed', String(Number(node.dataset.years) === years)),
            );
            this.refreshFooter();
          },
        },
      });
      yearButtons.push(btn);
      yearsHost.append(btn);
    }

    const randomCpuButton = h('button', {
      class: 'btn btn-ghost btn-small setup-random-cpus',
      text: '🎲 CPUをランダムにする',
      attrs: { type: 'button' },
      on: { click: () => this.randomizeCpus() },
    });
    const randomAllButton = h('button', {
      class: 'btn btn-ghost btn-small setup-random-all',
      text: '🎲 全員ランダム',
      attrs: { type: 'button', title: '人間もCPUも全員のキャラクターを引き直す' },
      on: { click: () => this.randomizeAll() },
    });
    this.randomCpuButton = randomCpuButton;
    this.randomAllButton = randomAllButton;

    const startRandomSeg = h('div', {
      class: 'seg setup-start-random',
      attrs: { role: 'group', 'aria-label': 'ゲーム開始時のランダム' },
    });
    const startRandomButtons: HTMLButtonElement[] = [];
    for (const [mode, label] of [
      ['none', 'しない'],
      ['cpu', 'CPUだけ'],
      ['all', '全員'],
    ] as const) {
      const button = h('button', {
        class: 'seg-btn',
        text: label,
        attrs: { type: 'button', 'aria-pressed': String(this.startRandom === mode) },
        on: {
          click: () => {
            this.startRandom = mode;
            startRandomButtons.forEach((node) => node.setAttribute('aria-pressed', String(node === button)));
            saveSetupPrefs({ startRandom: this.startRandom });
          },
        },
      });
      startRandomButtons.push(button);
      startRandomSeg.append(button);
    }

    const pacingNoteEl = h('span', {
      class: 'muted setup-option-note setup-pacing-note',
      text: pacingNote(this.pacing),
      attrs: { 'aria-live': 'polite' },
    });
    const pacingSeg = h('div', {
      class: 'seg setup-pacing-seg',
      attrs: { role: 'group', 'aria-label': 'テンポ' },
    });
    const pacingButtons: HTMLButtonElement[] = [];
    for (const choice of PACING_CHOICES) {
      const button = h('button', {
        class: 'seg-btn',
        text: choice.label,
        title: choice.note,
        attrs: {
          type: 'button',
          'aria-pressed': String(this.pacing === choice.value),
          'data-pacing': choice.value,
        },
        on: {
          click: () => {
            this.pacing = choice.value;
            saveUiSettings({ pacing: choice.value });
            pacingButtons.forEach((node) =>
              node.setAttribute('aria-pressed', String(node.dataset.pacing === choice.value)),
            );
            pacingNoteEl.textContent = choice.note;
          },
        },
      });
      pacingButtons.push(button);
      pacingSeg.append(button);
    }

    // CPU戦だけの任意のお題。初期値は「指定なし」。
    const themeNote = h('p', {
      class: 'muted setup-option-note setup-theme-note',
      text: '取材なしの通常対局。',
    });
    const themeSelect = h('select', {
      class: 'input setup-theme-select',
      attrs: { 'aria-label': '今号の取材' },
      on: {
        change: (event) => {
          this.themeId = (event.target as HTMLSelectElement).value;
          const theme = THEMES.find((entry) => entry.id === this.themeId);
          themeNote.textContent = theme ? `${theme.condition}。${theme.note}` : '取材なしの通常対局。';
        },
      },
    });
    themeSelect.append(h('option', { text: '指定なし', attrs: { value: '' } }));
    for (const theme of THEMES) {
      themeSelect.append(
        h('option', {
          text: `${theme.name}（${theme.title}）`,
          attrs: { value: theme.id },
        }),
      );
    }
    const themeRow =
      options.mode === 'solo'
        ? h(
            'div',
            { class: 'setup-option-row setup-theme-row' },
            h('span', { class: 'setup-option-label', text: '今号の取材' }),
            themeSelect,
            themeNote,
          )
        : null;

    const content = h(
      'div',
      { class: 'setup-body' },
      h(
        'section',
        { class: 'panel setup-panel' },
        h(
          'div',
          { class: 'setup-panel-head' },
          h('h2', { class: 'section-title', text: 'プレイヤー席' }),
          h('span', {
            class: 'badge badge-gold',
            text: options.mode === 'solo' ? 'CPU 対戦' : 'ホットシート',
          }),
        ),
        this.seatsHost,
        h(
          'div',
          { class: 'setup-seat-tools' },
          randomCpuButton,
          randomAllButton,
          h('span', { class: 'muted setup-tools-note', text: '各席の 🎲 で 1 人ずつ引き直せます。' }),
        ),
      ),
      h(
        'aside',
        { class: 'setup-side' },
        h(
          'section',
          { class: 'panel setup-panel setup-options' },
          h('h2', { class: 'section-title', text: 'ゲーム設定' }),
          h(
            'div',
            { class: 'setup-option-row' },
            h('span', { class: 'setup-option-label', text: '年数' }),
            yearsHost,
            h('span', { class: 'muted setup-option-note', text: '4月開始・3月決算' }),
          ),
          themeRow,
          h(
            'div',
            { class: 'setup-option-row setup-option-row-random' },
            h('span', { class: 'setup-option-label', text: '開始時' }),
            startRandomSeg,
            h('span', { class: 'muted setup-option-note', text: 'ゲーム開始時に引き直す（全員なら人間も）' }),
          ),
          h(
            'div',
            { class: 'setup-option-row setup-pacing-row' },
            h('span', { class: 'setup-option-label', text: 'テンポ' }),
            pacingSeg,
            pacingNoteEl,
          ),
          h(
            'div',
            { class: 'setup-rule-note' },
            h('p', { text: '🎯 目的地一番乗りでボーナス。一番遠い人には取り立て屋が憑く。' }),
            h('p', { text: '🏙️ 都市の物件を買い、独占で収益 2 倍。総資産で勝負が決まる。' }),
            h('p', { text: '💬 手番外でもチャットとエモートで賑やかに。' }),
          ),
        ),
        h(
          'section',
          { class: 'panel setup-panel setup-summary' },
          h('h2', { class: 'section-title', text: '出発準備' }),
          h('p', { class: 'muted', text: '全員 100 億円と、性格の違う特性ひとつを持って世界へ。' }),
          this.footerHint,
          this.startButton,
        ),
      ),
    );

    this.el = h(
      'div',
      { class: 'screen setup-screen' },
      h(
        'header',
        { class: 'setup-header' },
        iconButton('‹', 'もどる', options.onBack, { class: 'setup-back', sound: true }),
        h(
          'div',
          { class: 'setup-title-wrap' },
          h('h1', { class: 'setup-title', text: options.mode === 'solo' ? 'ひとりで遊ぶ' : 'みんなで遊ぶ' }),
          h('p', {
            class: 'setup-subtitle',
            text:
              options.mode === 'solo'
                ? '1 人 + CPU で世界の富を争う'
                : '同じ端末を回して 2〜4 人で遊ぶ',
          }),
        ),
        h('span', { class: 'setup-header-mark', text: '🌍', attrs: { 'aria-hidden': 'true' } }),
      ),
      h('div', { class: 'setup-scroll scroll-y' }, content),
      this.mobileStart,
    );

    this.renderSeats();
    this.refreshFooter();
    if (options.mastery) {
      void options.mastery()
        .then((mastery) => {
          if (!this.el.isConnected) return;
          this.mastery = mastery;
          this.renderSeats();
        })
        .catch(() => {
          /* 名鑑が読めなくても設定は使える */
        });
    }

    const bgm = () => Audio.bgm('title');
    const onUnlocked = () => bgm();
    document.addEventListener('fable:audio-unlocked', onUnlocked);
    this.cleanupFns.push(() => document.removeEventListener('fable:audio-unlocked', onUnlocked), () => Audio.bgm(null));
    bgm();
  }

  private readonly mobileStart: HTMLButtonElement;
  private readonly randomCpuButton: HTMLButtonElement;
  private readonly randomAllButton: HTMLButtonElement;
  private readonly cleanupFns: (() => void)[] = [];

  destroy(): void {
    for (const fn of this.cleanupFns) fn();
  }

  private characterNames(): Map<string, number> {
    const taken = new Map<string, number>();
    this.seats.forEach((seat, index) => {
      if (seat.kind !== 'none') taken.set(seat.characterId, index);
    });
    return taken;
  }

  private renderSeats(): void {
    clear(this.seatsHost);
    this.seats.forEach((seat, index) => {
      this.seatsHost.append(this.renderSeat(seat, index));
    });
  }

  private renderSeat(seat: SeatDraft, index: number): HTMLElement {
    const character = charsById.get(seat.characterId);
    const mastery = character ? this.mastery.get(character.id) : undefined;
    const kinds: SeatKind[] =
      this.mode === 'solo' && index === 0 ? ['human'] : this.mode === 'solo' ? ['cpu', 'none'] : ['human', 'cpu', 'none'];
    const kindSeg =
      kinds.length === 1
        ? h('span', {
            class: 'seat-kind-static',
            text: kinds[0] === 'human' ? '人間' : kinds[0] === 'cpu' ? 'CPU' : 'なし',
          })
        : h('div', { class: 'seg seat-kind-seg', attrs: { role: 'group', 'aria-label': `${index + 1}席の種類` } });
    if (kinds.length > 1) {
      for (const kind of kinds) {
        kindSeg.append(
          h('button', {
            class: 'seg-btn',
            text: kind === 'human' ? '人間' : kind === 'cpu' ? 'CPU' : 'なし',
            attrs: { type: 'button', 'aria-pressed': String(seat.kind === kind) },
            on: {
              click: () => {
                seat.kind = kind;
                if (kind !== 'none') this.ensureUniqueCharacter(index);
                this.renderSeats();
                this.refreshFooter();
              },
            },
          }),
        );
      }
    }

    const nameInput =
      seat.kind === 'none'
        ? null
        : h('input', {
            class: 'input seat-name',
            attrs: {
              type: 'text',
              maxlength: '12',
              value: seat.name,
              placeholder: seat.kind === 'cpu' ? character?.nameJa ?? 'CPU' : `プレイヤー${index + 1}`,
              'aria-label': `${index + 1}席の名前`,
              autocomplete: 'off',
            },
            on: {
              input: (event) => {
                seat.name = (event.target as HTMLInputElement).value;
              },
            },
          });

    const cpuSeg =
      seat.kind === 'cpu'
        ? h(
            'div',
            { class: 'seg cpu-level-seg', attrs: { role: 'group', 'aria-label': 'CPU レベル' } },
            ...[1, 2, 3].map((level) =>
              h('button', {
                class: 'seg-btn',
                text: `Lv${level}`,
                attrs: { type: 'button', 'aria-pressed': String(seat.cpuLevel === level) },
                on: {
                  click: () => {
                    seat.cpuLevel = level as 1 | 2 | 3;
                    this.renderSeats();
                  },
                },
              }),
            ),
          )
        : null;

    const characterButton =
      seat.kind !== 'none'
        ? h(
            'div',
            { class: 'seat-char-row' },
            h(
              'button',
              {
                class: 'seat-char',
                attrs: { type: 'button', 'aria-label': `${index + 1}席のキャラクターを選ぶ` },
                on: {
                  click: () => {
                    openCharacterPicker({
                      modal: this.modal,
                      title: `${index + 1}席のキャラクター`,
                      exclude: this.takenByOthers(index),
                      current: seat.characterId,
                      onPick: (characterId) => {
                        seat.characterId = characterId;
                        this.renderSeats();
                      },
                    });
                  },
                },
              },
              h(
                'span',
                { class: 'seat-char-art', attrs: { style: `--char-color:${character?.color ?? '#9fb3d9'}` } },
                h('img', {
                  attrs: {
                    src: characterSprite(character),
                    alt: character?.nameJa ?? '',
                    // Matches .seat-char-art so a slow portrait cannot resize the seat row.
                    width: '58',
                    height: '62',
                    decoding: 'async',
                    draggable: 'false',
                    loading: 'lazy',
                  },
                }),
              ),
              h(
                'span',
                { class: 'seat-char-info' },
                h('span', { class: 'seat-char-name', text: character?.nameJa ?? '未選択' }),
                h('span', { class: 'seat-char-origin', text: character ? `${character.origin} ・ ${character.originRegion}` : '' }),
                mastery && mastery.level > 1
                  ? h('span', {
                      class: 'seat-char-mastery',
                      text: `名鑑 Lv${mastery.level}`,
                      attrs: { title: mastery.marks.join('・') },
                    })
                  : null,
                character
                  ? h(
                      'span',
                      { class: 'seat-char-perk' },
                      h('span', { text: `${perkInfo(character.perk).icon} ${perkInfo(character.perk).label}` }),
                      h('span', { class: 'seat-char-perk-desc', text: perkInfo(character.perk).desc }),
                    )
                  : null,
              ),
              h('span', { class: 'seat-char-edit', text: '変更', attrs: { 'aria-hidden': 'true' } }),
            ),
            h(
              'button',
              {
                class: 'seat-char-random',
                attrs: {
                  type: 'button',
                  'aria-label': `${index + 1}席のキャラクターをランダムに選ぶ`,
                  title: 'ランダムに選ぶ',
                },
                on: { click: () => this.rerollSeat(index) },
              },
              h('span', { class: 'seat-char-random-icon', text: '🎲', attrs: { 'aria-hidden': 'true' } }),
              h('span', { class: 'seat-char-random-label', text: 'ランダム' }),
            ),
          )
        : h('div', { class: 'seat-empty' }, h('span', { text: 'この席はつかいません' }));

    return h(
      'article',
      { class: `seat-card ${seat.kind === 'none' ? 'seat-card-off' : ''}`.trim() },
      h(
        'div',
        { class: 'seat-card-top' },
        h(
          'span',
          { class: `seat-index seat-index-${index + 1}` },
          h('span', { text: `${index + 1}P` }),
        ),
        kindSeg,
        cpuSeg,
      ),
      nameInput,
      characterButton,
    );
  }

  private ensureUniqueCharacter(selfIndex: number): void {
    const seat = this.seats[selfIndex];
    if (seat.kind === 'none') return;
    const taken = this.characterNames();
    const duplicate = [...taken.entries()].find(
      ([characterId, index]) => characterId === seat.characterId && index !== selfIndex,
    );
    if (!duplicate) return;
    const free = GAME_DATA.characters.find((character) => !taken.has(character.id));
    if (free) seat.characterId = free.id;
  }

  /** Ids owned by every seat except `selfIndex`; used as picker exclusions. */
  private takenByOthers(selfIndex: number): Set<string> {
    const taken = new Set<string>();
    this.seats.forEach((other, otherIndex) => {
      if (otherIndex !== selfIndex && other.kind !== 'none') taken.add(other.characterId);
    });
    return taken;
  }

  /** Re-rolls one seat's character, avoiding every other occupied seat. */
  private rerollSeat(index: number, announce = true): void {
    const seat = this.seats[index];
    if (!seat || seat.kind === 'none') return;
    const taken = this.takenByOthers(index);
    const pool = GAME_DATA.characters.filter((character) => !taken.has(character.id)).map((character) => character.id);
    const picked = pickRandom(pool);
    if (!picked) return;
    seat.characterId = picked;
    this.renderSeats();
    if (announce) Audio.sfx('stamp');
  }

  /** Gives every CPU seat a distinct character, keeping the human picks untouched. */
  private randomizeCpus(announce = true): void {
    const humanIds = new Set(
      this.seats.filter((seat) => seat.kind === 'human').map((seat) => seat.characterId),
    );
    const cpuIndexes = this.seats.map((seat, index) => ({ seat, index })).filter(({ seat }) => seat.kind === 'cpu');
    if (cpuIndexes.length === 0) return;
    const pool = GAME_DATA.characters.map((character) => character.id);
    const picked = assignDistinctIds(pool, cpuIndexes.length, humanIds);
    if (picked.length < cpuIndexes.length) return;
    cpuIndexes.forEach(({ seat }, order) => {
      seat.characterId = picked[order];
    });
    this.renderSeats();
    this.refreshFooter();
    if (announce) Audio.sfx('stamp');
  }

  /** Re-rolls every active seat (humans and CPUs), changing each one and keeping ids distinct. */
  private randomizeAll(announce = true): void {
    const active = this.seats.filter((seat) => seat.kind !== 'none');
    if (active.length === 0) return;
    const pool = GAME_DATA.characters.map((character) => character.id);
    const picked = assignDistinctChangedIds(
      pool,
      active.map((seat) => seat.characterId),
    );
    if (picked.length < active.length) return;
    active.forEach((seat, order) => {
      seat.characterId = picked[order];
    });
    this.renderSeats();
    this.refreshFooter();
    if (announce) Audio.sfx('stamp');
  }

  private startGame(): void {
    if (this.startRandom === 'cpu') this.randomizeCpus(false);
    else if (this.startRandom === 'all') this.randomizeAll(false);
    const setup = this.buildSetup();
    if (!setup) return;
    saveName(this.seats.find((seat) => seat.kind === 'human')?.name.trim() ?? '');
    this.onStart(setup);
  }

  private buildSetup(): LocalSetup | null {
    const active = this.seats.filter((seat) => seat.kind !== 'none');
    if (active.length < 2) {
      this.modal.open(
        h('div', { class: 'modal-copy' }, h('p', { text: '2 人以上で開始してください。CPU を追加するか、人間の席を増やしてください。' })),
        { title: 'あと 1 人足りません' },
      );
      return null;
    }
    if (!active.some((seat) => seat.kind === 'human')) {
      this.modal.open(h('div', { class: 'modal-copy' }, h('p', { text: '人間のプレイヤーが 1 人以上必要です。' })), {
        title: '人間がいません',
      });
      return null;
    }
    const ids = new Set(active.map((seat) => seat.characterId));
    if (ids.size !== active.length) {
      this.modal.open(h('div', { class: 'modal-copy' }, h('p', { text: '同じキャラクターは選べません。別のキャラクターにしてください。' })), {
        title: 'キャラクターが重複',
      });
      return null;
    }
    const players: PlayerSetup[] = [];
    this.seats.forEach((seat, index) => {
      if (seat.kind === 'none') return;
      const character = charsById.get(seat.characterId);
      const fallback = seat.kind === 'human' ? `プレイヤー${index + 1}` : character?.nameJa ?? `CPU${index + 1}`;
      players.push({
        name: (seat.name.trim() || fallback).slice(0, 12),
        characterId: seat.characterId,
        isCpu: seat.kind === 'cpu',
        ...(seat.kind === 'cpu' ? { cpuLevel: seat.cpuLevel } : {}),
      });
    });
    return { players, years: this.years, ...(this.themeId ? { themeId: this.themeId } : {}) };
  }

  private refreshFooter(): void {
    const active = this.seats.filter((seat) => seat.kind !== 'none');
    const humans = active.filter((seat) => seat.kind === 'human').length;
    const cpus = active.length - humans;
    const valid = active.length >= 2 && humans >= 1;
    const length = yearsLabel(this.years);
    this.startButton.disabled = !valid;
    this.startButton.textContent = valid
      ? `▶ ${active.length}人で ${length} はじめる`
      : '2人以上で開始できます';
    this.mobileStart.disabled = !valid;
    this.mobileStart.textContent = valid ? `▶ ${active.length}人で ${length} はじめる` : '2人以上で開始できます';
    this.footerHint.textContent = valid
      ? `人間 ${humans} 人 + CPU ${cpus} 人 ・ ${length} ・ 全員 100 億円スタート`
      : '「なし」の席を減らすか、CPU を追加してください。';
    this.randomCpuButton.disabled = cpus === 0;
    this.randomAllButton.disabled = active.length === 0;
  }
}