// 「直前の手番」ダイジェスト: the last turn's action lines stay at the screen edge, so a player who
// looked away can read what a CPU (or another human) did without opening the log.
//
// The text comes verbatim from `GameLog` rows (no new wording here). The panel never blocks the
// game: its body is informational, and while the *player themselves* is choosing a destination or
// shopping it folds to one line at the edge and lets taps through to the map. The only control is
// the header, which folds/opens the lines; a manual choice is remembered for this match.

import { h, uiIcon } from '../dom';
import '../../styles/turnDigest.css';

/** At most this many action lines stay visible (`何をしたか` + the last two results). */
const MAX_LINES = 3;

/**
 * Leading emoji of a `GameLog` row → ink icon. Unknown pictographs are simply dropped: the line
 * keeps text only, so no emoji survives on the paper layout.
 */
const LINE_ICONS: Record<string, string> = {
  '📍': 'pin',
  '🌀': 'globe',
  '🛡️': 'lock',
  '🃏': 'cards',
  '🏠': 'property',
  '🏚️': 'house',
  '🤝': 'handshake',
  '🎯': 'target',
  '📜': 'scroll',
  '👑': 'crown',
  '🎁': 'treasure',
  '🎺': 'speakers',
  '✨': 'sparkle',
  '📰': 'newspaper',
  '🏁': 'flag',
  '📊': 'chart',
  '🏪': 'shop',
  '🛒': 'shop',
};

/** Split a leading pictograph (plus its spaces) from a log line. */
export function splitLeadingIcon(text: string): { icon: string | null; text: string } {
  const match = /^(\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?)[\s\u3000]+/u.exec(text);
  if (!match) return { icon: null, text };
  const emoji = match[1];
  return { icon: LINE_ICONS[emoji] ?? null, text: text.slice(match[0].length) };
}

/** Remove the actor's own name from the front of a log line (its header already names them). */
export function withoutActor(text: string, actor: string | null): string {
  if (!actor) return text;
  for (const sep of [`${actor}が `, `${actor}は `, `${actor}の `, `${actor} `]) {
    if (text.startsWith(sep)) return text.slice(sep.length);
  }
  return text;
}

interface DigestLine {
  icon: string | null;
  text: string;
}

export class TurnDigest {
  readonly el: HTMLElement;
  private readonly head: HTMLButtonElement;
  private readonly kickerEl: HTMLElement;
  private readonly actorEl: HTMLElement;
  private readonly compactEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly toggleEl: HTMLElement;
  private lines: DigestLine[] = [];
  private actor: string | null = null;
  private compactText = '';
  /** The player is choosing a destination / shopping: fold to one line unless they opened it. */
  private ownTurn = false;
  /** A manual fold/open by the player; remembered for the rest of this match. */
  private manual: 'open' | 'closed' | null = null;

  constructor() {
    this.kickerEl = h('span', { class: 'turn-digest-kicker', text: '直前の手番' });
    this.actorEl = h('span', { class: 'turn-digest-actor', text: '' });
    this.compactEl = h('span', { class: 'turn-digest-compact', text: '' });
    this.toggleEl = h('span', { class: 'turn-digest-toggle', text: '▾', attrs: { 'aria-hidden': 'true' } });
    this.listEl = h('ol', { class: 'turn-digest-lines' });
    this.head = h(
      'button',
      {
        class: 'turn-digest-head',
        attrs: { type: 'button', 'aria-expanded': 'true' },
        on: {
          click: () => {
            this.manual = this.isCollapsed() ? 'open' : 'closed';
            this.render();
          },
        },
      },
      this.kickerEl,
      this.actorEl,
      this.compactEl,
      this.toggleEl,
    );
    this.el = h(
      'aside',
      {
        class: 'turn-digest',
        attrs: { hidden: 'hidden', 'aria-label': '直前の手番の要約' },
      },
      this.head,
      this.listEl,
    );
  }

  /** Replaces the digest with the finished turn's action lines. Empty input clears it. */
  show(actorLabel: string | null, lines: readonly string[]): void {
    this.actor = actorLabel;
    this.lines = lines
      .filter((line) => line.trim().length > 0)
      .slice(-MAX_LINES)
      .map(splitLeadingIcon);
    if (this.lines.length === 0) {
      this.clear();
      return;
    }
    const last = this.lines[this.lines.length - 1];
    const tail = withoutActor(last.text, actorLabel);
    this.compactText = actorLabel ? `${actorLabel}：${tail}` : tail;
    this.listEl.replaceChildren(
      ...this.lines.map((line) =>
        h(
          'li',
          { class: 'turn-digest-line' },
          line.icon ? uiIcon(line.icon, line.icon, 'turn-digest-icon') : null,
          h('span', { class: 'turn-digest-line-text', text: line.text }),
        ),
      ),
    );
    this.el.hidden = false;
    this.el.classList.add('is-shown');
    this.render();
  }

  /**
   * `true` while the local player is the one acting (destination pick, shopping, event choice):
   * the digest folds to one line so it cannot hide the map markers or command buttons.
   */
  setOwnTurn(active: boolean): void {
    if (this.ownTurn === active) return;
    this.ownTurn = active;
    this.render();
  }

  clear(): void {
    this.el.hidden = true;
    this.el.classList.remove('is-shown');
    this.actor = null;
    this.lines = [];
    this.compactText = '';
    this.actorEl.textContent = '';
    this.compactEl.textContent = '';
    this.listEl.replaceChildren();
  }

  private isCollapsed(): boolean {
    return this.manual === 'closed' || (this.manual === null && this.ownTurn);
  }

  private render(): void {
    if (this.el.hidden) return;
    const collapsed = this.isCollapsed();
    this.el.classList.toggle('is-collapsed', collapsed);
    this.el.classList.toggle('is-own-turn', this.ownTurn);
    this.head.setAttribute('aria-expanded', String(!collapsed));
    this.toggleEl.textContent = collapsed ? '▸' : '▾';
    this.actorEl.textContent = collapsed ? '' : this.actor ?? '';
    this.actorEl.hidden = collapsed;
    this.kickerEl.textContent = collapsed ? '直前' : '直前の手番';
    // The one-line form keeps the actor + the last action; the full form lists all lines.
    this.compactEl.textContent = collapsed ? this.compactText : '';
    this.compactEl.hidden = !collapsed;
    this.head.setAttribute('aria-label', collapsed ? `直前の手番 ${this.compactText}。押して開く` : '直前の手番。押してたたむ');
  }
}
