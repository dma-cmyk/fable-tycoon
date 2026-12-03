// 声の網羅テスト（報告書 155）。
//
// 「ゲームが声で読み上げる文は、すべて public/assets/voice/manifest.json にクリップを持つ」ことを、
// 台本の出典（narration / eventSpeech / piperLines / headlineSpeech / 各データ JSON）から列挙して
// 確かめる。文面をピン留めするのではなく、出典から列挙するので、台詞を足して `npm run voice` を
// 回し忘れると落ちる。
//
// さらに、実際のエンジンでシード付きのゲームを回し、その `say` fx（キャラ台詞・イベント・
// 取り立て屋・決算会話）がすべて音声を持つことも確かめる。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import sellAdviceData from '../data/sellAdvice.json';
import { actorOf, createGame, cpuDecide, step } from '../core/engine';
import { buildEndingTalk, ENDING_TALK } from '../core/endingTalk';
import { allEventSpeechTexts, EVENT_SPEECH_TABLES } from '../core/eventSpeech';
import { HEADLINE_UNKNOWN_WHO, allHeadlineSpeeches, headlineFor, headlineSpeechOf } from '../core/headlineSpeech';
import { piperNarrationTexts, piperVoiceLines } from '../core/piperLines';
import type { Fx, GameState } from '../core/types';
import { allNarrationTexts } from './narration';
import { allYearEndInterviewLines } from '../core/yearEndInterview';
import { voiceHash } from './voicekey';

const MANIFEST: Record<string, string> = JSON.parse(
  readFileSync(new URL('../../public/assets/voice/manifest.json', import.meta.url), 'utf8'),
);

/** (voiceKey, 表示文) → manifest のハッシュ。gen-voice と同じ関数を使う。 */
function clipMissing(voiceKey: string, text: string): boolean {
  return typeof MANIFEST[voiceHash(voiceKey, text)] !== 'string';
}

/**
 * 文の「漢字の骨格」。数字（アラビア数字・漢数字）と英字・かなを落として比べる。
 * 画面はアラビア数字・声は漢数字（報告169）という既存の読み替えを許しつつ、
 * 題を別の文に差し替えてしまうような食い違い（読み上げ表の書き忘れ）だけを捕まえる。
 */
function kanjiCore(text: string): string {
  return [...text]
    .filter((ch) => /[\u3400-\u9fff]/.test(ch) && !/[〇零一二三四五六七八九十百千万億兆点]/.test(ch))
    .join('');
}

