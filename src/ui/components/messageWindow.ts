import {
  charsPerPage,
  paginateText,
  postVoicePauseMs,
  revealMs,
  scaledPageReadMs,
  type WindowMetrics,
} from '../messagePages';
import { MessageCursor } from '../messageCursor';
import { displayNumerals } from '../displayNumerals';
import { h } from '../dom';
import { motionReduced } from '../motion';
import { tapWord } from '../pointer';

export interface MessageLine {
  speaker: string;
  name: string;
  text: string;
  /** Speaker portrait URL (character sprite / NPC art). Narrator shows a mic icon. */
  sprite?: string;
  /** Accent color for the name plate. */
  color?: string;
  /** Effective speed multiplier for this line (includes queue catch-up 2x). */
  speed?: number;
  /** Override auto-advance for this line (defaults to true). */
  autoAdvance?: boolean;
  /** Bounded voice promise: final page stays visible until it settles, then closes after a brief pause. */
  voiceDone?: Promise<void>;
  /** True once voice playback actually started; when false, fall back to reading-time dwell. */
  voiceStarted?: () => boolean;
  /**
   * 標準/さくさく speech: the last page holds until the *bounded* voice promise settles, which the
   * caller caps at the reading time (about 9 characters/second, floor 0.8s). No extra tail pause —
   * the clip keeps playing behind the next beat, and the next line ducks it.
   *
   * With the round-166 invariant (text may not leave before its voice), a さくさく line that
   * still has a voice playing when its reading time ends cuts that voice as it advances; the
   * caller supplies {@link onHoldCut} for that (logged as a setting stop).
   */
  holdMs?: number;
  /** Called when a hold-time advance leaves a line whose voice has not ended (さくさく only). */
  onHoldCut?: () => void;
  /**
   * Reading floor for every page of this line (event sequences). Each page stays at least
   * `minMs`, or `perCharMs` per character, whichever is longer; on the last page the voice (when
   * one plays) also has to finish before the line advances. Used so a story beat can never flash
   * past even when its clip is short.
   */
  readFloor?: { perCharMs: number; minMs: number };
  /**
   * Auto-advance after this long even when `autoAdvance` is false. The safety net under a
   * tap-to-continue page (an event result waits for the player, not forever).
   */
  manualTimeoutMs?: number;
  /** 声が終わってから送るまでの小休止（1x, ms）。未指定は従来の `postVoicePauseMs(speed)`。 */
  tailMs?: number;
}

export interface MessageWindowOptions {
  /** Current fx speed (1, 2, 4, 8); affects reveal + read time. */
  speed: () => number;
  /** Extra class for layout variants (e.g. above an open event panel). */
  className?: string;
  /** Notified whenever visibility or manual-advance waiting state changes. */
  onStateChange?: () => void;
  /**
   * A player sent the line (tap on the window, ▼, Enter, Space): it is leaving the screen, so its
   * voice should be cut. Page turns and finishing the reveal keep the same line's voice; only
   * leaving the line fires this. Auto-advance never fires it.
   */
  onPlayerAdvance?: () => void;
}

/**
 * One Momotetsu-style message window for every spoken / narrative line. Lines queue and show one
 * at a time; long text is paged. When voice plays, the final page stays visible until the voice
 * finishes and then advances after a brief pause; when silent, a speed-scaled read timer advances.
 */
export class MessageWindow {
  readonly el: HTMLElement;
  private readonly cursor = new MessageCursor<MessageLine>();
  private readonly portrait: HTMLElement;
  private readonly nameEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly pagerEl: HTMLElement;
  private readonly nextEl: HTMLElement;
  private pages: string[] = [];
  private pageIndex = 0;
  private timer = 0;
  private revealing = false;
  private lineToken = 0;
  /** Duration of the current hold, so the CSS progress bar can fill over it. */
  private holdMs = 0;
  /** False while the current line's voice promise has not settled (for the text-leave guard). */
  private voiceSettled = true;
  /** Fires after the bar has filled: the line is still waiting (its voice), keep the bar alive. */
  private holdIdleTimer = 0;

