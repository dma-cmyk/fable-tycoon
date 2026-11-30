// 決算パーティー（エンディング会話）の舞台。
//
// src/core/endingTalk.ts が組み立てた EndingLine[] を 1 行ずつ再生する。紙の新聞テーマの上に
// 「号外・決算パーティー」の舞台を作り、現在の話者を大きな立ち絵で照らす。他の出演者は
// メダリオン列で待機し、特別賞は新聞の見出し風カード（受賞者付き）で見せる。
// 音声は Audio.playVoice(voiceKey, text) 経路のみ。
//
// 再生規則（msgwin の voiceDone と同じ）:
//  - 声が終わってから 0.6 秒後に次の行へ。
//  - タップ / Space / Enter で次の行へ。「スキップ」で即座に結果ボードへ。
//  - 自動送りオフでは声を待たず、タップされるまで表示する。
//  - 4x/8x は声を鳴らさず読み時間で送る（ゲーム本体の say fx と同じ扱い）。

import { Audio } from '../../audio/audio';
import { raceWithTimeout } from '../../audio/voiceBudget';
import type { PublicState } from '../../core/engine';
import type { EndingLine } from '../../core/endingTalk';
import { assetUrl, characterSprite, charsById, displayPlayerName, playerColor } from '../format';
import { effectiveUiSettings, uiSettings } from '../settings';
import { h } from '../dom';
import { motionReduced } from '../motion';
import { currentFxProfile } from '../fx/fxIntensity';
import { activeParticleCount, spawnParticles } from '../fx/fxParticles';
import { MessageWindow } from './messageWindow';
import { displayNumerals } from '../displayNumerals';
import '../../styles/endingTalk.css';

/** 声が終わってから次の行に送るまでの小休止（標準）。 */
export const ENDING_VOICE_TAIL_MS = 600;
/** 声が解決しない場合の 1 行あたりの安全網。 */
const VOICE_SAFETY_MS = 30_000;

export interface EndingTalkStageOptions {
  state: PublicState;
  lines: readonly EndingLine[];
  /** ローカル席のミュート設定（席 = player id）。 */
  isVoiceMuted: (seat: number) => boolean;
}

interface CastCell {
  seat: number;
  root: HTMLElement;
  rank: HTMLElement;
}

/** One row of the vignette's 「本日の順位表」; masked until that player's rank is announced. */
interface RankRow {
  seat: number;
  no: HTMLElement;
  face: HTMLElement;
  name: HTMLElement;
  meta: HTMLElement;
}

export class EndingTalkStage {
  readonly el: HTMLElement;
  private readonly cast = new Map<number, CastCell>();
  private readonly hero: HTMLElement;
  private readonly heroArt: HTMLElement;
  private readonly heroImg: HTMLImageElement;
  private readonly heroName: HTMLElement;
  private readonly heroRank: HTMLElement;
  private readonly heroPlate: HTMLElement;
  private readonly vignette: HTMLElement;
  private readonly vignetteHeadline: HTMLElement;
  private readonly vignetteDateline: HTMLElement;
  private readonly vignetteSideTitle: HTMLElement;
  private readonly vignetteSideList: HTMLElement;
  private readonly awardTitles: string[];
  private readonly awardCard: HTMLElement;
  private readonly awardTitle: HTMLElement;
  private readonly awardRecipient: HTMLElement;
  private readonly awardFace: HTMLImageElement;
  private readonly awardName: HTMLElement;
  private readonly msgWindow: MessageWindow;
  private readonly skipButton: HTMLButtonElement;
  private readonly reduced: boolean;
  private readonly ranking: number[];
  private readonly done = Promise.withResolvers<void>();
  private finished = false;
  private destroyed = false;
  private skippedEarly = false;
  private playing: Promise<void> | null = null;
  /**
   * Seats whose final rank has been announced (their `rank` / `winner` line has played). Ranks
   * are revealed from last place up, so badges and the vignette table show 「？」 until then and
   * the winner is not spoiled by the opening page, the pair banter or the award lines.
   */
  private readonly revealed = new Set<number>();
  private readonly rankRows: RankRow[] = [];
  private readonly ownedCounts: Map<number, number>;
  private readonly onDocumentKey: (event: KeyboardEvent) => void;

