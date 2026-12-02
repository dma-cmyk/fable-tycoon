// セッションと記録層の接続。対局のどの経路もここを await しない。
//
// ローカルは LocalSession.record() の採用済み snapshot/update から、
// オンラインは GameScreen.onMessage() の gen/seq 採用分岐から入る。
// 通常戦績（editions）は、この端末が登録した有限のローカル通常CPU戦だけ。
// 特別号は editions を作らず、scenarioResults に過去最高の等級だけを残す。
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
import { masteryGain } from './mastery';
import { newPassportStamps, passportState } from './passport';
import { scenarioById } from '../scenario/definitions';
import {
  evaluateScenario,
  nextMedalHint,
  scenarioEvidenceLines,
  scenarioEvidenceOf,
  type ScenarioOutcome,
} from '../scenario/result';
import type {
  CommitOutcome,
  EditorialSnapshot,
  ImportReport,
  ObservedArticle,
  ObservedBatch,
  ResultAddendum,
  ResultPassport,
  ResultScenario,
  ScenarioResultRecord,
} from './types';

interface NewCityFact {
  cityId: string;
  visit: boolean;
  monopoly: boolean;
}

type NotRecordedReason = 'unlimited' | 'hotseat' | 'resumed' | 'scenario' | null;

interface LocalRun {
  gameId: string;
  run: ObservationRun;
  newArticles: ObservedArticle[];
  newCities: NewCityFact[];
  finalPromise: Promise<CommitOutcome | null> | null;
  notRecorded: NotRecordedReason;
  scenario: { id: string; revision: number } | null;
  subjectPlayerId: number | null;
  scenarioOutcome: ScenarioOutcome | null;
  scenarioPromise: Promise<{ saved: boolean; best: ScenarioResultRecord | null } | null> | null;
  scenarioSaved: boolean;
  journeyBadgeNew: boolean;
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
      const scenario = info.scenario ? scenarioById(info.scenario.id) : null;
      const isScenario = info.scenario !== undefined;
      const myPlayerIds = addGames(info.humanSeats.map((seat) => info.seatToPlayer(seat)));
      const subjectPlayerId = myPlayerIds[0] ?? null;
      const canRegister =
        !isScenario &&
        canRegisterEdition({
          mode: 'local',
          resumed: info.resumed,
          years: info.years,
          players: info.players,
          humanSeats: info.humanSeats,
        });
      const run = new ObservationRun({
        // 特別号は editions を作らない。記事・都市は通常どおり観測する。
        gameId: isScenario ? null : info.gameId,
        mode: 'local',
        myPlayerIds,
        subjectPlayerId,
        // 一局三地域の記念印は、この端末で登録した通常CPU戦の連続プレイ区間だけ。
        trackJourney: canRegister,
      });
      const notRecorded: NotRecordedReason = isScenario
        ? 'scenario'
        : canRegister
          ? null
          : info.years <= 0
            ? 'unlimited'
            : info.resumed
              ? 'resumed'
              : info.humanSeats.length !== 1
                ? 'hotseat'
                : null;
      this.local = {
        gameId: info.gameId,
        run,
        newArticles: [],
        newCities: [],
        finalPromise: null,
        notRecorded,
        scenario: scenario ? { id: scenario.id, revision: scenario.revision } : null,
        subjectPlayerId,
        scenarioOutcome: null,
        scenarioPromise: null,
        scenarioSaved: false,
        journeyBadgeNew: false,
      };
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
        if (outcome.journeyBadgeNew) local.journeyBadgeNew = true;
      });
      if (batch.final) local.finalPromise = promise;
      if (local.scenario && msg.state.phase.t === 'game_over' && !local.scenarioPromise) {
        this.commitScenarioFinal(local, msg.state);
      }
    } catch (error) {
      this.fail(error);
    }
  }

  /** 特別号の終局。等級なしは何も保存しない（過去の最高をそのまま表示する）。 */
  private commitScenarioFinal(local: LocalRun, state: PublicState): void {
    try {
      const scenario = scenarioById(local.scenario?.id ?? null);
      if (!scenario || local.subjectPlayerId === null) return;
      const outcome = evaluateScenario(scenario, state, local.subjectPlayerId);
      local.scenarioOutcome = outcome;
      if (outcome.medal === 'none') {
        local.scenarioPromise = Promise.resolve(null);
        return;
      }
      const record: ScenarioResultRecord = {
        scenarioId: scenario.id,
        revision: scenario.revision,
        medal: outcome.medal,
        earnedAt: Date.now(),
        evidence: scenarioEvidenceOf(scenario, outcome),
      };
      local.scenarioPromise = this.store
        .commitScenario(record)
        .then((result) => {
          local.scenarioSaved = result.saved;
          return result;
        })
        .catch((error: unknown) => {
          this.fail(error);
          return null;
        });
    } catch (error) {
      this.fail(error);
      local.scenarioPromise = Promise.resolve(null);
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
      online.lastWrite = this.commitBatch(batch, (outcome) => {
        online.newArticles.push(...outcome.newClippings.map(toArticle));
        online.newCities.push(...outcome.newCityFacts);
      });
    } catch (error) {
      this.fail(error);
    }
  }

  private commitBatch(
    batch: ObservedBatch,
    apply: (outcome: CommitOutcome) => void,
  ): Promise<CommitOutcome | null> {
    if (batch.articles.length === 0 && batch.cityFacts.length === 0 && !batch.final && !batch.journeyBadge) {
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
            if (outcome.journeyBadgeNew) local.journeyBadgeNew = true;
          });
          if (batch.final) local.finalPromise = promise;
        }
        if (local.scenario && state.phase.t === 'game_over' && !local.scenarioPromise) {
          this.commitScenarioFinal(local, state);
        }
        if (local.finalPromise) await local.finalPromise;
        if (local.scenarioPromise) await local.scenarioPromise;
        await this.store.idle();
        const snapshot = await this.store.loadAll();
        const broken = this.lastError !== null;
        if (local.scenario) {
          return this.scenarioAddendum(local, snapshot, state, broken);
        }
        const edition = snapshot.editions.find((row) => row.gameId === local.gameId) ?? null;
        const hasFinal = edition?.final !== undefined;
        const notRecordedNote =
          local.notRecorded === 'scenario'
            ? '特別号は通常戦績に入りません。記事と都市だけを記録しました。'
            : local.notRecorded === 'unlimited'
            ? '無制限の対局は通常戦績に入りません。記事と都市だけを記録しました。'
            : local.notRecorded === 'hotseat'
              ? '同じ端末の交代対戦は通常戦績に入りません。記事と都市だけを記録しました。'
              : 'この対局は通常戦績に登録されていません（旧セーブ・別端末のセーブなど）。記事と都市だけを記録しました。';
        const mastery =
          edition?.final !== undefined
            ? (() => {
                const before = snapshot.editions.filter((row) => row.gameId !== edition.gameId);
                const gain = masteryGain(edition.final.characterId, before, snapshot.editions);
                return {
                  characterId: gain.after.characterId,
                  name: gain.after.name,
                  points: gain.after.points,
                  level: gain.after.level,
                  gained: gain.gained,
                  previousLevel: gain.before.level,
                  newMarks: gain.newMarks,
                  voiceUnlocked: gain.after.voiceUnlocked,
                };
              })()
            : null;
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
          mastery,
          passport: this.passportGain(snapshot, local),
          scenario: null,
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
        note: 'オンラインの対局は通常戦績・自己ベスト・名鑑・旅券の一局三地域に入りません。この端末が受け取った記事と、自分の席で確認した都市だけを記録します。',
        mastery: null,
        passport: null,
        scenario: null,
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
        mastery: null,
        passport: null,
        scenario: null,
      };
    }
  }

  private passportGain(snapshot: EditorialSnapshot, local: LocalRun): ResultPassport | null {
    const visitIds = local.newCities.filter((fact) => fact.visit).map((fact) => fact.cityId);
    if (visitIds.length === 0 && !local.journeyBadgeNew) return null;
    const state = passportState(snapshot);
    return {
      stamps: state.achieved,
      total: state.total,
      newStamps: newPassportStamps(snapshot, visitIds),
      journeyNew: local.journeyBadgeNew,
    };
  }

  private scenarioAddendum(
    local: LocalRun,
    snapshot: EditorialSnapshot,
    state: PublicState,
    broken: boolean,
  ): ResultAddendum | null {
    const scenario = local.scenario ? scenarioById(local.scenario.id) : null;
    if (!scenario || local.subjectPlayerId === null) return null;
    const outcome =
      local.scenarioOutcome ??
      (state.phase.t === 'game_over' ? evaluateScenario(scenario, state, local.subjectPlayerId) : null);
    const stored =
      snapshot.scenarioResults.find(
        (row) => row.scenarioId === scenario.id && row.revision === scenario.revision,
      ) ?? null;
    const result: ResultScenario | null =
      outcome === null
        ? null
        : {
            id: scenario.id,
            revision: scenario.revision,
            name: scenario.name,
            medal: outcome.medal,
            best: stored?.medal ?? null,
            updated: local.scenarioSaved,
            evidence: scenarioEvidenceLines(scenario, outcome),
            next: nextMedalHint(scenario, outcome.medal),
          };
    const addendum = buildResultAddendum({
      mode: 'local',
      snapshot,
      edition: null,
      gameId: null,
      newArticles: local.newArticles,
      newCities: local.newCities,
      unavailable: broken && result === null,
      note: broken
        ? `記録未保存：${this.lastError ?? '記録を保存できませんでした。'} 対局の結果そのものは変わりません。`
        : '特別号の成績は通常の戦績・自己ベスト・名鑑・一局三地域に入りません。新聞記事と都市の発見だけが図鑑に残ります。',
      mastery: null,
      passport: this.passportGain(snapshot, local),
      scenario: result,
    });
    // 特別号では「次は銀：…」を scenario.next に出している。記事の話は混ぜない。
    return { ...addendum, nextGoal: null };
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