  constructor(private readonly options: MessageWindowOptions) {
    this.portrait = h('span', { class: 'msgwin-portrait' });
    this.nameEl = h('span', { class: 'msgwin-name', text: '' });
    this.textEl = h('span', { class: 'msgwin-text', text: '' });
    this.pagerEl = h('span', { class: 'msgwin-pager', text: '' });
    this.nextEl = h('span', { class: 'msgwin-next', text: '▼', attrs: { 'aria-hidden': 'true' } });
    this.el = h(
      'section',
      {
        class: `msgwin ${options.className ?? ''}`.trim(),
        attrs: {
          hidden: 'hidden',
          role: 'log',
          'aria-live': 'polite',
          'aria-label': 'メッセージウィンドウ',
          tabindex: '0',
        },
        on: {
          click: () => this.advanceByPlayer(),
          pointerdown: (event) => {
            // A tap on the window advances text; it must not also skip the whole cutscene,
            // but it must not block game input either (the command bar sits below).
            event.stopPropagation();
          },
        },
      },
      h(
        'div',
        { class: 'msgwin-body' },
        // The portrait is the face; the name lives above the text so a long speaker
        // name gets the full text width instead of the 76 px portrait column.
        h('div', { class: 'msgwin-face' }, this.portrait),
        h(
          'div',
          { class: 'msgwin-copy' },
          this.nameEl,
          h('span', { class: 'msgwin-line' }, this.textEl),
          h('span', { class: 'msgwin-foot' }, this.pagerEl, this.nextEl),
        ),
      ),
    );
  }