  constructor(private readonly options: EndingTalkStageOptions) {
    const state = options.state;
    this.ranking =
      state.phase.t === 'game_over' ? [...state.phase.ranking] : state.players.map((player) => player.id);
    this.reduced = motionReduced() || currentFxProfile().intensity === 'calm';

    // ---------------------------------------------------------------- hero
    this.heroImg = h('img', {
      class: 'ending-talk-hero-img',
      attrs: { alt: '', draggable: 'false' },
    });
    this.heroArt = h(
      'div',
      { class: 'ending-talk-hero-art' },
      h('img', {
        class: 'ending-talk-hero-sun',
        attrs: { src: assetUrl('assets/ui/orn-stamp-sun.webp'), alt: '', draggable: 'false' },
      }),
      this.heroImg,
      h('img', {
        class: 'ending-talk-hero-laurel',
        attrs: { src: assetUrl('assets/ui/orn-laurel.webp'), alt: '', draggable: 'false' },
      }),
    );
    this.heroRank = h('span', { class: 'ending-talk-hero-rank', text: '' });
    this.heroName = h('strong', { class: 'ending-talk-hero-name', text: '' });
    this.heroPlate = h(
      'div',
      { class: 'ending-talk-hero-plate' },
      this.heroRank,
      this.heroName,
      h('span', { class: 'ending-talk-hero-ribbon', attrs: { 'aria-hidden': 'true' } }),
    );
    this.hero = h(
      'div',
      { class: 'ending-talk-hero', attrs: { hidden: 'hidden', 'aria-live': 'polite' } },
      this.heroArt,
      this.heroPlate,
    );

    // ---------------------------------------------------------------- narrator vignette
    // 号外の一面: 現在のナレーションを大見出しにし、日付欄・本日の順位表・（賞導入時は）
    // 特別賞のサイドバーを紙面に組む。表示専用で、音声は msgwin の行だけ。
    const seenAwards = new Map<string, string>();
    for (const line of options.lines) {
      if (line.award) seenAwards.set(line.award.id, line.award.title);
    }
    this.awardTitles = [...seenAwards.values()];
    this.vignetteHeadline = h('h2', { class: 'ending-talk-vignette-headline', text: '' });
    this.vignetteDateline = h('span', { class: 'ending-talk-vignette-dateline', text: '' });
    const ownedCounts = new Map<number, number>();
    for (const owner of Object.values(state.owner)) {
      ownedCounts.set(owner, (ownedCounts.get(owner) ?? 0) + 1);
    }
    const rankList = h('ol', { class: 'ending-talk-vignette-ranklist' });
    for (const playerId of this.ranking) {
      const player = state.players[playerId];
      if (!player) continue;
      const row: RankRow = {
        seat: playerId,
        no: h('span', { class: 'ending-talk-vignette-rankno', text: `${this.ranking.indexOf(playerId) + 1}` }),
        face: h('span', { class: 'ending-talk-vignette-rankface' }),
        name: h('span', { class: 'ending-talk-vignette-rankname' }),
        meta: h('span', { class: 'ending-talk-vignette-rankmeta' }),
      };
      this.rankRows.push(row);
      rankList.append(h('li', { class: 'ending-talk-vignette-rankrow' }, row.no, row.face, row.name, row.meta));
    }
    this.ownedCounts = ownedCounts;
    this.vignetteSideTitle = h('span', { class: 'ending-talk-vignette-section', text: '決算メモ' });
    this.vignetteSideList = h('ul', { class: 'ending-talk-vignette-awardlist' });
    const sideColumn = h(
      'aside',
      { class: 'ending-talk-vignette-awards' },
      this.vignetteSideTitle,
      this.vignetteSideList,
    );
    this.vignette = h(
      'div',
      { class: 'ending-talk-vignette', attrs: { hidden: 'hidden', 'aria-hidden': 'true' } },
      h(
        'div',
        { class: 'ending-talk-vignette-top' },
        h('span', { class: 'ending-talk-vignette-edition', text: '号外' }),
        this.vignetteDateline,
      ),
      this.vignetteHeadline,
      h('span', { class: 'ending-talk-vignette-rule' }),
      h(
        'div',
        { class: 'ending-talk-vignette-body' },
        h(
          'section',
          { class: 'ending-talk-vignette-ranks' },
          h('span', { class: 'ending-talk-vignette-section', text: '本日の順位表' }),
          rankList,
        ),
        sideColumn,
      ),
      h('img', {
        class: 'ending-talk-vignette-seal',
        attrs: { src: assetUrl('assets/ui/orn-wax-seal.webp'), alt: '', draggable: 'false' },
      }),
    );

    // ---------------------------------------------------------------- award card
    this.awardTitle = h('strong', { class: 'ending-talk-award-title' });
    this.awardFace = h('img', { class: 'ending-talk-award-face', attrs: { alt: '', draggable: 'false' } });
    this.awardName = h('strong', { class: 'ending-talk-award-name', text: '' });
    this.awardRecipient = h(
      'div',
      { class: 'ending-talk-award-recipient', attrs: { hidden: 'hidden' } },
      h('span', { class: 'ending-talk-award-face-frame' }, this.awardFace),
      this.awardName,
    );
    this.awardCard = h(
      'div',
      { class: 'ending-talk-award', attrs: { hidden: 'hidden', 'aria-live': 'polite' } },
      h('span', { class: 'ending-talk-award-kicker', text: '特別賞' }),
      this.awardTitle,
      this.awardRecipient,
      h('img', {
        class: 'ending-talk-award-seal',
        attrs: { src: assetUrl('assets/ui/orn-wax-seal.webp'), alt: '', draggable: 'false' },
      }),
    );

    // ---------------------------------------------------------------- cast medallions
    const castRow = h('div', { class: 'ending-talk-cast', attrs: { 'aria-hidden': 'true' } });
    for (const player of state.players) {
      const character = charsById.get(player.characterId);
      const sprite = characterSprite(character);
      const rankBadge = h('span', { class: 'ending-talk-rank' });
      const root = h(
        'div',
        {
          class: 'ending-talk-cell',
          dataset: { seat: String(player.id) },
          attrs: { style: `--seat-color:${playerColor(player)}` },
        },
        rankBadge,
        h(
          'div',
          { class: 'ending-talk-face' },
          sprite
            ? h('img', { attrs: { src: sprite, alt: '', draggable: 'false' } })
            : h('span', { class: 'ending-talk-face-fallback', text: '？' }),
        ),
        h('span', { class: 'ending-talk-cast-name', text: displayPlayerName(player) }),
      );
      this.cast.set(player.id, { seat: player.id, root, rank: rankBadge });
      castRow.append(root);
    }
    this.applyReveal();

    // ---------------------------------------------------------------- backdrop
    const bunting = h('div', { class: 'ending-talk-bunting', attrs: { 'aria-hidden': 'true' } });
    for (let i = 0; i < 16; i += 1) {
      bunting.append(h('span', { dataset: { tone: String(i % 4) } }));
    }
    const backdrop = h(
      'div',
      { class: 'ending-talk-backdrop', attrs: { 'aria-hidden': 'true' } },
      h('div', { class: 'ending-talk-columns' }),
      h('span', { class: 'ending-talk-watermark', text: '号外' }),
      h('img', {
        class: 'ending-talk-orn ending-talk-orn-tl',
        attrs: { src: assetUrl('assets/ui/orn-corner-tl.webp'), alt: '', draggable: 'false' },
      }),
      h('img', {
        class: 'ending-talk-orn ending-talk-orn-tr',
        attrs: { src: assetUrl('assets/ui/orn-corner-tr.webp'), alt: '', draggable: 'false' },
      }),
      h('img', {
        class: 'ending-talk-orn ending-talk-orn-bl',
        attrs: { src: assetUrl('assets/ui/orn-corner-bl.webp'), alt: '', draggable: 'false' },
      }),
      h('img', {
        class: 'ending-talk-orn ending-talk-orn-br',
        attrs: { src: assetUrl('assets/ui/orn-corner-br.webp'), alt: '', draggable: 'false' },
      }),
    );

    this.skipButton = h(
      'button',
      {
        class: 'ending-talk-skip',
        attrs: { type: 'button' },
        on: {
          click: (event) => {
            event.stopPropagation();
            this.skip();
          },
        },
      },
      'スキップ',
      h('span', { class: 'ending-talk-skip-arrow', text: '▶▶', attrs: { 'aria-hidden': 'true' } }),
    );

    this.msgWindow = new MessageWindow({
      className: 'ending-talk-msgwin',
      speed: () => effectiveUiSettings().fxSpeed,
      onPlayerAdvance: () => Audio.cutVoice(),
    });

    this.el = h(
      'div',
      {
        class: `ending-talk ${this.reduced ? 'is-reduced' : ''}`.trim(),
        attrs: {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': 'エンディング会話',
        },
        on: {
          // 幕のどこをタップしても次の行へ（メッセージ窓自身とボタンは除く）。
          click: (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('button, .msgwin')) return;
            this.msgWindow.advanceByPlayer();
          },
        },
      },
      backdrop,
      h(
        'header',
        { class: 'ending-talk-masthead' },
        h('span', { class: 'ending-talk-edition', text: '号外' }),
        h(
          'div',
          { class: 'ending-talk-masthead-titles' },
          h('strong', { class: 'ending-talk-masthead-title', text: '決算パーティー' }),
          h('span', {
            class: 'ending-talk-masthead-sub',
            text: '世界中の物件、今夜すべて帳尻を合わせます',
          }),
        ),
        this.skipButton,
      ),
      bunting,
      h('div', { class: 'ending-talk-stage' }, this.hero, this.vignette, this.awardCard, castRow),
      this.msgWindow.el,
    );