function collectDataTexts(): { voiceKey: string; text: string; from: string }[] {
  const out: { voiceKey: string; text: string; from: string }[] = [];
  const add = (voiceKey: string, text: string | undefined, from: string): void => {
    if (typeof text === 'string' && text.trim().length > 0) out.push({ voiceKey, text, from });
  };

  for (const character of GAME_DATA.characters) {
    for (const [key, text] of Object.entries(character.lines)) {
      add(`char:${character.id}`, text, `character.lines.${key}`);
    }
    for (const [situation, lines] of Object.entries(GAME_DATA.turnLines?.[character.id] ?? {})) {
      for (const text of lines) add(`char:${character.id}`, text, `turnLines.${situation}`);
    }
  }

  for (const event of GAME_DATA.events) {
    const addLine = (speaker: string | undefined, text: string | undefined): void => {
      if (!speaker || speaker === 'self') return;
      add(speaker, text, `event:${event.id}`);
    };
    for (const line of event.lines ?? []) addLine(line.speaker, line.text);
    for (const choice of event.choices ?? []) {
      for (const line of choice.reply ?? []) addLine(line.speaker, line.text);
    }
  }
  for (const text of allEventSpeechTexts(GAME_DATA.events)) add('narrator', text, 'eventSpeech');

  for (const emote of GAME_DATA.emotes) {
    const unique = emote.category === 'unique';
    const speakers = unique
      ? GAME_DATA.characters.filter((character) => character.id === emote.characterId)
      : GAME_DATA.characters;
    for (const character of speakers) {
      add(`char:${character.id}`, emote.lines[character.id] ?? emote.lines.default, `emote:${emote.id}`);
    }
    if (emote.targeted && emote.hitLines) {
      for (const character of GAME_DATA.characters) {
        add(`char:${character.id}`, emote.hitLines[character.id] ?? emote.hitLines.default, `emoteHit:${emote.id}`);
      }
    }
  }

  for (const [advisorId, lines] of Object.entries(sellAdviceData.lines)) {
    for (const [reason, set] of Object.entries(lines)) {
      // 分類 → 場面 → 台詞。並行作業中の旧「分類 → 台詞」も読めるように 1 段だけほぐす。
      const texts = typeof set === 'string' ? [set] : Object.values(set as Record<string, string>);
      for (const text of texts) add(`char:${advisorId}`, text, `sellAdvice.${advisorId}.${reason}`);
    }
  }

  for (const text of piperNarrationTexts()) add('narrator', text, 'piperNarration');
  for (const line of piperVoiceLines()) add(line.speaker, line.text, 'piperVoice');

  for (const text of allNarrationTexts(GAME_DATA.cities)) add('narrator', text, 'narration');
  for (const text of allHeadlineSpeeches()) add('narrator', text, 'headline');

  for (const line of allYearEndInterviewLines()) add(line.voiceKey, line.text, line.from);

  for (const text of ENDING_TALK.narration.open) add('narrator', text, 'ending.open');
  add('narrator', ENDING_TALK.narration.awardIntro, 'ending.awardIntro');
  for (const text of ENDING_TALK.narration.winnerIntro) add('narrator', text, 'ending.winnerIntro');
  for (const text of ENDING_TALK.narration.close) add('narrator', text, 'ending.close');
  for (const award of ENDING_TALK.awards) add('narrator', award.narration, `ending.award:${award.id}`);
  for (const [id, lines] of Object.entries(ENDING_TALK.characters)) {
    for (const [key, text] of Object.entries(lines)) add(`char:${id}`, text, `ending.${id}.${key}`);
  }
  for (const pair of ENDING_TALK.pairs) {
    for (const line of pair.lines) {
      add(`char:${line.who === 'b' ? pair.b : pair.a}`, line.text, `ending.pair:${pair.a}+${pair.b}`);
    }
  }
  return out;
}

/** 表示される見出し（エンジン）→ 読み上げ文。未知の見出しは null。 */
function headlineTexts(): { display: string; speech: string | null }[] {
  const out: { display: string; speech: string | null }[] = [];
  for (const character of GAME_DATA.characters) {
    for (let winnerId = 0; winnerId < 4; winnerId += 1) {
      const display = headlineFor(winnerId, character.nameJa);
      out.push({ display, speech: headlineSpeechOf(display) });
    }
  }
  return out;
}