  get busy(): boolean {
    return this.cursor.busy;
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  get isManualWaiting(): boolean {
    return this.visible && this.cursor.current?.autoAdvance === false;
  }

  get currentText(): string {
    return this.textEl.textContent ?? '';
  }

  /** Enqueue a line. The promise resolves when it has been advanced past. */
  show(line: MessageLine): Promise<void> {
    const promise = this.cursor.push(line);
    if (!this.visible) this.render();
    return promise;
  }

  /** Clears the queue and hides the window (resync / generation change / result screen). */
  clear(): void {
    this.lineToken += 1;
    this.stopHold();
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.cursor.clear();
    this.pages = [];
    this.pageIndex = 0;
    this.revealing = false;
    this.el.hidden = true;
    this.el.classList.remove('is-visible', 'is-manual-wait');
    this.nextEl.textContent = '▼';
    this.options.onStateChange?.();
  }

  /**
   * Immediately finish the current line (all pages) and move on. Used by fx skip (the caller
   * stops the voice with reason 'skip') and by a transient banner replaced by the next line —
   * that replacement must NOT cut the speaking clip, so this is deliberately not a player hook.
   */
  skipLine(): void {
    if (!this.cursor.current) return;
    this.lineToken += 1;
    this.stopHold();
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.revealing = false;
    this.cursor.advance();
    this.render();
  }

  /**
   * Automatic advance (timer / safety timeout).
   *
   * One line has one clip: a page turn *inside* the line must keep that clip playing (報告 172e).
   * The voice is cut here only when the line itself is leaving the screen — the last page — or
   * when the reveal is being finished (same page). A player send goes through
   * {@link advanceByPlayer}, which cuts via `onPlayerAdvance` only when the line leaves.
   */
  advance(): void {
    const leavingLine = !this.revealing && this.pageIndex + 1 >= this.pages.length;
    if (leavingLine && !this.voiceSettled) {
      const line = this.cursor.current;
      line?.onHoldCut?.();
    }
    this.advanceInternal(false);
  }

  /**
   * A player-initiated advance. The last page leaves the line, so its voice is cut with a short
   * fade; finishing the reveal or turning a page keeps the same line's voice playing.
   */
  advanceByPlayer(): void {
    this.advanceInternal(true);
  }

  private advanceInternal(byPlayer: boolean): void {
    if (!this.cursor.current) return;
    this.stopHold();
    if (this.revealing) {
      this.finishReveal();
      return;
    }
    if (this.pageIndex + 1 < this.pages.length) {
      this.pageIndex += 1;
      this.renderPage();
      return;
    }
    if (byPlayer) this.options.onPlayerAdvance?.();
    this.lineToken += 1;
    this.cursor.advance();
    this.render();
  }

  /** True when the key event was consumed by the window. */
  handleKey(event: KeyboardEvent): boolean {
    if (!this.cursor.current) return false;
    if (event.key !== ' ' && event.key !== 'Enter') return false;
    event.preventDefault();
    this.advanceByPlayer();
    return true;
  }

  destroy(): void {
    this.clear();
    this.el.remove();
  }

  /**
   * Starts the visible hold bar for `ms`. Every wait (voice, reading floor, tail) goes through
   * this, so a long event line always shows that the game is still working.
   */
  private holdFor(ms: number): number {
    this.holdMs = Math.max(1, Math.round(ms));
    window.clearTimeout(this.holdIdleTimer);
    this.holdIdleTimer = 0;
    // Restart the CSS animation for this hold: re-adding the class after a layout read makes the
    // bar grow from 0 every time instead of staying full from a previous wait.
    this.el.classList.remove('is-holding', 'is-hold-waiting');
    if (typeof this.el.offsetWidth === 'number') void this.el.offsetWidth;
    this.el.classList.add('is-holding');
    // The unit tests use a minimal fake element whose style has no setProperty.
    this.el.style?.setProperty?.('--hold-ms', `${this.holdMs}ms`);
    // The bar fills once. When the line is still on screen after that — an event line whose voice
    // outlasts its reading floor — it breathes instead of freezing full, so a wait that 標準
    // requires (text until the voice ends) never looks like a stuck screen.
    this.holdIdleTimer = window.setTimeout(() => {
      this.holdIdleTimer = 0;
      this.el.classList.add('is-hold-waiting');
    }, this.holdMs + 16);
    return this.holdMs;
  }

  private stopHold(): void {
    window.clearTimeout(this.holdIdleTimer);
    this.holdIdleTimer = 0;
    this.el.classList.remove('is-holding', 'is-hold-waiting');
    this.el.style?.removeProperty?.('--hold-ms');
  }

  /**
   * The one timer every narration hold goes through.
   *
   * It always shows the live hold bar for exactly as long as the wait lasts, so a held line can
   * never look frozen (the bar fills every frame; ▼ also pulses). `fn` runs once when the wait
   * ends, unless the line's token moved on (page/line advanced or cleared).
   */
  private holdThen(ms: number, token: number, fn: () => void): void {
    const hold = this.holdFor(ms);
    this.timer = window.setTimeout(() => {
      if (token !== this.lineToken) return;
      this.timer = 0;
      fn();
    }, hold);
  }

  private render(): void {
    const line = this.cursor.current;
    this.stopHold();
    window.clearTimeout(this.timer);
    if (!line) {
      this.pages = [];
      this.pageIndex = 0;
      this.el.hidden = true;
      this.el.classList.remove('is-visible', 'is-manual-wait');
      this.nextEl.textContent = '▼';
      this.pagerEl.textContent = '';
      this.options.onStateChange?.();
      return;
    }
    // Show first so the box has a layout, then paginate against its real text width
    // (the CSS width differs a lot between PC, phone portrait and landscape).
    this.el.hidden = false;
    this.el.classList.add('is-visible');
    const manual = line.autoAdvance === false;
    this.el.classList.toggle('is-manual-wait', manual);
    this.nextEl.textContent = manual ? `${tapWord()}で次へ ▼` : '▼';
    // The ▼ pulses for as long as the line is on screen, so a held line always shows motion
    // even in the moment between two scheduled waits.
    this.nextEl.classList.add('is-ready');
    this.options.onStateChange?.();
    // 画面だけ数字をアラビア数字にする（報告書 169）。`line.text` は音声のキーなので触らない。
    this.pages = paginateText(displayNumerals(line.text), charsPerPage(this.metrics()));
    this.pageIndex = 0;
    this.portrait.replaceChildren(
      line.sprite
        ? h('img', { attrs: { src: line.sprite, alt: '', draggable: 'false' } })
        : h('span', { class: 'msgwin-mic', text: '🎙️', attrs: { 'aria-hidden': 'true' } }),
    );
    this.voiceSettled = !line.voiceDone;
    if (line.voiceDone) {
      void line.voiceDone.then(() => {
        this.voiceSettled = true;
      });
    }
    this.nameEl.textContent = line.name;
    this.nameEl.style.setProperty('--msgwin-accent', line.color ?? '#ffd23f');
    this.el.dataset.speaker = line.speaker;
    this.renderPage();
  }

  private metrics(): WindowMetrics {
    const phone = window.matchMedia('(max-width: 899px)').matches;
    const landscape = window.matchMedia('(max-height: 520px)').matches;
    // Prefer the live text box: the CSS width depends on the event panel, safe areas and
    // the landscape split, so a viewport-derived guess clips long lines.
    const measured = this.textEl.clientWidth;
    const fallback = phone ? Math.max(180, window.innerWidth - 172) : Math.min(520, Math.round(window.innerWidth * 0.4));
    return {
      width: measured > 40 ? measured : fallback,
      lines: landscape ? 2 : 3,
      fontSize: phone ? 15 : 17,
    };
  }

  private currentSpeed(): number {
    const lineSpeed = this.cursor.current?.speed;
    return Math.max(1, lineSpeed ?? this.options.speed());
  }

  private renderPage(): void {
    const page = this.pages[this.pageIndex] ?? '';
    const token = ++this.lineToken;
    window.clearTimeout(this.timer);
    this.textEl.textContent = '';
    this.pagerEl.textContent = this.pages.length > 1 ? `${this.pageIndex + 1}/${this.pages.length}` : '';
    this.nextEl.classList.remove('is-ready');
    const speed = this.currentSpeed();
    const reveal = revealMs(page, speed, motionReduced());
    if (reveal <= 0) {
      this.revealing = false;
      this.textEl.textContent = page;
      this.scheduleAdvance(token);
      return;
    }
    this.revealing = true;
    const start = performance.now();
    const total = Math.max(1, page.length);
    const tick = (): void => {
      if (token !== this.lineToken) return;
      const p = Math.min(1, (performance.now() - start) / reveal);
      this.textEl.textContent = page.slice(0, Math.max(1, Math.ceil(total * p)));
      if (p < 1) {
        this.timer = window.setTimeout(tick, 16);
      } else {
        // Keep the page on screen until voice ends (or read time elapses); only then auto-advance.
        this.revealing = false;
        this.nextEl.classList.add('is-ready');
        this.holdThenAdvance(page, token);
      }
    };
    this.timer = window.setTimeout(tick, 16);
  }

  private finishReveal(): void {
    const token = ++this.lineToken;
    window.clearTimeout(this.timer);
    this.textEl.textContent = this.pages[this.pageIndex] ?? '';
    this.revealing = false;
    this.scheduleAdvance(token);
  }

  /** ▼ blink and advance once voice / read time finishes (or wait for tap when autoAdvance is off). */
  private scheduleAdvance(token: number): void {
    this.nextEl.classList.add('is-ready');
    this.holdThenAdvance(this.pages[this.pageIndex] ?? '', token);
  }

  /**
   * Hold each page while speaking or reading:
   * - If `autoAdvance === false`: keep the window visible with ▼ until the user taps / presses Space/Enter.
   * - On the final page with an active voice: wait for the bounded voice promise, then advance after a brief pause.
   * - Otherwise (silent / muted / intermediate page): advance after speed-scaled page reading time.
   */
  private holdThenAdvance(page: string, token: number): void {
    const line = this.cursor.current;
    if (!line || token !== this.lineToken) return;
    if (line.autoAdvance === false) {
      // Manual advance mode: stay visible until the player taps or skips. A result page that
      // waits for a tap still gets its safety timeout, so a lost tap can never wedge the turn.
      if (line.manualTimeoutMs !== undefined) {
        this.holdThen(Math.max(1000, line.manualTimeoutMs), token, () => this.advance());
      }
      return;
    }
    const speed = this.currentSpeed();
    const isLastPage = this.pageIndex + 1 >= this.pages.length;
    const floorMs = line.readFloor
      ? Math.max(line.readFloor.minMs, [...page].length * line.readFloor.perCharMs)
      : 0;
    if (floorMs > 0 && !isLastPage) {
      // Event page: it stays for its reading floor; the clip keeps playing into the next page.
      this.holdThen(Math.max(60, Math.round(floorMs / speed)), token, () => this.advance());
      return;
    }
    if (floorMs > 0) {
      // Last event page: both the reading floor and this line's own voice have to finish first,
      // then the caller's tail (0.6 s in 標準) before advancing.
      const floorDelay = this.holdFor(Math.max(60, Math.round(floorMs / speed)));
      const afterVoice = (): void => {
        if (token !== this.lineToken) return;
        const spoke = line.voiceStarted ? line.voiceStarted() : line.voiceDone !== undefined;
        const tail = spoke
          ? line.tailMs !== undefined
            ? Math.max(30, Math.round(line.tailMs / speed))
            : postVoicePauseMs(speed)
          : 0;
        this.holdThen(tail > 0 ? tail : 1, token, () => this.advance());
      };
      if (line.voiceDone) {
        const waitingSince = performance.now();
        void line.voiceDone.then(() => {
          if (token !== this.lineToken) return;
          const remaining = Math.max(0, floorDelay - Math.round(performance.now() - waitingSince));
          if (remaining > 0) this.holdThen(remaining, token, afterVoice);
          else afterVoice();
        });
      } else {
        this.holdThen(floorDelay, token, afterVoice);
      }
      return;
    }
    if (isLastPage && line.holdMs !== undefined) {
      // 標準/さくさく: never wait for a long clip to finish. The page holds for its reading time
      // (about 9 chars/second, floor 0.8s), and if the clip ends sooner the page advances with it —
      // whichever comes first. A following line ducks this one, so two voices never overlap.
      const advance = (): void => {
        if (token !== this.lineToken) return;
        this.timer = 0;
        this.advance();
      };
      this.holdThen(Math.max(60, Math.round(line.holdMs / speed)), token, advance);
      if (line.voiceDone) {
        void line.voiceDone.then(() => {
          // A missing/silent line (`voiceStarted` false) keeps the reading hold.
          if (token !== this.lineToken || !line.voiceStarted?.()) return;
          window.clearTimeout(this.timer);
          this.holdThen(postVoicePauseMs(speed), token, advance);
        });
      }
      return;
    }
    if (isLastPage && line.voiceDone) {
      const readMs = scaledPageReadMs(page, speed);
      const revealedAt = performance.now();
      void line.voiceDone.then(() => {
        if (token !== this.lineToken) return;
        const spoke = line.voiceStarted ? line.voiceStarted() : true;
        const remaining = spoke
          ? line.tailMs !== undefined
            ? Math.max(30, Math.round(line.tailMs / speed))
            : postVoicePauseMs(speed)
          : Math.max(40, readMs - Math.round(performance.now() - revealedAt));
        this.holdThen(remaining, token, () => this.advance());
      });
      return;
    }
    this.holdThen(scaledPageReadMs(page, speed), token, () => this.advance());
  }
}
