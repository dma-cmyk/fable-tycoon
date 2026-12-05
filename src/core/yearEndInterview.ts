// 年末決算「寓話経済新聞・決算取材」の純粋ビルダー（2026-12-02）。
//
// 入力は `YearReport`（確定した総資産・配当後の現金・年度内の事実）と公開 state だけ。
// 乱数も端末の時計も使わないので、同じ決算ならローカル・オンラインの全端末が同じ台詞と
// 同じ並びを得る。各状況の質問・回答は3本持つが、選ぶ添字は年と席番号だけで決まる
// （`interviewVariantIndex`）。音声を何本自動で読むか（テンポ）だけが端末側の違い。
//
// 優先順位（企画 §6）: debt > piper > fall > rise > monopoly > returned > lead > last > steady。
// 最終年は紙面の先頭1席を final に予約する（総資産が最大の席、同額は席番号の小さい方）。

import interviewJson from '../data/yearEndInterview.json';
import type { StateView, YearReport, YearReportFact } from './types';
import type { FxRoomBudget, FxTempoLevel } from './fxPacing';
import { plannedFinalYear } from './years';

export const INTERVIEW_SITUATIONS = [
  'final',
  'debt',
  'piper',
  'fall',
  'rise',
  'monopoly',
  'returned',
  'lead',
  'last',
  'steady',
] as const;

export type InterviewSituation = (typeof INTERVIEW_SITUATIONS)[number];

/** 紙面の先頭に選ぶ「強い取材候補」。じっくりの2人目もこの範囲からだけ選ぶ。 */
const STRONG_SITUATIONS: readonly InterviewSituation[] = [
  'debt',
  'piper',
  'fall',
  'rise',
  'monopoly',
  'returned',
];

/** 通常年の優先順位。final は最終年の先頭席にだけ予約するので、ここには入れない。 */
const PRIORITY: readonly Exclude<InterviewSituation, 'final'>[] = [
  'debt',
  'piper',
  'fall',
  'rise',
  'monopoly',
  'returned',
  'lead',
  'last',
  'steady',
];

export interface InterviewEntry {
  playerId: number;
  characterId: string;
  situation: InterviewSituation;
  /** 記者（既存ナレーター）の共通質問。 */
  question: string;
  /** 本人の回答。 */
  answer: string;
  /** 音声キー。質問は narrator、回答は char:<id>。 */
  questionVoiceKey: 'narrator';
  answerVoiceKey: string;
}

export interface YearInterviewData {
  version: number;
  /** 各状況の記者の質問。ちょうど3本（[0] が既定、[1][2] は言い換え）。 */
  questions: Record<InterviewSituation, string[]>;
  /** 各キャラ・各状況の回答。ちょうど3本（[0] が既定、[1][2] は言い換え）。 */
  characters: Record<string, Record<InterviewSituation, string[]>>;
}

export const YEAR_END_INTERVIEW = interviewJson as YearInterviewData;

/** 総資産の差分が「大きく」動いたと見る閾値。最大25億円、または基準額の25%。 */
export const INTERVIEW_SWING_FLOOR = 25;
const SWING_RATE = 0.25;

function uniqueExtreme(totals: readonly number[], pick: 'max' | 'min'): number | null {
  if (totals.length < 2) return null;
  const extreme = pick === 'max' ? Math.max(...totals) : Math.min(...totals);
  const ids = totals.map((total, id) => ({ total, id })).filter((entry) => entry.total === extreme);
  return ids.length === 1 ? ids[0].id : null;
}

/**
 * 1席分の状況。`report.facts` が無い（旧版セーブ）場合は、決算から確実に分かる
 * 借金・取り立て屋・首位・最下位だけを見る。上げ下げ・独占・帰還は断定しない。
 */