    this.onDocumentKey = (event: KeyboardEvent) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (event.target instanceof HTMLElement && event.target.closest('button')) return;
      event.preventDefault();
      this.msgWindow.advanceByPlayer();
    };
  }

  /** Starts playback once; resolves when the conversation finishes or is skipped. */
  play(): Promise<void> {
    if (!this.playing) this.playing = this.run();
    return this.done.promise;
  }

  /** True when the talk ended early (スキップ / resync), not at its closing line. */
  get wasSkipped(): boolean {
    return this.skippedEarly;
  }

  skip(): void {
    if (this.finished) return;
    this.skippedEarly = true;
    this.finish();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.finish();
    this.el.remove();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    document.removeEventListener('keydown', this.onDocumentKey);
    Audio.stopVoice('skip');
    this.msgWindow.clear();
    this.el.classList.add('is-closing');
    window.setTimeout(() => this.el.remove(), this.reduced ? 0 : 220);
    this.done.resolve();
  }

  private async run(): Promise<void> {
    document.addEventListener('keydown', this.onDocumentKey);
    const lines = this.options.lines;
    for (const [index, line] of lines.entries()) {
      if (this.finished) return;
      // The next two lines are deterministic: decode them now so text and voice start together.
      for (const next of lines.slice(index, index + 3)) {
        Audio.prefetchVoice(next.voiceKey, next.text);
      }
      await this.playLine(line);
    }
    this.finish();
  }

  private highlight(line: EndingLine): void {
    this.el.dataset.kind = line.kind;
    if (line.award) this.el.dataset.award = line.award.id;
    else delete this.el.dataset.award;
    const speaker = typeof line.speaker === 'object' ? line.speaker : null;
    const seat = speaker?.seat ?? -1;
    if (speaker && (line.kind === 'rank' || line.kind === 'winner')) {
      this.revealed.add(speaker.seat);
      this.applyReveal();
    }
    for (const [id, cell] of this.cast) {
      cell.root.classList.toggle('is-speaking', id === seat);
      cell.root.classList.toggle('is-dimmed', seat >= 0 && id !== seat);
    }
    if (speaker) this.showHero(line, speaker);
    else this.showNarrator(line);
    this.showAward(line);
  }

  private showHero(line: EndingLine, speaker: { seat: number; characterId: string }): void {
    const player = this.options.state.players[speaker.seat];
    const character = charsById.get(speaker.characterId);
    const sprite = characterSprite(character);
    this.hero.hidden = false;
    this.vignette.hidden = true;
    this.heroArt.dataset.seat = String(speaker.seat);
    this.heroImg.hidden = !sprite;
    if (sprite) this.heroImg.src = sprite;
    this.heroName.textContent = displayPlayerName(player);
    const rank = line.rank ?? (this.ranking.indexOf(speaker.seat) + 1);
    this.heroRank.textContent = this.revealed.has(speaker.seat) ? `${rank}` : '？';
    this.heroPlate.style.setProperty('--seat-color', playerColor(player));
    this.hero.classList.remove('is-entering');
    if (!this.reduced) {
      void this.hero.offsetWidth;
      this.hero.classList.add('is-entering');
    }
  }

  /** Show announced ranks; keep the rest as 「？」 (badges) or a masked row (vignette table). */
  private applyReveal(): void {
    for (const [seat, cell] of this.cast) {
      const rank = this.ranking.indexOf(seat) + 1;
      const shown = this.revealed.has(seat);
      cell.rank.textContent = shown ? `${rank}` : '？';
      // `data-rank` drives the gold 1st-place badge, so it is only set once the rank is public.
      if (shown) cell.root.dataset.rank = String(rank);
      else delete cell.root.dataset.rank;
    }
    for (const row of this.rankRows) {
      const shown = this.revealed.has(row.seat);
      const player = this.options.state.players[row.seat];
      const sprite = shown ? characterSprite(charsById.get(player?.characterId ?? '')) : undefined;
      row.face.replaceChildren(
        sprite ? h('img', { attrs: { src: sprite, alt: '', draggable: 'false' } }) : h('span', { text: '？' }),
      );
      row.name.textContent = shown && player ? displayPlayerName(player) : '？？？';
      row.meta.textContent = shown ? `物件 ${this.ownedCounts.get(row.seat) ?? 0}` : '発表前';
    }
  }

  private showNarrator(line: EndingLine): void {
    this.hero.hidden = true;
    this.vignette.hidden = false;
    // 画面だけ数字をアラビア数字にそろえる（報告書 169）。`line.text` は音声のキーなので触らない。
    this.vignetteHeadline.textContent = displayNumerals(line.text);
    this.vignetteDateline.textContent = `第${this.options.state.year}年 決算号`;
    // 賞導入の行は当日の賞を、それ以外は実際の決算メモを右カラムに組む（空白の詰め物を置かない）。
    const awardMode = line.kind === 'awardIntro' && this.awardTitles.length > 0;
    this.vignetteSideTitle.textContent = awardMode ? '本日の特別賞' : '決算メモ';
    const state = this.options.state;
    const items = awardMode
      ? this.awardTitles
      : [
          `参加 ${state.players.length}人`,
          `取得物件 ${Object.keys(state.owner).length}件`,
          `決算 第${state.year}年`,
        ];
    this.vignetteSideList.replaceChildren(...items.map((text) => h('li', { text })));
    this.vignette.classList.remove('is-entering');
    if (!this.reduced) {
      void this.vignette.offsetWidth;
      this.vignette.classList.add('is-entering');
    }
  }

  private showAward(line: EndingLine): void {
    if (!line.award) {
      this.awardCard.hidden = true;
      this.awardRecipient.hidden = true;
      this.el.classList.remove('has-award');
      return;
    }
    this.awardCard.hidden = false;
    this.awardTitle.textContent = displayNumerals(line.award.title);
    const speaker = typeof line.speaker === 'object' ? line.speaker : null;
    if (line.kind === 'awardLine' && speaker) {
      const player = this.options.state.players[speaker.seat];
      const character = charsById.get(speaker.characterId);
      const sprite = characterSprite(character);
      this.awardRecipient.hidden = false;
      this.awardName.textContent = displayPlayerName(player);
      this.awardFace.hidden = !sprite;
      if (sprite) this.awardFace.src = sprite;
    } else {
      this.awardRecipient.hidden = true;
    }
    this.el.classList.add('has-award');
    this.awardCard.classList.remove('is-punched');
    if (!this.reduced) {
      void this.awardCard.offsetWidth;
      this.awardCard.classList.add('is-punched');
    }
  }

  private burstConfetti(): void {
    if (this.reduced) return;
    const profile = currentFxProfile();
    if (profile.particles <= 0) return;
    const host = this.el.getBoundingClientRect();
    const hero = this.hero.getBoundingClientRect();
    const center = {
      x: (hero.width > 0 ? hero.left + hero.width / 2 : host.width / 2) - host.left,
      y: (hero.height > 0 ? hero.top + hero.height * 0.34 : host.height * 0.3) - host.top,
    };
    const limits = { cue: profile.particles, scene: profile.sceneParticles, live: 0 };
    const colors = ['#d9a62e', '#d2412f', '#3f9a9a', '#7d9a55', '#c98a8a', '#f2dc9e'];
    // Two origins (chest and above the head) read as a party popper without needing timers:
    // the scene-wide cap in fxParticles clamps the total.
    spawnParticles(this.el, center, {
      count: profile.particles,
      limits: { ...limits, live: activeParticleCount() },
      spreadPx: Math.max(150, Math.round(host.width * 0.3)),
      risePx: 60,
      durationMs: 1200,
      sizePx: 10,
      colors,
    });
    spawnParticles(this.el, { x: center.x, y: Math.max(24, center.y - hero.height * 0.3) }, {
      count: profile.particles,
      limits: { ...limits, live: activeParticleCount() },
      spreadPx: Math.max(110, Math.round(host.width * 0.22)),
      risePx: 90,
      durationMs: 1300,
      sizePx: 8,
      colors,
    });
  }

  private async playLine(line: EndingLine): Promise<void> {
    this.highlight(line);
    if (line.kind === 'winner') requestAnimationFrame(() => this.burstConfetti());
    const speed = effectiveUiSettings().fxSpeed;
    const autoAdvance = uiSettings().autoAdvance;
    const speaker = typeof line.speaker === 'object' ? line.speaker : null;
    const character = speaker ? charsById.get(speaker.characterId) : undefined;
    const player = speaker ? this.options.state.players[speaker.seat] : undefined;
    const muted = speaker ? this.options.isVoiceMuted(speaker.seat) : false;

    // Hold the text briefly until the prefetched clip is decoded, so both start together.
    if (!muted && speed < 4) {
      await raceWithTimeout(Audio.prepareVoice(line.voiceKey, line.text).then(() => undefined), 400);
    }
    let voiceStarted = false;
    const voiceClaim: object | null = muted || speed >= 4 ? null : {};
    const voice =
      muted || speed >= 4
        ? Promise.resolve()
        : Audio.playVoice(line.voiceKey, line.text, {
            rate: speed,
            handover: 'wait',
            ...(voiceClaim ? { claim: voiceClaim } : {}),
            onStart: () => {
              voiceStarted = true;
            },
          });
    // Same 1500 ms late-start gate as the message window: a clip that has not begun by then is
    // dropped for good (`late-drop`) and the conversation advances on its reading floor.
    let gate: ReturnType<typeof globalThis.setTimeout> | null = null;
    if (voiceClaim) {
      gate = globalThis.setTimeout(() => {
        gate = null;
        if (voiceStarted) return;
        Audio.abandonVoice(voiceClaim);
      }, 1500);
    }
    const clearGate = (): void => {
      if (gate === null) return;
      globalThis.clearTimeout(gate);
      gate = null;
    };
    void voice.finally(clearGate);
    const shown = this.msgWindow.show({
      speaker: line.voiceKey,
      name: speaker ? displayPlayerName(player) : 'ナレーター',
      text: line.text,
      sprite: character ? characterSprite(character) : undefined,
      color: character?.color ?? '#d9a62e',
      speed,
      autoAdvance,
      // 声が終わってから 0.6 秒。自動送りオフではタップ待ちなので声を待たない。
      ...(autoAdvance
        ? {
            voiceDone: raceWithTimeout(voice, VOICE_SAFETY_MS),
            voiceStarted: () => voiceStarted,
            tailMs: ENDING_VOICE_TAIL_MS,
          }
        : {}),
      // ミュート・声の欠番でも 1 行が一瞬で消えないための読み下限。
      readFloor: { perCharMs: 50, minMs: 1100 },
    });
    await shown;
  }
}