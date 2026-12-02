// 一歩ずつ: the paper slip that holds the room while the player reads one beat and presses 次へ.
//
// It sits over the primary command button (which is disabled during another seat's turn), so it
// never covers the map centre or the ranking plates. The text comes from `GameLog` rows verbatim;
// the actor prefix and the leading pictograph are dropped the same way the turn digest does it.

import { h, uiIcon } from '../dom';
import { splitLeadingIcon, withoutActor } from './turnDigest';
import '../../styles/stepGate.css';

export interface StepGateAmount {
  label: string;
  /** Formatted exactly like the information log's amount chip (`+14億` / `▲8億`). */
  value: string;
  tone: 'plus' | 'minus' | 'zero';
}

export interface StepGateLine {
  text: string;
  /** `row.amounts` of the log line, shown as the information log does. */
  amounts?: readonly StepGateAmount[];
}

export interface StepGateInfo {
  /** Heading, e.g. 「アリス（CPU）の番」. */
  title: string;
  /** Actor name as it appears at the start of log rows (stripped from the body). */
  actor: string | null;
  /** Game-log lines for the beat that just played. Empty = heading-only slip. */
  lines: readonly StepGateLine[];
  /** R13: this beat contains a cash change; the slip must render at least one amount chip. */
  hasCash?: boolean;
}

export class StepGate {
  readonly el: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly nextButton: HTMLButtonElement;
  private pending: (() => void) | null = null;

  constructor() {
    this.titleEl = h('span', { class: 'step-gate-title', text: '' });
    this.listEl = h('ol', { class: 'step-gate-lines' });
    this.nextButton = h(
      'button',
      {
        class: 'step-gate-next',
        attrs: { type: 'button', 'aria-label': '次へ（スペースかエンターキーでも進めます）' },
        on: { click: () => this.advance() },
      },
      h('span', { class: 'step-gate-next-label', text: '次へ' }),
      h('kbd', { class: 'step-gate-next-key', text: 'Space' }),
    );
    this.el = h(
      'aside',
      {
        class: 'step-gate',
        attrs: { hidden: 'hidden', 'aria-label': '一歩ずつ' },
      },
      h(
        'div',
        { class: 'step-gate-body', attrs: { 'aria-live': 'polite' } },
        h('span', { class: 'step-gate-kicker', text: '一歩ずつ' }),
        this.titleEl,
        this.listEl,
      ),
      this.nextButton,
    );
  }

  get isOpen(): boolean {
    return this.pending !== null;
  }

  /** Shows the slip; the returned promise resolves on 次へ, Space/Enter, or a skip/reset. */
  show(info: StepGateInfo): Promise<void> {
    this.advance();
    this.titleEl.textContent = info.title;
    const rows = info.lines
      .filter((line) => line.text.trim().length > 0 || (line.amounts?.length ?? 0) > 0)
      .slice(0, 2)
      .map((line) => {
        const split = splitLeadingIcon(line.text);
        return {
          icon: split.icon,
          text: withoutActor(split.text, info.actor),
          amounts: line.amounts ?? [],
        };
      });
    this.listEl.replaceChildren(
      ...rows.map((line) =>
        h(
          'li',
          { class: 'step-gate-line' },
          line.icon ? uiIcon(line.icon, line.icon, 'step-gate-icon') : null,
          h(
            'span',
            { class: 'step-gate-line-main' },
            h('span', { class: 'step-gate-line-text', text: line.text }),
            line.amounts.length > 0
              ? h(
                  'span',
                  { class: 'step-gate-amounts' },
                  ...line.amounts.map((amount) =>
                    h('span', {
                      class: `step-gate-amount is-${amount.tone}`,
                      text: `${amount.label} ${amount.value}`,
                    }),
                  ),
                )
              : null,
          ),
        ),
      ),
    );
    this.listEl.hidden = rows.length === 0;
    this.el.dataset.cash = info.hasCash === true ? '1' : '0';
    this.el.hidden = false;
    this.el.classList.add('is-open');
    const { promise, resolve } = Promise.withResolvers<void>();
    this.pending = resolve;
    return promise;
  }

  /** The player pressed 次へ / Space / Enter. */
  advance(): void {
    const resolve = this.pending;
    this.pending = null;
    if (!resolve) return;
    this.el.hidden = true;
    this.el.classList.remove('is-open');
    resolve();
  }

  /** Skip / reset / screen teardown: release the queue without waiting for a tap. */
  close(): void {
    this.advance();
  }

  destroy(): void {
    this.close();
  }
}