export function situationForSeat(
  report: YearReport,
  state: StateView,
  playerId: number,
  total: number,
): Exclude<InterviewSituation, 'final'> {
  const fact: YearReportFact | undefined = report.facts?.find((entry) => entry.playerId === playerId);
  const cash = fact?.cash ?? state.players[playerId]?.cash ?? 0;
  if (cash < 0) return 'debt';
  if (state.piper.holder === playerId) return 'piper';

  if (fact?.baseline !== null && fact?.baseline !== undefined) {
    const threshold = Math.max(INTERVIEW_SWING_FLOOR, Math.abs(fact.baseline) * SWING_RATE);
    const delta = total - fact.baseline;
    if (delta <= -threshold) return 'fall';
    if (delta >= threshold) return 'rise';
  }

  if (fact?.monopoly) return 'monopoly';
  if (fact?.returned) return 'returned';

  const totals = state.players.map((player) => report.assets.find((asset) => asset.playerId === player.id)?.total ?? 0);
  if (uniqueExtreme(totals, 'max') === playerId) return 'lead';
  if (uniqueExtreme(totals, 'min') === playerId) return 'last';
  return 'steady';
}

/**
 * 同じ席・同じ状況でも年ごとに台詞を変えるための、決定的な選び方。
 *
 * `variants[(year - 1 + playerId) % variants.length]`。年は1始まり、席番号は0始まり。
 * 乱数も端末の時計も公開 state 以外も使わないので、同じ決算なら全端末で同じ1本になる。
 * 同じ席が同じ状況に続けて当たっても、年が1つ進むと次の本へ移る（3本なら3年で一巡）。
 *
 * 古いセーブや旧版のオンライン端末は台詞の本数が違うことがあるが、取材は紙面の表示だけで
 * ゲームの進行（資産・順位・次の年）には影響しない。台詞が違っても進行は同じ。
 */
export function interviewVariantIndex(year: number, playerId: number, count: number): number {
  // 有効な年・席は非負だが、将来の呼び出しでも負の添字にならないよう剰余を正に寄せる。
  return (((year - 1 + playerId) % count) + count) % count;
}

/** 質問にも回答にも同じ式を使う。`count` はその状況の台詞の本数。 */
export function pickInterviewVariant<T>(variants: readonly T[], year: number, playerId: number): T {
  return variants[interviewVariantIndex(year, playerId, variants.length)];
}

/**
 * 全席分の取材を、紙面の先頭から順に返す。
 * 最終年は先頭を final に予約し、その席の他の状況は使わない。他席は通常の優先順位。
 */
export function buildYearEndInterviews(state: StateView, report: YearReport): InterviewEntry[] {
  const totals = state.players.map(
    (player) => report.assets.find((asset) => asset.playerId === player.id)?.total ?? 0,
  );
  const situations = new Map<number, InterviewSituation>();
  for (const player of state.players) {
    situations.set(player.id, situationForSeat(report, state, player.id, totals[player.id] ?? 0));
  }

  const finalYear = plannedFinalYear(state) === report.year;
  let headlineId: number | null = null;
  if (finalYear) {
    // 総資産が最大の候補から決定的に選ぶ（同額は席番号の小さい方）。勝者の先出しはしない。
    headlineId = state.players.reduce((best, player) =>
      (totals[player.id] ?? 0) > (totals[best] ?? 0) ? player.id : best,
    state.players[0]?.id ?? 0);
    situations.set(headlineId, 'final');
  } else {
    const ordered = [...state.players].sort((a, b) => {
      const pa = PRIORITY.indexOf(situations.get(a.id) as Exclude<InterviewSituation, 'final'>);
      const pb = PRIORITY.indexOf(situations.get(b.id) as Exclude<InterviewSituation, 'final'>);
      if (pa !== pb) return pa - pb;
      const ta = totals[a.id] ?? 0;
      const tb = totals[b.id] ?? 0;
      if (ta !== tb) return tb - ta;
      return a.id - b.id;
    });
    headlineId = ordered[0]?.id ?? null;
  }

  const rest = state.players
    .filter((player) => player.id !== headlineId)
    .sort((a, b) => {
      const pa = PRIORITY.indexOf(situations.get(a.id) as Exclude<InterviewSituation, 'final'>);
      const pb = PRIORITY.indexOf(situations.get(b.id) as Exclude<InterviewSituation, 'final'>);
      if (pa !== pb) return pa - pb;
      const ta = totals[a.id] ?? 0;
      const tb = totals[b.id] ?? 0;
      if (ta !== tb) return tb - ta;
      return a.id - b.id;
    });

  const orderedIds = headlineId === null ? rest.map((player) => player.id) : [headlineId, ...rest.map((player) => player.id)];
  const questions = YEAR_END_INTERVIEW.questions;
  const entries: InterviewEntry[] = [];
  for (const id of orderedIds) {
    const player = state.players[id];
    if (!player) continue;
    const situation = situations.get(id) ?? 'steady';
    const answers = YEAR_END_INTERVIEW.characters[player.characterId];
    const answerVariants = answers?.[situation];
    const questionVariants = questions[situation];
    if (!answerVariants || answerVariants.length === 0 || !questionVariants || questionVariants.length === 0) {
      continue;
    }
    entries.push({
      playerId: id,
      characterId: player.characterId,
      situation,
      question: pickInterviewVariant(questionVariants, report.year, id),
      answer: pickInterviewVariant(answerVariants, report.year, id),
      questionVoiceKey: 'narrator',
      answerVoiceKey: `char:${player.characterId}`,
    });
  }
  return entries;
}

