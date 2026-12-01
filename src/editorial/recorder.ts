// セッションと記録層の接続。対局のどの経路もここを await しない。
//
// ローカルは LocalSession.record() の採用済み snapshot/update から、
// オンラインは GameScreen.onMessage() の gen/seq 採用分岐から入る。
// 通常戦績（editions）は、この端末が登録した有限のローカル通常CPU戦だけ。
// 記事は受け取ったもの、都市は自分の人間席だけ。P2Pメッセージは増やさない。

import type { Fx, PublicState } from '../core/types';
import type { Session } from '../net/session-types';
import type { LocalEditorialHook, LocalEditorialSessionInfo } from '../net/local-session';
import type { ServerMsg } from '../net/protocol';
import { EditorialStore, normalizeRecordError } from './store';
import { parseBackup, mergeBackup, serializeBackup } from './backup';
import { ObservationRun } from './observe';
import {
  buildEditionRecord,
  buildResultAddendum,
  canRegisterEdition,
} from './records';
import type {
  CommitOutcome,
  EditorialSnapshot,
  ImportReport,
  ObservedArticle,
  ObservedBatch,
  ResultAddendum,
} from './types';

interface NewCityFact {
  cityId: string;
  visit: boolean;
  monopoly: boolean;
}

type NotRecordedReason = 'unlimited' | 'hotseat' | 'resumed' | null;

interface LocalRun {
  gameId: string;
  run: ObservationRun;
  newArticles: ObservedArticle[];
  newCities: NewCityFact[];
  finalPromise: Promise<CommitOutcome | null> | null;
  notRecorded: NotRecordedReason;
}

interface OnlineRun {
  run: ObservationRun;
  newArticles: ObservedArticle[];
  newCities: NewCityFact[];
  lastWrite: Promise<CommitOutcome | null>;
}

function addGames(ids: (number | null)[]): number[] {
  const out: number[] = [];
  for (const id of ids) if (id !== null && !out.includes(id)) out.push(id);
  return out;
}

export class EditorialService {
  readonly store = new EditorialStore();
  private local: LocalRun | null = null;
  private readonly online = new WeakMap<Session, OnlineRun>();
  private lastError: string | null = null;
  private notified = false;

  constructor(private readonly notify?: (message: string) => void) {}

  get unavailable(): boolean {
    return this.lastError !== null;
  }

  get errorText(): string | null {
    return this.lastError;
  }

  /** LocalSession に渡す唯一のフック。 */
  localHook(): LocalEditorialHook {
    return {
      session: (info) => this.startLocal(info),
      adopted: (msg) => this.observeLocal(msg),
    };
  }

  private startLocal(info: LocalEditorialSessionInfo): void {
    try {
      const myPlayerIds = addGames(info.humanSeats.map((seat) => info.seatToPlayer(seat)));
      const run = new ObservationRun({
        gameId: info.gameId,
        mode: 'local',
        myPlayerIds,
        subjectPlayerId: myPlayerIds[0] ?? null,
      });
      const canRegister = canRegisterEdition({
        mode: 'local',
        resumed: info.resumed,
        years: info.years,
        players: info.players,
        humanSeats: info.humanSeats,
      });
      const notRecorded: NotRecordedReason = canRegister
        ? null
        : info.years <= 0
          ? 'unlimited'
          : info.resumed
            ? 'resumed'
            : info.humanSeats.length !== 1
              ? 'hotseat'
              : null;
      this.local = { gameId: info.gameId, run, newArticles: [], newCities: [], finalPromise: null, notRecorded };
      if (canRegister) {
        const record = buildEditionRecord({
          gameId: info.gameId,
          createdAt: info.createdAt,
          years: info.years,
          players: info.players,
          themeId: info.themeId,
        });
        void this.store.registerEdition(record).catch((error: unknown) => this.fail(error));
      }
    } catch (error) {
      this.fail(error);
    }
  }

  private observeLocal(msg: Extract<ServerMsg, { t: 'snapshot' | 'update' }>): void {
    const local = this.local;
    if (!local) return;
    try {
      const batch = local.run.observe({
        state: msg.state,
        fx: msg.t === 'update' ? msg.fx : [],
        source: msg.t,
      });
      const promise = this.commitBatch(batch, (outcome) => {
        local.newArticles.push(...outcome.newClippings.map(toArticle));
        local.newCities.push(...outcome.newCityFacts);
      });
      if (batch.final) local.finalPromise = promise;
    } catch (error) {
      this.fail(error);
    }
  }

  /** オンラインの採用済み snapshot / update。GameScreen が gen/seq の採用後にだけ呼ぶ。 */
  observeOnline(session: Session, state: PublicState, fx: Fx[], source: 'snapshot' | 'update'): void {
    try {
      let online = this.online.get(session);
      if (!online) {
        const myPlayerIds = addGames(session.mySeats().map((seat) => session.seatToPlayer(seat)));
        online = {
          run: new ObservationRun({ gameId: null, mode: 'online', myPlayerIds, subjectPlayerId: null }),
          newArticles: [],
          newCities: [],
          lastWrite: Promise.resolve(null),
        };
        this.online.set(session, online);
      }
      const batch = online.run.observe({ state, fx, source });
      const promise = this.commitBatch(batch, (outcome) => {
        online.newArticles.push(...outcome.newClippings.map(toArticle));
        online.newCities.push(...outcome.newCityFacts);
      });
      online.lastWrite = promise;
    } catch (error) {
      this.fail(error);
    }
  }

