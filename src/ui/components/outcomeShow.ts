// 固有技・イベントの結果を「盤面の上」で見せる。
//
// 主役はマップ: 影響を受けたコマの上に金額、物件の都市に波紋、休みのコマに吹き出し、
// 倍率の都市に印を出し、カメラは影響のある場所へ寄せる（離れていれば 2 グループまで順に）。
// 文字は補助で、短い 1 行の紙の帯だけ。詳しい行はターンのまとめ（turnDigest）とログに残る。
//
// 表示専用。状態もルールも書き換えない。

import type { PublicState } from '../../core/types';
import { wrapDx } from '../../core/geo';
import { formatDelta } from '../../core/formatMoney';
import type { MapView } from '../../render/map';
import { h } from '../dom';
import { INDUSTRY_JA, nodesById, playerColor } from '../format';
import { compactOutcomeStrip, formatMultiplier, type OutcomeLine, type OutcomeSummary } from '../outcomeSummary';
import type { PlaybackControl } from '../fxPlayer';
import '../../styles/outcomeStrip.css';

export interface OutcomeShowOptions {
  /** 1x の持ち時間。テンポ設定に合わせて呼び出し側が決める。 */
  holdMs: number;
  reducedMotion: boolean;
  control: PlaybackControl;
  map: MapView | null;
}

const CASH_GAIN = '#3f9a55';
const CASH_LOSS = '#b2453a';
const INK_NEUTRAL = '#7a6346';

/** 影響するノードを、近い順の 2 グループまでに分ける。 */
export function outcomeNodeGroups(summary: OutcomeSummary, state: PublicState): string[][] {
  const actorNode = state.players[summary.actorId]?.nodeId ?? null;
  const actor = actorNode ? nodesById.get(actorNode) : undefined;
  const seen = new Set<string>();
  const entries: Array<{ nodeId: string; x: number; y: number; realm: string }> = [];
  for (const line of summary.lines) {
    for (const nodeId of line.nodeIds) {
      if (seen.has(nodeId)) continue;
      const node = nodesById.get(nodeId);
      if (!node) continue;
      seen.add(nodeId);
      entries.push({ nodeId, x: node.x, y: node.y, realm: node.realm ?? 'world' });
    }
  }
  if (entries.length === 0) return [];
  const actorRealm = actor?.realm ?? 'world';
  // 別世界のコマは一度に写せない。手番の世界を先に、次に残りの世界を 1 つまで。
  const byRealm = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = byRealm.get(entry.realm) ?? [];
    list.push(entry);
    byRealm.set(entry.realm, list);
  }
  const realms = [...byRealm.keys()].sort(
    (a, b) => Number(b === actorRealm) - Number(a === actorRealm) || a.localeCompare(b),
  );
  const groups: string[][] = [];
  for (const realm of realms.slice(0, 2)) {
    const list = byRealm.get(realm) ?? [];
    const farFromActor =
      actor !== undefined &&
      list.some((entry) => Math.hypot(wrapDx(actor.x, entry.x), entry.y - actor.y) > 1500);
    if (list.length <= 3 && !farFromActor) {
      groups.push(list.map((entry) => entry.nodeId));
      continue;
    }
    // 近いものだけで 1 グループ。遠いものは 2 グループ目に回す。
    const sorted = [...list].sort((a, b) => {
      if (!actor) return 0;
      return (
        Math.hypot(wrapDx(actor.x, a.x), a.y - actor.y) -
        Math.hypot(wrapDx(actor.x, b.x), b.y - actor.y)
      );
    });
    const first = sorted.slice(0, Math.ceil(sorted.length / 2)).map((entry) => entry.nodeId);
    const rest = sorted.slice(Math.ceil(sorted.length / 2)).map((entry) => entry.nodeId);
    groups.push(first);
    if (groups.length < 2 && rest.length > 0) groups.push(rest);
  }
  return groups;
}

export class OutcomeShow {
  readonly el: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private activeClose: (() => void) | null = null;

  constructor() {
    this.titleEl = h('span', { class: 'outcome-strip-title' });
    this.textEl = h('span', { class: 'outcome-strip-text' });
    this.el = h(
      'div',
      {
        class: 'outcome-strip',
        attrs: { hidden: 'hidden', role: 'status', 'aria-live': 'polite' },
      },
      this.titleEl,
      this.textEl,
    );
  }

  hide(): void {
    this.el.hidden = true;
    this.el.classList.remove('is-in');
  }

  /** 次の帯（ターン・首位交代）が出た瞬間に、結果の帯を閉じて待ちを解く。 */
  close(): void {
    this.activeClose?.();
  }