/**
 * 自動で朗読する人数。標準は1人、じっくり・一歩ずつは強い候補が別席にいる年だけ2人、
 * さくさくは字幕のみ（0人）。画面には常に先頭の取材を出す。
 * `room` はオンラインの部屋テンポに合わせられた「じっくり」の端末を表す。取材は各端末の
 * 表示と声だけでホストの進行を変えないため、本人がじっくりなら2人目も読む。
 */
export function featuredInterviewCount(
  entries: readonly InterviewEntry[],
  tempo: FxTempoLevel | FxRoomBudget,
): number {
  if (tempo === 'brisk') return 0;
  if (
    (tempo === 'calm' || tempo === 'step' || tempo === 'room') &&
    entries.length > 1 &&
    STRONG_SITUATIONS.includes(entries[1].situation)
  ) {
    return 2;
  }
  return Math.min(1, entries.length);
}

export interface InterviewVoiceCue {
  voiceKey: string;
  text: string;
}

/**
 * 自動朗読の順。先頭は記者の質問＋回答、2人目は回答だけ（質問は紙面のみ）。
 * 人数は `featuredInterviewCount` が端末のテンポから決める。
 */
export function interviewVoiceCues(
  entries: readonly InterviewEntry[],
  count: number,
): InterviewVoiceCue[] {
  const cues: InterviewVoiceCue[] = [];
  for (let index = 0; index < Math.min(count, entries.length); index += 1) {
    const entry = entries[index];
    if (index === 0) cues.push({ voiceKey: entry.questionVoiceKey, text: entry.question });
    cues.push({ voiceKey: entry.answerVoiceKey, text: entry.answer });
  }
  return cues;
}

/**
 * 決算画面の朗読の寿命。閉じた後に次の年の取材を `start` しても何も再生しない。
 * 画面はこのクラスを通して Audio を呼び、`close` で `dispose` する。
 */
export class InterviewVoiceRun {
  private closed = false;

  constructor(
    private readonly play: (cue: InterviewVoiceCue) => void,
    private readonly stop: () => void,
  ) {}

  start(entries: readonly InterviewEntry[], count: number): void {
    if (this.closed) return;
    for (const cue of interviewVoiceCues(entries, count)) this.play(cue);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.stop();
  }
}

/** 声の生成・網羅検査の出典。質問は narrator、回答は char:<id>。3本すべてを列挙する。 */
export function allYearEndInterviewLines(): { voiceKey: string; text: string; from: string }[] {
  const out: { voiceKey: string; text: string; from: string }[] = [];
  for (const situation of INTERVIEW_SITUATIONS) {
    YEAR_END_INTERVIEW.questions[situation]?.forEach((text, index) => {
      if (text) out.push({ voiceKey: 'narrator', text, from: `interview.question.${situation}.${index}` });
    });
  }
  for (const [characterId, answers] of Object.entries(YEAR_END_INTERVIEW.characters)) {
    for (const situation of INTERVIEW_SITUATIONS) {
      answers[situation]?.forEach((text, index) => {
        if (text) {
          out.push({ voiceKey: `char:${characterId}`, text, from: `interview.${characterId}.${situation}.${index}` });
        }
      });
    }
  }
  return out;
}