  private commitBatch(
    batch: ObservedBatch,
    apply: (outcome: CommitOutcome) => void,
  ): Promise<CommitOutcome | null> {
    if (batch.articles.length === 0 && batch.cityFacts.length === 0 && !batch.final) {
      return Promise.resolve(null);
    }
    return this.store
      .commit(batch)
      .then((outcome) => {
        apply(outcome);
        return outcome;
      })
      .catch((error: unknown) => {
        this.fail(error);
        return null;
      });
  }

  private fail(error: unknown): void {
    const message = normalizeRecordError(error);
    this.lastError = message;
    if (!this.notified && this.notify) {
      this.notified = true;
      this.notify(`${message} 対局はそのまま続けられます。`);
    }
  }

  /** 結果画面の「今号の追記」。保存が確定した内容だけを返す。 */
  async resultAddendum(session: Session, state: PublicState): Promise<ResultAddendum | null> {
    try {
      if (session.mode === 'local') {
        const local = this.local;
        if (!local) return null;
        if (state.phase.t === 'game_over' && !local.run.hasFinal) {
          const batch = local.run.observe({ state, fx: [], source: 'snapshot' });
          const promise = this.commitBatch(batch, (outcome) => {
            local.newArticles.push(...outcome.newClippings.map(toArticle));
            local.newCities.push(...outcome.newCityFacts);
          });
          if (batch.final) local.finalPromise = promise;
        }
        if (local.finalPromise) await local.finalPromise;
        await this.store.idle();
        const snapshot = await this.store.loadAll();
        const edition = snapshot.editions.find((row) => row.gameId === local.gameId) ?? null;
        const broken = this.lastError !== null;
        const hasFinal = edition?.final !== undefined;
        const notRecordedNote =
          local.notRecorded === 'unlimited'
            ? '無制限の対局は通常戦績に入りません。記事と都市だけを記録しました。'
            : local.notRecorded === 'hotseat'
              ? '同じ端末の交代対戦は通常戦績に入りません。記事と都市だけを記録しました。'
              : 'この対局は通常戦績に登録されていません（旧セーブ・別端末のセーブなど）。記事と都市だけを記録しました。';
        return buildResultAddendum({
          mode: 'local',
          snapshot,
          edition,
          gameId: local.gameId,
          newArticles: local.newArticles,
          newCities: local.newCities,
          unavailable: broken && !hasFinal,
          note: hasFinal
            ? broken
              ? '一部の記録を保存できませんでした。保存が確定した範囲だけを表示しています。'
              : undefined
            : broken
              ? `記録未保存：${this.lastError ?? '記録を保存できませんでした。'} 対局は最後まで進みました。`
              : notRecordedNote,
        });
      }

      const online = this.online.get(session);
      if (online) await online.lastWrite;
      await this.store.idle();
      const snapshot = await this.store.loadAll();
      return buildResultAddendum({
        mode: 'online',
        snapshot,
        edition: null,
        gameId: null,
        newArticles: online?.newArticles ?? [],
        newCities: online?.newCities ?? [],
        unavailable: false,
        note: 'オンラインの対局は通常戦績・自己ベストに入りません。この端末が受け取った記事と、自分の席で確認した都市だけを記録します。',
      });
    } catch (error) {
      this.fail(error);
      return {
        mode: session.mode,
        unavailable: true,
        note: `${this.lastError ?? '記録を保存できませんでした。'} 対局の結果そのものは変わりません。`,
        theme: null,
        best: null,
        newArticles: [],
        newCities: [],
        nextGoal: null,
      };
    }
  }

  // ---------------------------------------------------------------- backup

  async loadSnapshot(): Promise<EditorialSnapshot> {
    return this.store.loadAll();
  }

  async exportText(): Promise<string> {
    return serializeBackup(await this.store.loadAll());
  }

  async previewImport(
    text: string,
    bytes?: number,
  ): Promise<{ ok: true; preview: ImportReport } | { ok: false; error: string }> {
    const parsed = parseBackup(text, bytes);
    if (!parsed.ok) return parsed;
    try {
      const current = await this.store.loadAll();
      return { ok: true, preview: mergeBackup(current, parsed.backup).report };
    } catch (error) {
      return { ok: false, error: this.describe(error) };
    }
  }

  async importText(
    text: string,
    bytes?: number,
  ): Promise<{ ok: true; report: ImportReport } | { ok: false; error: string }> {
    const parsed = parseBackup(text, bytes);
    if (!parsed.ok) return parsed;
    try {
      return { ok: true, report: await this.store.importBackup(parsed.backup) };
    } catch (error) {
      return { ok: false, error: this.describe(error) };
    }
  }

  private describe(error: unknown): string {
    if (error instanceof Error && error.message.length > 0) return error.message;
    return '記録を読み書きできませんでした。';
  }
}

function toArticle(record: { eventId: string; firstYear: number; firstMonth: number }): ObservedArticle {
  return { eventId: record.eventId, year: record.firstYear, month: record.firstMonth };
}