  /**
   * マップ演出と短い紙の帯。`control.onSkip`（画面タップ）でいつでも閉じられる。
   * 戻り値は帯を閉じたあとに解決する。次の update はこれを待つ。
   */
  async show(summary: OutcomeSummary, state: PublicState, options: OutcomeShowOptions): Promise<void> {
    this.titleEl.textContent = summary.title;
    const maxUnits = typeof window === 'undefined' ? 30 : window.innerWidth <= 680 ? 30 : 44;
    this.textEl.textContent = compactOutcomeStrip(summary, maxUnits, 2).join('\n');
    this.el.hidden = false;
    // 1 フレーム遅らせて、hidden 解除直後のトランジションを効かせる。
    requestAnimationFrame(() => {
      if (!this.el.hidden) this.el.classList.add('is-in');
    });

    const { promise: dismissed, resolve: dismiss } = Promise.withResolvers<void>();
    let closed = false;
    const close = (): void => {
      closed = true;
      dismiss();
    };
    this.activeClose = close;
    const off = options.control.onSkip(close);
    const start = performance.now();
    const groups = outcomeNodeGroups(summary, state);
    const map = options.map;
    try {
      if (map) {
        map.clearFloatTexts();
        for (const line of summary.lines) {
          if (line.playerId !== undefined) map.clearBubble(line.playerId);
        }
        for (let index = 0; index < groups.length; index += 1) {
          const group = groups[index];
          await map.frameNodes(group, {
            // 早送り中はカメラの移動アニメも結果の帯の待ちに含まれてしまうので、即座に寄せる。
            ms: options.reducedMotion || options.control.speed >= 4 ? 0 : index === 0 ? 420 : 320,
          });
          if (closed) break;
          this.paintLines(summary.lines, group, state, map, index === 0);
        }
      }
      const remain = Math.max(0, options.holdMs - (performance.now() - start));
      if (remain > 0) {
        const timer = globalThis.setTimeout(close, remain);
        await dismissed;
        globalThis.clearTimeout(timer);
      }
    } finally {
      off();
      if (this.activeClose === close) this.activeClose = null;
      this.hide();
    }
  }

  private paintLines(
    lines: readonly OutcomeLine[],
    group: readonly string[],
    state: PublicState,
    map: MapView,
    firstGroup: boolean,
  ): void {
    const groupSet = new Set(group);
    for (const line of lines) {
      if (line.kind === 'cash' && line.playerId !== undefined && line.delta !== undefined) {
        const player = state.players[line.playerId];
        if (!player || !groupSet.has(player.nodeId)) continue;
        // 同じマスに複数の駒がいると金額が完全に重なる。人数分だけ横に等間隔でずらす。
        const sameNode = lines.filter(
          (item) =>
            item.kind === 'cash' &&
            item.playerId !== undefined &&
            state.players[item.playerId]?.nodeId === player.nodeId,
        );
        const slot = Math.max(0, sameNode.indexOf(line));
        map.floatText(
          player.nodeId,
          formatDelta(line.delta),
          line.delta >= 0 ? CASH_GAIN : CASH_LOSS,
          { offsetX: (slot - (sameNode.length - 1) / 2) * 58 },
        );
        map.setMood(line.playerId, line.delta >= 0 ? 'joy' : 'sad', 1600);
        continue;
      }
      if (line.kind === 'property' && line.cityId) {
        if (!groupSet.has(`c:${line.cityId}`)) continue;
        const ownerId = line.propertyId !== undefined ? state.owner[line.propertyId] : undefined;
        const owner = ownerId !== undefined ? state.players[ownerId] : undefined;
        map.flashCity(
          line.cityId,
          owner ? playerColor(owner) : INK_NEUTRAL,
          owner ? '獲得' : '手放した',
          1900,
        );
        continue;
      }
      if (line.kind === 'card' && line.playerId !== undefined) {
        const player = state.players[line.playerId];
        if (!player || !groupSet.has(player.nodeId)) continue;
        map.bubble(line.playerId, 'カード獲得', 2400);
        continue;
      }
      if (line.kind === 'skip' && line.playerId !== undefined) {
        const player = state.players[line.playerId];
        if (!player || !groupSet.has(player.nodeId)) continue;
        map.bubble(line.playerId, `${line.turns ?? 1}回休み`, 3200);
        continue;
      }
      if (line.kind === 'industry') {
        // 業種の印は 6 都市まで。最初のグループでだけ、ラベルは先頭の都市に付ける。
        if (!firstGroup) continue;
        const label = line.industry
          ? `${INDUSTRY_JA[line.industry]} ×${formatMultiplier(line.mult ?? 1)}`
          : undefined;
        let labelled = false;
        for (const nodeId of line.nodeIds) {
          if (!nodeId.startsWith('c:')) continue;
          map.flashCity(
            nodeId.slice(2),
            (line.mult ?? 1) >= 1 ? '#b0892f' : '#a34a3a',
            labelled ? undefined : label,
            2100,
          );
          labelled = true;
        }
        continue;
      }
      if (line.kind === 'price') {
        if (!firstGroup) continue;
        const label = line.industry
          ? `${INDUSTRY_JA[line.industry]} 価格×${formatMultiplier(line.mult ?? 1)}`
          : undefined;
        let labelled = false;
        for (const nodeId of line.nodeIds) {
          if (!nodeId.startsWith('c:')) continue;
          map.flashCity(
            nodeId.slice(2),
            (line.mult ?? 1) >= 1 ? '#b0892f' : '#a34a3a',
            labelled ? undefined : label,
            2100,
          );
          labelled = true;
        }
        continue;
      }
      if (line.kind === 'city' && line.cityId) {
        map.flashCity(
          line.cityId,
          (line.mult ?? 1) >= 1 ? '#b0892f' : '#a34a3a',
          `×${formatMultiplier(line.mult ?? 1)}`,
          2100,
        );
        continue;
      }
      if (line.kind === 'piper' && line.playerId !== undefined) {
        const player = state.players[line.playerId];
        if (player && groupSet.has(player.nodeId)) map.bubble(line.playerId, '取り立て屋', 2600);
        continue;
      }
      // move は warp fx がすでに駒を動かしている。none は印を出さない。
    }
  }
}

