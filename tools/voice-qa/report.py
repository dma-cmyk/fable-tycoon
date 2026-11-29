#!/usr/bin/env python3
"""Turn judged candidates into findings.jsonl + findings-summary.md.

Cause buckets for a confirmed misread:
  dictionary    the same word is misread in many clips -> VOICEVOX user dictionary entry
                (or a global reading replacement) fixes every clip at once
  number_unit   the wrong part sits on a digit / kanji numeral / unit -> speech formatter or
                kana rewriting of the number
  text_rewrite  a one-off sentence where the phrasing invites the wrong reading
  unclear       judged unclear, listed for manual listening

Usage:
  .tmp/venv/bin/python tools/voice-qa/report.py --judged .tmp/voiceqa/agy/judged.jsonl \
      --spotcheck .tmp/voiceqa/agy/spotcheck.jsonl --meta .tmp/voiceqa/run-meta.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')

DICTIONARY_MIN_CLIPS = 3


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def is_numberish(row: dict) -> bool:
    """A misread is number/flavoured when the wrong part itself contains a numeral.

    Anchoring on a numeral inside the wrong part separates 二割増 / 千枚 / 十分 / 一日 (a number
    was read wrong) from 割合 / 割る / ドル (ordinary words that merely share a character with a
    unit). トン数 and ドル are loanword readings, not number formatting, so they land in the
    dictionary/text bucket instead.
    """
    wrong_part = (row.get('wrong_part') or '').strip()
    if re.search(r'[0-9〇零一二三四五六七八九十百千万億兆]', wrong_part):
        return True
    lowered = (row.get('note') or '')
    return any(word in lowered for word in ('数字', '数値', '単位を', 'パーセント'))


def key_word(row: dict) -> str:
    """The word we would put in the user dictionary: the surface that was misread."""
    wrong = (row.get('wrong_part') or '').strip()
    if wrong:
        return wrong
    if row.get('correct_reading'):
        return row['correct_reading']
    return (row.get('text') or '')[:12]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--judged', default=os.path.join(QA, 'agy/judged.jsonl'))
    parser.add_argument('--spotcheck', default=os.path.join(QA, 'agy/spotcheck.jsonl'),
                        help='prompted-whisper check (confirmed / disputed)')
    parser.add_argument('--verify', default=os.path.join(QA, 'agy/spotcheck2.jsonl'),
                        help='binary either/or re-listen (verified / disputed / unknown)')
    parser.add_argument('--scored', default=os.path.join(QA, 'scored.jsonl'))
    parser.add_argument('--batches', default=os.path.join(QA, 'agy/batches.jsonl'))
    parser.add_argument('--meta', default=os.path.join(QA, 'run-meta.json'))
    parser.add_argument('--out', default=os.path.join(QA, 'findings.jsonl'))
    parser.add_argument('--summary', default=os.path.join(QA, 'findings-summary.md'))
    args = parser.parse_args()

    judged = read_jsonl(args.judged)
    spotchecks = {row['hash']: row for row in read_jsonl(args.spotcheck)}
    verifies = {row['hash']: row for row in read_jsonl(args.verify)}
    scored = {row['hash']: row for row in read_jsonl(args.scored)}
    batches = read_jsonl(args.batches)
    meta = json.load(open(args.meta, encoding='utf-8')) if os.path.exists(args.meta) else {}

    misreads = [row for row in judged if row['verdict'] == 'misread']
    word_counts = Counter(key_word(row) for row in misreads)
    recurring = {word for word, count in word_counts.items() if count >= DICTIONARY_MIN_CLIPS}

    findings = []
    for row in judged:
        check = spotchecks.get(row['hash'])
        verify = verifies.get(row['hash'])
        if row['verdict'] != 'misread':
            findings.append({
                'hash': row['hash'],
                'voiceKey': row['voiceKey'],
                'speaker': row['speaker'],
                'groups': row.get('groups'),
                'text': row['text'],
                'file': row['file'],
                'verdict': row['verdict'],
                'cause': None,
                'fix_type': None,
                'status': None,
                'wrong_part': row.get('wrong_part', ''),
                'correct_reading': row.get('correct_reading', ''),
                'heard_kana': row.get('heard_kana', ''),
                'judge_expected_kana': row.get('judge_expected_kana', ''),
                'machine_expected_kana': row.get('expected_kana', ''),
                'asr': row.get('asr', ''),
                'cer': row.get('cer'),
                'risky': row.get('risky'),
                'note': row.get('note', ''),
                'batch': row.get('batch'),
                'model': row.get('model'),
                'prompted_asr': None,
                'prompted_cer': None,
                'verified': None,
            })
            continue
        word = key_word(row)
        if is_numberish(row):
            cause = 'number_unit'
        elif word in recurring:
            cause = 'dictionary'
        else:
            cause = 'text_rewrite'
        fix_type = {'dictionary': 'user_dict', 'number_unit': 'number_unit',
                    'text_rewrite': 'speech_text'}[cause]
        findings.append({
            'hash': row['hash'],
            'voiceKey': row['voiceKey'],
            'speaker': row['speaker'],
            'groups': row.get('groups'),
            'text': row['text'],
            'file': row['file'],
            'verdict': row['verdict'],
            'cause': cause,
            'fix_type': fix_type,
            # The binary either/or re-listen outranks the prompted-whisper check: it can refute a
            # homograph call, which prompted whisper cannot. None of the rows below rely on it as the
            # sole evidence, so an unverified row stays "confirmed".
            'status': (verify['status'] if verify and verify['status'] != 'unknown'
                       else (check['status'] if check else 'confirmed')),
            'wrong_part': row.get('wrong_part', ''),
            'correct_reading': row.get('correct_reading', ''),
            'heard_kana': row.get('heard_kana', ''),
            'judge_expected_kana': row.get('judge_expected_kana', ''),
            'machine_expected_kana': row.get('expected_kana', ''),
            'asr': row.get('asr', ''),
            'cer': row.get('cer'),
            'risky': row.get('risky'),
            'note': row.get('note', ''),
            'batch': row.get('batch'),
            'model': row.get('model'),
            'prompted_asr': check['prompted_asr'] if check else None,
            'prompted_cer': check['prompted_cer'] if check else None,
            'verified': verify['status'] if verify else None,
        })

    order = {'misread': 0, 'unclear': 1, 'ok': 2}
    findings.sort(key=lambda row: (order.get(row['verdict'], 3), row.get('cause') or '',
                                   row['voiceKey'], row['hash']))
    with open(args.out, 'w', encoding='utf-8') as handle:
        for row in findings:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')
    confirmed = [row for row in findings if row['verdict'] == 'misread']

    # ---------------- summary ----------------
    verdict_counts = Counter(row['verdict'] for row in judged)
    cause_counts = Counter(row['cause'] for row in confirmed)
    status_counts = Counter(row['status'] for row in confirmed)
    by_voice = Counter(row['voiceKey'] for row in confirmed)
    by_voice_judged = Counter(row['voiceKey'] for row in judged)
    by_speaker = Counter(str(row['speaker']) for row in confirmed)
    by_speaker_judged = Counter(str(row['speaker']) for row in judged)
    by_group = Counter((row.get('groups') or ['?'])[0] for row in confirmed)
    word_rows = [(word, count) for word, count in word_counts.most_common(30)]

    usage = Counter()
    batch_tokens = 0
    batch_seconds = 0.0
    for batch in batches:
        if batch.get('status') != 'ok':
            continue
        batch_seconds += batch.get('elapsed', 0)
        batch_tokens += (batch.get('usage') or {}).get('total_tokens', 0)
        for key, value in (batch.get('usage') or {}).items():
            usage[key] += value

    lines = ['# 音声の読み間違い検出 — 結果サマリ', '']
    lines.append('## カバレッジ')
    lines.append('')
    lines.append('| 項目 | 数 |')
    lines.append('| --- | --- |')
    lines.append(f"| 音声クリップ総数 | {meta.get('total_clips', '?')} |")
    lines.append(f"| whisper で文字起こししたクリップ | {meta.get('clips_whispered', '?')} |")
    lines.append(f"| 候補 | {meta.get('candidate_count', '?')} |")
    lines.append(f"| agy で判定したクリップ | {meta.get('judged_clips', '?')} |")
    lines.append(f"| 台詞書き換えで消えた hash のため除外 | {meta.get('dropped_candidates', '?')} |")
    lines.append('')
    lines.append(f"- 音声クリップ総数: {meta.get('total_clips', '?')}")
    lines.append(f"- ASR (faster-whisper): {meta.get('asr_model', '?')} / {meta.get('asr_mode', '?')} "
                 f"/ {meta.get('asr_wall_minutes', '?')} 分")
    lines.append(f"- 候補数: {meta.get('candidate_count', '?')} (CERしきい値 {meta.get('threshold', '?')}, "
                 f"リスク語ルール含む)")
    lines.append(f"- agy 判定: {len(judged)} クリップ / {len(batches)} バッチ / "
                 f"{batch_seconds / 60:.1f} 分 / 合計 {batch_tokens:,} トークン")
    if usage:
        lines.append('  - ' + ', '.join(f'{key}={value:,}' for key, value in sorted(usage.items())))
    lines.append(f"- 判定内訳: {dict(verdict_counts)}")
    lines.append(f"- 確定 misread: {len(confirmed)} 件（再試聴の内訳: "
                 f"{status_counts.get('verified', 0)} 追加確認 / "
                 f"{status_counts.get('confirmed', 0)} 単独判定 / "
                 f"{status_counts.get('disputed', 0)} 係争）")
    lines.append('')
    lines.append('## 原因別')
    lines.append('')
    lines.append('| 原因 | 件数 | 意味 |')
    lines.append('| --- | --- | --- |')
    lines.append(f"| dictionary | {cause_counts.get('dictionary', 0)} | 同じ語が複数クリップで誤読 → ユーザー辞書/読み置換で一括修正 |")
    lines.append(f"| number_unit | {cause_counts.get('number_unit', 0)} | 数字・単位の読み崩れ → 読み上げ用の数値整形 |")
    lines.append(f"| text_rewrite | {cause_counts.get('text_rewrite', 0)} | 単発の文脈依存 → 台詞の書き換え |")
    lines.append('')
    lines.append('## 確定した読み間違い（全件・修正タイプ付き）')
    lines.append('')
    lines.append('修正タイプは `user_dict` = VOICEVOX ユーザー辞書（同じ語を全クリップで直せる）、'
                 '`speech_text` = 台詞側の表記をかな/別表記に置き換える、`number_unit` = 数値・単位の読み上げ整形。')
    lines.append('')
    lines.append('| 項目 id (voiceKey / hash) | 台詞 | 期待する読み | 聞こえた読み | 誤読箇所 | 修正タイプ |')
    lines.append('| --- | --- | --- | --- | --- | --- |')
    for row in confirmed:
        fix = row['fix_type']
        text = (row['text'] or '').replace('|', '/')
        expected = (row.get('judge_expected_kana') or row.get('machine_expected_kana') or '')
        heard = (row.get('heard_kana') or '')
        wrong = (row.get('wrong_part') or '').replace('|', '/')
        lines.append(f"| {row['voiceKey']} / `{row['hash']}` | {text[:60]} | {expected[:48]} | "
                     f"{heard[:48]} | {wrong[:24]} | {fix} |")
    lines.append('')
    lines.append('## 話者（voiceKey）別')
    lines.append('')
    lines.append('| voiceKey | misread / 判定数 | 率 |')
    lines.append('| --- | --- | --- |')
    for voice, count in by_voice.most_common(25):
        judged_count = by_voice_judged[voice]
        lines.append(f'| {voice} | {count} / {judged_count} | {count / max(judged_count, 1):.1%} |')
    lines.append('')
    lines.append('## speaker id 別')
    lines.append('')
    lines.append('| speaker | misread / 判定数 |')
    lines.append('| --- | --- |')
    for speaker, count in by_speaker.most_common():
        lines.append(f'| {speaker} | {count} / {by_speaker_judged[speaker]} |')
    lines.append('')
    lines.append('## グループ別')
    lines.append('')
    lines.append('| group | misread |')
    lines.append('| --- | --- |')
    for group, count in by_group.most_common():
        lines.append(f'| {group} | {count} |')
    lines.append('')
    lines.append('## 誤読された語 トップ30')
    lines.append('')
    lines.append('| 語 | 回数 | 正しい読み |')
    lines.append('| --- | --- | --- |')
    readings: dict[str, Counter] = defaultdict(Counter)
    for row in confirmed:
        readings[key_word(row)][row.get('correct_reading') or ''] += 1
    for word, count in word_rows:
        readings_text = ', '.join(reading for reading, _ in readings[word].most_common(3) if reading)
        lines.append(f'| {word} | {count} | {readings_text} |')
    lines.append('')
    unclear_rows = [row for row in judged if row['verdict'] == 'unclear']
    lines.append(f'## unclear（聞き取り不能・要人手確認）: {len(unclear_rows)} 件')
    lines.append('')
    if unclear_rows:
        lines.append('| hash | text | 聞こえた読み | メモ |')
        lines.append('| --- | --- | --- | --- |')
        for row in unclear_rows[:20]:
            note = (row.get('note') or '').replace('|', '/')[:60]
            lines.append(f"| {row['hash']} | {row['text'][:28]} | {row.get('heard_kana', '')[:28]} | {note} |")
        lines.append('')
    lines.append('## CER 分布（参考: 判定に回した候補の素性）')
    lines.append('')
    cer_values = [row.get('cer') or 0 for row in judged]
    if cer_values:
        cer_values.sort()
        def pick(q: float) -> float:
            return cer_values[min(len(cer_values) - 1, int(len(cer_values) * q))]
        lines.append(f'- 判定対象の CER: 中央値 {pick(0.5):.3f} / p90 {pick(0.9):.3f} / 最大 {cer_values[-1]:.3f}')
    ok_cer = [row.get('cer') or 0 for row in judged if row['verdict'] == 'ok']
    ng_cer = [row.get('cer') or 0 for row in judged if row['verdict'] == 'misread']
    if ok_cer and ng_cer:
        lines.append(f'- ok の CER 中央値 {sorted(ok_cer)[len(ok_cer) // 2]:.3f} / '
                     f'misread の CER 中央値 {sorted(ng_cer)[len(ng_cer) // 2]:.3f}')
    lines.append('')

    open(args.summary, 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print(f'wrote {len(findings)} findings ({len(confirmed)} misread) -> {args.out}')
    print(f'wrote summary -> {args.summary}')
    print('causes:', dict(cause_counts))
    return 0


if __name__ == '__main__':
    sys.exit(main())