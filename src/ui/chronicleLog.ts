/**
 * 年表用の「大きな出来事」だけを持つ端末ローカルの記録（報告 174g 差し戻し1回目）。
 *
 * `GameLog` は 400 行で古い行を落とすため、3年・5年の対局では年表の前半が消えていた。
 * ここでは `GameLog` が確定した行のうち、年表に載せる種類（イベント・独占・買収・
 * 取り立て屋・固有技・目的地）だけを早い時期から控えておく。ゲームの状態・セーブ・
 * P2P メッセージには一切入れない（表示専用）。
 *
 * 99年・無制限でも増え続けないよう、上限を超えたら「優先度の低い種類の古い半分」から
 * 落とす。再開・再接続の区切り行は落とさない。落としたことは `snapshot().coverage` で
 * 画面に伝え、欠けた期間と混同しないようにする。
 */

import type { GameLogEntry } from './gameLog';
import { chronicleEntryPriority, isChronicleEntry, roundOfMonth } from './assetChronicle';

/** 年表の記録の上限。5年（60か月）の大きな出来事は通常これを下回る。 */
export const CHRONICLE_LOG_LIMIT = 1500;

export interface ChronicleCoverageSource {
  fromRound: number;
  missingBefore: boolean;
  truncated: boolean;
  dropped: number;
}

export interface ChronicleLogSnapshot {
  entries: readonly GameLogEntry[];
  coverage: ChronicleCoverageSource;
}

export class ChronicleLog {
  private records: GameLogEntry[] = [];
  private lastId = 0;
  private firstEntry: GameLogEntry | null = null;
  private droppedCount = 0;
  private readonly limit: number;

  constructor(limit = CHRONICLE_LOG_LIMIT) {
    this.limit = Math.max(4, Math.floor(limit));
  }

  get size(): number {
    return this.records.length;
  }

  /** 新しい行だけを取り込む。`GameLog` の配列は 400 行で入れ替わるが、id は増え続ける。 */
  observe(entries: readonly GameLogEntry[]): void {
    let added = false;
    for (const entry of entries) {
      if (entry.id <= this.lastId) continue;
      this.lastId = entry.id;
      if (this.firstEntry === null) this.firstEntry = entry;
      if (entry.kind === 'resume' || isChronicleEntry(entry)) {
        this.records.push(entry);
        added = true;
      }
    }
    if (added) this.thin();
  }

  snapshot(): ChronicleLogSnapshot {
    const first = this.firstEntry;
    const fromRound = first ? roundOfMonth(first.year, first.month) : 0;
    // 開始時からの記録なら、最初の大きな出来事が何月でも「1年目4月から」と言える。
    // 再開・再接続・ログ欠損で最初の行が途中からなら、その月を記録の始まりにする。
    const missingBefore = first ? first.kind === 'resume' || (first.id > 1 && fromRound > 0) : true;
    return {
      entries: this.records,
      coverage: {
        fromRound,
        missingBefore,
        truncated: this.droppedCount > 0,
        dropped: this.droppedCount,
      },
    };
  }

  reset(): void {
    this.records = [];
    this.lastId = 0;
    this.firstEntry = null;
    this.droppedCount = 0;
  }

  /** 上限を超えたら、一番優先度の低い種類の古い半分から落とす。 */
  private thin(): void {
    while (this.records.length > this.limit) {
      let lowest = Number.POSITIVE_INFINITY;
      for (const entry of this.records) {
        if (entry.kind === 'resume') continue;
        lowest = Math.min(lowest, chronicleEntryPriority(entry));
      }
      if (!Number.isFinite(lowest)) break;
      const same = this.records.filter(
        (entry) => entry.kind !== 'resume' && chronicleEntryPriority(entry) === lowest,
      );
      const dropCount = Math.max(1, Math.floor(same.length / 2));
      let seen = 0;
      let dropped = 0;
      this.records = this.records.filter((entry) => {
        if (entry.kind === 'resume' || chronicleEntryPriority(entry) !== lowest) return true;
        seen += 1;
        if (seen <= dropCount) {
          dropped += 1;
          return false;
        }
        return true;
      });
      this.droppedCount += dropped;
    }
  }
}