describe('voice coverage', () => {
  it('maps every year-end headline the engine can display to a narrator speech', () => {
    const rows = headlineTexts();
    expect(rows.filter((row) => row.speech === null)).toEqual([]);
    const speeches = new Set(allHeadlineSpeeches());
    expect(rows.filter((row) => row.speech !== null && !speeches.has(row.speech)).map((row) => row.display)).toEqual([]);
    expect(rows.filter((row) => row.speech !== null && clipMissing('narrator', row.speech)).map((row) => row.speech)).toEqual([]);
    // 名前を落とした読み上げ文でも、見出しの種類は取り違えない。
    for (let winnerId = 0; winnerId < 4; winnerId += 1) {
      const speech = headlineSpeechOf(headlineFor(winnerId, HEADLINE_UNKNOWN_WHO));
      expect(speech).toBe(allHeadlineSpeeches()[winnerId]);
    }
  });

  it('has a clip for every line the game can display', () => {
    const problems = collectDataTexts()
      .filter(({ voiceKey, text }) => clipMissing(voiceKey, text))
      .map(({ voiceKey, text, from }) => `${from}: ${voiceKey} ${JSON.stringify(text)}`);
    expect(problems).toEqual([]);
  });

  // イベントの題は画面（アラビア数字）と声（漢数字）で表記が違うが、文そのものは同じでなければ
  // ならない。読み上げ表を書き忘れて題を差し替えたまま（例: 旧題の「エーアイバブル再来」）に
  // なると、画面の見出しと声が別の話になる。
  it('keeps every spoken event title the same sentence as the displayed title', () => {
    const mismatches: string[] = [];
    for (const [id, speech] of Object.entries(EVENT_SPEECH_TABLES.title)) {
      const event = GAME_DATA.events.find((candidate) => candidate.id === id);
      if (!event) continue;
      if (kanjiCore(event.title) !== kanjiCore(speech)) {
        mismatches.push(`${id}: display ${JSON.stringify(event.title)} / speech ${JSON.stringify(speech)}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  // イベント画面には題と選択肢が必ず出る。題と各選択肢の文は、どれかのナレーションで読まれて
  // いなければならない（コード定義の取り立て屋イベントは通常の開幕 say を通らないため、
  // 専用のナレーションで読む）。
  it('voices every event title and choice label the stage shows', () => {
    const narrated = [
      ...allEventSpeechTexts(GAME_DATA.events),
      ...piperNarrationTexts(),
      ...allNarrationTexts(GAME_DATA.cities),
      ...allHeadlineSpeeches(),
    ].map(kanjiCore);
    const problems: string[] = [];
    for (const event of GAME_DATA.events) {
      const title = kanjiCore(event.title);
      if (title !== '' && !narrated.some((text) => text.includes(title))) {
        problems.push(`title ${event.id}: ${JSON.stringify(event.title)}`);
      }
      for (const choice of event.choices ?? []) {
        // 「休む（1回休み）」の括弧書きは補足なので、ラベルの本体だけを照合する。
        const label = kanjiCore(choice.label.split(/[（(]/)[0]);
        if (label !== '' && !narrated.some((text) => text.includes(label))) {
          problems.push(`choice ${event.id}: ${JSON.stringify(choice.label)}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('emits only voiced text from the engine (seeded CPU games, 3 years)', () => {
    const problems = new Set<string>();
    const characters = GAME_DATA.characters.map((character) => character.id);
    const check = (state: GameState, fx: Fx): void => {
      if (fx.t !== 'say') return;
      const voiceKey =
        fx.speaker === 'self' ? `char:${state.players[fx.playerId ?? 0]?.characterId ?? ''}` : fx.speaker;
      if (!fx.text.trim()) {
        problems.add(`empty say (${voiceKey}, ${fx.lineKey ?? '-'})`);
        return;
      }
      if (clipMissing(voiceKey, fx.text)) problems.add(`${voiceKey} ${JSON.stringify(fx.text)}`);
    };
    const states: GameState[] = [];
    for (let seed = 1; seed <= 2; seed += 1) {
      const offset = (seed - 1) % characters.length;
      const rotated = characters.slice(offset).concat(characters.slice(0, offset));
      const created = createGame(GAME_DATA, {
        years: 3,
        seed,
        players: rotated.slice(0, 4).map((characterId, index) => ({
          name: `P${index}`,
          characterId,
          isCpu: true,
          cpuLevel: index % 3 === 0 ? (3 as const) : (2 as const),
        })),
      });
      let state = created.state;
      for (const fx of created.fx) check(state, fx);
      let guard = 0;
      while (state.phase.t !== 'game_over' && guard < 100_000) {
        guard += 1;
        const actor = actorOf(state);
        if (actor === null) throw new Error(`no actor in ${state.phase.t}`);
        const result = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state));
        state = result.state;
        for (const fx of result.fx) check(state, fx);
      }
      states.push(state);
    }
    // 決算会話（エンディング）も表示されうる声つきの台詞。
    for (const state of states) {
      for (const line of buildEndingTalk(GAME_DATA, state)) {
        if (clipMissing(line.voiceKey, line.text)) problems.add(`${line.voiceKey} ${JSON.stringify(line.text)}`);
      }
    }
    expect([...problems]).toEqual([]);
  }, 20_000);
});